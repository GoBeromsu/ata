import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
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

test("Only user-facing commands fall back to the current directory. MCP keeps its explicit scope", async (t) => {
  const f = await fixture(t);
  const env = { ...f.env, ATA_HOME: join(f.root, "new-profile") };
  const cwd = join(f.root, "Plain Markdown");
  await mkdir(join(cwd, "Sub"), { recursive: true });
  await mkdir(join(cwd, ".obsidian"));
  await writeFile(join(cwd, "Sub", "One.md"), "Notes for a meeting.");
  await writeFile(join(cwd, ".obsidian", "secret.md"), "Private meeting");
  const run = async (options: NodeJS.ProcessEnv, ...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, "--json", ...args], {
          env: options,
          cwd,
          timeout: 6000,
        })
      ).stdout,
    );
  assert.equal((await run(env, "doctor")).vault, cwd);
  const answer = await run(env, "search", "meeting");
  assert.equal(answer.notes, 1);
  assert.equal(answer.items[0].path, "Sub/One.md");
  await assert.rejects(run(env, "mcp"), /Choose a folder/);
  assert.equal((await run(f.env, "doctor")).vault, f.ws.vault);
  const override = { ...f.env, ATA_VAULT: cwd };
  assert.equal((await run(override, "doctor")).vault, cwd);
  assert.equal((await run(override, "--vault", "Sub", "doctor")).vault, join(cwd, "Sub"));
});

test("Print mode accepts text and a pipe, keeps citations, and never dispatches a second action", async (t) => {
  const { env, ws } = await fixture(t);
  await writeFile(join(ws.vault, "Archive.md"), "# 첫 회의\n\n상반기 회의의 결정은 8월까지 연기였다.");
  const run = async (...args: string[]) =>
    (await promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 12000 })).stdout;
  const plain = await run("-p", "회의", "결정은?");
  assert.match(plain, /\[1\] 첫 회의[\s\S]*8월/);
  assert.doesNotMatch(plain, /Archive\.md|completed|model|cache/);
  const result = await invoke(env, "--print", "회의 결정은?");
  assert.equal(result.job.mode, "ask");
  assert.equal(result.items[0].path, "Archive.md");
  assert.equal(result.items[0].line, 3);
  const pipe = (input: Buffer) =>
    new Promise<{ out: string; err: string; status: number | null }>((resolve, reject) => {
      const child = spawn(process.execPath, [cli, "-p"], { env, timeout: 12000 });
      let out = "",
        err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("error", reject);
      child.on("close", (status) => resolve({ out, err, status }));
      child.stdin.end(input);
    });
  assert.deepEqual(await pipe(Buffer.from("회의 결정은?\n")), { out: plain, err: "", status: 0 });
  assert.match((await pipe(Buffer.alloc(16001, 65))).err, /4000/);
  assert.match((await pipe(Buffer.from([0xff, 0xfe]))).err, /UTF-8/);
  await assert.rejects(run("-c", "-p", "meeting"), /without a subcommand/);
  await assert.rejects(
    run("capture", "Title", "--text", "new", "-p", "meeting"),
    /without a subcommand/,
  );
  assert.equal((await invoke(env, "doctor")).notes, 1);
  assert.doesNotMatch(await run("--help"), /\bdemo\b/i);
  assert.equal(await run("-v"), await run("-V"));
  assert.equal(await run("-v"), await run("--version"));
});

test("Saving a new default folder clears the previous model, a temporary override leaves it intact", async (t) => {
  const { env, ws, root, requests } = await provider(t);
  await invoke(env, "model", "fixture/fixture");
  await invoke(env, "init", ws.vault);
  assert.equal((await invoke(env, "model")).model, "fixture/fixture");
  const other = join(root, "Second");
  await mkdir(other);
  await writeFile(join(other, "A.md"), "retrieval from another folder");
  const alternate = { ...env, ATA_VAULT: other };
  assert.equal((await invoke(alternate, "model")).model, "off");
  await assert.rejects(invoke(alternate, "model", "fixture/fixture"), /ata init/);
  assert.equal((await invoke(alternate, "-p", "retrieval")).job.model, undefined);
  assert.equal((await invoke(env, "model")).model, "fixture/fixture");
  await invoke(env, "init", other);
  assert.equal((await invoke(env, "model")).model, "off");
  assert.equal((await invoke(env, "-p", "retrieval")).job.model, undefined);
  assert.equal(requests.length, 0);
  await assert.rejects(
    invoke({ ...env, ATA_HOME: join(root, "empty") }, "model", "fixture/fixture"),
    /ata init/,
  );
});
