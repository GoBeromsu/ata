import assert from "node:assert/strict";
import { test } from "node:test";
import { type Chat, converse, EscStop, restoreChat } from "../src/chat.ts";
import { withScope } from "../src/scope.ts";
import { oauthProvider } from "./oauth-fixture.ts";
import { provider } from "./provider.ts";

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
