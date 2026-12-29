import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ModelRuntime } from "@code-yeongyu/senpi";
import { AdmissionFailure, admit, signedIn } from "../src/auth.ts";
import { type Chat, converse, pendingTurn, restoreChat } from "../src/chat.ts";
import { login, replyText } from "../src/senpi.ts";
import { oauthId, oauthProvider } from "./oauth-fixture.ts";

const limit = () => AbortSignal.timeout(12000);
const query = "합성 질문 A";

async function signIn(f: Awaited<ReturnType<typeof oauthProvider>>) {
  const link = Promise.withResolvers<string>();
  const done = login(oauthId, false, limit(), {
    async prompt() {
      throw new Error("OAuth sign-in must not request an API key");
    },
    notify(event) {
      if (event.type === "auth_url") link.resolve(event.url);
    },
  });
  const url = await Promise.race([link.promise, done.then(() => assert.fail("No OAuth link"))]);
  assert.equal(await f.approve(url, "account-a"), 200);
  await done;
}

async function runtime(f: Awaited<ReturnType<typeof oauthProvider>>) {
  return ModelRuntime.create({
    agentDir: f.env.SENPI_CODING_AGENT_DIR,
    authPath: join(f.env.SENPI_CODING_AGENT_DIR, "auth.json"),
    modelsPath: join(f.env.SENPI_CODING_AGENT_DIR, "models.json"),
  });
}

test("OAuth first send after login makes exactly one request with the logged-in account", async (t) => {
  const f = await oauthProvider(t);
  await signIn(f);
  f.behavior.answer = "합성 답변 A";

  const turn = await converse(f.ws, { turns: [] }, query, { signal: limit() });

  assert.equal(replyText(turn.reply), "합성 답변 A");
  assert.deepEqual(f.accounts, ["account-a"]);
  assert.equal(f.requests.length, 1);
});

test("Admission failures expose safe reason codes and persist them with the pending turn", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const authPath = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const auth = JSON.parse(await readFile(authPath, "utf8"));
  delete auth[oauthId].pinned;
  await writeFile(authPath, JSON.stringify(auth), { mode: 0o600 });
  const chat: Chat = { turns: [] };

  await assert.rejects(converse(f.ws, chat, query, { signal: limit() }), (error) => {
    assert.ok(error instanceof AdmissionFailure);
    assert.equal(error.code, "multiple_slots");
    assert.doesNotMatch(error.message, /account-a|account-b|access-|refresh-/);
    return true;
  });
  assert.equal(pendingTurn(chat).failureCode, "multiple_slots");
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  assert.equal(pendingTurn(restored).failureCode, "multiple_slots");
  assert.equal(f.requests.length, 0);
});

test("Only a verified busy auth store is rechecked, and the check is cancellable", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const rt = await runtime(f);
  const store = rt.authStorage;
  assert.ok(store);
  const reads: ("busy" | "loaded")[] = ["busy", "loaded"];
  t.mock.method(store, "reload", () => reads.shift() ?? "loaded");
  t.mock.method(store, "isCredentialStoreBusy", () => true);

  await admit(rt, { provider: oauthId, signal: limit(), sessionId: "session-a" }, {});
  assert.deepEqual(reads, []);
});

test("An unverified busy auth store is not retried", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const rt = await runtime(f);
  const store = rt.authStorage;
  assert.ok(store);
  let reloads = 0;
  t.mock.method(store, "reload", () => {
    reloads++;
    return "busy";
  });
  t.mock.method(store, "isCredentialStoreBusy", () => false);

  await assert.rejects(
    admit(rt, { provider: oauthId, signal: limit(), sessionId: "session-a" }, {}),
    (error) => error instanceof AdmissionFailure && error.code === "auth_busy",
  );
  assert.equal(reloads, 1);
});

test("A verified busy auth-store recheck can be cancelled", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const rt = await runtime(f);
  const store = rt.authStorage;
  assert.ok(store);
  let reloads = 0;
  t.mock.method(store, "reload", () => {
    reloads++;
    return "busy";
  });
  t.mock.method(store, "isCredentialStoreBusy", () => true);
  const controller = new AbortController();
  const pending = admit(
    rt,
    { provider: oauthId, signal: controller.signal, sessionId: "session-a" },
    {},
  );
  controller.abort();

  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(reloads, 1);
});

test("A failed or unverified auth store is not retried and has its own code", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const rt = await runtime(f);
  const store = rt.authStorage;
  assert.ok(store);
  let reloads = 0;
  t.mock.method(store, "reload", () => {
    reloads++;
    return "failed";
  });
  t.mock.method(store, "isCredentialStoreBusy", () => true);

  await assert.rejects(
    admit(rt, { provider: oauthId, signal: limit(), sessionId: "session-a" }, {}),
    (error) => error instanceof AdmissionFailure && error.code === "auth_failed",
  );
  assert.equal(reloads, 1);
});

test("A pin changed since sign-in and an account changed before refresh have distinct codes", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const rt = await runtime(f);
  signedIn(rt, oauthId, "not-the-pinned-slot");

  await assert.rejects(
    admit(rt, { provider: oauthId, signal: limit(), sessionId: "session-a" }, {}),
    (error) => error instanceof AdmissionFailure && error.code === "pin_changed",
  );

  signedIn(rt, oauthId, "account-a");
  await assert.rejects(
    admit(
      rt,
      { provider: oauthId, signal: limit(), sessionId: "session-a" },
      { expected: { account: "previous-account" } },
    ),
    (error) => error instanceof AdmissionFailure && error.code === "account_changed_before_refresh",
  );
});

test("An account change during refresh is rejected before any model request", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a", ["account-a"]);
  const rt = await runtime(f);
  const store = rt.authStorage;
  assert.ok(store);
  const readSlot = store.readSlot.bind(store);
  let reads = 0;
  t.mock.method(store, "readSlot", async (...args: Parameters<typeof readSlot>) => {
    const credential = await readSlot(...args);
    reads++;
    if (credential?.type !== "oauth") return credential;
    return { ...credential, subject: reads === 1 ? "account-a" : "account-b" };
  });
  t.mock.method(rt, "getAuth", async () => undefined);

  await assert.rejects(
    admit(rt, { provider: oauthId, signal: limit(), sessionId: "session-a" }, {}),
    (error) => error instanceof AdmissionFailure && error.code === "account_changed_after_refresh",
  );
  assert.equal(f.requests.length, 0);
});
