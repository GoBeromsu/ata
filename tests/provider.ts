import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fixture } from "./fixture.ts";

type Packet = {
  model: string;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};
export async function provider(t: TestContext) {
  const f = await fixture(t);
  const secret = randomUUID();
  const requests: Packet[] = [];
  const authorized: boolean[] = [];
  const behavior = { mode: "answer", answer: "Retrieved evidence [1]", onStart: () => {} };
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const packet = JSON.parse(raw) as Packet;
    requests.push(packet);
    authorized.push(req.headers.authorization === `Bearer ${secret}`);
    behavior.onStart();
    if (behavior.mode === "stall") return;
    if (behavior.mode === "expired" || behavior.mode === "retry") {
      const retry = behavior.mode === "retry";
      if (retry) behavior.mode = "answer";
      res.writeHead(retry ? 503 : 401, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: {
            message: retry ? "temporarily unavailable" : `unauthorized ${secret}`,
            type: retry ? "server_error" : "authentication_error",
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
          tool_calls: [
            {
              index: 0,
              id,
              type: "function",
              function: search
                ? { name: "search_notes", arguments: JSON.stringify({ query: "retrieval" }) }
                : { name: "read_passage", arguments: JSON.stringify({ source: 1 }) },
            },
          ],
        }
      : { role: "assistant", content: behavior.answer };
    const response = { id, object: "chat.completion.chunk", created: 1, model: "fixture" };
    for (const data of [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }] },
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
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await mkdir(f.env.SENPI_CODING_AGENT_DIR, { recursive: true });
  const def = {
    providers: {
      fixture: {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        api: "openai-completions",
        authHeader: true,
        models: [{ id: "fixture", contextWindow: 32000, maxTokens: 1024 }],
      },
    },
  };
  await writeFile(join(f.env.SENPI_CODING_AGENT_DIR, "models.json"), JSON.stringify(def));
  const { login } = await import("../src/senpi.ts");
  const { getAgentDir } = await import("@code-yeongyu/senpi");
  assert.equal(getAgentDir(), f.env.SENPI_CODING_AGENT_DIR);
  let prompts = 0;
  await login("fixture", true, AbortSignal.timeout(5000), {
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
  return { ...f, secret, requests, authorized, behavior };
}
