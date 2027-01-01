import assert from "node:assert/strict";
import { test } from "node:test";
import { type Chat, compactChat, converse, EscStop, restoreChat } from "../src/chat.ts";
import { withScope } from "../src/scope.ts";
import { oauthProvider } from "./oauth-fixture.ts";
import { provider } from "./provider.ts";

const request = () => ({ signal: AbortSignal.timeout(10000) });
test("Stopped history: ordered through later requests, reopen and summary, then replaced", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  for (const part of ["one", "two", "empty"]) {
    const stop = new AbortController();
    f.behavior.mode = part === "empty" ? "stall" : "partial";
    f.behavior.onStart = () => {
      if (part === "empty") stop.abort(new EscStop());
    };
    f.behavior.pieces = [`shown-${part}`];
    await assert.rejects(
      converse(f.ws, c, `question-${part}`, {
        signal: AbortSignal.any([stop.signal, request().signal]),
        onText() {
          stop.abort(new EscStop());
        },
      }),
      { name: "AbortError" },
    );
  }
  assert.ok(c.id);
  const again = await restoreChat(f.ws, c.id, request().signal);
  f.behavior.onStart = () => {};
  f.behavior.mode = "answer";
  f.behavior.answer = "ordinary";
  for (const q of ["later1", "later2"]) {
    await converse(f.ws, again, q, request());
    const sent = JSON.stringify(f.requests.at(-1));
    assert.match(
      sent,
      /question-one.*shown-one.*stopped by user.*question-two.*shown-two.*stopped by user.*question-empty.*stopped by user/,
    );
    assert.equal(sent.match(/stopped by user/g)?.length, 3);
  }
  f.behavior.answer = "가".repeat(7200);
  await converse(f.ws, again, "large", request());
  f.behavior.answer = "combined memory";
  await compactChat(f.ws, again, request().signal);
  assert.match(
    JSON.stringify(f.requests.at(-1)),
    /shown-one.*stopped by user.*shown-two.*question-empty/,
  );
  assert.ok(again.summary);
  const id = again.unanswered?.[0]?.id;
  assert.ok(id);
  f.behavior.answer = "replacement";
  await converse(f.ws, again, "question-one", { ...request(), resumeId: id });
  await converse(f.ws, again, "next", request());
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /shown-one|combined memory/);
  assert.match(JSON.stringify(f.requests.at(-1)), /replacement/);
});
test("Stopped history: a mismatched stopped binding is refused even when the conversation matches", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  f.behavior.answer = "done";
  await converse(f.ws, c, "start", request());
  const stop = new AbortController();
  f.behavior.mode = "partial";
  f.behavior.pieces = ["partial"];
  await assert.rejects(
    converse(f.ws, c, "next", {
      signal: stop.signal,
      onText() {
        stop.abort(new EscStop());
      },
    }),
    { name: "AbortError" },
  );
  const row = c.unanswered?.[0];
  assert.ok(row?.binding);
  row.binding = { ...row.binding, account: "different" };
  f.behavior.mode = "answer";
  await assert.rejects(converse(f.ws, c, "continue", { ...request(), confirmed: true }), /account/i);
  assert.equal(f.requests.length, 2);
});

for (const next of ["continue", "exclude", "switch", "resume"]) {
  test(`Esc on a first searched reply: ${next} after reopening`, async (t) => {
    const oauth = next === "resume" ? undefined : await oauthProvider(t);
    await oauth?.store("account-a");
    const f = oauth ?? (await provider(t));
    const c: Chat = { turns: [] };
    const stop = new AbortController();
    f.behavior.mode = "search";
    f.behavior.onStart = () => {
      if (f.requests.length === 2) f.behavior.mode = "partial";
    };
    f.behavior.pieces = ["Visible sentence.\n", "api_key=sk-", "secret0123456789"];
    let shown = "";
    await assert.rejects(
      converse(f.ws, c, "retrieval", {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
        onText(text) {
          shown += text;
          stop.abort(new EscStop());
        },
      }),
      { name: "AbortError" },
    );
    assert.ok(c.id);
    assert.equal(shown, "Visible sentence.\n");
    const ws = next === "exclude" ? withScope(f.ws, { host: { exclude: ["Evidence.md"] } }) : f.ws;
    const reopened = await restoreChat(ws, c.id, AbortSignal.timeout(5000));
    assert.equal(reopened.turns.length, 0);
    if (next === "switch") await oauth?.store("account-b");
    f.behavior.mode = "answer";
    f.behavior.answer = "done";
    const reply = converse(ws, reopened, next === "resume" ? "retrieval" : "continue", {
      signal: AbortSignal.timeout(8000),
      resumeId: next === "resume" ? reopened.unanswered?.[0]?.id : undefined,
    });
    if (next === "switch") {
      await assert.rejects(reply, /account/i);
      assert.equal(f.requests.length, 2);
      return;
    }
    if (next === "exclude") {
      await assert.rejects(reply, /Cannot confirm the account/);
      assert.equal(f.requests.length, 2);
      await converse(ws, reopened, "continue", { signal: AbortSignal.timeout(8000), confirmed: true });
    } else await reply;
    const packet = JSON.stringify(f.requests.at(-1));
    assert.doesNotMatch(packet, /secret0123456789|PRIVATE_PASSAGE/);
    if (next === "continue")
      assert.match(packet, /retrieval.*Visible sentence.*stopped by user.*continue/);
    else assert.doesNotMatch(packet, /Visible sentence|stopped by user/);
    assert.equal(reopened.turns.length, 1);
    assert.equal(f.requests.length, 3);
  });
}
