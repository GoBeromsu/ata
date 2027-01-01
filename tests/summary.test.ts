import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type Chat, compactChat, converse, restoreChat } from "../src/chat.ts";
import { withScope } from "../src/scope.ts";
import { palette } from "../src/terminal/design.ts";
import { conversation } from "../src/terminal/views.ts";
import { oauthProvider } from "./oauth-fixture.ts";
import { provider } from "./provider.ts";

test("Manual compaction is admitted, durable and never silently crosses models", async (t) => {
  const f = await provider(t, { alternate: true });
  const chat: Chat = { turns: [] };
  f.behavior.answer = `blue bird ${"한".repeat(6500)}`;
  await converse(f.ws, chat, "first fact", send());
  f.behavior.answer = "SAVED_DETAIL";
  await compactChat(f.ws, chat, send().signal);
  assert.equal(f.requests.length, 2);
  assert.ok(chat.id);
  const reopened = await restoreChat(f.ws, chat.id, send().signal);
  assert.equal(reopened.turns.length, 1);
  f.behavior.answer = "fresh";
  await converse(f.ws, reopened, "second", send());
  assert.match(JSON.stringify(f.requests.at(-1)), /SAVED_DETAIL/);
  f.ws.config.model = "fixture/alternate";
  await converse(f.ws, reopened, "third", send());
  assert.equal(f.requests.length, 4);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /SAVED_DETAIL/);
  assert.match(JSON.stringify(f.requests.at(-1)), /first fact/);
});

test("A smaller model recomputes the window and leaves the original question intact", async (t) => {
  const f = await provider(t, { alternate: true });
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  config.providers.fixture.models[1].contextWindow = 16000;
  await writeFile(file, JSON.stringify(config));
  const chat: Chat = { turns: [] };
  f.behavior.answer = "fact";
  await converse(f.ws, chat, "나".repeat(7000), send());
  f.ws.config.model = "fixture/alternate";
  f.behavior.onStart = () => {
    f.behavior.answer = f.requests.length === 2 ? "SMALL_SUMMARY" : "answer";
  };
  await converse(f.ws, chat, "remember", send());
  assert.deepEqual(
    f.requests.map((r) => r.model),
    ["fixture", "alternate", "alternate"],
  );
  assert.match(JSON.stringify(f.requests.at(-1)), /SMALL_SUMMARY/);
  assert.equal(chat.turns[0]?.query, "나".repeat(7000));
});

test("Manual summary cannot send to a changed account, even when the original is long", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const chat: Chat = { turns: [] };
  f.behavior.answer = "first";
  await converse(f.ws, chat, long, send());
  await f.store("account-b");
  await assert.rejects(compactChat(f.ws, chat, send().signal), /account/i);
  assert.equal(f.requests.length, 1);
});

test("Editing a source during summarization does not invalidate the spoken history", async (t) => {
  const options: { replyGate?: Promise<void> } = {};
  const f = await provider(t, options);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.answer = "PRIVATE_RESULT [1]";
  await converse(f.ws, chat, "나".repeat(6000), send());
  const gate = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<void>();
  f.behavior.onStart = () => {
    if (f.requests.length === 3) {
      f.behavior.answer = "PRIVATE_DIGEST";
      options.replyGate = gate.promise;
      pending.resolve();
    } else f.behavior.answer = "answer";
  };
  const done = converse(f.ws, chat, long, send());
  try {
    await Promise.race([pending.promise, done.then(() => assert.fail("No compaction"))]);
    await writeFile(join(f.ws.vault, "Evidence.md"), "changed");
  } finally {
    gate.resolve();
  }
  await done;
  assert.equal(f.requests.length, 4);
  assert.match(JSON.stringify(f.requests.at(-1)), /PRIVATE_DIGEST/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE/);
  assert.equal(chat.summary?.text, "PRIVATE_DIGEST");
});

const send = () => ({ signal: AbortSignal.timeout(12000) });
const long = "가".repeat(11000);
test("Long chat sends all 60 markers before 80%, then remembers the first fact under the same account", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const chat: Chat = { turns: [] };
  f.behavior.answer = "OK";
  for (let i = 1; i <= 60; i++)
    await converse(
      f.ws,
      chat,
      `TURN-${i}: ${i === 1 ? "MOONSTONE" : ""}${"detail ".repeat(50)}`,
      send(),
    );
  await converse(f.ws, chat, "check", send());
  assert.equal(f.requests.length, 61);
  const packet = JSON.stringify(f.requests.at(-1));
  for (let i = 1; i <= 60; i++) assert.ok(packet.includes(`TURN-${i}:`), `turn ${i}`);
  f.behavior.onStart = () => {
    f.behavior.answer = f.requests.length === 62 ? "Remember MOONSTONE [9]" : "MOONSTONE";
  };
  const result = await converse(f.ws, chat, long, send());
  assert.equal(f.requests.length, 63);
  assert.deepEqual(f.accounts.slice(-2), ["account-a", "account-a"]);
  assert.match(JSON.stringify(f.requests.at(-2)), /TURN-1: MOONSTONE/);
  const sent = JSON.stringify(f.requests.at(-1));
  assert.match(sent, /Remember MOONSTONE/);
  assert.doesNotMatch(
    JSON.stringify(f.requests.at(-1)?.messages.filter((m) => m.role !== "system")),
    /Remember MOONSTONE/,
  );
  assert.doesNotMatch(sent, /TURN-1:|\[9\]/);
  assert.ok(sent.includes(long));
  assert.equal(result.usage?.calls, 2);
  assert.equal(result.usage.total, 144);
  const screen = conversation(chat, "", "", false, 120, palette(false, 0), (_, en) => en);
  assert.match(screen[1] ?? "", /TURN-1:/);
  assert.equal(screen.filter((l) => l.includes("summarized for the model")).length, 1);
  assert.ok(chat.id);
  const reopened = await restoreChat(f.ws, chat.id, send().signal);
  assert.equal(reopened.turns.length, 62);
  await converse(f.ws, reopened, "recall", send());
  assert.equal(f.requests.length, 64);
  assert.match(JSON.stringify(f.requests.at(-1)), /Remember MOONSTONE/);
  await f.store("account-b");
  await assert.rejects(converse(f.ws, reopened, long, send()), /account/i);
  assert.equal(f.requests.length, 64);
});

test("A withdrawn source excludes a covering summary but not later speech", async (t) => {
  const f = await provider(t);
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ project: { exclude } }));
  const chat: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.answer = "CLASSIFIED [1]";
  await converse(ws, chat, "find retrieval", send());
  f.behavior.answer = "PRIVATE_DERIVATIVE";
  await converse(ws, chat, "나".repeat(6000), send());
  f.behavior.onStart = () => {
    f.behavior.answer = f.requests.length === 4 ? "PRIVATE_SUMMARY" : "PRIVATE_REPLY";
  };
  await converse(ws, chat, long, send());
  assert.match(JSON.stringify(f.requests.at(-1)), /PRIVATE_SUMMARY/);
  exclude = ["Evidence.md"];
  f.behavior.answer = "fresh";
  f.behavior.onStart = () => {};
  await converse(ws, chat, "next", send());
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_SUMMARY|CLASSIFIED|PRIVATE_PASSAGE/);
  assert.match(JSON.stringify(f.requests.slice(5)), /PRIVATE_REPLY/);
  assert.doesNotMatch(JSON.stringify(f.requests.slice(5)), /PRIVATE_SUMMARY|CLASSIFIED|PRIVATE_PASSAGE/);
});

for (const mode of ["expired", "oversized", "stall", "abort"]) {
  test(`Summary ${mode} preserves originals and ${mode === "abort" ? "cancels" : "answers the question"}`, async (t) => {
    const f = await provider(t);
    const chat: Chat = { turns: [] };
    f.behavior.answer = "first";
    await converse(f.ws, chat, "나".repeat(6000), send());
    const ctrl = new AbortController();
    f.behavior.onStart = () => {
      if (f.requests.length === 2) {
        if (mode === "abort") ctrl.abort();
        else if (mode === "oversized") f.behavior.answer = "x".repeat(18000);
        else f.behavior.mode = mode;
      } else {
        f.behavior.mode = "answer";
        f.behavior.answer = "answered";
      }
    };
    const reply = converse(f.ws, chat, long, { signal: ctrl.signal });
    if (mode === "abort") {
      await assert.rejects(reply, { name: "AbortError" });
      assert.equal(f.requests.length, 2);
      assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /가가가/);
      assert.equal(chat.pending, long);
    } else {
      await reply;
      assert.equal(f.requests.length, 3);
      assert.ok(JSON.stringify(f.requests.at(-1)).includes(long));
      assert.match(
        conversation(chat, "", "", false, 120, palette(false, 0), (_, en) => en).join("\n"),
        /Could not summarize/,
      );
    }
    assert.equal(chat.turns[0]?.query, "나".repeat(6000));
  });
}
