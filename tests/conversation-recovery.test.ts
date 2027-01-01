import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { readdir, readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { type Chat, converse, restoreChat, withChatScope } from "../src/chat.ts";
import { retryDeletion } from "../src/conversation-storage.ts";
import { writer } from "../src/conversation-writer.ts";
import { conversations, conversationText, editConversation } from "../src/conversations.ts";
import { saveDraft } from "../src/terminal/drafts.ts";
import { provider } from "./provider.ts";

async function tree(root: string) {
  const all = new Map<string, string>();
  for (const item of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(item.parentPath, item.name);
    all.set(path, item.isDirectory() ? "directory" : (await readFile(path)).toString("base64"));
  }
  return all;
}

for (const scenario of [
  "live transcript",
  "other project",
  "later files",
  "replacement",
  "legacy marker",
  "rewritten index",
])
  test(`Retry fence: ${scenario}`, async (t) => {
    const f = await provider(t),
      ws = f.ws,
      c: Chat = { turns: [] },
      signal = AbortSignal.timeout(10000);
    await converse(ws, c, "confirmed", { signal });
    assert.ok(c.file && c.id);
    const [row] = await conversations(ws, signal);
    assert.ok(row);
    const bytes = await readFile(c.file);
    assert.ok(await saveDraft(ws, c.id, { text: "confirmed draft", queued: ["confirmed queue"] }));
    const folder = join(ws.state, "composer");
    const [name] = await readdir(folder);
    assert.ok(name);
    const draft = join(folder, name);
    const index = join(ws.state, "conversations", ".session-summaries.index");
    const kept = '{"version":2}\n{"file":"keep.jsonl"}\n';
    const old = JSON.stringify({ file: c.file, summary: "private text" });
    if (scenario === "rewritten index")
      await writeFile(index, `${kept}${old}\n{"file":"other.jsonl"}\n`);
    const before = await tree(f.root);
    const original = fs.unlink;
    const fault = t.mock.method(fs, "unlink", async (path: Parameters<typeof original>[0]) => {
      if (path === draft) throw new Error("draft locked");
      return original(path);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(editConversation(ws, row, { action: "delete" }), /draft and queue/);
    } finally {
      fault.mock.restore();
      syncBuiltinESMExports();
    }
    before.delete(c.file);
    const pending = await tree(f.root);
    const marks = [...pending.keys()].filter((p) => p.startsWith(`${c.file}.cleanup-`));
    assert.equal(marks.length, 1);
    const [mark] = marks;
    assert.ok(mark);
    before.set(mark, pending.get(mark) ?? "");
    assert.deepEqual(pending, before);
    if (scenario === "live transcript") await writeFile(c.file, bytes);
    const scope =
      scenario === "other project" ? withChatScope(ws, () => ({ project: "alpha", revision: "1" })) : ws;
    if (scenario === "later files") {
      assert.ok(await saveDraft(ws, c.id, { text: "after confirmation", queued: ["new queue"] }));
      await writeFile(
        join(ws.state, "conversations", ".session-summaries.index.tmp-new"),
        "not in the original list",
      );
    }
    if (scenario === "replacement") await writeFile(draft, "different contents under the same name");
    if (scenario === "legacy marker") await writeFile(mark, "");
    if (scenario === "rewritten index") {
      await writeFile(`${index}.replacement`, `${kept}${old}\n`);
      await fs.rename(`${index}.replacement`, index);
    }
    const expected = await tree(f.root);
    const changed = await retryDeletion(scope);
    if (scenario === "rewritten index") {
      assert.equal(changed, 1);
      expected.delete(mark);
      expected.delete(draft);
      expected.set(index, Buffer.from(kept).toString("base64"));
    } else if (scenario === "later files") {
      assert.equal(changed, 1);
      expected.delete(mark);
      expected.delete(draft);
    } else if (scenario === "replacement") {
      assert.equal(changed, 1);
      expected.delete(mark);
    } else assert.equal(changed, 0);
    assert.deepEqual(await tree(f.root), expected);
  });
test("Retry fence: damaged writer refuses an intervening append", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  await converse(f.ws, c, "damaged", { signal: AbortSignal.timeout(10000) });
  assert.ok(c.file);
  await fs.appendFile(c.file, '{"type":');
  const pending = writer(c.file, join(f.ws.state, "conversations"));
  await fs.appendFile(c.file, '"message"}\n');
  const before = await tree(f.root);
  assert.throws(() => pending.appendSessionInfo("stale"), /Conversation changed/);
  assert.deepEqual(await tree(f.root), before);
});
for (const kind of ["first", "header", "middle", "last", "torn", "shape", "future", "empty"])
  test(`Transcript recovery: ${kind}`, async (t) => {
    const f = await provider(t),
      ws = f.ws,
      c: Chat = { turns: [] },
      signal = AbortSignal.timeout(12000);
    f.behavior.answer = "answerneedle";
    await converse(ws, c, "recoverable", { signal });
    assert.ok(c.file && c.id);
    const raw = await readFile(c.file, "utf8");
    const faulty = '{"type":"message","id":"abc';
    const input =
      kind === "shape"
        ? `${raw}{"type":"session_info","id":"def","name":{}}\n{"type":"message","id":"ghi","message":{"role":"assistant","content":[null]}}\n`
        : kind === "header"
          ? raw.replace(/^[^\n]+/, faulty)
          : kind === "first"
            ? `${faulty}\n${raw}`
            : kind === "middle"
              ? raw.replace('\n{"type":"custom"', `\n${faulty}\n{"type":"custom"`)
              : kind === "future"
                ? raw.replace('"version":3', '"version":999')
                : kind === "empty"
                  ? ""
                  : `${raw}${faulty}${kind === "last" ? "\n" : ""}`;
    await writeFile(c.file, input);
    const [row] = await conversations(ws, signal);
    assert.equal(row?.id, c.id);
    assert.ok(row);
    const listing = execFileSync(process.execPath, [resolve("src/cli.ts"), "--lang", "en", "sessions"], {
      cwd: f.root,
      env: f.env,
      encoding: "utf8",
    });
    assert.ok(listing.includes(c.id));
    assert.equal(listing.match(/unreadable|newer version|empty file/gi)?.length, 1, listing);
    assert.equal(await readFile(c.file, "utf8"), input);
    const chat = await restoreChat(ws, c.id, signal);
    if (kind !== "empty") {
      assert.match(await conversationText(ws, row, signal), /answerneedle/);
      assert.equal(chat.turns[0]?.query, "recoverable");
    }
    if (kind === "future" || kind === "empty") {
      await assert.rejects(converse(ws, chat, "do not send", { signal }), /read-only/i);
      assert.equal(await readFile(c.file, "utf8"), input);
      assert.equal(f.requests.length, 1);
      return;
    }
    await converse(ws, chat, "continued", { signal });
    assert.ok((await readFile(c.file, "utf8")).startsWith(input));
    assert.deepEqual(
      (await restoreChat(ws, c.id, signal)).turns.map((x) => x.query),
      ["recoverable", "continued"],
    );
  });
for (const step of ["transcript", "draft", "index"])
  test(`Transcript removal: ${step} failure preserves the right files and retries`, async (t) => {
    const f = await provider(t),
      ws = f.ws,
      c: Chat = { turns: [] },
      signal = AbortSignal.timeout(12000);
    await converse(ws, c, "target", { signal });
    assert.ok(c.file && c.id);
    const [row] = await conversations(ws, signal);
    assert.ok(row);
    assert.ok(await saveDraft(ws, c.id, { text: "draft", queued: ["waiting"] }));
    const folder = join(ws.state, "composer");
    const [name] = await readdir(folder);
    assert.ok(name);
    const draft = join(folder, name);
    const cache = join(ws.state, "conversations", ".session-summaries.index");
    await writeFile(cache, "broken");
    const before = await tree(f.root);
    const target = step === "draft" ? draft : step === "index" ? cache : c.file;
    const original = fs.unlink;
    const fault = t.mock.method(fs, "unlink", async (path: Parameters<typeof original>[0]) => {
      if (path === target) throw Object.assign(new Error("locked"), { code: "EPERM" });
      return original(path);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        editConversation(ws, row, { action: "delete" }),
        step === "transcript"
          ? /locked|Permission/
          : step === "draft"
            ? /draft.*queue.*index.*retry/i
            : /index.*retry/i,
      );
    } finally {
      fault.mock.restore();
      syncBuiltinESMExports();
    }
    const after = await tree(f.root);
    if (step === "transcript") assert.deepEqual(after, before);
    else {
      assert.ok(!after.has(c.file));
      assert.equal(after.has(draft), step === "draft");
      assert.ok(after.has(cache));
      assert.deepEqual(
        [...after].filter(([p]) => before.has(p)).sort(),
        [...before].filter(([p]) => p !== c.file && (step === "draft" || p !== draft)).sort(),
      );
    }
    await editConversation(ws, row, { action: "delete" });
    for (const p of [c.file, draft, cache]) before.delete(p);
    assert.deepEqual(await tree(f.root), before);
  });
test("Snapshot: a changed chat cannot supply another answer to an old row", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] },
    signal = AbortSignal.timeout(10000);
  await converse(f.ws, c, "old", { signal });
  const [row] = await conversations(f.ws, signal);
  assert.ok(row);
  await converse(f.ws, c, "new", { signal });
  assert.equal(await conversationText(f.ws, row, signal), "");
});
test("Snapshot: restricted history does not reveal its title", async (t) => {
  const f = await provider(t),
    signal = AbortSignal.timeout(10000);
  let revision = "initial";
  const ws = withChatScope(f.ws, () => ({ project: "same", revision }));
  f.behavior.mode = "search";
  await converse(ws, { turns: [] }, "private title", { signal });
  revision = "changed";
  const [row] = await conversations(ws, signal);
  assert.ok(row);
  assert.equal(row.title, "…");
  assert.equal(await conversationText(ws, row, signal), "");
});
