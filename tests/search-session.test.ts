import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type Chat, conversationRows, converse, EscStop, restoreChat } from "../src/chat.ts";
import { replyText } from "../src/context.ts";
import { previewSaveTurn } from "../src/save-turn.ts";
import { withScope } from "../src/scope.ts";
import { palette } from "../src/terminal/design.ts";
import { conversation } from "../src/terminal/views.ts";
import { provider } from "./provider.ts";

const send = () => ({ signal: AbortSignal.timeout(12000) });
const grid = (chat: Chat) =>
  conversation(chat, "", "", true, 120, palette(false, 0), (_, en) => en).join("\n");

test("Kept index: each new answer sees edits, additions, deletions and access changes", async (t) => {
  const f = await provider(t);
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ host: { exclude } }));
  const search = async () => {
    f.behavior.mode = "search";
    await converse(ws, { turns: [] }, "find", send());
    const tool = f.requests.at(-1)?.messages.at(-1);
    assert.equal(tool?.role, "tool");
    return JSON.stringify(tool?.content);
  };
  assert.match(await search(), /PRIVATE_PASSAGE/);
  await writeFile(join(ws.vault, "Evidence.md"), "retrieval REPLACED");
  await writeFile(join(ws.vault, "Added.md"), "retrieval ADDITION");
  const fresh = await search();
  assert.match(fresh, /REPLACED/);
  assert.match(fresh, /ADDITION/);
  assert.doesNotMatch(fresh, /PRIVATE_PASSAGE/);
  exclude = ["Evidence.md"];
  await rm(join(ws.vault, "Added.md"));
  assert.doesNotMatch(await search(), /REPLACED|ADDITION|PRIVATE_PASSAGE/);
  exclude = [];
  assert.match(await search(), /REPLACED/);
});
test("Stopped during automatic summary remains in the next request after reopening", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  f.behavior.answer = "seed";
  await converse(f.ws, c, "가".repeat(12000), send());
  const cancel = new AbortController();
  f.behavior.onStart = () => cancel.abort(new EscStop());
  await assert.rejects(converse(f.ws, c, `WAITED ${"나".repeat(6000)}`, { signal: cancel.signal }), {
    name: "AbortError",
  });
  assert.ok(c.id);
  assert.equal(f.requests.length, 2);
  assert.match(JSON.stringify(f.requests[1]), /seed/);
  f.behavior.onStart = () => {};
  const reopened = await restoreChat(f.ws, c.id, send().signal);
  await converse(f.ws, reopened, "go ahead", send());
  assert.match(JSON.stringify(f.requests.slice(2)), /WAITED.*stopped by user/);
});
test("Excluded stopped answer returns in the same session and warns while hidden", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ host: { exclude } }));
  f.behavior.answer = "seed";
  await converse(ws, c, "initial", send());
  f.behavior.mode = "search";
  f.behavior.answer = "PROTECTED";
  const cancel = new AbortController();
  await assert.rejects(
    converse(ws, c, "EXCLUDED_QUERY", {
      signal: cancel.signal,
      onText() {
        cancel.abort(new EscStop());
      },
    }),
    { name: "AbortError" },
  );
  exclude = ["Evidence.md"];
  f.behavior.answer = "ordinary";
  await converse(ws, c, "safe", send());
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)) + grid(c), /PROTECTED|EXCLUDED_QUERY/);
  assert.match(grid(c), /Restricted turns: 1/);
  exclude = [];
  await converse(ws, c, "again", send());
  assert.match(JSON.stringify(f.requests.at(-1)), /EXCLUDED_QUERY.*PROTECTED.*stopped by user/);
  assert.match(grid(c), /PROTECTED/);
  assert.doesNotMatch(grid(c), /Restricted turns/);
});
test("Only numbers following a result become sources in speech, details and save", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  await writeFile(join(f.ws.vault, "Another.md"), "retrieval Second result");
  f.behavior.mode = "search";
  f.behavior.beforeTool = "Previously [1], look again.";
  f.behavior.answer = "New finding.";
  const first = await converse(f.ws, c, "find", send());
  assert.deepEqual(first.sources, []);
  assert.doesNotMatch(grid(c), /Learning|Evidence\.md/);
  assert.equal((await previewSaveTurn(f.ws, { chat: c })).plain, true);
  f.behavior.mode = "search";
  f.behavior.answer = "New finding [2].";
  await converse(f.ws, c, "find again", send());
  assert.deepEqual(
    (await previewSaveTurn(f.ws, { chat: c })).references.map((r) => r.id),
    [2],
  );
  assert.doesNotMatch(grid(c), /\[1\] (Learning|Another)/);
});
test("Tool paragraphs are separated even across adjacent one-letter words", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  f.behavior.beforeTool = "A";
  f.behavior.answer = "B";
  const turn = await converse(f.ws, { turns: [] }, "check", send());
  assert.equal(replyText(turn.reply), "A\n\nB");
});
test("One step: ten searches execute only the allowed calls then answer without tools", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  f.behavior.searches = 10;
  f.behavior.answer = "Final";
  const turn = await converse(f.ws, { turns: [] }, "check", send());
  assert.equal(replyText(turn.reply), "Final");
  assert.equal(f.requests.length, 2);
  const packet = f.requests.at(-1);
  assert.equal(packet?.tools?.length ?? 0, 0);
  const results = packet?.messages.filter((msg) => msg.role === "tool") ?? [];
  assert.equal(results.length, 10);
  assert.equal(results.filter((msg) => JSON.stringify(msg).includes("Search limit reached")).length, 6);
});
test("Side chat refuses a stopped row from another account even after confirmation", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  await converse(f.ws, c, "seed", send());
  const stop = new AbortController();
  await assert.rejects(
    converse(f.ws, c, "stop", {
      signal: stop.signal,
      onText() {
        stop.abort(new EscStop());
      },
    }),
    { name: "AbortError" },
  );
  const pending = c.unanswered?.[0];
  assert.ok(pending?.binding);
  pending.binding = { ...pending.binding, account: "mismatch" };
  await assert.rejects(
    converse(f.ws, { turns: [] }, "side", {
      ...send(),
      confirmed: true,
      parent: c,
      background: conversationRows(c),
    }),
    /account/i,
  );
  assert.equal(f.requests.length, 2);
});
