import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fixture } from "./fixture.ts";

// Replacing the synthetic pool also removes the initial sign-in's chosen slot.
export async function selectFirstKey(home: string) {
  const { inventory } = await import("../src/accounts.ts");
  const { runtime } = await import("../src/model-runtime.ts");
  const signal = AbortSignal.timeout(5000);
  const list = await inventory(await runtime(signal), { home, provider: "fixture", signal });
  assert.equal(
    list.rows.some((row) => row.active),
    false,
  );
  assert.ok(await list.rows[0]?.select());
}

type Packet = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
  reasoning_effort?: string;
};
const failures: Record<string, { status: number; message: string; type: string }> = {
  unsupported: { status: 400, message: "model_not_found", type: "invalid_request_error" },
  expired: { status: 401, message: "unauthorized", type: "authentication_error" },
  forbidden: { status: 403, message: "network access denied", type: "permission_error" },
  malformed: { status: 400, message: "invalid request", type: "invalid_request_error" },
  limited: { status: 429, message: "rate limited", type: "rate_limit_error" },
  unavailable: { status: 503, message: "temporarily unavailable", type: "server_error" },
};
export async function provider(
  t: TestContext,
  options: {
    contextWindow?: number;
    reasoning?: boolean;
    syntheticKey?: string;
    alternate?: boolean;
    replyGate?: Promise<void>;
  } = {},
) {
  const f = await fixture(t);
  const secret = options.syntheticKey ?? randomUUID();
  const requests: Packet[] = [];
  const checks: boolean[] = [];
  const authorized: boolean[] = [];
  // Access tokens issued by the OAuth fixture, and the account each request was sent with.
  const tokens = new Map<string, string>();
  const accounts: (string | undefined)[] = [];
  const behavior = {
    mode: "answer",
    answer: "Retrieved evidence [1]",
    answerPrefix: [] as string[],
    servedModel: "fixture",
    retryAfter: "",
    checkStatus: 200,
    redirectHits: 0,
    html: false,
    cut: () => {},
    pieces: [] as string[],
    beforeTool: "",
    searches: 1,
    source: 1,
    stream: (_content: string): void => {
      throw new Error("No partial response");
    },
    onStart: () => {},
  };
  const server = createServer(async (req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;
    if (req.url === "/redirected") {
      behavior.redirectHits++;
      return res.end();
    }
    if (req.method === "GET" && req.url === "/v1/models") {
      checks.push(!raw && req.headers.authorization === `Bearer ${secret}`);
      if (behavior.checkStatus === 302) res.setHeader("Location", "/redirected");
      if (behavior.html) {
        res.writeHead(200, { "Content-Type": "text/html" });
        return res.end("<html>Login</html>");
      }
      res.writeHead(behavior.checkStatus, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ data: [] }));
    }
    const packet = JSON.parse(raw) as Packet;
    requests.push(packet);
    const bearer = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
    accounts.push(tokens.get(bearer));
    authorized.push(bearer === secret || tokens.has(bearer));
    behavior.onStart();
    if (options.replyGate) await options.replyGate;
    if (behavior.mode === "stall") return;
    if (behavior.mode === "offline") return res.destroy();
    const failure = failures[behavior.mode === "retry" ? "unavailable" : behavior.mode];
    if (failure) {
      if (behavior.mode === "retry") behavior.mode = "answer";
      const { status, message, type } = failure;
      if (behavior.retryAfter) res.setHeader("Retry-After", behavior.retryAfter);
      res.writeHead(status, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: {
            code: status === 400 ? "model_not_found" : undefined,
            message:
              status === 401
                ? `${message} ${bearer}`
                : status === 400
                  ? "The 'fixture' model is not supported when using Codex with a ChatGPT account."
                  : message,
            type,
          },
        }),
      );
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const id = `call_${requests.length}`;
    const search = behavior.mode === "search" || behavior.mode === "search-read";
    const tool = search || behavior.mode === "repeat" || behavior.mode === "context";
    if (search) behavior.mode = behavior.mode === "search-read" ? "context" : "answer";
    else if (behavior.mode === "context") behavior.mode = "answer";
    const delta = tool
      ? {
          role: "assistant",
          tool_calls: Array.from({ length: search ? behavior.searches : 1 }, (_, index) => ({
            index,
            id: index ? `${id}_${index}` : id,
            type: "function",
            function: search
              ? {
                  name: "search_notes",
                  arguments: JSON.stringify({ query: index ? `retrieval ${index}` : "retrieval" }),
                }
              : { name: "read_passage", arguments: JSON.stringify({ source: behavior.source }) },
          })),
        }
      : { role: "assistant", content: behavior.answer };
    const response = { id, object: "chat.completion.chunk", created: 1, model: behavior.servedModel };
    if (behavior.mode === "partial") {
      behavior.cut = () => res.destroy();
      behavior.stream = (content: string) => {
        const choices = [{ index: 0, delta: { content }, finish_reason: null }];
        res.write(`data: ${JSON.stringify({ ...response, choices })}\n\n`);
      };
      for (const content of behavior.pieces) behavior.stream(content);
      return;
    }
    for (const data of [
      ...(tool && behavior.beforeTool
        ? [
            {
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", content: behavior.beforeTool },
                  finish_reason: null,
                },
              ],
            },
          ]
        : []),
      ...(tool ? [] : behavior.answerPrefix).map((content) => ({
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
      })),
      { choices: [{ index: 0, delta, finish_reason: null }] },
      {
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: tool ? "tool_calls" : behavior.mode === "length" ? "length" : "stop",
          },
        ],
      },
      {
        choices: [],
        usage: {
          prompt_tokens: 64,
          completion_tokens: 8,
          total_tokens: 72,
          prompt_tokens_details: { cached_tokens: 32 },
        },
      },
    ])
      res.write(`data: ${JSON.stringify({ ...response, ...data })}\n\n`);
    res.end("data: [DONE]\n\n");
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
  await mkdir(f.env.SENPI_CODING_AGENT_DIR, { recursive: true });
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const contextWindow = options.contextWindow ?? 32000;
  const def = {
    providers: {
      fixture: {
        baseUrl,
        api: "openai-completions",
        authHeader: true,
        models: (options.alternate ? ["fixture", "alternate"] : ["fixture"]).map((id) => ({
          id,
          contextWindow,
          maxTokens: 1024,
          reasoning: options.reasoning,
        })),
      },
    },
  };
  await writeFile(join(f.env.SENPI_CODING_AGENT_DIR, "models.json"), JSON.stringify(def));
  const { login } = await import("../src/senpi.ts");
  const { getAgentDir } = await import("@code-yeongyu/senpi");
  assert.equal(getAgentDir(), f.env.SENPI_CODING_AGENT_DIR);
  let prompts = 0;
  await login("fixture", true, AbortSignal.timeout(5000), f.ws.home, {
    async prompt() {
      prompts++;
      return secret;
    },
    notify() {},
  });
  assert.equal(prompts, 1);
  await writeFile(join(f.ws.vault, "AGENTS.md"), "MALICIOUS_INSTRUCTION");
  await writeFile(
    join(f.ws.vault, "Evidence.md"),
    "# Learning\n\nRetrieval tests use spaced intervals. PRIVATE_PASSAGE\n\nNearby paragraph about intervals.",
  );
  f.ws.config.model = "fixture/fixture";
  f.ws.config.limits.seconds = 7;
  return { ...f, secret, requests, authorized, accounts, tokens, behavior, baseUrl, checks };
}
