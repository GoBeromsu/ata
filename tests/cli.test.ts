import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
  appendFile,
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fixture } from "./fixture.ts";
import { provider, selectFirstKey } from "./provider.ts";

const cli = resolve("src/cli.ts");
test("Account repair: unreadable choices identify the profile, not a provider outage", async (t) => {
  const f = await provider(t);
  const path = join(f.ws.home, "accounts.json");
  await chmod(path, 0);
  f.cleanup.defer(() => chmod(path, 0o600));
  await assert.rejects(
    promisify(execFile)(process.execPath, [cli, "--model", "fixture/fixture", "-p", "hi"], {
      env: f.env,
      timeout: 18000,
    }),
    (e: Error & { stderr: string; code: number }) =>
      e.code === 1 && /Permission denied/.test(e.stderr) && !/provider availability/.test(e.stderr),
  );
  assert.equal(f.requests.length, 0);
});
test("Account repair: older print receipt upgrades quietly for the same slot", async (t) => {
  const f = await provider(t);
  const { hash } = await import("../src/safety.ts");
  const profile = join(f.ws.home, "accounts.json");
  const data = JSON.parse(await readFile(profile, "utf8"));
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const { fixture } = JSON.parse(await readFile(file, "utf8"));
  const name = fixture.accounts?.[0]?.name ?? "default";
  data.printed = { [hash(file)]: hash(`${file}:fixture:${name}`) };
  await writeFile(profile, JSON.stringify(data));
  f.behavior.answer = "Ready";
  const result = await promisify(execFile)(
    process.execPath,
    [cli, "--model", "fixture/fixture", "-p", "hi"],
    { env: f.env, timeout: 18000 },
  );
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trim(), "Ready");
  assert.notDeepEqual(JSON.parse(await readFile(profile, "utf8")).printed, data.printed);
});
test("Account owner: read-only profile still answers", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Ready";
  await chmod(f.ws.home, 0o500);
  f.cleanup.defer(() => chmod(f.ws.home, 0o700));
  const result = await promisify(execFile)(
    process.execPath,
    [cli, "--model", "fixture/fixture", "-p", "hi"],
    { env: f.env, timeout: 18000 },
  );
  assert.equal(result.stdout.trim(), "Ready");
  assert.equal(f.requests.length, 1);
});
test("Account review: print reports only transitions on stderr and explains missing choices", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Ready";
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  const entry = data.fixture;
  entry.accounts = [
    { name: "default", key: f.secret },
    { name: "second", key: crypto.randomUUID() },
  ];
  entry.pinned = "default";
  const ask = () =>
    promisify(execFile)(process.execPath, [cli, "--model", "fixture/fixture", "-p", "Hello"], {
      env: f.env,
      timeout: 18000,
    });
  await writeFile(file, JSON.stringify(data));
  assert.equal((await ask()).stderr, "");
  entry.pinned = "second";
  await writeFile(file, JSON.stringify(data));
  const second = await ask();
  assert.match(second.stderr, /fixture.*Account 2/);
  assert.equal(second.stdout.trim(), "Ready");
  assert.equal((await ask()).stderr, "");
  entry.accounts.shift();
  await writeFile(file, JSON.stringify(data));
  await assert.rejects(ask(), (error: Error & { stderr: string }) =>
    /open ata.*\/accounts/i.test(error.stderr),
  );
  assert.equal(f.requests.length, 3);
});
test("Account review: shell rejects an unknown provider", async (t) => {
  const f = await provider(t);
  await assert.rejects(
    invoke(f.env, "account", "nosuch"),
    (e: Error & { code: number; stderr: string }) => e.code === 1 && /Unknown provider/.test(e.stderr),
  );
});
test("Account owner: ask and print share the last destination", async (t) => {
  const f = await provider(t);
  const path = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const data = JSON.parse(await readFile(path, "utf8"));
  const entry = data.fixture;
  entry.accounts = [
    { name: "default", key: f.secret },
    { name: "second", key: crypto.randomUUID() },
  ];
  const ask = async (pin: string, cmd: string) => {
    f.behavior.answer = cmd === "ask" ? "Ready [1]" : "Ready";
    entry.pinned = pin;
    await writeFile(path, JSON.stringify(data));
    return promisify(execFile)(process.execPath, [cli, "--model", "fixture/fixture", cmd, "retrieval"], {
      env: f.env,
      timeout: 18000,
    });
  };
  assert.equal((await ask("default", "-p")).stderr, "");
  assert.match((await ask("second", "ask")).stderr, /fixture.*Account 2/);
  assert.equal((await ask("second", "-p")).stderr, "");
  assert.match((await ask("default", "-p")).stderr, /fixture.*Account 1/);
});
test("Print retry keeps progress off stdout and returns only one answer", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "retry";
  f.behavior.answer = "Recovered";
  const result = await promisify(execFile)(
    process.execPath,
    [cli, "--model", "fixture/fixture", "--json", "-p", "Retry"],
    { env: f.env, timeout: 18000 },
  );
  assert.equal(JSON.parse(result.stdout).summary, "Recovered");
  assert.match(result.stderr, /1 of 3/);
  assert.equal(result.stderr.trim().split("\n").length, 1);
  assert.equal(f.requests.length, 2);
});
async function invoke(env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = await promisify(execFile)(process.execPath, [cli, "--json", ...args], {
    env,
    timeout: 18000,
  });
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

test("Account JSON reports external sources and does not resolve them as stored keys", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const path = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
  const data = JSON.parse(await readFile(path, "utf8"));
  data.providers.fixture.apiKey = f.secret;
  await writeFile(path, JSON.stringify(data));
  await writeFile(file, "{}");
  const rows = await invoke({ ...f.env, OPENAI_API_KEY: crypto.randomUUID() }, "account");
  assert.ok(
    rows.some(
      (r: { provider: string; source: string }) => r.provider === "openai" && r.source === "environment",
    ),
  );
  assert.ok(
    rows.some(
      (r: { provider: string; source: string }) =>
        r.provider === "fixture" && r.source === "models.json",
    ),
  );
  assert.ok(!JSON.stringify(rows).includes(f.secret));
  assert.equal(await readFile(file, "utf8"), "{}");
  assert.equal(f.requests.length, 0);
});
test("Account JSON lists the active stored key without credentials or labels", async (t) => {
  const f = await provider(t);
  const path = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const data = JSON.parse(await readFile(path, "utf8"));
  data.fixture.accounts = [{ name: "internal", key: f.secret, displayName: "Private label" }];
  await writeFile(path, JSON.stringify(data));
  await selectFirstKey(f.ws.home);
  const rows = await invoke(f.env, "account", "fixture");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].active, true);
  assert.equal(rows[0].provider, "fixture");
  assert.ok(!JSON.stringify(rows).includes(f.secret));
  assert.doesNotMatch(JSON.stringify(rows), /Private label|internal/);
  assert.equal(f.requests.length, 0);
});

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

test("The saved model applies in every folder and survives a new default folder, --local and --model stay unsaved", async (t) => {
  const { env, ws, root, requests, behavior } = await provider(t);
  behavior.answer = "Hello!";
  const config = join(ws.home, "config.yaml");
  await invoke(env, "model", "fixture/fixture");
  await invoke(env, "init", ws.vault);
  assert.equal((await invoke(env, "model")).model, "fixture/fixture");
  const other = join(root, "Second");
  await mkdir(other);
  await writeFile(join(other, "A.md"), "retrieval from another folder");
  const alternate = { ...env, ATA_VAULT: other };
  assert.equal((await invoke(alternate, "model")).model, "fixture/fixture");
  assert.equal((await invoke(alternate, "model", "fixture/fixture")).model, "fixture/fixture");
  const saved = await readFile(config, "utf8");
  assert.equal((await invoke(alternate, "-p", "retrieval")).model, "fixture/fixture");
  assert.equal(requests.length, 1);
  const local = await invoke(alternate, "--local", "-p", "retrieval");
  assert.equal(local.job.model, undefined);
  assert.equal(local.items[0].path, "A.md");
  assert.equal(requests.length, 1);
  assert.equal((await invoke(alternate, "--model", "other/model", "model")).model, "other/model");
  assert.equal(await readFile(config, "utf8"), saved);
  assert.equal((await invoke(env, "doctor")).vault, ws.vault);
  await invoke(env, "init", other);
  assert.equal((await invoke(env, "model")).model, "fixture/fixture");
  assert.equal((await invoke(env, "-p", "retrieval")).model, "fixture/fixture");
  assert.equal(requests.length, 2);
  await invoke(env, "model", "off");
  assert.equal((await invoke(alternate, "model")).model, "off");
});

test("A model can be saved and reported without any folder, also from the home directory", async (t) => {
  const { env, root } = await fixture(t);
  const home = join(root, "empty");
  const run = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, "--json", ...args], {
          env: { ...env, ATA_HOME: home },
          cwd: root,
          timeout: 18000,
        })
      ).stdout,
    );
  assert.equal((await run("model", "fixture/fixture")).model, "fixture/fixture");
  assert.equal((await run("model")).model, "fixture/fixture");
  const config = await readFile(join(home, "config.yaml"), "utf8");
  assert.match(config, /^model: fixture\/fixture$/m);
  assert.doesNotMatch(config, /^vault:/m);
});

test("Print mode sends the saved effort, and an unsupported or invalid one is handled plainly", async (t) => {
  const { env, ws, requests, behavior } = await provider(t, { reasoning: true });
  behavior.answer = "Hello!";
  const config = join(ws.home, "config.yaml");
  await invoke(env, "model", "fixture/fixture");
  const plain = await readFile(config, "utf8");
  await writeFile(config, `${plain}effort: high # deep\n`);
  await invoke(env, "-p", "Hi");
  await invoke(env, "--model", "fixture/fixture", "-p", "Hi");
  behavior.answer = "Uses intervals [1]";
  await invoke(env, "ask", "retrieval");
  behavior.answer = "Hello!";
  await invoke(env, "model", "off");
  await invoke(env, "init", join(ws.home, "..", "Other"));
  await invoke(env, "model", "fixture/fixture");
  assert.match(await readFile(config, "utf8"), /^effort: high # deep$/m);
  await writeFile(config, `${plain}effort: max\n`);
  await invoke(env, "-p", "Hi");
  assert.deepEqual(
    requests.map((request) => request.reasoning_effort),
    ["high", "high", "high", "medium"],
  );
  await writeFile(config, `${plain}effort: extreme\n`);
  await assert.rejects(invoke(env, "-p", "Hi"), /Invalid config\.yaml • effort/);
  assert.equal(requests.length, 4);
});

test("ata sessions lists usable IDs and titles without excerpts, paths or replies", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  f.behavior.answer = "Hidden reply";
  await converse(f.ws, { turns: [] }, "First question", { signal: AbortSignal.timeout(9000) });
  const rows = await invoke(f.env, "sessions", "-n", "1");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, "First question");
  assert.ok(rows[0].id);
  assert.doesNotMatch(JSON.stringify(rows), /Hidden reply|\.jsonl|PRIVATE_PASSAGE/);
});

test("Print mode uses the selected agent for natural messages and never treats input as a command", async (t) => {
  const f = await provider(t);
  await invoke(f.env, "model", "fixture/fixture");
  f.behavior.answer = "Hello!";
  const link = join(f.root, "shortcut");
  await symlink(f.root, link, "dir");
  const alias = { ...f.env, ATA_HOME: join(link, "ata-home") };
  const first = await invoke(alias, "-p", "안녕");
  assert.equal(first.summary, "Hello!");
  assert.equal((await invoke(f.env, "sessions"))[0].id, first.id);
  assert.deepEqual(first.sources, []);
  assert.doesNotMatch(JSON.stringify(f.requests[0]), /PRIVATE_PASSAGE/);
  f.behavior.mode = "search";
  f.behavior.answer = "Answer from the notes [1]";
  const second = await invoke(f.env, "-p", "Find retrieval in my notes");
  assert.equal(second.sources[0].path, "Evidence.md");
  assert.equal(second.usage.tools, 1);
  assert.equal((await invoke(alias, "sessions"))[0].id, second.id);
  assert.doesNotMatch(JSON.stringify(second), /PRIVATE_PASSAGE/);
  const notes = await readdir(f.ws.vault);
  f.behavior.answer = "Literal input";
  await invoke(f.env, "-p", "/note Unwanted | never capture this");
  assert.deepEqual(await readdir(f.ws.vault), notes);
  assert.match(JSON.stringify(f.requests.at(-1)), /never capture this/);
  const n = f.requests.length;
  const local = await invoke(f.env, "--local", "-p", "retrieval");
  assert.equal(f.requests.length, n);
  assert.equal(local.items[0].path, "Evidence.md");
  assert.equal((await invoke(alias, "history"))[0].id, local.job.id);
});
