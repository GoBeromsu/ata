import assert from "node:assert/strict";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type Chat, compactChat, converse, restoreChat } from "../src/chat.ts";
import { withScope } from "../src/scope.ts";
import { palette } from "../src/terminal/design.ts";
import { conversation } from "../src/terminal/views.ts";
import { provider } from "./provider.ts";

const hooks = () => ({ signal: AbortSignal.timeout(12000) });
const screen = (c: Chat) =>
  conversation(c, "", "", false, 120, palette(false, 0), (_, en) => en).join("\n");

for (const change of ["edit", "rename", "move", "delete"]) {
  test(`Chat: ${change} does not change speech or summaries; exclusion hides direct reads`, async (t) => {
    const f = await provider(t);
    let excluded = false;
    const ws = withScope(f.ws, () => ({ project: { exclude: excluded ? ["Research"] : [] } }));
    const c: Chat = { turns: [] };
    const path = join(ws.vault, "Research", "Evidence.md");
    await mkdir(join(ws.vault, "Research"));
    await rename(join(ws.vault, "Evidence.md"), path);
    f.behavior.mode = "search";
    f.behavior.answer = `OLD_NOTE [1] ${"가".repeat(6600)}`;
    await converse(ws, c, "first retrieval", hooks());
    f.behavior.answer = "DERIVED";
    for (let i = 2; i <= 7; i++) await converse(ws, c, `question ${i}`, hooks());
    assert.ok(c.id);
    if (change === "edit") await writeFile(path, "replacement");
    else if (change === "delete") await unlink(path);
    else await rename(path, change === "move" ? join(ws.vault, "Other.md") : `${path}.md`);
    f.behavior.answer = "NEW_ANSWER";
    let streamed = "";
    const turn = await converse(ws, c, "next", {
      ...hooks(),
      onText: (delta) => {
        streamed += delta;
      },
    });
    assert.equal(streamed, "NEW_ANSWER");
    assert.deepEqual(turn.origin?.paths, []);
    const packet = JSON.stringify(f.requests.at(-1));
    assert.match(packet, /OLD_NOTE/);
    assert.doesNotMatch(packet, /PRIVATE_PASSAGE/);
    const reopened = await restoreChat(ws, c.id, hooks().signal);
    for (const visible of [c, reopened]) {
      assert.equal(visible.turns.length, 8);
      const view = screen(visible);
      assert.match(view, /OLD_NOTE/);
      assert.doesNotMatch(view, /earlier version|moved or deleted|model does not see|Restricted/);
    }
    const start = f.requests.length;
    f.behavior.answer = "MEMO";
    await compactChat(ws, reopened, hooks().signal);
    assert.equal(f.requests.length, start + 1);
    const again = await restoreChat(ws, c.id, hooks().signal);
    assert.equal(again.summary?.text, "MEMO");
    f.behavior.answer = "other";
    for (let i = 0; i < 2; i++) {
      await converse(ws, again, `check ${i}`, hooks());
      assert.match(JSON.stringify(f.requests.at(-1)), /MEMO/);
    }
    assert.equal(f.requests.length, start + 3);
    excluded = true;
    await converse(ws, again, "not shared", hooks());
    for (const room of [again, await restoreChat(ws, c.id, hooks().signal)]) {
      assert.doesNotMatch(screen(room), /OLD_NOTE|Evidence\.md/);
      assert.match(screen(room), /DERIVED/);
      assert.equal(screen(room).match(/Restricted turns:/g)?.length, 1);
      assert.equal(room.summary, undefined);
    }
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /OLD_NOTE|MEMO|PRIVATE_PASSAGE/);
    assert.match(JSON.stringify(f.requests.at(-1)), /DERIVED/);
    excluded = false;
    await converse(ws, again, "restored", hooks());
    assert.match(screen(again), /OLD_NOTE/);
    assert.equal(again.restricted ?? 0, 0);
  });
}

test("Editing two notes does not inject version warnings or their text", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  const path = join(f.ws.vault, "Second.md");
  await writeFile(path, "retrieval another fact");
  f.behavior.mode = "search";
  await converse(f.ws, c, "retrieval", hooks());
  await writeFile(path, "changed");
  await writeFile(join(f.ws.vault, "Evidence.md"), "changed");
  f.behavior.answer = "answer";
  await converse(f.ws, c, "next", hooks());
  assert.doesNotMatch(screen(c), /earlier version|model does not see/);
  assert.match(JSON.stringify(f.requests.at(-1)), /Retrieved evidence/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE|retrieval another fact/);
});

test("Side chat receives note answers but never the tool results", async (t) => {
  const f = await provider(t);
  const main: Chat = { turns: [] },
    side: Chat = { turns: [] };
  f.behavior.mode = "search";
  await converse(f.ws, main, "retrieval", hooks());
  f.behavior.answer = "unknown";
  for (const q of ["why", "and"]) {
    await converse(f.ws, side, q, { ...hooks(), background: main.turns, parent: main });
    assert.match(JSON.stringify(f.requests.at(-1)), /Retrieved evidence/);
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE/);
  }
  assert.doesNotMatch(screen(side), /not shared/);
});

for (const manual of [true, false])
  test(`Version visibility: cancellation in batch two retains completed and attempted usage (${manual ? "manual" : "automatic"})`, async (t) => {
    const f = await provider(t);
    const c: Chat = { turns: [] };
    f.behavior.answer = "seed";
    const seed = await converse(f.ws, c, "one", hooks());
    c.turns = Array.from({ length: 6 }, (_, i) => ({
      ...seed,
      turnId: `turn-${i}`,
      query: "가".repeat(12000),
    }));
    const abort = new AbortController();
    f.behavior.onStart = () => {
      if (f.requests.length === 3) abort.abort();
    };
    await assert.rejects(
      manual ? compactChat(f.ws, c, abort.signal) : converse(f.ws, c, "next", { signal: abort.signal }),
      { name: "AbortError" },
    );
    assert.equal(c.compactUsage?.calls, 2);
    assert.equal(c.compactUsage.total, 72);
    assert.equal(c.summary, undefined);
  });
