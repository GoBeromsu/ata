// Execute in a disposable installation. Tests ONLY loopback with a synthetic streaming provider.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [kind, scenario = "normal"] = process.argv.slice(2);
const senpi = kind === "senpi";
const root = await mkdtemp(join(tmpdir(), "ata-policy-"));
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = root;
process.env.SENPI_CODING_AGENT_DIR = root;
const cwd = join(root, "workspace");
await mkdir(cwd);
await writeFile(join(cwd, "AGENTS.md"), "UNTRUSTED_AGENT_MARKER");
await writeFile(
  join(root, "pi-goal.json"),
  JSON.stringify({ continuationLimits: { automaticTurns: 1 } }),
);
const captured = [];
const systems = [];
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const parsed = JSON.parse(body);
  systems.push(
    JSON.stringify(parsed.messages?.filter((m) => m.role === "system" || m.role === "developer")),
  );
  captured.push({
    tools: parsed.tools?.map((t) => t.function?.name),
    model: parsed.model,
    external: body.includes("UNTRUSTED_AGENT_MARKER"),
    marker: body.includes("Evidence only"),
  });
  if (scenario === "stall") return;
  if (
    (scenario === "retry" && captured.length === 1) ||
    (scenario === "fallback" && parsed.model === "fixture")
  ) {
    res.writeHead(503, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({ error: { message: "temporarily unavailable", type: "server_error" } }),
    );
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  const reply = { id: "test", object: "chat.completion.chunk", created: 1, model: "fixture" };
  const tool = scenario === "repeat" && captured.length <= 4;
  for (const data of [
    {
      choices: [
        {
          index: 0,
          delta: tool
            ? {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_" + captured.length,
                    type: "function",
                    function: { name: "evidence", arguments: "{}" },
                  },
                ],
              }
            : { role: "assistant", content: "Evidence [1]" },
          finish_reason: null,
        },
      ],
    },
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
    res.write("data: " + JSON.stringify({ ...reply, ...data }) + "\n\n");
  res.end("data: [DONE]\n\n");
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const modelsPath = join(root, "models.json");
await writeFile(
  modelsPath,
  JSON.stringify({
    providers: {
      fixture: {
        baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
        api: "openai-completions",
        apiKey: "fixture",
        models: [
          { id: "fixture", contextWindow: 32000, maxTokens: 1000 },
          { id: "backup", contextWindow: 32000, maxTokens: 1000 },
        ],
      },
    },
  }),
);
const pkg = senpi ? "@code-yeongyu/senpi" : "@earendil-works/pi-coding-agent";
const { SessionManager, ModelRuntime, SettingsManager, DefaultResourceLoader, createAgentSession } =
  await import(pkg);
const modelRuntime = await ModelRuntime.create({
  authPath: join(root, "auth.json"),
  modelsPath,
  allowModelNetwork: false,
});
const sessionManager = SessionManager.create(cwd, join(root, "sessions"));
const goal = scenario === "goal";
const settingsManager = SettingsManager.inMemory({
  enabledBuiltinExtensions: senpi && goal ? ["goal"] : [],
  engineTurns: { maxPerUserInput: 1, maxToolFreePerMinute: 2 },
  turn_max_runtime_ms: scenario === "stall" ? 500 : 4000,
  retry: {
    enabled: scenario === "retry" || scenario === "fallback",
    maxRetries: 1,
    baseDelayMs: 25,
    modelFallback: scenario === "fallback",
    fallbackChains: { "fixture/fixture": ["fixture/backup"] },
    provider: { maxRetries: 0 },
  },
  cacheWarming: "off",
  compaction: { enabled: false },
});
const extra = !senpi && goal ? [resolve("node_modules/@narumitw/pi-goal/dist/index.ts")] : [];
const resourceLoader = new DefaultResourceLoader({
  cwd,
  agentDir: root,
  settingsManager,
  additionalExtensionPaths: extra,
  noExtensions: true,
  noSkills: true,
  noPromptTemplates: true,
  noContextFiles: true,
  noThemes: true,
  systemPrompt: "Evidence only",
});
let session;
let deadline;
try {
  await resourceLoader.reload();
  const allowed = [
    "evidence",
    ...(goal
      ? senpi
        ? ["get_goal", "update_goal", "create_goal"]
        : ["goal_complete", "goal_wait", "goal_blocked"]
      : []),
  ];
  const model = modelRuntime.getModel("fixture", "fixture");
  assert.ok(model);
  const result = await createAgentSession({
    cwd,
    agentDir: root,
    settingsManager,
    modelRuntime,
    sessionManager,
    model,
    resourceLoader,
    tools: allowed,
    customTools: [
      {
        name: "evidence",
        description: "Read",
        label: "Read",
        parameters: { type: "object", properties: {} },
        async execute() {
          return { content: [{ type: "text", text: "passage" }], details: {} };
        },
      },
    ],
  });
  session = result.session;
  const events = [];
  session.subscribe((event) => {
    events.push(event.type);
  });
  await session.bindExtensions({});
  const commands = session.extensionRunner.getRegisteredCommands().map((c) => c.name);
  const active = session.getActiveToolNames();
  const callable = session.getCallableToolNames?.() ?? active;
  const extensions = resourceLoader.getExtensions();
  console.log(
    JSON.stringify({
      kind,
      scenario,
      active,
      callable,
      commands,
      extensions: extensions.extensions.length,
      loadErrors: extensions.errors.length,
    }),
  );
  assert.ok(active.every((name) => allowed.includes(name)));
  assert.ok(callable.every((name) => allowed.includes(name)));
  if (goal) assert.ok(commands.includes("goal"));
  let guard = false;
  const started = performance.now();
  deadline = setTimeout(
    () => {
      guard = true;
      void session.abort();
    },
    scenario === "stall" ? 1900 : 6000,
  );
  try {
    await session.prompt(goal ? "/goal Find evidence" : "Find evidence");
    if (goal) await delay(550);
  } catch (e) {
    console.log("prompt failure", e.name, String(e.message).slice(0, 100));
  }
  const stats = await session.getSessionStats();
  console.log(
    JSON.stringify({
      prefixLengths: systems.map((s) => s.length),
      stable: new Set(systems).size === 1,
      captured,
      events: events.filter((t) => /abort|deadline|turn_end|retry|limit|settled/.test(t)).slice(0, 18),
      tokens: stats.tokens,
      guard,
      ms: Math.round(performance.now() - started),
    }),
  );
  assert.ok(captured.every((row) => !row.external && row.tools?.every((n) => allowed.includes(n))));
  assert.ok(captured.length);
} finally {
  clearTimeout(deadline);
  await session?.abort();
  await session?.dispose();
  await session?.whenToolChildClosed?.();
  await modelRuntime.settleCredentialWrites?.();
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
}
