import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ModelRuntime } from "@code-yeongyu/senpi";
import { DraftRequired, providerFailure } from "../src/auth.ts";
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

test("Rejected pinned refresh, cancelled callback and anonymous re-login preserve only a draft", async (t) => {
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
});

test("A busy callback port is actionable without printing the provider error or launching", async (t) => {
  const browser = interceptBrowser(t);
  const f = await oauthProvider(t);
  t.mock.method(ModelRuntime.prototype, "login", async () => {
    throw new Error("EADDRINUSE private diagnostic");
  });
  await assert.rejects(
    signIn(oauthId, noPrompt, (text) => assert.equal(text, ""), english, limit()),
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
  await assert.rejects(converse(f.ws, chat, question, { signal: limit(), resumeId: id }), /Sign in/);
  assert.equal(pendingTurn(chat).attempt, 1);
  await login("fixture", true, limit(), { prompt: async () => f.secret, notify() {} });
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
  await login("fixture", true, limit(), { prompt: async () => f.secret, notify() {} });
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
  await login("fixture", true, limit(), { prompt: async () => f.secret, notify() {} });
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

test("Network and timeout guidance discard raw diagnostics", () => {
  const network = providerFailure("fixture", new Error("ECONNRESET private")).message;
  const timeout = providerFailure("fixture", new Error("ETIMEDOUT private")).message;
  assert.match(network, /Network/);
  assert.match(timeout, /Time limit/);
  assert.doesNotMatch(network + timeout, /private|login/);
});
