import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@code-yeongyu/senpi";
import { AdmissionFailure } from "../src/auth.ts";
import { type Chat, converse, pendingTurn, restoreChat, withChatScope } from "../src/chat.ts";
import { withScope } from "../src/scope.ts";
import { palette } from "../src/terminal/design.ts";
import { conversation } from "../src/terminal/views.ts";
import { provider } from "./provider.ts";

const options = () => ({ signal: AbortSignal.timeout(12000) });
const screen = (chat: Chat) =>
  conversation(chat, "", "", false, 44, palette(false, 0), (_, en) => en).join("\n");

test("Legacy sessions remain readable but untracked history cannot enter a project request", async (t) => {
  const f = await provider(t, { reasoning: true });
  f.behavior.answer = "OLD_ANSWER";
  const seed = await converse(f.ws, { turns: [] }, "seed", options());
  const sm = SessionManager.create(f.ws.state, join(f.ws.state, "conversations"));
  await sm.persistHeaderNow();
  sm.appendSessionInfo("legacy");
  sm.appendCustomEntry("ata-model", "fixture/fixture");
  sm.appendMessage({ role: "user", content: "OLD_QUERY", timestamp: seed.at });
  sm.appendCustomEntry("ata-references", { sources: [], thinking: "high" });
  sm.appendMessage(seed.reply);
  const restored = await restoreChat(f.ws, sm.getSessionId(), options().signal);
  assert.equal(restored.turns[0]?.query, "OLD_QUERY");
  const ws = withChatScope(f.ws, () => ({ project: "new", revision: "2" }));
  const restricted = await restoreChat(ws, sm.getSessionId(), options().signal);
  assert.equal(restricted.turns.length, 0);
  assert.equal(restricted.restricted, 1);
  f.behavior.answer = "fresh";
  await assert.rejects(
    converse(ws, restricted, "new query", options()),
    (error) => error instanceof AdmissionFailure && error.code === "account_unverified",
  );
  assert.equal(f.requests.length, 1);
  await converse(ws, restricted, "new query", { ...options(), confirmed: true });
  assert.equal(f.requests.length, 2);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /OLD_/);
});

test("Thirteen completed turns and long Korean input survive restart with rules and actual effort", async (t) => {
  const f = await provider(t, { reasoning: true, contextWindow: 64000 });
  const ws = withChatScope(f.ws, () => ({
    project: "alpha",
    revision: "1",
    instructions: "PROJECT_MARK",
  }));
  for (const name of ["USER", "SOUL", "MEMORY"])
    await writeFile(join(name === "MEMORY" ? ws.state : ws.home, `${name}.md`), `${name}_MARK`);
  f.behavior.servedModel = "actual-synthetic";
  f.behavior.answer = "확인";
  const chat: Chat = { turns: [] };
  for (let i = 0; i < 13; i++)
    await converse(ws, chat, `turn-${i}-end`, { ...options(), thinking: "high" });
  const long = "한".repeat(12000);
  await converse(ws, chat, long, options());
  assert.ok(chat.id);
  const restored = await restoreChat(ws, chat.id, options().signal);
  const result = await converse(ws, restored, "기억해?", options());
  const packet = f.requests.at(-1);
  assert.ok(packet);
  const history = JSON.stringify(packet.messages);
  assert.ok(history.includes(long));
  for (let i = 0; i < 13; i++) assert.ok(history.includes(`turn-${i}-end`));
  for (const rule of ["USER", "SOUL", "MEMORY", "PROJECT"])
    assert.ok(JSON.stringify(packet.messages[0]).includes(`${rule}_MARK`));
  assert.equal(packet.reasoning_effort, "high");
  assert.deepEqual(restored.turns.at(-2)?.execution, {
    requestedModel: "fixture/fixture",
    servedModel: "actual-synthetic",
    effort: "high",
  });
  assert.equal(result.usage?.total, 72);
  assert.equal(result.usage?.cacheRead, 32);
  assert.equal(f.requests.length, 15);
});

test("Refused summarization uses a linked local extract without rewriting a turn", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "기억";
  const chat: Chat = { turns: [] };
  const long = `시작${"가".repeat(12000)}끝`;
  const first = await converse(f.ws, chat, long, options());
  assert.ok(first.turnId && chat.id);
  const followup = "나".repeat(6000);
  f.behavior.onStart = () => {
    f.behavior.mode = f.requests.length === 2 ? "expired" : "answer";
  };
  const result = await converse(f.ws, chat, followup, options());
  assert.equal(f.requests.length, 3);
  const sent = JSON.stringify(f.requests.at(-1));
  assert.ok(sent.includes(followup));
  assert.ok(sent.includes(first.turnId));
  assert.match(sent, /시작.*끝/);
  assert.ok(!sent.includes(long));
  assert.deepEqual(result.omissions?.compressed, [first.turnId]);
  assert.equal(result.execution?.effort, "default");
  assert.match(screen(chat), /Could not summarize/);
  assert.match(
    conversation(chat, "", "", true, 80, palette(false, 0), (_, en) => en).join("\n"),
    /compressed 1/,
  );
  assert.equal((await restoreChat(f.ws, chat.id, options().signal)).turns[0]?.query, long);
});

test("Rule overflow sends nothing and both unanswered IDs remain independently selectable", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  const ws = withChatScope(f.ws, () => ({
    project: "alpha",
    revision: "1",
    instructions: "규".repeat(12000),
  }));
  for (const query of ["첫 질문", "둘째 질문"])
    await assert.rejects(converse(ws, chat, query, options()), /context too small.*project/);
  assert.ok(chat.id);
  const restored = await restoreChat(ws, chat.id, options().signal);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(
    restored.unanswered?.map((row) => row.query),
    ["첫 질문", "둘째 질문"],
  );
  const second = restored.unanswered?.[1];
  assert.ok(second);
  assert.equal(pendingTurn(restored, second.id).query, "둘째 질문");
  assert.match(screen(restored), /첫 질문[\s\S]*\/resume[\s\S]*둘째 질문[\s\S]*\/resume/);
  assert.ok(!screen(restored).includes(second.id));
});

test("Revocation hides only the direct reader, including on restore", async (t) => {
  const f = await provider(t);
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ project: { exclude } }));
  const chat: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.answer = "SENSITIVE_RESULT [1]";
  await converse(ws, chat, "SENSITIVE_QUERY", options());
  assert.ok(chat.id);
  f.behavior.answer = "SENSITIVE_DERIVED";
  await converse(ws, chat, "follow-up", options());
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE/);
  f.behavior.answer = "safe";
  const background = chat.turns;
  await converse(ws, { turns: [] }, "aside", { ...options(), background });
  assert.match(JSON.stringify(f.requests.at(-1)), /SENSITIVE_RESULT.*SENSITIVE_DERIVED/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE/);
  exclude = ["Evidence.md"];
  const live = await converse(ws, chat, "next", options());
  assert.equal(live.omissions?.restricted, 1);
  assert.doesNotMatch(screen(chat), /SENSITIVE_RESULT|SENSITIVE_QUERY|Learning/);
  assert.match(screen(chat), /SENSITIVE_DERIVED/);
  const restored = await restoreChat(ws, chat.id, options().signal);
  assert.deepEqual(
    restored.turns.map((turn) => turn.query),
    ["follow-up", "next"],
  );
  await converse(ws, restored, "last", options());
  assert.doesNotMatch(
    JSON.stringify(f.requests.slice(-2)),
    /SENSITIVE_RESULT|SENSITIVE_QUERY|PRIVATE_PASSAGE|Evidence\.md/,
  );
  for (const packet of f.requests.slice(-2)) assert.match(JSON.stringify(packet), /SENSITIVE_DERIVED/);
});

test("A changed note keeps the answer, and switching projects requires a new chat", async (t) => {
  const f = await provider(t);
  let project = "alpha";
  const ws = withChatScope(f.ws, () => ({ project, revision: "1" }));
  const chat: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.answer = "SENSITIVE [1]";
  await converse(ws, chat, "retrieval", options());
  assert.ok(chat.id);
  await writeFile(join(ws.vault, "Evidence.md"), "replaced");
  f.behavior.answer = "answer";
  const next = await converse(ws, chat, "next", options());
  assert.equal(next.omissions?.restricted, 0);
  assert.match(JSON.stringify(f.requests.at(-1)), /SENSITIVE/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE/);
  project = "beta";
  await assert.rejects(converse(ws, chat, "switch", options()), /\/new/);
  await assert.rejects(restoreChat(ws, chat.id, options().signal), /\/new/);
  assert.equal(f.requests.length, 3);
});
