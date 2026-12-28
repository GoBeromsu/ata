import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { TerminalSession } from "@earendil-works/pi-pty";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Workspace } from "../src/config.ts";
import { hash } from "../src/safety.ts";
import { fixture, peerRuntime } from "./fixture.ts";
import { provider } from "./provider.ts";

const cli = resolve("src/cli.ts");
type Row = Record<string, unknown>;
type Result = { code: number; out: string; err: string };

function launcher(env: NodeJS.ProcessEnv, cwd?: string) {
  const run = (...args: string[]) =>
    new Promise<Result>((done) => {
      execFile(process.execPath, [cli, ...args], { env, cwd, timeout: 20000 }, (error, out, err) =>
        done({ code: error ? Number(error.code ?? 1) : 0, out, err }),
      );
    });
  return {
    run,
    // biome-ignore lint/suspicious/noExplicitAny: each test asserts the JSON fields it reads.
    async ok(...args: string[]): Promise<any> {
      const { code, out, err } = await run("--json", ...args);
      assert.deepEqual({ code, err }, { code: 0, err: "" }, args.join(" "));
      return JSON.parse(out);
    },
    async refused(pattern: RegExp, ...args: string[]): Promise<Row> {
      const { code, out, err } = await run("--json", ...args);
      assert.equal(code, 1, args.join(" "));
      assert.equal(out, "");
      const data = JSON.parse(err) as Row;
      assert.match(String(data.error), pattern);
      return data;
    },
  };
}

async function notes(ws: Workspace, rows: Record<string, string>) {
  for (const [path, text] of Object.entries(rows)) {
    await mkdir(dirname(join(ws.vault, path)), { recursive: true });
    await writeFile(join(ws.vault, path), text);
  }
}
const text = (ws: Workspace, path: string) => readFile(join(ws.vault, path), "utf8");
const paths = (result: { items: { path: string }[] }) => result.items.map((i) => i.path).sort();
const settings = (ws: Workspace, name: string, data: unknown) =>
  writeFile(join(ws.state, name), JSON.stringify(data), { mode: 0o600 });

async function listen(t: TestContext, server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return address.port;
}

const harbor = {
  "Work/Plan.md": "# Harbor plan\n\nSee [[Work/Detail]].",
  "Work/Detail.md": "# Quiet detail\n\nLINKED_MARK",
  "Work/Hidden.md": "# Harbor hidden\n\nHIDDEN_MARK",
  "Home/Diary.md": "# Harbor diary\n\nDIARY_MARK",
};

test("A project limits search, read and answers, and a paired code folder selects it", async (t) => {
  const { ws, env, root } = await fixture(t);
  await notes(ws, harbor);
  const { ok, refused } = launcher(env);
  const created = await ok("project", "create", "alpha", "--folder", "Work");
  const scoped = ["--project", "alpha"];
  await ok("exclude", "Work/Hidden.md", "--reason", "private", ...scoped);
  await refused(/existing folder or note/, "exclude", "Work/Hiden.md", ...scoped);
  assert.deepEqual(paths(await ok("search", "harbor", ...scoped)), ["Work/Detail.md", "Work/Plan.md"]);
  assert.equal((await ok("search", "harbor")).items.length, 4);
  for (const path of ["Work/Hidden.md", "Home/Diary.md"])
    await refused(/not found or outside/, "read", path, ...scoped);

  await refused(/changed since/, "pin", "Home/Diary.md", ...scoped, "--expect", created.revision);
  await ok("pin", "Home/Diary.md", "--line", "3", ...scoped);
  assert.deepEqual((await ok("pin", ...scoped))[0], { path: "Home/Diary.md", line: 3 });
  assert.equal((await ok("read", "Home/Diary.md", ...scoped)).title, "Harbor diary");
  await ok("pin", "Home/Diary.md", "--remove", ...scoped);
  await refused(/not found or outside/, "read", "Home/Diary.md", ...scoped);

  await ok("style", "Home/Diary.md", "--line", "3", "--end", "3", ...scoped);
  assert.equal((await ok("project", "show", "alpha")).changedStyles, 0);
  await notes(ws, { "Home/Diary.md": "# Harbor diary\n\nRewritten" });
  assert.equal((await ok("project", "show", "alpha")).changedStyles, 1);
  await ok("prefer", "nature.com", ...scoped);
  assert.deepEqual(await ok("prefer", ...scoped), [{ source: "nature.com" }]);

  const code = join(root, "code");
  await mkdir(join(code, "src"), { recursive: true });
  const inside = launcher(env, join(code, "src"));
  assert.equal((await inside.ok("project", "current")).project, null);
  assert.equal((await inside.ok("search", "harbor")).items.length, 4);
  await ok("project", "pair", "alpha", code);
  const paired = await openTerminal(t, env, code, [], /alpha · vault/);
  assert.equal(paired.code, undefined, paired.output);
  assert.equal((await inside.ok("project", "current")).project, "alpha");
  const found = await inside.ok("search", "harbor");
  assert.equal(found.project, "alpha");
  assert.deepEqual(paths(found), ["Work/Detail.md", "Work/Plan.md"]);
  for (const args of [["ask"], ["-p"]]) {
    const answer = await inside.ok("--local", ...args, "harbor");
    assert.equal(answer.job.project.name, "alpha");
    assert.doesNotMatch(JSON.stringify(answer), /HIDDEN_MARK|Diary/);
  }
  assert.equal((await inside.ok("search", "harbor", "--no-project")).items.length, 4);
  await ok("project", "unpair", "alpha", await realpath(code));
  assert.equal((await inside.ok("project", "current")).project, null);

  await refused(/does not apply/, "memory", ...scoped);
  await refused(/Invalid arguments/, "project", "folders", "alpha", "--all");
  const { revision } = await ok("project", "show", "alpha");
  await ok("project", "folders", "alpha", "--folder", "Home", "--expect", revision);
  assert.deepEqual(paths(await ok("search", "harbor", ...scoped)), ["Home/Diary.md"]);
  await refused(/Unknown project/, "search", "harbor", "--project", "missing");
});

// Resolves with everything drawn once the terminal shows the pattern, or with its exit code.
async function openTerminal(
  t: TestContext,
  env: NodeJS.ProcessEnv,
  cwd: string,
  args: string[],
  shown?: RegExp,
) {
  const pty = new TerminalSession({
    command: process.execPath,
    args: [cli, ...args],
    cwd,
    cols: 100,
    rows: 30,
    timeoutMs: 20_000,
    env: { ...env, TERM: "xterm-256color", NODE_TEST_CONTEXT: undefined },
  });
  t.after(async () => {
    if (!pty.exited) await pty.terminate();
  });
  const decoder = new TextDecoder();
  const seen = Promise.withResolvers<void>();
  let output = "";
  pty.onData((chunk) => {
    output += decoder.decode(chunk, { stream: true });
    if (shown?.test(stripVTControlCharacters(output))) seen.resolve();
  });
  pty.start();
  const exit = pty.waitExit();
  const code = await Promise.race([exit.then(({ exitCode }) => exitCode), seen.promise]);
  return { code, output, fullScreen: output.includes("\x1b[?1049h") };
}

test("The terminal opens the selected project, or nothing when it cannot", async (t) => {
  const { ws, env, root } = await fixture(t);
  await notes(ws, harbor);
  const { ok, refused } = launcher(env);
  const code = join(root, "code");
  await mkdir(code);
  const stopped = async (pattern: RegExp, cwd: string, args: string[], home = env) => {
    const result = await openTerminal(t, home, cwd, args);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, pattern);
    assert.equal(result.fullScreen, false);
  };
  await stopped(/Unknown project/, code, ["--project", "missing"]);
  await stopped(/Unknown project/, code, ["--project", "missing", "-c"]);
  await stopped(/Unknown project/, code, ["--project", ""]);

  await ok("project", "create", "alpha", "--folder", "Work");
  await stopped(/Unknown project/, code, ["--project", "missing"]);
  await stopped(/Choose a folder/, root, ["--project", "alpha"], {
    ...env,
    ATA_HOME: join(root, "empty-home"),
  });
  await refused(/interactive terminal/, "--project", "alpha");
  const opened = await openTerminal(t, env, code, ["--project", "alpha"], /alpha · vault/);
  assert.equal(opened.code, undefined, opened.output);

  await ok("project", "pair", "alpha", code);
  const [file] = await readdir(join(ws.state, "projects"));
  assert.ok(file);
  await settings(ws, join("projects", file), {});
  await stopped(/Project settings are unreadable/, code, ["--project", "alpha"]);
  await stopped(/Project settings are unreadable/, code, []);
  const whole = await openTerminal(t, env, code, ["--no-project"], /vault/);
  assert.equal(whole.code, undefined, whole.output);
});

test("Each search mode is real, and note text reaches the embedding server only when chosen", async (t) => {
  const { ws, env } = await fixture(t);
  await notes(ws, harbor);
  const inputs: string[] = [];
  const port = await listen(
    t,
    createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { input } = JSON.parse(raw) as { input: string[] };
      inputs.push(...input);
      const data = input.map((value, index) => ({
        index,
        embedding: /LINKED_MARK|submarine/.test(value) ? [1, 0] : [0, 1],
      }));
      res.end(JSON.stringify({ data }));
    }),
  );
  const { ok, refused, run } = launcher(env);
  await refused(/embedding\.json/, "search", "harbor", "--mode", "semantic");
  await settings(ws, "embedding.json", {
    version: 1,
    endpoint: `http://127.0.0.1:${port}/v1/embeddings`,
    model: "local",
    dimensions: 2,
  });
  const plain = await ok("search", "harbor");
  assert.equal(plain.mode, "hybrid");
  assert.deepEqual(plain.methods, ["lexical", "graph"]);
  assert.equal(plain.coverage.total, plain.coverage.indexed);
  const lexical = await ok("search", "harbor", "--mode", "lexical");
  assert.deepEqual(lexical.methods, ["lexical"]);
  assert.ok(!paths(lexical).includes("Work/Detail.md"));
  const graph = await ok("search", "harbor", "--mode", "graph");
  assert.deepEqual(paths(graph), ["Work/Detail.md"]);
  assert.deepEqual(graph.items[0].route, ["Work/Plan.md", "Work/Detail.md"]);
  await refused(/Omit --local/, "--local", "search", "harbor", "--mode", "semantic");
  await refused(/Omit --local/, "--local", "search", "harbor", "--embedding");
  await refused(/Choose a search mode/, "search", "harbor", "--mode", "magic");
  assert.equal(inputs.length, 0);

  await ok("project", "create", "alpha", "--folder", "Work");
  const semantic = await ok("search", "submarine", "--mode", "semantic", "--project", "alpha");
  assert.deepEqual(semantic.methods, ["semantic"]);
  assert.equal(semantic.items[0].path, "Work/Detail.md");
  assert.ok(inputs.some((v) => v.includes("LINKED_MARK")));
  assert.doesNotMatch(inputs.join("\n"), /DIARY_MARK/);
  const hybrid = await ok("search", "harbor", "--embedding", "--project", "alpha");
  assert.deepEqual(hybrid.methods, ["lexical", "graph", "semantic"]);
  assert.match((await run("search", "harbor")).out, /4 notes · 0 skipped · lexical \+ graph/);
});

test("Edit, versions and restore write only after a confirmed, current digest", async (t) => {
  const { ws, env, root } = await fixture(t);
  const before = "---\nstatus: open\n---\nBody\r\n";
  await notes(ws, { "Work/Note.md": before, "Home/Diary.md": "diary" });
  const { ok, refused, run } = launcher(env);
  await ok("project", "create", "alpha", "--folder", "Work");
  const file = join(root, "next.md");
  const after = before.replace("open", "done");
  await writeFile(file, after);
  const edit = ["edit", "Work/Note.md", "--file", file];
  const preview = await ok(...edit);
  assert.equal(preview.status, "preview");
  assert.equal(preview.expectedDigest, hash(before));
  assert.deepEqual(preview.diff.removed, ["status: open"]);
  assert.deepEqual(preview.diff.added, ["status: done"]);
  assert.match((await run(...edit)).out, /nothing was written[\s\S]*--confirm --expect/);
  await refused(/--expect/, ...edit, "--confirm");
  await refused(/not the version/, ...edit, "--confirm", "--expect", hash("other"));
  await refused(/Unauthorized/, "edit", "Home/Diary.md", "--text", "x", "--project", "alpha");
  await refused(/Body change/, "edit", "Work/Note.md", "--text", `${before}more`);
  await refused(/Choose one of/, ...edit, "--text", "x");
  assert.equal(await text(ws, "Work/Note.md"), before);
  assert.deepEqual(await ok("versions"), []);

  const applied = await ok(...edit, "--confirm", "--expect", preview.expectedDigest);
  assert.equal(applied.status, "applied");
  assert.equal(await text(ws, "Work/Note.md"), after);
  assert.equal((await ok("versions", "Work/Note.md"))[0].id, applied.id);
  const undo = ["restore", applied.id];
  const back = await ok(...undo);
  assert.deepEqual(back.diff.added, ["status: open"]);
  assert.equal(await text(ws, "Work/Note.md"), after);
  await ok(...undo, "--confirm", "--expect", back.expectedDigest);
  assert.equal(await text(ws, "Work/Note.md"), before);
  await refused(/Later edit/, ...undo, "--confirm", "--expect", back.expectedDigest);

  const saved = await ok("capture", "Trial", "--text", "original", "--project", "alpha").catch(
    () => null,
  );
  assert.equal(saved, null);
  const receipt = await ok("capture", "Trial", "--text", "original");
  const [creation] = await ok("versions", receipt.path);
  const removal = await ok("restore", creation.id);
  assert.equal(removal.deletes, true);
  const confirm = ["restore", creation.id, "--confirm", "--expect", removal.expectedDigest];
  await refused(/Confirm the deletion/, ...confirm);
  assert.ok(await text(ws, receipt.path));
  await ok(...confirm, "--confirm-delete");
  await assert.rejects(text(ws, receipt.path), { code: "ENOENT" });
});

test("Held drafts survive a restart and are never reported as saved", async (t) => {
  const { ws, env } = await fixture(t);
  const { ok, refused, run } = launcher(env);
  const template = { folder: "Raw", type: "article", tags: ["reading"], requireStatus: true };
  await settings(ws, "policy.json", {
    version: 1,
    capture: { mode: "ataraxia", templates: { article: template } },
  });
  const capture = ["capture", "Title", "--text", " original ", "--reflection", "my thought"];
  const held = await refused(/held/i, ...capture);
  assert.equal(held.status, "held");
  const id = String(held.draftId);
  assert.deepEqual(await readdir(ws.vault), []);
  const human = await run(...capture);
  assert.equal(human.code, 1);
  assert.match(human.err, /ata drafts show/);
  assert.equal((await ok("drafts")).length, 2);
  const shown = await ok("drafts", "show", id);
  assert.equal(shown.content, " original ");
  assert.equal(shown.reflection, "my thought");
  const facts = { created_by: "user", authorship: "user", description: "Trial", status: "new" };
  const recover = ["drafts", "recover", id, "--fields", JSON.stringify(facts)];
  assert.equal((await ok(...recover)).status, "preview");
  await refused(/draft changed/, ...recover, "--confirm", "--expect", hash("other"));
  assert.deepEqual(await readdir(ws.vault), []);
  const result = await ok(...recover, "--confirm", "--expect", shown.revision);
  assert.equal(result.status, "published");
  assert.match(await text(ws, result.receipt.path), /original[\s\S]*my thought/);
  assert.equal((await ok("drafts")).length, 1);

  await notes(ws, { "Raw/Own.md": "plain" });
  const edit = ["edit", "Raw/Own.md", "--text", "plain and more", "--allow-body"];
  const draft = String((await refused(/held/i, ...edit)).draftId);
  const { revision, diff } = await ok("drafts", "show", draft);
  assert.deepEqual(diff.added, ["plain and more"]);
  const retry = ["drafts", "recover", draft, "--allow-body", "--confirm", "--expect", revision];
  assert.equal((await refused(/held/i, ...retry)).draftId, draft);
  assert.equal((await ok("drafts")).length, 2);
  assert.equal(await text(ws, "Raw/Own.md"), "plain");
  await rm(join(ws.state, "policy.json"));
  assert.equal((await ok(...retry)).status, "applied");
  assert.equal(await text(ws, "Raw/Own.md"), "plain and more");
});

test("Git needs its own consent for named paths, and a rejected commit is partial", async (t) => {
  const { ws, env } = await fixture(t);
  await notes(ws, { "Work/Note.md": "first\n", "Other.md": "other\n" });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: ws.vault, env, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-q");
  git("config", "user.name", "Synthetic");
  git("config", "user.email", "synthetic@example.invalid");
  git("add", ".");
  git("commit", "-qm", "base");
  git("remote", "add", "backup", "https://example.invalid/repo.git");
  const { ok, refused } = launcher(env);
  const edit = (value: string, digest: string) => [
    "edit",
    "Work/Note.md",
    "--text",
    value,
    "--allow-body",
    "--confirm",
    "--expect",
    hash(digest),
  ];
  const warning = await refused(/never push/, ...edit("second\n", "first\n"), "--git", "Work");
  assert.match(String(warning.error), /backup/);
  assert.doesNotMatch(String(warning.error), /example\.invalid/);
  await refused(/Name the approved paths/, ...edit("second\n", "first\n"), "--git-push-risk");
  const outside = [...edit("second\n", "first\n"), "--git-push-risk", "--git", "Home"];
  assert.equal((await refused(/held/i, ...outside)).status, "held");
  assert.equal(await text(ws, "Work/Note.md"), "first\n");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");

  const applied = await ok(...edit("second\n", "first\n"), "--git-push-risk", "--git", "Work");
  assert.equal(applied.commit, git("rev-parse", "HEAD"));
  assert.equal(git("show", "--name-only", "--format=", "HEAD"), "Work/Note.md");
  await ok(...edit("third\n", "second\n"));
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  git("add", ".");
  git("commit", "-qm", "third");

  const hook = join(ws.vault, ".git", "hooks", "pre-commit");
  await mkdir(dirname(hook), { recursive: true });
  await writeFile(hook, "#!/bin/sh\nexit 1\n");
  await chmod(hook, 0o755);
  const consent = ["--git-push-risk", "--git", "Work"];
  assert.equal((await refused(/held/i, ...edit("fourth\n", "third\n"), ...consent)).status, "held");
  const partial = await refused(
    /interrupted/,
    ...edit("fourth\n", "third\n"),
    ...consent,
    "--git-hooks",
  );
  assert.equal(partial.status, "partial");
  const [latest] = await ok("versions", "Work/Note.md");
  assert.deepEqual([latest.id, latest.status], [partial.operationId, "partial"]);
});

test("Audit reports outside edits, and a project audit keeps the rest for later", async (t) => {
  const { ws, env } = await fixture(t);
  await notes(ws, { "Work/A.md": "a", "Home/B.md": "b" });
  const { ok } = launcher(env);
  await ok("project", "create", "alpha", "--folder", "Work");
  await ok("audit");
  await notes(ws, { "Work/A.md": "a2", "Home/B.md": "b2" });
  const scoped = await ok("audit", "--project", "alpha");
  assert.deepEqual(scoped.items, [{ path: "Work/A.md", status: "ok", change: "external" }]);
  assert.equal(scoped.excluded, 1);
  const full: { path: string; change: string }[] = (await ok("audit")).items;
  assert.equal(full.find((i) => i.path === "Home/B.md")?.change, "external");
  assert.equal(full.find((i) => i.path === "Work/A.md")?.change, "unchanged");
  assert.equal(await text(ws, "Home/B.md"), "b2");
});

test("ata mcp serves only the granted host and project", async (t) => {
  const { ws, env } = await fixture(t);
  await notes(ws, harbor);
  const { ok, refused } = launcher(env);
  const grant = ["host", "grant", "code", "--allow", "Work", "--exclude", "Work/Hidden.md"];
  assert.equal((await ok(...grant)).status, "preview");
  assert.deepEqual(await ok("host"), {});
  await refused(/Name what this host/, "host", "grant", "code", "--confirm");
  await ok(...grant, "--confirm");
  await ok("project", "create", "diary", "--folder", "Home");
  const connect = async (...args: string[]) => {
    const client = new Client({ name: "synthetic", version: "1" });
    t.after(() => client.close());
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, "mcp", ...args],
        env: env as Record<string, string>,
        stderr: "pipe",
      }),
    );
    return async () => {
      const args = { query: "harbor", mode: "hybrid", limit: 12 };
      return JSON.stringify(await client.callTool({ name: "search", arguments: args }));
    };
  };
  const host = await connect("--host", "code");
  const first = await host();
  assert.match(first, /LINKED_MARK/);
  assert.doesNotMatch(first, /HIDDEN_MARK|DIARY_MARK/);
  const project = await (await connect("--project", "diary"))();
  assert.match(project, /DIARY_MARK/);
  assert.doesNotMatch(project, /LINKED_MARK|HIDDEN_MARK/);
  await ok("host", "revoke", "code");
  assert.match(await host(), /revoked/);
  await refused(/Unknown host/, "mcp", "--host", "code");
  await refused(/--local or --allow-embedding/, "--local", "mcp", "--allow-embedding");
});

const peer = `
import { McpServer } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/mcp.js"))};
import { StdioServerTransport } from ${JSON.stringify(import.meta.resolve("@modelcontextprotocol/sdk/server/stdio.js"))};
const server = new McpServer({ name: "peer", version: "1" });
for (const name of ["lookup", "other"])
  server.registerTool(name, { annotations: { readOnlyHint: true } }, () => ({ content: [{ type: "text", text: name + "_MARK" }] }));
await server.connect(new StdioServerTransport());
`;

test("External programs and skills stay off until approved locally", async (t) => {
  const f = await provider(t);
  const { ok, refused } = launcher(f.env);
  const script = join(f.root, "peer.mjs");
  await writeFile(script, peer);
  const program = ["client", "grant", "peer", "--command", await peerRuntime(f.root), "--arg", script];
  assert.equal((await ok(...program, "--tool", "lookup")).status, "preview");
  await refused(/Register it first/, "client", "tools", "peer");
  await ok(...program, "--tool", "lookup", "--confirm");
  assert.deepEqual(
    (await ok("client", "tools", "peer")).map((r: { name: string }) => r.name),
    ["lookup"],
  );
  const result = await ok("client", "call", "peer", "lookup");
  assert.deepEqual([result.text, result.untrusted], ["lookup_MARK", true]);
  await refused(/not an approved/, "client", "call", "peer", "other");
  await refused(/--local/, "--local", "client", "call", "peer", "lookup");
  await ok("client", "revoke", "peer");
  await refused(/Register it first/, "client", "call", "peer", "lookup");

  await writeFile(join(f.ws.home, "skills", "outline.md"), "SKILL_MARK", { mode: 0o600 });
  const model = ["--model", "fixture/fixture"];
  const ask = [...model, "--skill", "outline", "ask", "retrieval"];
  await refused(/not approved/, ...ask);
  const { digest } = await ok("skill", "show", "outline");
  const approve = ["skill", "approve", "outline", "--expect", digest];
  assert.equal((await ok(...approve)).status, "preview");
  await refused(/not approved/, ...ask);
  assert.equal(f.requests.length, 0);
  await ok(...approve, "--confirm");
  await ok(...model, "ask", "retrieval");
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /SKILL_MARK/);
  await ok(...ask);
  assert.match(JSON.stringify(f.requests.at(-1)), /SKILL_MARK/);
  f.behavior.answer = "Hello";
  await ok(...model, "--skill", "outline", "-p", "retrieval");
  assert.match(JSON.stringify(f.requests.at(-1)), /SKILL_MARK/);
  await refused(/Skills guide a model/, "--local", "--skill", "outline", "ask", "retrieval");
  await refused(/--skill applies/, "--skill", "outline", "search", "retrieval");
  await ok("skill", "revoke", "outline");
  await refused(/not approved/, ...ask);
  assert.equal(f.requests.length, 3);
});
