import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { appendFile, mkdir, readFile, rename } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixture } from "./fixture.ts";
import { provider } from "./provider.ts";

const cli = resolve("src/cli.ts");
async function invoke(env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = await promisify(execFile)(process.execPath, [cli, "--json", ...args], {
    env,
    timeout: 18000,
  });
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

test("CLI handles a fresh vault, captures, search, answers, custom fields, memory and history", async (t) => {
  const { env, root } = await fixture(t);
  env.ATA_HOME = join(root, "fresh");
  const ws = await invoke(env, "init", join(root, "fresh-vault"));
  const args = [
    "capture",
    "Notes",
    "--text",
    "Spacing beats rereading.",
    "--source",
    "https://example.org/paper",
    "--fields",
    '{"year":2025}',
  ];
  const saved = await invoke(env, ...args);
  assert.ok(saved.created);
  assert.match(await readFile(join(ws.vault, saved.path), "utf8"), /year: 2025/);
  assert.equal((await invoke(env, ...args)).created, false);
  assert.equal((await invoke(env, "provenance", saved.path)).history[0].valid, true);
  assert.equal((await invoke(env, "search", "spacing")).items[0].path, saved.path);
  const answer = await invoke(env, "ask", "What beats rereading?");
  assert.equal(answer.items[0].source, "https://example.org/paper");
  assert.ok((await invoke(env, "read", saved.path)).text.includes("Spacing beats rereading."));
  assert.equal((await invoke(env, "history"))[0].id, answer.job.id);
  const memory = await invoke(env, "memory", "propose", "No filler");
  await invoke(env, "memory", "approve", memory.id);
  assert.match((await invoke(env, "memory")).content, /No filler/);
  assert.doesNotMatch((await invoke(env, "memory", "undo")).content, /No filler/);
});

test("SIGINT during streaming exits cleanly, then a new process resumes the interrupted job", async (t) => {
  const { env, ws, behavior, requests } = await provider(t);
  await invoke(env, "model", ws.config.model ?? "");
  const started = Promise.withResolvers<void>();
  behavior.mode = "stall";
  behavior.onStart = started.resolve;
  const child = spawn(process.execPath, [cli, "--json", "ask", "retrieval"], { env, timeout: 15000 });
  let errors = "";
  child.stderr.on("data", (b) => {
    errors += b.toString();
  });
  const closed = new Promise<number | null>((done) => child.on("close", done));
  await Promise.race([started.promise, closed]);
  assert.ok(child.kill("SIGINT"));
  assert.equal(await closed, 130);
  assert.match(errors, /Cancelled/);
  const [interrupted] = await invoke(env, "history");
  assert.equal(interrupted.status, "interrupted");
  behavior.mode = "answer";
  await assert.rejects(invoke(env, "--local", "resume", interrupted.id), /original model/);
  assert.equal(requests.length, 1);
  const next = await invoke(env, "resume", interrupted.id);
  assert.equal(next.job.id, interrupted.id);
  assert.equal(next.job.attempt, 2);
  assert.equal(next.job.status, "completed");
  assert.equal(requests.length, 2);
});

test("Running inside a vault never selects the vault's Senpi provider or credential store", async (t) => {
  const { env, ws } = await provider(t);
  const project = join(ws.vault, ".senpi");
  await mkdir(project);
  await rename(env.SENPI_CODING_AGENT_DIR, join(project, "agent"));
  const { SENPI_CODING_AGENT_DIR: _, PI_CODING_AGENT_DIR: __, ...plain } = env;
  const list = async () =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, "--json", "models", "fixture"], {
          cwd: ws.vault,
          env: plain,
          timeout: 18000,
        })
      ).stdout,
    );
  assert.deepEqual(await list(), []);
  const shared = join(env.HOME, ".senpi", "agent");
  await mkdir(shared, { recursive: true });
  for (const name of ["models.json", "auth.json"])
    await rename(join(project, "agent", name), join(shared, name));
  assert.deepEqual(await list(), ["fixture/fixture"]);
});

test("Fresh CLI requests use edited instructions and only approved, current memory", async (t) => {
  const { env, ws, requests, authorized } = await provider(t);
  await invoke(env, "model", "fixture/fixture");
  const ask = async () => {
    const result = await invoke(env, "ask", "retrieval");
    assert.equal(result.summary, "Retrieved evidence [1]");
    return JSON.stringify(requests.at(-1));
  };
  const before = await ask();
  const markers = [
    ["SOUL.md", "VOICE_SEA"],
    ["USER.md", "STYLE_LAKE"],
    ["skills/ask.md", "ASK_RIVER"],
  ] as const;
  for (const [path, marker] of markers) {
    assert.ok(!before.includes(marker));
    await appendFile(join(ws.home, path), `\n${marker}\n`);
  }
  const proposal = await invoke(env, "memory", "propose", "APPROVAL_BOAT");
  const pending = await ask();
  for (const [, marker] of markers) assert.ok(pending.includes(marker));
  assert.doesNotMatch(pending, /APPROVAL_BOAT/);
  await invoke(env, "memory", "approve", proposal.id);
  assert.match(await ask(), /APPROVAL_BOAT/);
  await invoke(env, "memory", "undo");
  assert.doesNotMatch(await ask(), /APPROVAL_BOAT/);
  assert.deepEqual(authorized, [true, true, true, true]);
});
