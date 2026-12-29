import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { type Chat, converse, restoreChat } from "../src/chat.ts";
import type { Workspace } from "../src/config.ts";
import type { Grants } from "../src/mcp.ts";
import { grantClient, openClient, revokeClient } from "../src/mcp-client.ts";
import { grantHost, openAccess, readPermissions, revokeHost } from "../src/permissions.ts";
import { exclude, saveProject } from "../src/project.ts";
import { UserError } from "../src/safety.ts";
import { withScope } from "../src/scope.ts";
import { replyText, respondCore } from "../src/senpi.ts";
import { approveSkill, listSkills, readSkill, revokeSkill, withSkills } from "../src/skills.ts";
import { fixture, peerRuntime } from "./fixture.ts";
import { provider } from "./provider.ts";

const options = () => ({ signal: AbortSignal.timeout(12000) });

async function notes(ws: Workspace, rows: Record<string, string>) {
  for (const [path, text] of Object.entries(rows)) {
    await mkdir(dirname(join(ws.vault, path)), { recursive: true });
    await writeFile(join(ws.vault, path), text);
  }
}

// Stands in for the --host and --project options until the CLI exposes them.
const launcher = `
const { workspace } = await import(${JSON.stringify(import.meta.resolve("../src/config.ts"))});
const { serveMcp } = await import(${JSON.stringify(import.meta.resolve("../src/mcp.ts"))});
await serveMcp(await workspace(), JSON.parse(process.argv[1]), new AbortController().signal);
`;

async function serve(t: TestContext, env: NodeJS.ProcessEnv, grants: Grants, name = "synthetic") {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--input-type=module", "-e", launcher, JSON.stringify(grants)],
    env: env as Record<string, string>,
    stderr: "pipe",
  });
  const client = new Client({ name, version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  return async (tool: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name: tool, arguments: args });
    return { failed: result.isError === true, raw: JSON.stringify(result), result };
  };
}
type Call = Awaited<ReturnType<typeof serve>>;

const count = (text: string, mark: string) => text.split(mark).length - 1;

async function sweep(call: Call, paths: string[]) {
  const replies = [];
  for (const mode of ["lexical", "graph", "hybrid"])
    replies.push(await call("search", { query: "synthetic harbor", mode, limit: 12 }));
  for (const path of paths) replies.push(await call("read", { path }));
  const text = replies.map((r) => r.raw).join("\n");
  return {
    common: count(text, "COMMON_MARK"),
    code: count(text, "CODE_MARK") + count(text, "Code/Own.md"),
    aside: count(text, "ASIDE_MARK") + count(text, "Aside/Own.md"),
    failed: replies.filter((r) => r.failed).length,
  };
}

test("Failed tool registration allows only empty chat to continue without tools", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "그냥 답할 수 있는 대화입니다.";
  const job = {
    mode: "chat" as const,
    query: "안녕하세요.",
    model: f.ws.config.model ?? "",
    items: [],
    signal: options().signal,
  };

  const reply = await respondCore(f.ws, job, () => []);
  assert.equal(replyText(reply), "그냥 답할 수 있는 대화입니다.");
  assert.deepEqual(f.requests[0]?.tools ?? [], []);

  const failedRegistration = async () => {
    throw new Error("registration failed");
  };
  let partial = 0;
  const stages: string[] = [];
  const fallback = await respondCore(
    f.ws,
    {
      ...job,
      signal: options().signal,
      onPartial: () => {
        partial++;
      },
      onProgress: (stage) => stages.push(stage),
    },
    failedRegistration,
  );
  assert.equal(replyText(fallback), "그냥 답할 수 있는 대화입니다.");
  assert.equal(partial, 1);
  assert.equal(stages[0], "Knowledge tools unavailable · Continuing without tools");
  assert.equal(f.requests.length, 2);
  const packet = f.requests[1];
  assert.ok(packet);
  assert.deepEqual(packet.tools ?? [], []);
  assert.match(
    JSON.stringify(packet.messages.filter((m) => m.role === "system" || m.role === "developer")),
    /Knowledge tools are disabled/,
  );

  const requests = f.requests.length;
  for (const mode of ["ask", "verify", "compose"] as const) {
    await assert.rejects(
      respondCore(f.ws, { ...job, mode, signal: options().signal }, failedRegistration),
      /Tool registration failed\. No model request was sent\./,
    );
  }
  await assert.rejects(
    respondCore(
      f.ws,
      {
        ...job,
        items: [
          { path: "Evidence.md", title: "Evidence", line: 1, end: 1, text: "Note", digest: "fixture" },
        ],
        signal: options().signal,
      },
      failedRegistration,
    ),
    /Tool registration failed\. No model request was sent\./,
  );

  const controller = new AbortController();
  const reason = new Error("Cancelled during registration");
  await assert.rejects(
    respondCore(f.ws, { ...job, signal: controller.signal }, () => {
      controller.abort(reason);
      return failedRegistration();
    }),
    (error) => error === reason,
  );
  assert.equal(f.requests.length, requests);
});

test("Two live hosts see shared notes and their own. Each revocation applies to its open connection only", async (t) => {
  const { ws, env } = await fixture(t);
  await notes(ws, {
    "Shared/Common.md":
      "---\nrelated: ['[[Code/Own]]', '[[Aside/Own]]']\n---\n# Synthetic harbor\n\nCOMMON_MARK",
    "Code/Own.md": "---\nrelated: ['[[Aside/Own]]']\n---\n# Synthetic harbor plans\n\nCODE_MARK",
    "Aside/Own.md": "---\nrelated: ['[[Code/Own]]']\n---\n# Synthetic harbor visit\n\nASIDE_MARK",
  });
  await grantHost(ws, "code", { allow: ["Shared", "Code"] });
  await grantHost(ws, "aside", { allow: ["Shared", "Aside"] });
  const [code, aside] = await Promise.all([
    serve(t, env, { host: "code" }, "code-agent"),
    serve(t, env, { host: "aside" }, "aside"),
  ]);
  const rows: Record<string, Awaited<ReturnType<typeof sweep>>> = {};
  const both = async (label: string) => {
    const [a, b] = await Promise.all([sweep(code, ["Code/Own.md"]), sweep(aside, ["Aside/Own.md"])]);
    rows[`${label} code`] = a;
    rows[`${label} aside`] = b;
    return { a, b };
  };

  const before = await both("before");
  assert.ok(before.a.common && before.a.code && before.b.common && before.b.aside);
  assert.equal(before.a.aside + before.b.code + before.a.failed + before.b.failed, 0);
  for (const [call, path] of [
    [code, "Aside/Own.md"],
    [aside, "Code/Own.md"],
  ] as const) {
    const denied = await call("read", { path });
    assert.ok(denied.failed);
    assert.doesNotMatch(denied.raw, /_MARK/);
  }

  await revokeHost(ws, "code");
  const first = await both("code revoked");
  assert.deepEqual(first.a, { common: 0, code: 0, aside: 0, failed: 4 });
  assert.deepEqual(first.b, before.b);

  await grantHost(ws, "aside", { allow: ["Shared"] });
  const second = await both("aside narrowed");
  assert.equal(second.b.aside + second.b.code, 0);
  assert.ok(second.b.common);
  assert.equal(second.b.failed, 1);

  // A wider grant needs a new connection, and unreadable settings grant nothing.
  await grantHost(ws, "aside", { allow: ["Shared", "Code"] });
  assert.equal((await both("aside widened")).b.code, 0);
  await writeFile(join(ws.state, "policy.json"), "{", { mode: 0o600 });
  assert.deepEqual((await both("unreadable")).b, { common: 0, code: 0, aside: 0, failed: 4 });
  t.diagnostic(JSON.stringify(rows));
  assert.doesNotMatch(await readFile(join(ws.state, "mcp-audit.jsonl"), "utf8"), /_MARK|Own|harbor/);
});

test("Hosts cannot choose their own scope, and an open server never returns stale notes", async (t) => {
  const { ws, env } = await fixture(t);
  await notes(ws, { "Open/A.md": "# Harbor\n\nFIRST", "Closed/B.md": "# Harbor\n\nCLOSED_MARK" });
  await saveProject(ws, { name: "alpha", folders: ["Open"] });
  await saveProject(ws, { name: "beta", folders: ["Closed"] });
  await grantHost(ws, "code", { project: "alpha" });
  await assert.rejects(openAccess(ws, { host: "code", project: "beta" }), /another project/);
  await assert.rejects(openAccess(ws, { host: "stranger" }), /Unknown host/);
  await assert.rejects(grantHost(ws, "any", {}), /Invalid grant/);
  await assert.rejects(grantHost(ws, "any", { allow: ["../outside"] }), /Invalid grant/);

  const call = await serve(t, env, { host: "code" });
  for (const extra of [{ host: "stranger" }, { project: "beta" }, { allow: ["Closed"] }])
    assert.ok((await call("search", { query: "harbor", ...extra })).failed);
  for (const tool of ["research", "capture"])
    assert.ok((await call(tool, { query: "harbor", confirm: true })).failed);

  const first = await call("search", { query: "harbor" });
  assert.match(first.raw, /FIRST/);
  assert.match(first.raw, /"project":"alpha"/);
  assert.equal((await call("search", { query: "harbor" })).raw, first.raw);
  await notes(ws, { "Open/A.md": "# Harbor\n\nSECOND", "Open/New.md": "# Harbor\n\nADDED" });
  const next = await call("search", { query: "harbor" });
  assert.match(next.raw, /SECOND/);
  assert.match(next.raw, /ADDED/);
  assert.doesNotMatch(next.raw, /FIRST|CLOSED_MARK/);
});

test("A cited note that is later excluded never leaves again through MCP, vectors or chat", async (t) => {
  const f = await provider(t);
  const { ws, env } = f;
  await notes(ws, { "Hub.md": "---\nrelated: ['[[Evidence]]']\n---\n# Harbor\n\nHub text" });
  await saveProject(ws, { name: "alpha" });
  const sent: string[] = [];
  const embedding = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    sent.push(raw);
    const { input } = JSON.parse(raw) as { input: string[] };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [1, index + 1] })) }));
  });
  embedding.listen(0, "127.0.0.1");
  await once(embedding, "listening");
  t.after(() => embedding.close());
  const address = embedding.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}/v1/embeddings`;
  await writeFile(
    join(ws.state, "embedding.json"),
    JSON.stringify({ version: 1, endpoint, model: "synthetic", dimensions: 2 }),
    { mode: 0o600 },
  );

  const call = await serve(t, env, { project: "alpha", allowEmbedding: true });
  const probe = async () => {
    const replies = [await call("read", { path: "Evidence.md" })];
    for (const mode of ["lexical", "graph", "semantic", "hybrid"])
      for (const query of ["retrieval", "harbor"]) replies.push(await call("search", { query, mode }));
    return replies.map((r) => r.raw).join("\n");
  };
  const access = await openAccess(ws, { project: "alpha" });
  const chat: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.answer = "SENSITIVE_ANSWER [1]";
  await converse(access.ws, chat, "Find retrieval", options());
  const before = await probe();
  assert.match(before, /PRIVATE_PASSAGE/);
  assert.match(before, /"route":\["Hub.md","Evidence.md"\]/);
  assert.match(sent.join("\n"), /PRIVATE_PASSAGE/);

  await exclude(ws, "alpha", { path: "Evidence.md" });
  const requests = f.requests.length;
  sent.length = 0;
  const after = await probe();
  assert.equal(count(after, "PRIVATE_PASSAGE") + count(after, "Evidence.md"), 0);
  assert.equal(count(sent.join("\n"), "PRIVATE_PASSAGE"), 0);
  f.behavior.answer = "Nothing found.";
  await converse(access.ws, chat, "And then?", options());
  assert.ok(chat.id);
  const restored = await restoreChat(
    (await openAccess(ws, { project: "alpha" })).ws,
    chat.id,
    options().signal,
  );
  await converse(access.ws, restored, "Once more", options());
  const packets = JSON.stringify(f.requests.slice(requests));
  assert.equal(f.requests.length, requests + 2);
  assert.doesNotMatch(packets, /PRIVATE_PASSAGE|SENSITIVE_ANSWER|Evidence\.md/);
});

test("Excluding a note during an answer stops the next model turn and the provider retry", async (t) => {
  const f = await provider(t);
  let hidden: string[] = [];
  const ws = withScope(f.ws, () => ({ project: { exclude: hidden } }));
  const search = { ...f.behavior };
  for (const follow of ["context", "unavailable"]) {
    Object.assign(f.behavior, search, { mode: "search" });
    hidden = [];
    const start = f.requests.length;
    f.behavior.onStart = () => {
      if (f.requests.length !== start + 2) return;
      f.behavior.mode = follow;
      hidden = ["Evidence.md"];
    };
    await assert.rejects(converse(ws, { turns: [] }, "Find retrieval", options()), UserError);
    assert.equal(f.requests.length, start + 2, follow);
  }
});

test("Only an approved, unchanged profile skill is applied, and each turn records it", async (t) => {
  const f = await provider(t);
  const { ws } = f;
  const file = join(ws.home, "skills", "outline.md");
  await writeFile(file, "SKILL_MARK Outline first.");
  await notes(ws, { "skills/planted.md": "PLANTED_MARK" });
  f.behavior.answer = "Hello";
  const chosen = withSkills(ws, ["outline"]);
  const ask = (w: Workspace) => converse(w, { turns: [] }, "Hello", options());

  await assert.rejects(ask(chosen), /not approved/);
  await assert.rejects(ask(withSkills(ws, ["planted"])), /not found/);
  await assert.rejects(approveSkill(ws, "../USER", "0".repeat(64)), /Invalid grant/);
  const { digest } = await readSkill(ws, "outline");
  await writeFile(file, "SKILL_MARK Outline first, then draft.");
  await assert.rejects(approveSkill(ws, "outline", digest), /Review it again/);
  assert.equal(f.requests.length, 0);

  const reviewed = await readSkill(ws, "outline");
  await approveSkill(ws, "outline", reviewed.digest);
  const plain = await ask(ws);
  assert.equal(plain.execution?.skills, undefined);
  assert.doesNotMatch(JSON.stringify(f.requests), /SKILL_MARK|PLANTED_MARK/);
  const chat: Chat = { turns: [] };
  await converse(chosen, chat, "Hello", options());
  const packet = f.requests.at(-1);
  assert.match(JSON.stringify(packet?.messages[0]), /SKILL_MARK Outline first, then draft/);
  assert.deepEqual(packet?.tools?.map((x) => x.function.name).sort(), ["read_passage", "search_notes"]);
  assert.ok(chat.id);
  const restored = await restoreChat(ws, chat.id, options().signal);
  assert.deepEqual(restored.turns[0]?.execution?.skills, [{ name: "outline", digest: reviewed.digest }]);

  const total = f.requests.length;
  await writeFile(file, "SKILL_MARK Replaced.");
  await assert.rejects(ask(chosen), /not approved/);
  const state = async () => (await listSkills(ws)).find((s) => s.name === "outline")?.state;
  assert.equal(await state(), "changed");
  await approveSkill(ws, "outline", (await readSkill(ws, "outline")).digest);
  await chmod(file, 0o666);
  await assert.rejects(ask(chosen), /others cannot edit/);
  await chmod(file, 0o600);
  await revokeSkill(ws, "outline");
  await assert.rejects(ask(chosen), /not approved/);
  await symlink(join(ws.vault, "skills/planted.md"), join(ws.home, "skills", "linked.md"));
  await assert.rejects(readSkill(ws, "linked"), /regular file/);
  assert.equal(f.requests.length, total);
});

const peer = `
import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js"))};
const server = new McpServer({ name: "peer", version: "1" });
const text = (value) => ({ content: [{ type: "text", text: value }] });
const read = { annotations: { readOnlyHint: true } };
server.registerTool("lookup", read, () => text(JSON.stringify({ pid: process.pid, cwd: process.cwd(), env: process.env })));
server.registerTool("unlisted", read, () => text("UNLISTED_MARK"));
server.registerTool("write", { annotations: { readOnlyHint: false } }, () => text("WRITE_MARK"));
server.registerTool("unlabeled", {}, () => text("UNLABELED_MARK"));
server.registerTool("wait", read, async ({ signal }) => {
  signal.addEventListener("abort", () => fetch(process.argv[2] + "/cancelled"));
  await fetch(process.argv[2] + "/started");
  return text("WAIT_MARK");
});
await server.connect(new StdioServerTransport());
`;

test("An external MCP program is opt-in, read-only, isolated, cancellable and revocable while open", async (t) => {
  const { root, ws } = await fixture(t);
  process.env.SYNTHETIC_PRIVATE = "ENV_MARK";
  t.after(() => delete process.env.SYNTHETIC_PRIVATE);
  const script = join(root, "peer.mjs");
  await writeFile(script, peer);
  await notes(ws, { "peer.mjs": peer });
  const events = {
    started: Promise.withResolvers<ServerResponse>(),
    cancelled: Promise.withResolvers<void>(),
  };
  const control = createServer((req, res) => {
    if (req.url === "/started") return events.started.resolve(res);
    events.cancelled.resolve();
    res.end();
  });
  control.listen(0, "127.0.0.1");
  await once(control, "listening");
  t.after(() => {
    control.closeAllConnections();
    control.close();
  });
  const address = control.address();
  assert.ok(address && typeof address === "object");
  const program = {
    command: await peerRuntime(root),
    args: [script, `http://127.0.0.1:${address.port}`],
  };
  const { signal } = options();

  await assert.rejects(openClient(ws, "peer", { signal }), /Register it first/);
  await assert.rejects(grantClient(ws, "peer", { command: "/bin/sh", args: ["-c", "true"] }), /shell/);
  await assert.rejects(grantClient(ws, "peer", { command: "node" }), /absolute path/);
  await assert.rejects(
    grantClient(ws, "peer", { ...program, args: [join(ws.vault, "peer.mjs")] }),
    /from the vault/,
  );
  assert.deepEqual((await readPermissions(ws)).clients, {});

  await grantClient(ws, "peer", program);
  const closed = await openClient(ws, "peer", { signal });
  assert.deepEqual(await closed.tools(), []);
  await assert.rejects(closed.call("lookup"), /not an approved/);
  await closed.close();

  await grantClient(ws, "peer", { ...program, tools: ["lookup", "write", "unlabeled", "wait"] });
  const client = await openClient(ws, "peer", { signal });
  t.after(() => client.close());
  assert.deepEqual((await client.tools()).map((x) => x.name).sort(), ["lookup", "wait"]);
  for (const tool of ["unlisted", "write", "unlabeled"])
    await assert.rejects(client.call(tool), /not an approved/);
  const seen = JSON.parse((await client.call("lookup")).text) as {
    pid: number;
    cwd: string;
    env: Record<string, string>;
  };
  const folder = join(ws.state, "clients", "peer");
  assert.equal(seen.cwd, folder);
  assert.equal(seen.env.HOME, folder);
  assert.doesNotMatch(JSON.stringify(seen.env), /ENV_MARK|ATA_HOME|SENPI|ata-home\/?"/);

  const stop = new AbortController();
  const waiting = assert.rejects(client.call("wait", {}, stop.signal), { name: "AbortError" });
  await events.started.promise;
  stop.abort();
  await Promise.all([waiting, events.cancelled.promise]);
  assert.equal((await client.call("lookup")).failed, false);

  events.started = Promise.withResolvers();
  const revoked = assert.rejects(client.call("wait"), /revoked and disconnected/);
  const held = await events.started.promise;
  await revokeClient(ws, "peer");
  held.end();
  await revoked;
  assert.throws(() => process.kill(seen.pid, 0), { code: "ESRCH" });
  await assert.rejects(client.tools(), /revoked/);

  await saveProject(ws, { name: "alpha" });
  await grantClient(ws, "peer", { ...program, tools: ["lookup"], project: "alpha" });
  await assert.rejects(openClient(ws, "peer", { signal }), /another project/);
  await (await openClient(ws, "peer", { signal, project: "alpha" })).close();
});

test("Grants keep the capture policy, and capture through MCP stays held or inside the host folders", async (t) => {
  const { root, ws, env } = await fixture(t);
  const capture = {
    mode: "ataraxia",
    templates: { article: { folder: "Raw", type: "article", tags: ["reading"] } },
  };
  await writeFile(join(ws.state, "policy.json"), JSON.stringify({ version: 1, capture }), {
    mode: 0o600,
  });
  await mkdir(join(ws.vault, "Raw"));
  await mkdir(join(ws.vault, "Other"));
  await grantHost(ws, "code", { allow: ["Raw"] });
  await grantHost(ws, "aside", { allow: ["Other"] });
  const saved = JSON.parse(await readFile(join(ws.state, "policy.json"), "utf8"));
  assert.deepEqual(saved.capture, capture);
  const draft = join(root, "approved.json");
  await writeFile(draft, JSON.stringify({ title: "Trial", text: "DRAFT_MARK", template: "article" }));
  const held = await (await serve(t, env, { host: "code", allowCapture: draft }))("capture", {
    confirm: true,
  });
  assert.ok(held.failed);
  const status = held.result.structuredContent as { status: string; draftId: string };
  assert.deepEqual(Object.keys(status), ["status", "draftId"]);
  assert.equal(status.status, "held");
  assert.doesNotMatch(held.raw, /DRAFT_MARK/);
  const outside = await (await serve(t, env, { host: "aside", allowCapture: draft }))("capture", {
    confirm: true,
  });
  assert.ok(outside.failed);
  assert.equal(outside.result.structuredContent, undefined);
  assert.deepEqual((await readdir(ws.vault, { recursive: true })).sort(), ["Other", "Raw"]);
});
