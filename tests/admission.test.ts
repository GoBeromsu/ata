import assert from "node:assert/strict";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { ModelRuntime } from "@code-yeongyu/senpi";
import { AdmissionFailure, admit } from "../src/auth.ts";
import { type Chat, converse, pendingTurn, restoreChat } from "../src/chat.ts";
import { login, replyText } from "../src/senpi.ts";
import { type Account, oauthId, oauthProvider } from "./oauth-fixture.ts";
import { provider, selectFirstKey } from "./provider.ts";

const limit = () => AbortSignal.timeout(12000);
const query = "합성 질문 A";
type Fixture = Awaited<ReturnType<typeof provider>>;
const request = (f: Fixture, signal = limit()) => ({
  home: f.ws.home,
  provider: oauthId,
  signal,
  sessionId: "session-a",
});
const choice = (f: Fixture) => join(f.ws.home, "accounts.json");
const authFile = (f: Fixture) => join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");

for (const code of [403, 302, 200, 400]) {
  test(`Account review: inconclusive model list ${code} neither rejects nor follows`, async (t) => {
    const f = await provider(t);
    const { runtime } = await import("../src/model-runtime.ts");
    const { checkKey } = await import("../src/key-check.ts");
    const rt = await runtime(limit());
    f.behavior.checkStatus = code;
    f.behavior.html = code === 200;
    if (code === 400) {
      const model = rt.getModels("fixture")[0];
      assert.ok(model);
      t.mock.method(rt, "getModels", () => [{ ...model, api: "google-generative-ai" }]);
    }
    const outcome = await checkKey(rt, "fixture", { key: f.secret, signal: limit() });
    assert.equal(f.behavior.redirectHits, 0);
    assert.equal(f.checks.length, 2);
    assert.equal(outcome, "unchecked");
  });
}

async function identify(f: Awaited<ReturnType<typeof oauthProvider>>, pin: string) {
  const entry = await f.stored();
  entry.loginId = "shared-login";
  entry.pinned = pin;
  for (const slot of entry.accounts) slot.subject = slot.name;
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
}

async function signIn(f: Awaited<ReturnType<typeof oauthProvider>>, account: Account) {
  const link = Promise.withResolvers<string>();
  const done = login(oauthId, false, limit(), f.ws.home, {
    async prompt() {
      throw new Error("OAuth sign-in must not request an API key");
    },
    notify(event) {
      if (event.type === "auth_url") link.resolve(event.url);
    },
  });
  const url = await Promise.race([link.promise, done.then(() => assert.fail("No OAuth link"))]);
  assert.equal(await f.approve(url, account), 200);
  await done;
}

async function runtime(f: Awaited<ReturnType<typeof oauthProvider>>) {
  return ModelRuntime.create({
    agentDir: f.env.SENPI_CODING_AGENT_DIR,
    authPath: join(f.env.SENPI_CODING_AGENT_DIR, "auth.json"),
    modelsPath: join(f.env.SENPI_CODING_AGENT_DIR, "models.json"),
  });
}

for (const scenario of ["pinned", "last", "changed", "added before", "added after", "locked change"]) {
  test(`Account removal: ${scenario}`, async (t) => {
    const f = await oauthProvider(t);
    await f.store("account-a");
    const snapshot = async () => JSON.parse(await readFile(authFile(f), "utf8"));
    const initial = await snapshot();
    const entry = initial[oauthId];
    const sibling = entry.accounts[1];
    if (!["pinned", "locked change"].includes(scenario)) entry.accounts.pop();
    await writeFile(authFile(f), JSON.stringify(initial));
    const rt = await runtime(f);
    const other = (await runtime(f)).authStorage;
    const store = rt.authStorage;
    assert.ok(store && other);
    const { inventory } = await import("../src/accounts.ts");
    const list = await inventory(rt, request(f));
    const confirmed = list.rows[0];
    assert.ok(confirmed?.active && confirmed.pinned);
    const replace = () => other.setSlot(oauthId, { ...entry.accounts[0], access: crypto.randomUUID() });
    const add = () => other.setSlot(oauthId, sibling);
    const expected = await snapshot();
    if (scenario === "changed") replace();
    if (scenario === "added before") add();
    if (scenario === "added after") {
      const remove = store.removeSlot.bind(store);
      t.mock.method(store, "removeSlot", (provider: string, name: string) => {
        add();
        Object.assign(expected[oauthId], other.get(oauthId));
        remove(provider, name);
      });
    }
    if (scenario === "locked change") {
      const modify = store.modify.bind(store);
      t.mock.method(store, "modify", (...args: Parameters<typeof modify>) => {
        replace();
        Object.assign(expected[oauthId], other.get(oauthId));
        return modify(...args);
      });
    }
    if (scenario === "changed" || scenario === "added before")
      Object.assign(expected[oauthId], other.get(oauthId));
    const stale = ["changed", "locked change", "added before"].includes(scenario);
    const outcome = await confirmed.remove();
    assert.equal(outcome, stale ? "changed" : "removed");
    if (!stale) {
      if (scenario === "last") delete expected[oauthId];
      else {
        const surviving = expected[oauthId];
        surviving.accounts.shift();
        delete surviving.pinned;
        surviving.access = sibling.access;
        surviving.refresh = sibling.refresh;
        surviving.expires = sibling.expires;
      }
    }
    assert.ok(isDeepStrictEqual(await snapshot(), expected));
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.refreshes, []);
  });
}

test("Account removal: deleting a third account cannot revive a choice overridden by a new pin", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const { inventory } = await import("../src/accounts.ts");
  const rt = await runtime(f);
  const first = await inventory(rt, request(f));
  assert.ok(await first.rows[0]?.select());
  const changed = await f.stored();
  changed.pinned = "account-b";
  const expected = { [oauthId]: structuredClone(changed) };
  changed.accounts.push({
    ...changed.accounts[0],
    name: "third",
    access: crypto.randomUUID(),
    refresh: crypto.randomUUID(),
  });
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: changed }));
  const next = await inventory(rt, request(f));
  assert.ok(next.rows[1]?.active);
  assert.equal(await next.rows[2]?.remove(), "removed");
  assert.ok(isDeepStrictEqual(JSON.parse(await readFile(authFile(f), "utf8")), expected));
  assert.equal(f.requests.length, 0);
  await send(f, { turns: [] });
  assert.deepEqual(f.accounts, ["account-b"]);
});

test("Account selection: identical labels stay distinct, renewable and signed-out rows differ", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a", ["account-a"]);
  const entry = await f.stored();
  for (const slot of entry.accounts) slot.displayName = "Duplicate";
  entry.accounts.push({ ...entry.accounts[0], name: "unused", signedOut: true });
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
  const before = await readFile(authFile(f));
  const { inventory } = await import("../src/accounts.ts");
  const list = await inventory(await runtime(f), { ...request(f), interactive: true });
  assert.equal(list.rows.length, 2);
  const [a, b] = list.rows;
  assert.ok(a?.active && !a.signInAgain && b && !b.active && !b.signInAgain);
  assert.ok(a.label.includes("Duplicate") && b.label.includes("Duplicate"));
  assert.notEqual(a.label, b.label);
  assert.ok(await b.select());
  assert.ok(before.equals(await readFile(authFile(f))));
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.refreshes, []);
  f.behavior.answer = "Ready";
  await converse(f.ws, { turns: [] }, query, { signal: limit() });
  assert.deepEqual(f.accounts, ["account-b"]);
});

test("Account owner: malformed hints do not hide the independent field", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const entry = await f.stored();
  const email = `${crypto.randomUUID().slice(0, 5)}@example.invalid`;
  for (const [i, slot] of entry.accounts.entries()) {
    const claims = {
      "https://api.openai.com/profile": { email: i ? null : email },
      "https://api.openai.com/auth": { chatgpt_plan_type: i ? "plus" : 7 },
    };
    slot.access = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fake`;
  }
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
  const { inventory } = await import("../src/accounts.ts");
  const list = await inventory(await runtime(f), { ...request(f), interactive: true });
  assert.ok(list.rows[0]?.label.includes(email));
  assert.ok(list.rows[1]?.label.includes("plus"));
});
test("OAuth first send after login makes exactly one request with the logged-in account", async (t) => {
  const f = await oauthProvider(t);
  await signIn(f, "account-a");
  f.behavior.answer = "합성 답변 A";

  const turn = await converse(f.ws, { turns: [] }, query, { signal: limit() });

  assert.equal(replyText(turn.reply), "합성 답변 A");
  assert.deepEqual(f.accounts, ["account-a"]);
  assert.equal(f.requests.length, 1);
});

test("Reply retry rejects a different OAuth account even on the first question", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  await identify(f, "account-a");
  f.behavior.mode = "retry";
  const changes: Promise<void>[] = [];
  await assert.rejects(
    converse(f.ws, { turns: [] }, query, {
      signal: limit(),
      clock: {
        now: () => 0,
        tick() {
          return () => {};
        },
      },
      onRetry(wait) {
        if (wait) changes.push(identify(f, "account-b").then(wait.now));
      },
    }),
    { code: "account_changed_before_refresh" },
  );
  await Promise.all(changes);
  assert.deepEqual(f.accounts, ["account-a"]);
});

test("Queue policy: confirmation lasts for retries of one question only", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.answer = "First";
  await converse(f.ws, chat, "Earlier", { signal: limit() });
  chat.binding = undefined;
  f.behavior.mode = "retry";
  await converse(f.ws, chat, "Confirmed", {
    signal: limit(),
    confirmed: true,
    onRetry(wait) {
      wait?.now();
    },
  });
  assert.equal(f.requests.length, 3);
  chat.binding = undefined;
  await assert.rejects(converse(f.ws, chat, "Another", { signal: limit() }), {
    code: "account_unverified",
  });
  assert.equal(f.requests.length, 3);
});

test("Queue policy: removing the credential during a wait asks for sign-in", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "retry";
  const writes: Promise<void>[] = [];
  await assert.rejects(
    converse(f.ws, { turns: [] }, "First", {
      signal: limit(),
      onRetry(wait) {
        if (wait) writes.push(writeFile(authFile(f), "{}").then(wait.now));
      },
    }),
    { code: "sign_in_required" },
  );
  await Promise.all(writes);
  assert.equal(f.requests.length, 1);
});

test("Fresh sign-in wins over a stale pin without moving it", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a", ["account-a"]);
  f.refused.add("account-a");
  await signIn(f, "account-b");
  f.behavior.answer = "Fresh answer";
  const turn = await converse(f.ws, { turns: [] }, query, { signal: limit() });
  assert.equal(replyText(turn.reply), "Fresh answer");
  assert.deepEqual(f.accounts, ["account-b"]);
  assert.deepEqual(f.refreshes, []);
  assert.equal((await f.stored()).pinned, "account-a");
  assert.equal((await stat(choice(f))).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(choice(f), "utf8"), /access-|refresh-|account-[ab]|login-|default/);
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

  await admit(rt, request(f), {});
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
    admit(rt, request(f), {}),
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
  const pending = admit(rt, request(f, controller.signal), {});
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
    admit(rt, request(f), {}),
    (error) => error instanceof AdmissionFailure && error.code === "auth_failed",
  );
  assert.equal(reloads, 1);
});

test("A missing pinned slot and an account changed before refresh have distinct codes", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const rt = await runtime(f);
  await identify(f, "missing");

  await assert.rejects(
    admit(rt, request(f), {}),
    (error) => error instanceof AdmissionFailure && error.code === "pin_changed",
  );

  await identify(f, "account-a");
  await assert.rejects(
    admit(rt, request(f), { continues: true, expected: { account: "previous-account" } }),
    (error) => error instanceof AdmissionFailure && error.code === "account_changed_before_refresh",
  );
  assert.equal(f.requests.length, 0);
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
    admit(rt, request(f), {}),
    (error) => error instanceof AdmissionFailure && error.code === "account_changed_after_refresh",
  );
  assert.equal(f.requests.length, 0);
});

async function send(f: Fixture, chat: Chat, confirmed = false, resumeId?: string) {
  f.behavior.answer = "OK";
  return converse(f.ws, chat, query, { signal: limit(), confirmed, resumeId });
}

async function refused(f: Fixture, chat: Chat, resumeId?: string) {
  const before = f.requests.length;
  for (const confirmed of [false, true]) {
    await assert.rejects(
      send(f, chat, confirmed, resumeId),
      (e) => e instanceof AdmissionFailure && e.code === "account_changed_before_refresh",
    );
    assert.equal(f.requests.length - before, 0);
  }
}

test("Stored key reference tracks the resolved bearer across history, side and resume", async (t) => {
  const f = await provider(t, { syntheticKey: "literal$ATA_TEST_SUFFIX" });
  const key = "$ATA_TEST_SLOT_KEY";
  process.env.ATA_TEST_SLOT_KEY = f.secret;
  t.after(() => {
    delete process.env.ATA_TEST_SLOT_KEY;
  });
  const accounts = [
    { name: "first", key },
    { name: "second", key: "spare" },
  ];
  await writeFile(
    authFile(f),
    JSON.stringify({
      fixture: { type: "api_key", key, loginId: "shared", pinned: "first", accounts },
    }),
  );
  await selectFirstKey(f.ws.home);
  const chat: Chat = { turns: [] };
  await send(f, chat);
  await converse(f.ws, chat, "same account", {
    signal: limit(),
    onProgress(label) {
      if (label.startsWith("Model")) process.env.ATA_TEST_SLOT_KEY = "changed";
    },
  });
  assert.deepEqual(f.authorized, [true, true]);
  process.env.ATA_TEST_SLOT_KEY = f.secret;
  f.behavior.mode = "unavailable";
  await assert.rejects(send(f, chat), /503/);
  f.behavior.mode = "answer";
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  process.env.ATA_TEST_SLOT_KEY = "changed";
  await refused(f, restored);
  await refused(f, restored, pendingTurn(chat).id);
  const before = f.requests.length;
  await assert.rejects(
    converse(f.ws, { turns: [] }, "side", {
      signal: limit(),
      background: restored.turns,
      confirmed: true,
    }),
    (e) => e instanceof AdmissionFailure && e.code === "account_changed_before_refresh",
  );
  assert.equal(f.requests.length, before);
});

test("Stored to ambient key transition rejects a different bearer until restart", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  await send(f, chat);
  await writeFile(authFile(f), "{}");
  const path = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
  const models = JSON.parse(await readFile(path, "utf8"));
  models.providers.fixture.apiKey = "changed";
  await writeFile(path, JSON.stringify(models));
  await refused(f, chat);
  chat.binding = { ...chat.binding, process: "previous" };
  await unverified(f, chat);
});

test("Anonymous access-only substitution needs confirmation", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const chat: Chat = { turns: [] };
  await send(f, chat);
  const entry = await f.stored();
  entry.access = entry.accounts[1].access;
  entry.accounts[0].access = entry.access;
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
  await unverified(f, chat);
  assert.deepEqual(f.accounts, ["account-a", "account-b"]);
});

for (const outcome of ["cancel", "timeout", "503", "copied history"]) {
  test(`Anonymous confirmation does not authorize another message after ${outcome}`, async (t) => {
    const f = await oauthProvider(t);
    await f.store("account-a");
    const chat: Chat = { turns: [] };
    await send(f, chat);
    assert.ok(chat.id);
    const background = (await restoreChat(f.ws, chat.id, limit())).turns;
    const entry = await f.stored();
    const sibling = entry.accounts[1];
    for (const target of [entry, entry.accounts[0]]) {
      target.access = sibling.access;
      target.refresh = sibling.refresh;
    }
    await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
    if (outcome === "copied history") {
      await send(f, chat, true);
      await send(f, chat);
      assert.deepEqual(f.accounts, ["account-a", "account-b", "account-b"]);
    } else {
      const stop = new AbortController();
      const name = outcome === "timeout" ? "TimeoutError" : "AbortError";
      if (outcome === "503") f.behavior.mode = "unavailable";
      if (outcome === "timeout") {
        f.behavior.mode = "stall";
        f.behavior.onStart = () => {
          const deadline = AbortSignal.timeout(1);
          deadline.addEventListener("abort", () => stop.abort(deadline.reason), { once: true });
        };
      }
      await assert.rejects(
        converse(f.ws, chat, "only this", {
          confirmed: true,
          signal: AbortSignal.any([limit(), stop.signal]),
          onProgress(label) {
            if (outcome === "cancel" && label.startsWith("Model")) stop.abort();
          },
        }),
        outcome === "503" ? /503/ : { name },
      );
      assert.equal(f.requests.length, outcome === "cancel" ? 1 : 2);
      f.behavior.mode = "answer";
    }
    const side = outcome === "copied history";
    const target = side ? { turns: [] } : await restoreChat(f.ws, chat.id, limit());
    const before = f.requests.length;
    await assert.rejects(
      converse(f.ws, target, "different", {
        signal: limit(),
        background: side ? background : undefined,
      }),
      (e) => e instanceof AdmissionFailure && e.code === "account_unverified",
    );
    assert.equal(f.requests.length, before);
  });
}

async function unverified(f: Fixture, chat: Chat) {
  const before = f.requests.length;
  await assert.rejects(
    send(f, chat),
    (e) => e instanceof AdmissionFailure && e.code === "account_unverified",
  );
  assert.equal(f.requests.length - before, 0);
  await send(f, chat, true);
  assert.equal(f.requests.length - before, 1);
}

test("A moved pin beats a live choice; a signed-out choice requires selection", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  await signIn(f, "account-b");
  const entry = await f.stored();
  for (const slot of entry.accounts) if (slot.name !== "account-a") slot.signedOut = true;
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
  await assert.rejects(send(f, { turns: [] }), /\/accounts/);
  assert.deepEqual(f.accounts, []);
  const { inventory } = await import("../src/accounts.ts");
  const list = await inventory(await runtime(f), request(f));
  assert.ok(await list.rows[0]?.select());
  await send(f, { turns: [] });
  await f.store("account-a");
  await signIn(f, "account-a");
  const moved = await f.stored();
  moved.pinned = "account-b";
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: moved }));
  await send(f, { turns: [] });
  assert.deepEqual(f.accounts, ["account-a", "account-b"]);
});

test("Cancelled login writes no account choice", async (t) => {
  const f = await oauthProvider(t);
  const stop = new AbortController();
  const home = join(f.root, "empty");
  await assert.rejects(
    login(oauthId, false, AbortSignal.any([limit(), stop.signal]), home, {
      async prompt() {
        return assert.fail("Unexpected prompt");
      },
      notify(event) {
        if (event.type === "auth_url") stop.abort();
      },
    }),
    { name: "AbortError" },
  );
  await assert.rejects(stat(join(home, "accounts.json")), { code: "ENOENT" });
});

test("Signing in twice to the same account renews the sign-in generation", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  await identify(f, "account-a");
  const { saveAccount } = await import("../src/auth.ts");
  const rt = await runtime(f);
  const receipt = { provider: oauthId, slot: "account-a" };
  await saveAccount(rt, f.ws.home, receipt);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "expired";
  await assert.rejects(send(f, chat), /401/);
  const row = pendingTurn(chat);
  const before = row.binding;
  assert.ok(before?.stamp);
  await saveAccount(rt, f.ws.home, receipt);
  f.behavior.mode = "answer";
  const answer = await send(f, chat, false, row.id);
  assert.ok(answer.binding?.stamp);
  assert.notEqual(answer.binding.stamp, before.stamp);
  assert.equal(answer.binding.slot, before.slot);
  assert.deepEqual(f.accounts, ["account-a", "account-a"]);
});

test("A new sign-in generation alone invalidates anonymous history with the same credential", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const chat: Chat = { turns: [] };
  await send(f, chat);
  const { saveAccount } = await import("../src/auth.ts");
  const rt = await runtime(f);
  await saveAccount(rt, f.ws.home, { provider: oauthId, slot: "account-a" });
  await unverified(f, chat);
});

test("Account owner: both version-one formats keep choices without trusting unbound names", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  await identify(f, "account-a");
  const { inventory } = await import("../src/accounts.ts");
  const rt = await runtime(f);
  const options = { ...request(f), interactive: true };
  const list = await inventory(rt, options);
  const second = list.rows[1];
  assert.ok(second && (await second.select()));
  const data = JSON.parse(await readFile(choice(f), "utf8"));
  for (const entry of Object.values<{ owner?: string }>(data.accounts)) delete entry.owner;
  for (const old of [
    { version: 1, accounts: data.accounts },
    { ...data, labels: { [second.id]: { name: "Former", seen: "2000-01-01" } } },
  ]) {
    await writeFile(choice(f), JSON.stringify(old));
    const current = await inventory(rt, options);
    assert.ok(current.rows[1]?.active);
    assert.doesNotMatch(current.rows[1].label, /Former|2000-01-01/);
    await send(f, { turns: [] });
  }
  assert.deepEqual(f.accounts, ["account-b", "account-b"]);
});
test("Account owner: a replacement key cannot inherit a remembered name on provider login rotation", async (t) => {
  const f = await provider(t);
  const { inventory } = await import("../src/accounts.ts");
  const { runtime } = await import("../src/model-runtime.ts");
  const options = { ...request(f), provider: "fixture", interactive: true };
  const store = (loginId: string, key: string) =>
    writeFile(
      authFile(f),
      JSON.stringify({
        fixture: {
          type: "api_key",
          loginId,
          key,
          accounts: [
            { name: "first", key },
            { name: "second", key: "stable" },
          ],
        },
      }),
    );
  await store("original", f.secret);
  const rt = await runtime(limit());
  const initial = await inventory(rt, options);
  assert.ok(await initial.rows[0]?.rename("Former"));
  assert.ok(await initial.rows[1]?.rename("Sibling"));
  assert.match((await inventory(rt, options)).rows[0]?.label ?? "", /Former/);
  await store("rotated", "replacement");
  const current = await inventory(rt, options);
  assert.ok(current.rows[0] && current.rows[1]);
  assert.doesNotMatch(current.rows[0].label, /Former/);
  assert.match(current.rows[1].label, /Sibling/);
  assert.doesNotMatch(await readFile(choice(f), "utf8"), /Former/);
});
test("Account owner: a different anonymous login cannot keep a name or date", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const entry = await f.stored();
  entry.accounts[0].loginId = "initial";
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
  const { inventory } = await import("../src/accounts.ts");
  const rt = await runtime(f);
  const options = { ...request(f), interactive: true };
  const initial = (await inventory(rt, options)).rows[0];
  assert.ok(initial && (await initial.rename("Former")) && (await initial.select()));
  const data = JSON.parse(await readFile(choice(f), "utf8"));
  data.labels[initial.id].seen = "2000-01-01";
  await writeFile(choice(f), JSON.stringify(data));
  entry.accounts[0].loginId = "other";
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
  const current = await inventory(rt, options);
  assert.ok(current.rows[0] && !current.rows[0].active);
  assert.doesNotMatch(current.rows[0].label, /Former|2000-01-01/);
  assert.doesNotMatch(await readFile(choice(f), "utf8"), /Former|2000-01-01/);
});
test("Account repair: damaged names cannot hide a valid choice", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  await identify(f, "account-a");
  const { inventory } = await import("../src/accounts.ts");
  const rt = await runtime(f);
  const options = { ...request(f), interactive: true };
  const list = await inventory(rt, options);
  const second = list.rows[1];
  assert.ok(second && (await second.select()));
  assert.ok(await list.rows[0]?.rename("Personal"));
  const data = JSON.parse(await readFile(choice(f), "utf8"));
  data.labels[second.id].name = { bad: true };
  await writeFile(choice(f), JSON.stringify(data));
  const next = await inventory(rt, options);
  assert.ok(next.rows[1]?.active);
  assert.doesNotMatch(next.rows[1].label, /bad|object/);
  assert.ok(next.rows[0]?.label.includes("Personal"));
  await send(f, { turns: [] });
  assert.deepEqual(f.accounts, ["account-b"]);
});
test("Invalid account choices block sending until the next login repairs them", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  for (const text of ["{", '{"version":1,"accounts":{"x":{"slot":"plaintext"}}}']) {
    await writeFile(choice(f), text);
    await assert.rejects(send(f, { turns: [] }), {
      message: "accounts.json is invalid. Sign in again with /login.",
    });
    assert.equal(f.requests.length, 0);
  }
  await signIn(f, "account-b");
  await send(f, { turns: [] });
  assert.deepEqual(f.accounts, ["account-b"]);
});

test("OAuth identity survives restart but a sibling with the same login cannot receive history", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  await identify(f, "account-a");
  const chat: Chat = { turns: [] };
  await send(f, chat);
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  restored.binding = { ...restored.binding, process: "previous" };
  await send(f, restored);
  assert.deepEqual(f.accounts, ["account-a", "account-a"]);
  await identify(f, "account-b");
  await refused(f, restored);
});

test("Resuming a pending turn checks the restored completed conversation separately", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  await identify(f, "account-a");
  const chat: Chat = { turns: [] };
  f.behavior.mode = "unavailable";
  await assert.rejects(send(f, chat), /503/);
  const { id } = pendingTurn(chat);
  await identify(f, "account-b");
  f.behavior.mode = "answer";
  await send(f, chat);
  assert.ok(chat.id);
  await identify(f, "account-a");
  const restored = await restoreChat(f.ws, chat.id, limit());
  assert.equal(restored.turns.length, 1);
  await refused(f, restored, id);
});

test("Anonymous OAuth renewal survives a failed model request", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const chat: Chat = { turns: [] };
  await send(f, chat);
  const entry = await f.stored();
  entry.expires = 1;
  entry.accounts[0].expires = 1;
  await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
  f.behavior.mode = "unavailable";
  await assert.rejects(send(f, chat), /503/);
  assert.deepEqual(f.refreshes, ["account-a"]);
  f.behavior.mode = "answer";
  await converse(f.ws, chat, "next question", { signal: limit() });
  assert.deepEqual(f.accounts, ["account-a", "account-a", "account-a"]);
});

for (const identified of [false, true]) {
  test(`OAuth history continues through renewal and restore (identity: ${identified})`, async (t) => {
    const f = await oauthProvider(t);
    await f.store("account-a");
    if (identified) await identify(f, "account-a");
    const chat: Chat = { turns: [] };
    await send(f, chat);
    const entry = await f.stored();
    entry.expires = 1;
    entry.accounts[0].expires = 1;
    await writeFile(authFile(f), JSON.stringify({ [oauthId]: entry }));
    await send(f, chat);
    assert.ok(chat.id);
    await send(f, await restoreChat(f.ws, chat.id, limit()));
    assert.deepEqual(f.accounts, ["account-a", "account-a", "account-a"]);
    assert.deepEqual(f.refreshes, ["account-a"]);
  });
}

for (const change of ["restart", "external replacement", "missing binding"]) {
  test(`Anonymous OAuth continues after ata refresh but needs confirmation after ${change}`, async (t) => {
    const f = await oauthProvider(t);
    await f.store("account-a", ["account-a"]);
    const chat: Chat = { turns: [] };
    await send(f, chat);
    await send(f, chat);
    assert.deepEqual(f.accounts, ["account-a", "account-a"]);
    assert.deepEqual(f.refreshes, ["account-a"]);
    if (change === "restart") chat.binding = { ...chat.binding, process: "previous" };
    if (change === "external replacement") await f.store("account-a");
    if (change === "missing binding") delete chat.binding;
    await unverified(f, chat);
  });
}

test("Confirming a side chat after anonymous replacement does not authorize the main chat", async (t) => {
  const f = await oauthProvider(t);
  await f.store("account-a");
  const main: Chat = { turns: [] };
  await send(f, main);
  await f.store("account-a");
  const side: Chat = { turns: [] };
  const ask = (confirmed: boolean) =>
    converse(f.ws, side, query, {
      background: main.turns,
      signal: limit(),
      confirmed,
    });
  await assert.rejects(
    ask(false),
    (e) => e instanceof AdmissionFailure && e.code === "account_unverified",
  );
  assert.equal(f.requests.length, 1);
  await ask(true);
  await ask(false);
  assert.equal(f.requests.length, 3);
  await unverified(f, main);
});

test("A restored API key needs both slot and login, even with a shared login ID", async (t) => {
  const f = await provider(t);
  const entry = {
    type: "api_key",
    key: f.secret,
    loginId: "shared",
    pinned: "first",
    accounts: [
      { name: "first", key: f.secret },
      { name: "second", key: "different" },
    ],
  };
  const store = () => writeFile(authFile(f), JSON.stringify({ fixture: entry }));
  await store();
  await selectFirstKey(f.ws.home);
  const chat: Chat = { turns: [] };
  await send(f, chat);
  assert.ok(chat.id);
  const restored = await restoreChat(f.ws, chat.id, limit());
  restored.binding = { ...restored.binding, account: "previous", process: "previous" };
  await send(f, restored);
  assert.deepEqual(f.authorized, [true, true]);
  entry.pinned = "second";
  await store();
  await refused(f, restored);
  restored.binding = { ...restored.binding, process: "previous" };
  await refused(f, restored);
});

for (const source of ["environment", "models.json"]) {
  test(`${source} key continues only in process with the same key`, async (t) => {
    const f = await provider(t);
    await writeFile(authFile(f), "{}");
    const path = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
    const models = JSON.parse(await readFile(path, "utf8"));
    if (source === "environment") {
      process.env.ATA_SYNTHETIC_KEY = f.secret;
      t.after(() => {
        delete process.env.ATA_SYNTHETIC_KEY;
      });
    }
    models.providers.fixture.apiKey = source === "environment" ? "$ATA_SYNTHETIC_KEY" : f.secret;
    await writeFile(path, JSON.stringify(models));
    const chat: Chat = { turns: [] };
    await send(f, chat);
    await send(f, chat);
    assert.deepEqual(f.authorized, [true, true]);
    if (source === "environment") {
      chat.binding = { ...chat.binding, process: "previous" };
      await unverified(f, chat);
    } else {
      models.providers.fixture.apiKey = "replacement";
      await writeFile(path, JSON.stringify(models));
      await refused(f, chat);
    }
  });
}
