import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { ModelRuntime } from "@code-yeongyu/senpi";
import type { Workspace } from "../src/config.ts";
import { type Effort, login, loginOptions, replyText, respond } from "../src/senpi.ts";
import { openLogin } from "../src/terminal/library.ts";
import { type Account, interceptBrowser, oauthId, oauthProvider } from "./oauth-fixture.ts";
import { provider } from "./provider.ts";

const limit = () => AbortSignal.timeout(12000);

async function ask(ws: Workspace, thinking?: Effort) {
  let percent: number | undefined;
  const reply = await respond(ws, {
    mode: "chat",
    query: "합성 질문 A",
    model: ws.config.model ?? "",
    items: [],
    signal: limit(),
    thinking,
    onContext: (value) => {
      percent = value;
    },
  });
  return { text: replyText(reply), percent };
}

async function signIn(f: Awaited<ReturnType<typeof oauthProvider>>, account: Account) {
  const events: string[] = [];
  const link = Promise.withResolvers<string>();
  const done = login(oauthId, false, limit(), f.ws.home, {
    async prompt() {
      throw new Error("The OAuth flow must not ask for a key");
    },
    notify(event) {
      events.push(event.type);
      if (event.type === "auth_url") link.resolve(event.url);
    },
  });
  const url = await Promise.race([link.promise, done.then(() => assert.fail("No sign-in link"))]);
  assert.equal(await f.approve(url, account), 200);
  assert.deepEqual(await done, { provider: oauthId, authenticated: true });
  return { events, url };
}

async function synthetic(t: TestContext, options?: Parameters<typeof provider>[1]) {
  const f = await oauthProvider(t, options);
  f.behavior.answer = "합성 답변 A";
  return f;
}

test("API key and OAuth are separate methods and each carries its own credential", async (t) => {
  const f = await synthetic(t);
  const methods = (await loginOptions(limit())).filter((m) => m.provider.startsWith("fixture"));
  assert.deepEqual(
    methods.map((m) => [m.provider, m.apiKey]),
    [
      [oauthId, false],
      ["fixture", true],
    ],
  );
  await signIn(f, "account-a");
  assert.equal((await ask(f.ws)).text, "합성 답변 A");
  f.ws.config.model = "fixture/fixture";
  assert.equal((await ask(f.ws)).text, "합성 답변 A");
  assert.deepEqual(f.accounts, ["account-a", undefined]);
  assert.deepEqual(f.authorized, [true, true]);
});

test("OAuth emits its link, then progress, and only a matching callback completes it", async (t) => {
  const f = await synthetic(t);
  const network = t.mock.method(globalThis, "fetch");
  const { events, url } = await signIn(f, "account-b");
  assert.deepEqual(events, ["auth_url", "progress"]);
  assert.equal(await f.approve(url, "account-a"), 400);
  assert.ok(
    network.mock.calls.every((c) => new URL(String(c.arguments[0])).hostname === "127.0.0.1"),
    "sign-in must stay on loopback",
  );
  await ask(f.ws);
  assert.deepEqual(f.accounts, ["account-b"]);
});

test("Browser launches are counted without opening one, and can fail", async (t) => {
  const browser = interceptBrowser(t);
  const url = new URL("https://login.fixture.invalid/authorize");
  await openLogin(url, limit());
  browser.fail = true;
  await assert.rejects(openLogin(url, limit()), /Unable to open a browser/);
  assert.deepEqual(browser.opened, [url.href, url.href]);
});

test("The pinned account serves requests and only an expired one is refreshed", async (t) => {
  const f = await synthetic(t);
  await f.store("account-b");
  await ask(f.ws);
  assert.deepEqual(f.refreshes, []);
  await f.store("account-a", ["account-a"]);
  await ask(f.ws);
  assert.deepEqual(f.refreshes, ["account-a"]);
  assert.deepEqual(f.accounts, ["account-b", "account-a"]);
});

test("A refused refresh of the pinned account stops before the model request", async (t) => {
  const f = await synthetic(t);
  await f.store("account-a", ["account-a"]);
  f.refused.add("account-a");
  await assert.rejects(ask(f.ws), /ata login fixture-oauth/);
  assert.deepEqual(f.refreshes, ["account-a"]);
  assert.equal(f.requests.length, 0);
  assert.equal((await f.stored()).pinned, "account-a");
});

test("A 401 from the model tries the other account without a refresh, unlike a refused refresh", async (t) => {
  const f = await synthetic(t);
  await f.store("account-a");
  f.behavior.mode = "expired";
  await assert.rejects(ask(f.ws), /ata login fixture-oauth/);
  assert.deepEqual(f.accounts, ["account-a", "account-b"]);
  assert.deepEqual(f.refreshes, []);
});

for (const [mode, status] of [
  ["limited", 429],
  ["unavailable", 503],
] as const)
  test(`A persistent ${status} fails the turn after one retry`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = mode;
    const statuses: number[] = [];
    const send = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      const res = await send(...args);
      statuses.push(res.status);
      return res;
    });
    await assert.rejects(ask(f.ws), /No complete response from fixture/);
    assert.deepEqual(statuses, [status, status]);
    assert.equal(f.requests.length, 2);
  });

test("The configured context window reaches ata's usage report", async (t) => {
  const percents = [];
  for (const contextWindow of [32000, 64000]) {
    const f = await provider(t, { contextWindow });
    f.behavior.answer = "합성 답변 A";
    percents.push((await ask(f.ws)).percent);
  }
  const [small, large] = percents;
  assert.ok(small && large);
  assert.ok(Math.abs(small / large - 2) < 0.01);
});

test("The requested effort reaches the wire only for a reasoning model", async (t) => {
  for (const reasoning of [true, false]) {
    const f = await provider(t, { reasoning });
    f.behavior.answer = "합성 답변 A";
    await ask(f.ws, "low");
    await ask(f.ws, "high");
    assert.deepEqual(
      f.requests.map((r) => r.reasoning_effort),
      reasoning ? ["low", "high"] : [undefined, undefined],
    );
  }
});

test("The served model can differ from the requested one", async (t) => {
  const f = await provider(t);
  f.behavior.servedModel = "fixture-served";
  const runtime = await ModelRuntime.create({
    agentDir: f.env.SENPI_CODING_AGENT_DIR,
    authPath: `${f.env.SENPI_CODING_AGENT_DIR}/auth.json`,
    modelsPath: `${f.env.SENPI_CODING_AGENT_DIR}/models.json`,
  });
  const model = runtime.getModel("fixture", "fixture");
  assert.ok(model);
  const reply = await runtime.completeSimple(
    model,
    { messages: [{ role: "user", content: "합성 질문 A", timestamp: 1 }] },
    { signal: limit() },
  );
  assert.equal(f.requests[0]?.model, "fixture");
  assert.equal(reply.model, "fixture");
  assert.equal(reply.responseModel, "fixture-served");
});
