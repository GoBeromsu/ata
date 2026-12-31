import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@code-yeongyu/senpi";
import { type Chat, compactChat, converse, sessions, withChatScope } from "../src/chat.ts";
import { conversations, conversationText, editConversation, presence } from "../src/conversations.ts";
import { appearance, interfaceLanguage } from "../src/language.ts";
import { hash } from "../src/safety.ts";
import { saveDraft } from "../src/terminal/drafts.ts";
import { prompts } from "../src/terminal/prompts.ts";
import { fixture } from "./fixture.ts";
import { provider } from "./provider.ts";

async function tree(root: string) {
  const all = new Map<string, string>();
  for (const item of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(item.parentPath, item.name);
    all.set(path, item.isDirectory() ? "directory" : (await readFile(path)).toString("base64"));
  }
  return all;
}

test("Deletion removes every trace across state including legacy cache, dead markers and both drafts", async (t) => {
  const f = await provider(t),
    ws = f.ws,
    signal = AbortSignal.timeout(12000);
  const c: Chat = { turns: [] };
  const query = "quokka-3";
  f.behavior.answer = "zebra-3 body";
  await converse(ws, c, query, { signal });
  assert.ok(c.id && c.file);
  const p = prompts(ws, new Map());
  p.remember(query);
  await p.finish();
  await converse(ws, c, "가".repeat(7000), { signal });
  await converse(ws, c, "last-3", { signal });
  f.behavior.answer = "summary-3";
  await compactChat(ws, c, signal);
  assert.equal(c.summary?.text, "summary-3");
  const [row] = await conversations(ws, signal);
  assert.ok(row);
  await editConversation(ws, row, { action: "rename", title: "renamed-3", current: c });
  const [next] = await conversations(ws, signal);
  assert.ok(next);
  assert.match(await conversationText(ws, next, signal), /zebra-3/);
  const folder = join(ws.state, "conversations");
  const cache = join(folder, ".session-summaries.index");
  assert.ok(!(await readdir(folder)).includes(".session-summaries.index"));
  await writeFile(cache, JSON.stringify({ summary: { id: c.id, message: "zebra-3 body" } }), {
    mode: 0o600,
  });
  const dead = `${c.file}.open-2147483647`;
  await writeFile(dead, "");
  for (const text of ["draft-3", "another-3"])
    assert.ok(await saveDraft(ws, c.id, { text, queued: ["queued-3"] }));
  assert.ok(await saveDraft(ws, "unrelated", { text: "other draft" }));
  const before = await tree(f.root);
  const needles = [
    c.id,
    hash(c.id),
    query,
    "last-3",
    "zebra-3",
    "summary-3",
    "renamed-3",
    "draft-3",
    "another-3",
    "queued-3",
  ];
  const traces = (snapshot: Map<string, string>) =>
    [...snapshot]
      .filter(
        ([path, value]) =>
          path.startsWith(`${ws.state}/`) &&
          !path.includes("/prompts/") &&
          needles.some((n) => path.includes(n) || Buffer.from(value, "base64").toString().includes(n)),
      )
      .map(([path]) => path);
  const expected = traces(before);
  assert.equal(expected.length, 5);
  await editConversation(ws, next, { action: "delete" });
  for (const path of expected) before.delete(path);
  const after = await tree(f.root);
  assert.deepEqual(traces(after), []);
  assert.deepEqual(after, before);
  assert.deepEqual(await sessions(ws, signal), []);
  assert.deepEqual(await tree(f.root), before);
});

test("A stale marker cannot block deletion or opening on PID reuse", async (t) => {
  const f = await provider(t);
  const signal = AbortSignal.timeout(10000);
  const c: Chat = { turns: [] };
  await converse(f.ws, c, "crashed chat", { signal });
  const [row] = await conversations(f.ws, signal);
  assert.ok(row);
  const marker = `${row.path}.open-${process.pid}`;
  await writeFile(marker, "");
  const live = presence();
  live.open(f.ws, c);
  live.close();
  const dead = `${row.path}.open-2147483647`;
  await writeFile(dead, "");
  const expected = await tree(f.root);
  expected.delete(row.path);
  expected.delete(dead);
  await editConversation(f.ws, row, { action: "delete" });
  assert.deepEqual(await tree(f.root), expected);
});

test("A legacy index loses only this session; a linked transcript is never selectable", async (t) => {
  const f = await provider(t);
  const signal = AbortSignal.timeout(10000);
  const c: Chat = { turns: [] };
  await converse(f.ws, c, "discarded", { signal });
  await converse(f.ws, { turns: [] }, "retained", { signal });
  const all = await conversations(f.ws, signal);
  const row = all.find((r) => r.id === c.id);
  const other = all.find((r) => r.id !== c.id);
  assert.ok(row && other);
  const { basename, dirname } = await import("node:path");
  const folder = dirname(row.path);
  const cache = join(folder, ".session-summaries.index");
  const kept = `{"version":2}\n${JSON.stringify({ file: basename(other.path), summary: { id: other.id } })}\n`;
  await writeFile(
    cache,
    `${kept}${JSON.stringify({ file: basename(row.path), summary: { id: c.id } })}\n`,
    { mode: 0o600 },
  );
  const expected = await tree(f.root);
  expected.delete(row.path);
  expected.set(cache, Buffer.from(kept).toString("base64"));
  await editConversation(f.ws, row, { action: "delete" });
  assert.deepEqual(await tree(f.root), expected);
  const { rename, symlink } = await import("node:fs/promises");
  const outside = join(f.root, "outside");
  await rename(other.path, outside);
  await symlink(outside, other.path);
  const before = await tree(f.root);
  assert.deepEqual(await sessions(f.ws, signal), []);
  await assert.rejects(editConversation(f.ws, other, { action: "delete" }), /Unsafe conversation path/);
  assert.deepEqual(await tree(f.root), before);
});
test("Foreign and unscoped legacy titles never enter a project list", async (t) => {
  const f = await provider(t);
  const ws = withChatScope(f.ws, () => ({ project: "alpha", revision: "1" }));
  const signal = AbortSignal.timeout(10000);
  await converse(ws, { turns: [] }, "visible", { signal });
  await converse(f.ws, { turns: [] }, "foreign", { signal });
  const sm = SessionManager.create(ws.state, join(ws.state, "conversations"));
  await sm.persistHeaderNow();
  sm.appendSessionInfo("legacy");
  sm.appendMessage({ role: "user", content: "old", timestamp: 1 });
  assert.ok((await sessions(f.ws, signal)).some((r) => r.name === "legacy"));
  assert.deepEqual(
    (await conversations(ws, signal)).map((r) => r.title),
    ["visible"],
  );
});

test("A credential cannot replace the title; decomposed answer text is searchable in NFC", async (t) => {
  const f = await provider(t);
  const signal = AbortSignal.timeout(10000);
  f.behavior.answer = "하버표식".normalize("NFD");
  const current: Chat = { turns: [] };
  await converse(f.ws, current, "plain", { signal });
  // Current answers are normalized at admission. Exercise an older decomposed transcript.
  assert.ok(current.file);
  const raw = (await readFile(current.file, "utf8")).replaceAll("하버표식", f.behavior.answer);
  assert.ok(raw.includes(f.behavior.answer));
  await writeFile(current.file, raw);
  const [row] = await conversations(f.ws, signal);
  assert.ok(row);
  assert.match(await conversationText(f.ws, row, signal), /하버표식/);
  await assert.rejects(
    editConversation(f.ws, row, { action: "rename", title: "sk-0123456789abcdefghijkl", current }),
    /without credentials/,
  );
  assert.equal((await sessions(f.ws, signal))[0]?.name, "plain");
});

test("CLI: bad ATA_LANG warns once, Korean piped help and diagnostic text leave JSON unchanged", async (t) => {
  const f = await fixture(t);
  const { spawnSync } = await import("node:child_process");
  const { resolve } = await import("node:path");
  const cli = (locale: string, ...args: string[]) =>
    spawnSync(process.execPath, [resolve("src/cli.ts"), ...args], {
      cwd: f.root,
      env: { ...f.env, LANG: "en_US.UTF-8", ATA_LANG: locale },
      encoding: "utf8",
      timeout: 9000,
    });
  const bad = cli("ja", "sessions");
  assert.equal(bad.status, 0);
  assert.equal(bad.stderr.trim().split("\n").length, 1);
  assert.match(bad.stderr, /ATA_LANG/);
  assert.match(cli("ko_KR.UTF-8", "sessions").stdout, /저장된 대화/);
  assert.match(cli("", "--lang", "ko").stdout, /사용법:[\s\S]*명령어 도움말 표시/);
  assert.match(cli("ko", "update", "--status").stdout, /자동 업데이트 꺼짐/);
  assert.match(cli("ko", "--bad-option").stderr, /인수가 올바르지/);
  assert.match(cli("ko", "doctor").stdout, /로컬 발췌/);
  assert.equal(cli("ko", "doctor", "--json").stdout, cli("en", "doctor", "--json").stdout);
});
test("Title-only changes allow continuation but an intervening turn still blocks it", async (t) => {
  const f = await provider(t);
  const { restoreChat } = await import("../src/chat.ts");
  const current: Chat = { turns: [] };
  const signal = AbortSignal.timeout(12000);
  await converse(f.ws, current, "first", { signal });
  assert.ok(current.id);
  const other = await restoreChat(f.ws, current.id, signal);
  const [row] = await conversations(f.ws, signal);
  assert.ok(row);
  await editConversation(f.ws, row, { action: "rename", title: "다른 이름", current });
  await converse(f.ws, other, "second", { signal });
  assert.equal(other.title, "다른 이름");
  await assert.rejects(converse(f.ws, current, "third", { signal }), /another terminal/);
  assert.equal(f.requests.length, 2);
});
test("Region and encoding work; blank language falls through; unknown environment values are advisory", async (t) => {
  const f = await fixture(t);
  const previous = process.env.ATA_LANG;
  t.after(() => {
    if (previous === undefined) delete process.env.ATA_LANG;
    else process.env.ATA_LANG = previous;
  });
  process.env.ATA_LANG = "ko_KR.UTF-8";
  assert.equal(await interfaceLanguage(undefined, { language: "en" }), "ko");
  process.env.ATA_LANG = "";
  assert.equal(await interfaceLanguage(undefined, { language: "ko" }), "ko");
  process.env.ATA_LANG = "ja";
  assert.equal(await interfaceLanguage(undefined, { language: "ko" }), "ko");
  await assert.rejects(interfaceLanguage("ja", {}), /Unknown language/);
  const path = join(f.ws.home, "appearance.json");
  await writeFile(path, JSON.stringify({ language: "ko", future: 1 }));
  assert.equal((await appearance(f.ws.home)).language, "ko");
  await writeFile(path, "{");
  assert.deepEqual(await appearance(f.ws.home), {});
});
