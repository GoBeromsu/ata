import assert from "node:assert/strict";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@code-yeongyu/senpi";
import { type Chat, compactChat, converse, restoreChat } from "../src/chat.ts";
import { replyText } from "../src/context.ts";
import { confirmSaveTurn, previewSaveTurn } from "../src/save-turn.ts";
import { withScope } from "../src/scope.ts";
import { runTask } from "../src/tasks.ts";
import { provider } from "./provider.ts";

const hooks = () => ({ signal: AbortSignal.timeout(10000) });
test("Plain chat: legacy stamps are ignored, but the old direct reference is still protected", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  const original: Chat = { turns: [] };
  const seed = await converse(f.ws, original, "seed", hooks());
  assert.ok(seed.origin);
  assert.ok(original.file);
  const manager = SessionManager.open(original.file, join(f.ws.state, "conversations"));
  const origin = {
    project: seed.origin.project,
    revision: seed.origin.revision,
    notes: [{ path: "Evidence.md", stamp: "old" }],
  };
  for (const query of ["reader", "later"]) {
    manager.appendMessage({ role: "user", content: query, timestamp: seed.at });
    manager.appendCustomEntry("ata-references", {
      origin,
      binding: seed.binding,
      sources: query === "reader" ? seed.sources : [],
    });
    manager.appendMessage(seed.reply);
  }
  const id = manager.getSessionId();
  const first = await restoreChat(f.ws, id, hooks().signal);
  assert.equal(first.turns.length, 3);
  f.behavior.answer = "new";
  await converse(f.ws, first, "continue", hooks());
  assert.match(JSON.stringify(f.requests.at(-1)), /reader.*later/);
  const ws = withScope(f.ws, { host: { exclude: ["Evidence.md"] } });
  assert.deepEqual(
    (await restoreChat(ws, id, hooks().signal)).turns.map((row) => row.query),
    ["later", "continue"],
  );
});

test("Plain chat: an excluded note cannot enter a tool result and explicit ask still checks citations", async (t) => {
  const f = await provider(t);
  const ws = withScope(f.ws, { host: { exclude: ["Evidence.md"] } });
  f.behavior.mode = "search";
  f.behavior.answer = "Nothing here";
  await converse(ws, { turns: [] }, "search retrieval", hooks());
  assert.doesNotMatch(JSON.stringify(f.requests), /PRIVATE_PASSAGE|Evidence\.md|Learning/);
  f.behavior.answer = "Unknown [99]";
  await assert.rejects(runTask(f.ws, "ask", "retrieval", hooks()), /citations/);
});
test("Plain chat: ten follow-ups keep speech without passages or citation instructions", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.answer = "Answer from notes [1]";
  await converse(f.ws, c, "Which note?", hooks());
  f.behavior.answer = "OK";
  const file = join(f.ws.vault, "Evidence.md");
  for (let i = 1; i <= 10; i++) {
    if (i === 3) await writeFile(file, "replacement");
    if (i === 5) await rename(file, `${file}.moved`);
    if (i === 7) await unlink(`${file}.moved`);
    await converse(f.ws, c, `ordinary question ${i}`, hooks());
    const sent = JSON.stringify(f.requests.at(-1));
    assert.doesNotMatch(
      sent,
      /previously cited|cite each|supporting source|PRIVATE_PASSAGE|source passages/i,
    );
    assert.match(sent, /Answer from notes \[1\]/);
    for (let j = 1; j <= i; j++) assert.ok(sent.includes(`ordinary question ${j}`));
  }
  assert.equal(f.requests.length, 12);
  assert.ok(c.file);
  assert.doesNotMatch(await readFile(c.file, "utf8"), /"notes":\[\{"path"|PRIVATE_PASSAGE/);
  assert.deepEqual(c.turns[0]?.origin?.paths, ["Evidence.md"]);
  assert.deepEqual(c.turns[1]?.origin?.paths, []);
});

for (const answer of ["No citation here", "A year [2024]"]) {
  test(`Plain chat: stream and save ${answer} without a checked reference`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = "search";
    f.behavior.answer = answer;
    const c: Chat = { turns: [] };
    let stream = "";
    const turn = await converse(f.ws, c, "notes without sources please", {
      ...hooks(),
      onText: (text) => {
        stream += text;
      },
    });
    assert.equal(stream, answer);
    assert.equal(replyText(turn.reply), answer);
    assert.equal(f.requests.length, 2);
    assert.deepEqual(turn.sources, []);
    const preview = await previewSaveTurn(f.ws, { chat: c });
    assert.equal(preview.status, "ready");
    assert.deepEqual(preview.references, []);
    const saved = await confirmSaveTurn(
      f.ws,
      { chat: c },
      { preview, interactive: true, expectedDigest: preview.digest },
    );
    assert.equal(saved.status, "published");
    const text = await readFile(join(f.ws.vault, saved.snapshot), "utf8");
    assert.match(text, /Answer without a checked source/);
    assert.ok(text.includes(answer));
    assert.doesNotMatch(text, /Evidence\.md|PRIVATE_PASSAGE/);
  });
}

test("Plain chat: searched response streams before completion and split secrets stay private", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.onStart = () => {
    if (f.requests.length === 2) f.behavior.mode = "partial";
  };
  f.behavior.pieces = ["Visible now. ", "sk-", "012345678901234567890123456789"];
  const cancel = new AbortController();
  let shown = "";
  const ready = Promise.withResolvers<void>();
  const done = converse(f.ws, c, "search", {
    signal: cancel.signal,
    onText: (delta) => {
      shown += delta;
      ready.resolve();
    },
  });
  try {
    await Promise.race([ready.promise, new Promise<void>((resolve) => setTimeout(resolve, 1600))]);
    assert.match(shown, /Visible now/);
    assert.doesNotMatch(shown, /PRIVATE_PASSAGE|012345|sk-/);
  } finally {
    cancel.abort();
    await assert.rejects(done, { name: "AbortError" });
  }
  assert.ok(c.file);
  assert.doesNotMatch(await readFile(c.file, "utf8"), /012345|PRIVATE_PASSAGE/);
});

test("Plain chat: direct reads only, even uncited; a later answer and summaries survive exclusion", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ project: { exclude } }));
  f.behavior.mode = "search";
  f.behavior.answer = "DIRECT_RESULT";
  await converse(ws, c, "find retrieval", hooks());
  f.behavior.answer = `FOLLOW_RESULT ${"한".repeat(6700)}`;
  await converse(ws, c, "independent", hooks());
  f.behavior.answer = "SIDE";
  await converse(ws, { turns: [] }, "btw", { ...hooks(), parent: c, background: c.turns });
  assert.match(JSON.stringify(f.requests.at(-1)), /DIRECT_RESULT/);
  exclude = ["Evidence.md"];
  f.behavior.answer = "SUMMARY";
  await compactChat(ws, c, hooks().signal);
  const packet = JSON.stringify(f.requests.at(-1));
  assert.doesNotMatch(packet, /DIRECT_RESULT|PRIVATE_PASSAGE/);
  assert.match(packet, /FOLLOW_RESULT/);
  assert.ok(c.id);
  const restored = await restoreChat(ws, c.id, hooks().signal);
  assert.deepEqual(
    restored.turns.map((x) => x.query),
    ["independent"],
  );
  exclude = [];
  await converse(ws, restored, "again", hooks());
  assert.match(JSON.stringify(f.requests.at(-1)), /DIRECT_RESULT/);
});
