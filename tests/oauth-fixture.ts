import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { ModelRuntime } from "@code-yeongyu/senpi";
import { OAuthReauthorizationRequiredError } from "@earendil-works/pi-ai/utils/oauth-refresh-error";
import { provider } from "./provider.ts";

export const oauthId = "fixture-oauth";
export type Account = "account-a" | "account-b";
const farFuture = Date.UTC(2100, 0, 1);

/** Counts browser launches instead of performing them. Every other child process runs unchanged. */
export function interceptBrowser(t: TestContext) {
  const browser = { opened: [] as string[], fail: false };
  const original = childProcess.execFile;
  const run = promisify(original);
  const opener = (file: string) => /(^|\/)(xdg-)?open$/.test(file);
  const launch = (url: string) => {
    browser.opened.push(url);
    if (browser.fail) throw new Error("Synthetic browser failure");
    return { stdout: "", stderr: "" };
  };
  const replacement = (file: string, ...rest: unknown[]) => {
    if (opener(file)) throw new Error("Only promisified browser launches are intercepted");
    return Reflect.apply(original, childProcess, [file, ...rest]);
  };
  Object.defineProperty(replacement, promisify.custom, {
    value: (file: string, args: string[], options: object) =>
      opener(file) ? (async () => launch(args[0] ?? ""))() : run(file, args, options),
  });
  childProcess.execFile = replacement as typeof original;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  });
  return browser;
}

/**
 * Adds a synthetic OAuth provider to every runtime ata creates in this process.
 * The authorization server is a loopback fixture; it does not reproduce a vendor's own sign-in.
 */
export async function oauthProvider(t: TestContext, options?: Parameters<typeof provider>[1]) {
  const f = await provider(t, options);
  const refreshes: Account[] = [];
  const refused = new Set<Account>();
  const grants = new Map<string, Account>();
  const issue = (account: Account, expires = farFuture) => {
    const access = `access-${randomUUID()}`;
    const refresh = `refresh-${randomUUID()}`;
    f.tokens.set(access, account);
    grants.set(refresh, account);
    return { access, refresh, expires };
  };

  const callbacks = new Map<string, (account: Account) => void>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/callback") {
      const finish = callbacks.get(url.searchParams.get("state") ?? "");
      res.writeHead(finish ? 200 : 400).end();
      return finish?.(url.searchParams.get("account") as Account);
    }
    let refresh = "";
    for await (const chunk of req) refresh += chunk;
    const account = grants.get(refresh);
    if (account) refreshes.push(account);
    if (!account || refused.has(account)) return res.writeHead(401).end();
    grants.delete(refresh);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(issue(account)));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  f.cleanup.defer(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;

  const create = ModelRuntime.create.bind(ModelRuntime);
  t.mock.method(ModelRuntime, "create", async (config?: Parameters<typeof create>[0]) => {
    const runtime = await create(config);
    await runtime.registerProvider(oauthId, {
      name: "Fixture OAuth",
      baseUrl: f.baseUrl,
      api: "openai-completions",
      authHeader: true,
      models: [
        {
          id: "fixture",
          name: "Fixture",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          reasoning: options?.reasoning ?? false,
          contextWindow: options?.contextWindow ?? 32000,
          maxTokens: 1024,
        },
      ],
      oauth: {
        name: "Fixture OAuth",
        async login({ onAuth, onProgress, signal }) {
          const state = randomUUID();
          const { promise, resolve, reject } = Promise.withResolvers<Account>();
          const abort = () => reject(signal?.reason);
          signal?.addEventListener("abort", abort, { once: true });
          callbacks.set(state, resolve);
          try {
            signal?.throwIfAborted();
            const url = new URL("https://login.fixture.invalid/authorize");
            url.searchParams.set("state", state);
            url.searchParams.set("redirect_uri", `${origin}/callback`);
            onAuth({ url: url.href });
            onProgress?.("Waiting for the synthetic callback");
            return issue(await promise);
          } finally {
            callbacks.delete(state);
            signal?.removeEventListener("abort", abort);
          }
        },
        async refreshToken({ refresh }, signal) {
          const res = await fetch(`${origin}/token`, { method: "POST", body: refresh, signal });
          if (res.status === 401) throw new OAuthReauthorizationRequiredError("invalid_grant", 401);
          assert.equal(res.status, 200);
          return (await res.json()) as ReturnType<typeof issue>;
        },
        getApiKey: ({ access }) => access,
      },
    });
    return runtime;
  });

  const authPath = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const readAuth = async () => JSON.parse(await readFile(authPath, "utf8"));
  f.ws.config.model = `${oauthId}/fixture`;
  return {
    ...f,
    /** Accounts whose refresh token reached the token endpoint, in order. */
    refreshes,
    /** Accounts whose refresh the token endpoint answers with 401. */
    refused,
    /** Plays the browser: follows the authorization URL back to the loopback callback. */
    async approve(authUrl: string, account: Account) {
      const { searchParams } = new URL(authUrl);
      const callback = new URL(searchParams.get("redirect_uri") ?? "");
      callback.searchParams.set("state", searchParams.get("state") ?? "");
      callback.searchParams.set("account", account);
      return (await fetch(callback)).status;
    },
    /** Stores both synthetic accounts with one pinned; only the accounts in `expired` need a refresh. */
    async store(pinned: Account, expired: Account[] = []) {
      const slots = (["account-a", "account-b"] as const).map((name) => ({
        name,
        source: "login",
        ...issue(name, expired.includes(name) ? 1 : farFuture),
      }));
      const flat = slots.find((slot) => slot.name === pinned);
      assert.ok(flat);
      const { access, refresh, expires } = flat;
      const entry = { type: "oauth", access, refresh, expires, accounts: slots, pinned };
      await writeFile(authPath, JSON.stringify({ ...(await readAuth()), [oauthId]: entry }), {
        mode: 0o600,
      });
    },
    /** The stored provider entry, for asserting on pins and slots. */
    async stored() {
      return (await readAuth())[oauthId];
    },
  };
}
