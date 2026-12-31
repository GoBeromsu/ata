import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type Chat, compactChat, converse, restoreChat, withChatScope } from "../src/chat.ts";
import { historyAccess, maySendVersion } from "../src/context.ts";
import { withScope } from "../src/scope.ts";
import { verified } from "../src/summary.ts";
import { palette } from "../src/terminal/design.ts";
import { conversation } from "../src/terminal/views.ts";
import { provider } from "./provider.ts";

const hooks = () => ({ signal: AbortSignal.timeout(12000) });
const screen = (chat: Chat) =>
  conversation(chat, "", "", false, 120, palette(false, 0), (_, en) => en).join("\n");
const large = "가".repeat(7000);
const question = "나".repeat(2500);
for (const edit of [false, true]) {
  test(`Long review: model eligibility for a readable ${edit ? "edited" : "current"} note`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = "search";
    const turn = await converse(f.ws, { turns: [] }, "retrieval", hooks());
    if (edit) await writeFile(join(f.ws.vault, "Evidence.md"), "changed");
    const access = historyAccess(f.ws, turn);
    assert.ok(access);
    assert.equal(maySendVersion(access), !edit);
    assert.equal(
      historyAccess(withScope(f.ws, { host: { exclude: ["Evidence.md"] } }), turn),
      undefined,
    );
  });
}
test("Long review: editing a source leaves all 61 turns visible but not in model input", async (t) => {
  const f = await provider(t);
  let revision = "1";
  const ws = withChatScope(f.ws, () => ({ project: "same", revision }));
  const c: Chat = { turns: [] };
  f.behavior.mode = "search";
  await converse(ws, c, "find retrieval", hooks());
  f.behavior.answer = "OLD_ANSWER";
  for (let i = 2; i <= 60; i++) await converse(ws, c, `OLD_${i}`, hooks());
  assert.match(JSON.stringify(f.requests.at(-1)), /OLD_2/);
  await writeFile(join(ws.vault, "Evidence.md"), "edited");
  f.behavior.answer = "fresh";
  const next = await converse(ws, c, "after", hooks());
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /OLD_|PRIVATE_PASSAGE|Retrieved evidence/);
  assert.ok(c.id);
  for (const chat of [c, await restoreChat(ws, c.id, hooks().signal)]) {
    assert.equal(chat.turns.length, 61);
    const text = screen(chat);
    assert.equal(text.match(/earlier version of Evidence.md/g)?.length, 1);
    assert.match(text, /model does not see/);
    assert.doesNotMatch(text, /Restricted/);
  }
  assert.equal(next.omissions?.restricted, 0);
  revision = "2";
  assert.equal((await restoreChat(ws, c.id, hooks().signal)).turns.length, 0);
});

test("Long review: manual compact keeps the 40% tail and skips a short chat", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "short";
  await converse(f.ws, c, "one", hooks());
  await compactChat(f.ws, c, hooks().signal);
  assert.equal(f.requests.length, 1);
  await converse(f.ws, c, large, hooks());
  f.behavior.answer = "LAST_VERBATIM";
  await converse(f.ws, c, "translate me", hooks());
  f.behavior.answer = "MEMORY";
  await compactChat(f.ws, c, hooks().signal);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /LAST_VERBATIM/);
  await converse(f.ws, c, "translate the last answer", hooks());
  const sent = JSON.stringify(f.requests.at(-1));
  assert.match(sent, /MEMORY/);
  assert.match(sent, /LAST_VERBATIM/);
});

test("Long review: failed update preserves verified memory across restart and waits five more turns", async (t) => {
  const f = await provider(t);
  let c: Chat = { turns: [] };
  let sums = 0;
  f.behavior.onStart = () => {
    const packet = JSON.stringify(f.requests.at(-1));
    const summary = packet.includes("<conversation>");
    if (summary) sums++;
    f.behavior.mode = summary && sums === 2 ? "limited" : "answer";
    f.behavior.answer = summary ? "MOONSTONE </previous-summary>" : "OK";
  };
  for (let i = 1; i <= 7; i++) await converse(f.ws, c, `${i} ${question}`, hooks());
  assert.equal(sums, 2);
  const failed = f.requests.at(-2);
  assert.ok(JSON.stringify(failed).includes("MOONSTONE"));
  assert.ok(c.id);
  c = await restoreChat(f.ws, c.id, hooks().signal);
  assert.match(JSON.stringify(f.requests.at(-1)), /MOONSTONE/);
  assert.ok(c.summary);
  assert.match(screen(c), /429/);
  for (let i = 8; i <= 11; i++) {
    await converse(f.ws, c, `next ${i} ${question}`, hooks());
    assert.match(JSON.stringify(f.requests.at(-1)), /MOONSTONE/);
  }
  assert.equal(sums, 2);
  assert.equal(screen(c).match(/Could not summarize/g)?.length, 1);
  assert.doesNotMatch(screen(c), /Earlier context was shortened/);
  assert.match(screen(c), /model receives extracts/);
  await converse(f.ws, c, `retry ${question}`, hooks());
  assert.equal(sums, 3);
  assert.doesNotMatch(JSON.stringify(failed), /MOONSTONE <\/previous-summary>/);
});

test("Long review: a long summary remains stored and only its request copy is shortened", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "first";
  await converse(f.ws, c, large, hooks());
  const text = `PROOF ${"한".repeat(9000)} END`;
  f.behavior.onStart = () => {
    f.behavior.answer = f.requests.length === 2 ? text : "ok";
  };
  const query = "나".repeat(11000);
  await converse(f.ws, c, query, hooks());
  const packet = JSON.stringify(f.requests.at(-1));
  assert.match(packet, /PROOF/);
  assert.ok(packet.includes(query));
  assert.ok(!packet.includes(text));
  assert.equal(c.summary?.text, text);
});

test("Long review: finished summary survives failed answer and resume with usage for every attempt", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "first";
  await converse(f.ws, c, large, hooks());
  f.behavior.onStart = () => {
    f.behavior.mode = f.requests.length === 3 ? "limited" : "answer";
    f.behavior.answer = f.requests.length === 2 ? "SAVED_SUM" : "ok";
  };
  const query = "나".repeat(6500);
  await assert.rejects(converse(f.ws, c, query, hooks()), /429/);
  assert.ok(c.id);
  const reopened = await restoreChat(f.ws, c.id, hooks().signal);
  assert.equal(reopened.summary?.text, "SAVED_SUM");
  const result = await converse(f.ws, reopened, query, {
    ...hooks(),
    resumeId: reopened.unanswered?.[0]?.id,
  });
  assert.equal(f.requests.length, 4);
  assert.equal(result.usage?.calls, 3);
  assert.equal(result.usage.total, 144);
});

test("Long review: truncated summary usage and retries are counted once", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "first";
  await converse(f.ws, c, large, hooks());
  f.behavior.onStart = () => {
    f.behavior.mode =
      f.requests.length === 2 ? "length" : f.requests.length === 3 ? "limited" : "answer";
  };
  const turn = await converse(f.ws, c, "나".repeat(6500), {
    ...hooks(),
    onRetry(wait) {
      wait?.now();
    },
  });
  assert.equal(f.requests.length, 4);
  assert.equal(turn.usage?.calls, 3);
  assert.equal(turn.usage.total, 144);
  assert.match(screen(c), /output limit/);
});

test("Long review: manual compact rejects a stale terminal and excludes revoked text", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ project: { exclude } }));
  f.behavior.mode = "search";
  await converse(ws, c, "PRIVATE_QUERY", hooks());
  assert.ok(c.id);
  const other = await restoreChat(ws, c.id, hooks().signal);
  f.behavior.answer = "PRIVATE_ANSWER";
  await converse(ws, c, large, hooks());
  await assert.rejects(compactChat(ws, other, hooks().signal), /another terminal/);
  exclude = ["Evidence.md"];
  await compactChat(ws, c, hooks().signal);
  assert.equal(f.requests.length, 3);
});

test("Long review: an independently restricted checkpoint is never opened", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "fact";
  await converse(f.ws, c, large, hooks());
  await compactChat(f.ws, c, hooks().signal);
  assert.ok(c.summary);
  const summary = {
    ...c.summary,
    origin: { ...c.summary.origin, notes: [{ path: "removed.md", stamp: "old" }] },
  };
  assert.equal(verified(f.ws, c.turns, summary), undefined);
});

test("Long review: manual compaction still summarizes allowed history alongside a revoked source", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "ALLOWED";
  await converse(f.ws, c, large, hooks());
  f.behavior.mode = "search";
  f.behavior.answer = `EXCLUDED [1] ${large}`;
  await converse(f.ws, c, "retrieval", hooks());
  const ws = withScope(f.ws, { host: { exclude: ["Evidence.md"] } });
  f.behavior.answer = "safe memory";
  await compactChat(ws, c, hooks().signal);
  assert.equal(f.requests.length, 4);
  const sent = JSON.stringify(f.requests.at(-1));
  assert.match(sent, /ALLOWED/);
  assert.doesNotMatch(sent, /EXCLUDED|PRIVATE_PASSAGE/);
  assert.equal(c.summary?.count, 1);
});

test("Long review: the divider skips an edited turn inside a summarized range", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "keep this";
  await converse(f.ws, c, "first", hooks());
  f.behavior.mode = "search";
  f.behavior.answer = "STALE [1]";
  await converse(f.ws, c, "second", hooks());
  await writeFile(join(f.ws.vault, "Evidence.md"), "new");
  await compactChat(f.ws, c, hooks().signal);
  assert.match(screen(c), /earlier version of Evidence.md/);
  assert.equal(f.requests.length, 3);
  f.behavior.answer = "third";
  await converse(f.ws, c, large, hooks());
  await converse(f.ws, c, "recent", hooks());
  f.behavior.answer = "digest";
  await compactChat(f.ws, c, hooks().signal);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /STALE|PRIVATE_PASSAGE/);
  assert.match(screen(c), /Turns 1, 3 are now summarized/);
});
