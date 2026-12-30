import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ModelRuntime } from "@code-yeongyu/senpi";
import { AdmissionFailure, DraftRequired, providerFailure } from "../src/auth.ts";
import { type Chat, converse, pendingTurn, restoreChat } from "../src/chat.ts";
import { login, replyText } from "../src/senpi.ts";
import { signIn } from "../src/terminal/choose.ts";
import { loginEvents } from "../src/terminal/library.ts";
import { interceptBrowser, oauthId, oauthProvider } from "./oauth-fixture.ts";
import { provider } from "./provider.ts";

const limit = () => AbortSignal.timeout(12000);
const question = "합성 질문 A";
const english = (_ko: string, en: string) => en;
const noPrompt = async () => assert.fail("Unexpected prompt");

test("In-memory supersession retires only the selected ID among identical questions", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "unavailable";
  for (let i = 0; i < 2; i++)
    await assert.rejects(converse(f.ws, chat, question, { signal: limit() }), /503/);
  const [first, other] = chat.unanswered ?? [];
  assert.ok(first && other);
  f.behavior.mode = "answer";
  f.behavior.answer = "Done";
  await converse(f.ws, chat, question, { signal: limit(), supersedes: [first.id] });
  assert.deepEqual(
    chat.unanswered?.map((row) => row.id),
    [other.id],
  );
  assert.throws(() => pendingTurn(chat, first.id), /unanswered/);
  assert.ok(chat.id);
  const reopened = await restoreChat(f.ws, chat.id, limit());
  assert.deepEqual(
    reopened.unanswered?.map((row) => row.id),
    [other.id],
  );
});

for (const mode of ["local", "ssh", "failure"]) {
  test(`OAuth ${mode}: progress keeps the manual link through callback and first answer`, async (t) => {
    const browser = interceptBrowser(t);
    const f = await oauthProvider(t);
    if (mode === "ssh") {
      process.env.SSH_CONNECTION = "fixture";
      t.after(() => {
        delete process.env.SSH_CONNECTION;
      });
    }
    browser.fail = mode === "failure";
    const ready = Promise.withResolvers<void>();
    let active: URL | undefined;
    const done = signIn(
      oauthId,
      noPrompt,
      (text, link) => {
        active = link;
        if (mode === "local" ? link : text.includes("Ctrl+Y")) ready.resolve();
      },
      english,
      limit(),
      f.ws.home,
    );
    await Promise.race([ready.promise, done]);
    assert.ok(active);
    assert.equal(browser.opened.length, mode === "ssh" ? 0 : 1);
    assert.equal(f.requests.length, 0);
    assert.equal(await f.approve(active.href, "account-a"), 200);
    assert.equal(await done, oauthId);
    assert.ok(!active);
    assert.equal(f.requests.length, 0);
    f.behavior.answer = "합성 답변 A";
    const turn = await converse(f.ws, { turns: [] }, question, { signal: limit() });
    assert.equal(replyText(turn.reply), "합성 답변 A");
    assert.deepEqual(f.accounts, ["account-a"]);
  });
}

test("Device codes and API keys never open a browser; unsafe URLs fail closed", (t) => {
  const browser = interceptBrowser(t);
  const uri = "https://fixture.invalid/";
  const codes: string[] = [];
  const notify = loginEvents(false, limit(), (_, link, code) => {
    if (link && code) codes.push(code);
  });
  notify({ type: "device_code", verificationUri: uri, userCode: "TEST" });
  notify({ type: "auth_url", url: uri });
  loginEvents(true, limit(), noPrompt)({ type: "auth_url", url: uri });
  assert.throws(() =>
    loginEvents(false, limit(), noPrompt)({ type: "auth_url", url: "http://fixture.invalid/" }),
  );
  assert.deepEqual(codes, ["TEST"]);
  assert.equal(browser.opened.length, 0);
});

test("Cancelled callback preserves the draft; anonymous re-login cannot resume another account's turn", async (t) => {
  const browser = interceptBrowser(t);
  const f = await oauthProvider(t);
  await f.store("account-a", ["account-a"]);
  f.refused.add("account-a");
  const chat: Chat = { turns: [] };
  await assert.rejects(converse(f.ws, chat, question, { signal: limit() }), /Refresh refused/);
  const stop = new AbortController();
  await assert.rejects(
    signIn(
      oauthId,
      noPrompt,
      (_, link) => {
        if (link) queueMicrotask(() => stop.abort());
      },
      english,
      AbortSignal.any([limit(), stop.signal]),
      f.ws.home,
    ),
    { name: "AbortError" },
  );
  assert.equal(chat.pending, question);
  const ready = Promise.withResolvers<URL>();
  const done = signIn(
    oauthId,
    noPrompt,
    (_, link) => {
      if (link) ready.resolve(link);
    },
    english,
    limit(),
    f.ws.home,
  );
  const url = await Promise.race([ready.promise, done.then(() => assert.fail("Missing callback"))]);
  await f.approve(url.href, "account-b");
  await done;
  assert.equal(browser.opened.length, 2);
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  const row = pendingTurn(restored);
  await assert.rejects(
    converse(f.ws, restored, row.query, { signal: limit(), resumeId: row.id }),
    DraftRequired,
  );
  assert.equal(restored.pending, question);
  assert.deepEqual(f.refreshes, ["account-a"]);
  assert.equal(f.requests.length, 0);
  assert.equal((await f.stored()).pinned, "account-a");
  f.behavior.answer = "Fresh answer";
  const fresh: Chat = { turns: [] };
  await converse(f.ws, fresh, row.query, { signal: limit(), refused: row.refused });
  assert.deepEqual(f.accounts, ["account-b"]);
  assert.equal(fresh.turns.length, 1);
});

test("A busy callback port is actionable without printing the provider error or launching", async (t) => {
  const browser = interceptBrowser(t);
  const f = await oauthProvider(t);
  t.mock.method(ModelRuntime.prototype, "login", async () => {
    throw new Error("EADDRINUSE private diagnostic");
  });
  await assert.rejects(
    signIn(oauthId, noPrompt, (text) => assert.equal(text, ""), english, limit(), f.ws.home),
    (error) =>
      error instanceof Error && /port is busy/.test(error.message) && !error.message.includes("private"),
  );
  assert.equal(browser.opened.length, 0);
  assert.equal(f.requests.length, 0);
});

test("A pinned model 401 cannot rotate to the other stored OAuth account in chat", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  f.behavior.mode = "expired";
  await assert.rejects(converse(f.ws, { turns: [] }, question, { signal: limit() }), /401/);
  assert.deepEqual(f.accounts, ["account-a"]);
  assert.equal((await f.stored()).pinned, "account-a");
});

test("Reauthentication sends nothing; explicit retry reuses one user ID and actual effort", async (t) => {
  const f = await provider(t, { reasoning: true });
  const chat: Chat = { turns: [] };
  f.behavior.mode = "expired";
  await assert.rejects(converse(f.ws, chat, question, { signal: limit(), thinking: "high" }), /401/);
  assert.ok(chat.id && chat.file);
  const { id } = pendingTurn(chat);
  await assert.rejects(
    converse(f.ws, chat, question, { signal: limit(), resumeId: id }),
    (error) => error instanceof AdmissionFailure && error.code === "sign_in_required",
  );
  assert.equal(pendingTurn(chat).attempt, 1);
  await login("fixture", true, limit(), f.ws.home, { prompt: async () => f.secret, notify() {} });
  const restored = await restoreChat(f.ws, chat.id, limit());
  assert.equal(f.requests.length, 1);
  f.behavior.mode = "answer";
  f.behavior.answer = "합성 답변 A";
  f.behavior.servedModel = "fixture-served";
  const resume = { signal: limit(), resumeId: id, thinking: "low" } as const;
  const turn = await converse(f.ws, restored, question, resume);
  assert.equal(turn.reply.responseModel, "fixture-served");
  assert.equal(turn.turnId, id);
  assert.equal(turn.attempt, 2);
  assert.equal(turn.thinking, "high");
  await assert.rejects(converse(f.ws, restored, question, resume), /unanswered/);
  await assert.rejects(converse(f.ws, chat, question, resume), /changed/);
  assert.deepEqual(
    f.requests.map((r) => r.reasoning_effort),
    ["high", "high"],
  );
  const saved = await readFile(chat.file, "utf8");
  assert.ok(!saved.includes(f.secret));
  const entries = saved
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    entries.filter((e) => e.type === "message").map((e) => e.message.role),
    ["user", "assistant"],
  );
  assert.equal((await restoreChat(f.ws, chat.id, limit())).pending, undefined);
});

test("Explicit turn ID completes only the selected failure across restart", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "expired";
  for (const query of [question, "합성 질문 B"])
    await assert.rejects(converse(f.ws, chat, query, { signal: limit() }), /401/);
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  const second = restored.unanswered?.[1];
  assert.ok(second);
  await login("fixture", true, limit(), f.ws.home, { prompt: async () => f.secret, notify() {} });
  f.behavior.mode = "answer";
  f.behavior.answer = "합성 답변 B";
  await converse(f.ws, restored, second.query, { signal: limit(), resumeId: second.id });
  const reopened = await restoreChat(f.ws, chat.id, limit());
  assert.equal(reopened.pending, question);
  assert.equal(reopened.turns[0]?.query, "합성 질문 B");
  assert.equal(reopened.turns[0]?.turnId, second.id);
  assert.equal(f.requests.length, 3);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /합성 질문 A/);
});

test("A second 401 stops with account guidance and no further retries", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "expired";
  const chat: Chat = { turns: [] };
  await assert.rejects(converse(f.ws, chat, question, { signal: limit() }), /401/);
  await login("fixture", true, limit(), f.ws.home, { prompt: async () => f.secret, notify() {} });
  const retry = { signal: limit(), resumeId: pendingTurn(chat).id };
  await assert.rejects(
    converse(f.ws, chat, question, retry),
    (e) => e instanceof Error && /account/.test(e.message) && !/login/.test(e.message),
  );
  await assert.rejects(converse(f.ws, chat, question, retry), DraftRequired);
  assert.equal(chat.pending, question);
  assert.equal(f.requests.length, 2);
});

for (const [mode, status] of [
  ["limited", "429"],
  ["unavailable", "503"],
] as const)
  test(`${status} identifies the cause without asking for credentials`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = mode;
    await assert.rejects(
      converse(f.ws, { turns: [] }, question, { signal: limit() }),
      (e) => e instanceof Error && e.message.includes(status) && !/login/i.test(e.message),
    );
  });

test("A 401 containing a 503-shaped synthetic identifier is never retried", async (t) => {
  const f = await provider(t, { syntheticKey: "b3ea5037-0040-4ea7-a822-e9c22414d755" });
  f.behavior.mode = "expired";
  await assert.rejects(converse(f.ws, { turns: [] }, question, { signal: limit() }), /401/);
  assert.equal(f.requests.length, 1);
});

test("Unsupported subscription model preserves the draft without retry or sign-in", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "unsupported";
  const chat: Chat = { turns: [] };
  await assert.rejects(converse(f.ws, chat, question, { signal: limit() }), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /\/model\b/);
    assert.doesNotMatch(error.message, /login|\/resume/);
    assert.ok(!error.message.includes(f.secret));
    return true;
  });
  assert.equal(f.requests.length, 1);
  assert.equal(chat.pending, question);
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  const row = pendingTurn(restored);
  assert.equal(row.failureCode, "model_not_found");
  await assert.rejects(
    converse(f.ws, restored, question, { signal: limit(), resumeId: row.id }),
    /\/model\b/,
  );
  assert.equal(f.requests.length, 1);
});

test("Switching a rejected model resolves only the original draft and keeps account and scope checks", async (t) => {
  const f = await provider(t, { alternate: true });
  const chat: Chat = { turns: [] };
  f.behavior.mode = "unsupported";
  await assert.rejects(converse(f.ws, chat, question, { signal: limit() }), /\/model/);
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  const row = pendingTurn(restored);
  f.behavior.mode = "answer";
  f.behavior.answer = "replacement answer";
  await assert.rejects(converse(f.ws, restored, question, { signal: limit() }), /\/model/);
  f.ws.config.model = "fixture/alternate";
  const revision = row.revision;
  row.revision = "changed";
  await assert.rejects(converse(f.ws, restored, question, { signal: limit() }), /Permissions changed/);
  row.revision = revision;
  const original = row.binding;
  row.binding = { account: "changed" };
  await assert.rejects(converse(f.ws, restored, question, { signal: limit() }), /account/i);
  assert.equal(row.failureCode, "model_not_found");
  assert.equal(f.requests.length, 1);
  row.binding = original;
  const result = await converse(f.ws, restored, question, { signal: limit() });
  assert.equal(result.turnId, row.id);
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1]?.model, "alternate");
  assert.equal(restored.pending, undefined);
  const reopened = await restoreChat(f.ws, chat.id, limit());
  assert.equal(reopened.turns.length, 1);
  assert.equal(reopened.model, "fixture/alternate");
  assert.equal(reopened.unanswered?.length, 0);
});

test("Subscription diagnostics prefer HTTP 401 over a model code, without exposing raw errors", () => {
  const error = "private diagnostic";
  const code = "model_not_found";
  const unsupported = providerFailure("fixture", error, false, { httpStatus: 400, code });
  const denied = providerFailure("fixture", error, false, { httpStatus: 401, code });
  assert.match(unsupported.message, /\/model\b/);
  assert.match(denied.message, /401/);
  assert.doesNotMatch(unsupported.message + denied.message, /private diagnostic/);
  assert.match(
    providerFailure(
      "fixture",
      "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.",
      false,
      { httpStatus: 400 },
    ).message,
    /\/model\b/,
  );
});

for (const outcome of ["answer", "expired"]) {
  test(`Replacement model retains one authenticated retry: ${outcome}`, async (t) => {
    const f = await provider(t, { alternate: true });
    const chat: Chat = { turns: [] };
    f.behavior.mode = "unsupported";
    await assert.rejects(converse(f.ws, chat, question, { signal: limit() }), /\/model/);
    const id = pendingTurn(chat).id;
    f.behavior.mode = "expired";
    f.ws.config.model = "fixture/alternate";
    await assert.rejects(converse(f.ws, chat, question, { signal: limit() }), /401.*login/);
    assert.ok(chat.id);
    const restored = await restoreChat(f.ws, chat.id, limit());
    await login("fixture", true, limit(), f.ws.home, { prompt: async () => f.secret, notify() {} });
    f.behavior.mode = outcome;
    f.behavior.answer = "ok";
    const retry = () => converse(f.ws, restored, question, { signal: limit(), resumeId: id });
    if (outcome === "answer") {
      assert.equal((await retry()).turnId, id);
      assert.equal(restored.pending, undefined);
    } else {
      await assert.rejects(retry(), /Access still denied/);
      await assert.rejects(retry(), DraftRequired);
    }
    assert.equal(f.requests.length, 3);
  });
}

test("Network and timeout guidance discard raw diagnostics", () => {
  const network = providerFailure("fixture", new Error("ECONNRESET private")).message;
  const timeout = providerFailure("fixture", new Error("ETIMEDOUT private")).message;
  assert.match(network, /Network/);
  assert.match(timeout, /Time limit/);
  assert.doesNotMatch(network + timeout, /private|login/);
});
