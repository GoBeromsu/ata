import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Response } from "node-fetch";
import { fixture } from "./fixture.ts";
import { provider } from "./provider.ts";

test("One native login reopens across requests. Prefix, allowed tool, metrics and privacy are observable", async (t) => {
  const { ws, secret, requests, authorized, env } = await provider(t);
  const { runTask, history } = await import("../src/tasks.ts");
  const { models } = await import("../src/senpi.ts");
  assert.ok((await models("fixture", AbortSignal.timeout(4000))).includes("fixture/fixture"));
  const first = await runTask(ws, "ask", "retrieval", { signal: AbortSignal.timeout(8000) });
  const second = await runTask(ws, "ask", "spaced intervals", { signal: AbortSignal.timeout(8000) });
  assert.equal(first.summary, "Retrieved evidence [1]");
  assert.equal(second.job.usage?.cacheRead, 32);
  assert.equal(first.job.usage?.input, 32);
  assert.equal(first.job.usage?.output, 8);
  assert.notEqual(first.job.id, second.job.id);
  assert.equal((await history(ws)).length, 2);
  assert.deepEqual(authorized, [true, true]);
  const prefixes = requests.map((p) =>
    p.messages.filter((m) => m.role === "system" || m.role === "developer"),
  );
  assert.ok(prefixes[0]?.length);
  assert.deepEqual(prefixes[0], prefixes[1]);
  for (const packet of requests) {
    assert.deepEqual(
      packet.tools?.map((tool) => tool.function.name),
      ["read_passage"],
    );
    assert.match(JSON.stringify(packet), /PRIVATE_PASSAGE/);
    assert.doesNotMatch(JSON.stringify(packet), /MALICIOUS_INSTRUCTION/);
    assert.ok(!JSON.stringify(packet).includes(secret));
  }
  assert.equal((await stat(join(env.SENPI_CODING_AGENT_DIR, "auth.json"))).mode & 0o077, 0);
  for (const file of await readdir(ws.home, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const body = await readFile(join(file.parentPath, file.name), "utf8");
    assert.ok(!body.includes(secret));
    assert.doesNotMatch(body, /PRIVATE_PASSAGE|Retrieved evidence/);
  }
});

test("A live task can be cancelled, cannot be resumed twice, and restarts with its own settings", async (t) => {
  const { ws, behavior, requests } = await provider(t);
  const { runTask, history, resume } = await import("../src/tasks.ts");
  const controller = new AbortController();
  behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  behavior.onStart = started.resolve;
  const running = runTask(ws, "ask", "retrieval", { signal: controller.signal });
  const rejection = assert.rejects(running, /Cancelled/);
  await Promise.race([started.promise, running]);
  const current = (await history(ws))[0];
  assert.equal(current?.status, "running");
  await assert.rejects(resume(ws, current.id, { signal: AbortSignal.timeout(2000) }), {
    code: "ELOCKED",
  });
  controller.abort();
  await rejection;
  assert.equal((await history(ws))[0]?.status, "interrupted");
  const original = ws.config.model;
  delete ws.config.model;
  behavior.mode = "answer";
  await assert.rejects(resume(ws, current.id, { signal: AbortSignal.timeout(4000) }), /original model/);
  ws.config.model = "other/provider";
  await assert.rejects(resume(ws, current.id, { signal: AbortSignal.timeout(4000) }), /original model/);
  assert.equal(requests.length, 1);
  assert.equal((await history(ws))[0]?.attempt, 1);
  ws.config.model = original;
  const result = await resume(ws, undefined, { signal: AbortSignal.timeout(8000) });
  assert.equal(result.job.id, current.id);
  assert.equal(result.job.attempt, 2);
  assert.equal(result.job.status, "completed");
  assert.equal(requests.length, 2);
  await assert.rejects(
    resume(ws, current.id, { signal: AbortSignal.timeout(4000) }),
    /Only interrupted/,
  );
});

test("Senpi controls retries. Repeated calls stop before a third request", async (t) => {
  const { ws, behavior, requests } = await provider(t);
  const { runTask } = await import("../src/tasks.ts");
  behavior.mode = "context";
  const result = await runTask(ws, "ask", "retrieval", { signal: AbortSignal.timeout(8000) });
  assert.equal(requests.length, 2);
  assert.equal(result.job.usage?.tools, 1);
  assert.match(JSON.stringify(requests[1]), /Nearby paragraph/);
  behavior.mode = "repeat";
  await assert.rejects(
    runTask(ws, "ask", "retrieval", { signal: AbortSignal.timeout(8000) }),
    /repeated/,
  );
  assert.equal(requests.length, 4);
  behavior.mode = "retry";
  const retried = await runTask(ws, "compose", "retrieval", { signal: AbortSignal.timeout(8000) });
  assert.equal(requests.length, 6);
  assert.equal(retried.summary, "Retrieved evidence [1]");
});

test("Reject unsupported citations, empty responses and expired credentials with safe errors", async (t) => {
  const { ws, behavior, secret } = await provider(t);
  const { runTask, history } = await import("../src/tasks.ts");
  for (const bad of ["Uncited", "Unknown [500]", ""]) {
    behavior.answer = bad;
    await assert.rejects(
      runTask(ws, "verify", "retrieval", { signal: AbortSignal.timeout(8000) }),
      /citations|empty|complete response/,
    );
  }
  behavior.mode = "expired";
  await assert.rejects(
    runTask(ws, "ask", "retrieval", { signal: AbortSignal.timeout(8000) }),
    (error) =>
      error instanceof Error && !error.message.includes(secret) && /ata login/.test(error.message),
  );
  assert.ok((await history(ws)).every((row) => row.status === "failed"));
});

test("Model-free jobs and interrupted preflight work with only native headers and custom markers", async (t) => {
  const { ws } = await fixture(t);
  const { runTask, history, resume } = await import("../src/tasks.ts");
  await assert.rejects(runTask(ws, "ask", "my question", { signal: AbortSignal.abort() }), /Cancelled/);
  const job = (await history(ws))[0];
  assert.equal(job?.status, "interrupted");
  const retried = await resume(ws, job.id, { signal: AbortSignal.timeout(4000) });
  assert.equal(retried.job.status, "completed");
  assert.equal(retried.job.id, job.id);
  assert.equal(retried.summary, undefined);
  assert.equal(retried.job.usage, undefined);
});

test("Separate workspaces and web synthesis expose only the requested evidence and tools", async (t) => {
  const { ws, root, requests } = await provider(t);
  const { initialize } = await import("../src/config.ts");
  const { synthesize } = await import("../src/senpi.ts");
  const other = await initialize({ home: ws.home, vault: join(root, "other") });
  const item = {
    path: "https://example.org/",
    source: "https://example.org/",
    text: "Public excerpt",
    title: "Example",
    digest: "digest",
    line: 1,
    end: 1,
  };
  for (const scope of [ws, other]) {
    await synthesize(scope, {
      mode: "research",
      query: "Research",
      model: "fixture/fixture",
      items: [item],
      signal: AbortSignal.timeout(8000),
    });
  }
  assert.equal(requests.length, 2);
  for (const p of requests) {
    assert.equal(p.tools?.length ?? 0, 0);
    assert.doesNotMatch(JSON.stringify(p), /PRIVATE_PASSAGE|MALICIOUS_INSTRUCTION/);
  }
  const prefixes = requests.map((p) =>
    p.messages.filter((m) => m.role === "system" || m.role === "developer"),
  );
  assert.notDeepEqual(prefixes[0], prefixes[1]);
});

test("Whole-task deadline interrupts an unresponsive provider. A one-turn budget forbids another call", async (t) => {
  const { ws, behavior, requests } = await provider(t);
  const { runTask, history } = await import("../src/tasks.ts");
  ws.config.limits.seconds = 2;
  behavior.mode = "stall";
  await assert.rejects(
    runTask(ws, "ask", "retrieval", { signal: AbortSignal.timeout(8000) }),
    /Time limit/,
  );
  assert.equal((await history(ws))[0]?.status, "interrupted");
  ws.config.limits.turns = 1;
  ws.config.limits.seconds = 6;
  behavior.mode = "context";
  await assert.rejects(runTask(ws, "ask", "retrieval", { signal: AbortSignal.timeout(8000) }), /budget/);
  assert.equal(requests.length, 2);
});

test("The native ChatGPT OAuth prompt receives a persistent Senpi installation ID before user sign-in", async (t) => {
  const f = await fixture(t);
  const { login } = await import("../src/senpi.ts");
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("No network during this test");
  });
  const hosts: string[] = [];
  for (let n = 0; n < 2; n++) {
    const controller = new AbortController();
    await assert.rejects(
      login(
        "chatgpt-subscription",
        false,
        AbortSignal.any([controller.signal, AbortSignal.timeout(6500)]),
        f.ws.home,
        {
          async prompt(question) {
            if (question.type === "select") return "siwc";
            controller.abort();
            throw controller.signal.reason;
          },
          notify(event) {
            if (event.type !== "auth_url") return;
            const url = new URL(event.url);
            assert.equal(url.hostname, "auth.openai.com");
            assert.equal(url.searchParams.get("agent_name_hint"), "Ataraxia");
            hosts.push(url.searchParams.get("ext_agent_host_id") ?? "");
          },
        },
      ),
      { name: "AbortError" },
    );
  }
  assert.equal(network.mock.callCount(), 0);
  assert.equal(hosts.length, 2);
  assert.match(hosts[0] ?? "", /^urn:uuid:/);
  assert.equal(hosts[0], hosts[1]);
  assert.deepEqual(await readdir(f.ws.vault), []);
});

test("Every kind of task sends the chosen effort and records the one that was used", async (t) => {
  const { ws, requests, behavior } = await provider(t, { reasoning: true });
  const { runTask, resume, history, composition } = await import("../src/tasks.ts");
  const pages = [{ key: "Retrieval", title: "Retrieval", excerpt: "retrieval" }];
  const transport = async () =>
    new Response(JSON.stringify({ pages, message: { items: [] } }), {
      headers: { "content-type": "application/json" },
    });
  const hooks = () => ({ signal: AbortSignal.timeout(8000), thinking: "high", transport }) as const;
  for (const mode of ["ask", "verify", "compose", "research"] as const) {
    const answer = await runTask(ws, mode, "retrieval", hooks());
    assert.ok(answer.summary, mode);
    if (mode === "compose") assert.equal(composition(ws, answer).execution.effort, "high");
  }
  behavior.mode = "expired";
  await assert.rejects(runTask(ws, "ask", "retrieval", hooks()));
  behavior.mode = "answer";
  const failed = (await history(ws))[0];
  assert.equal(failed?.status, "failed");
  assert.ok((await resume(ws, failed.id, hooks())).summary);
  const fallback = await runTask(ws, "compose", "retrieval", { ...hooks(), thinking: "max" });
  assert.equal(composition(ws, fallback).execution.effort, "medium");
  assert.deepEqual(
    [...new Set(requests.slice(0, -1).map((request) => request.reasoning_effort))],
    ["high"],
  );
  assert.equal(requests.at(-1)?.reasoning_effort, "medium");
});
