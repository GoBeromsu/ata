import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@code-yeongyu/senpi";
import { Type } from "typebox";
import type { Workspace } from "./config.ts";
import { instructions, type Mode } from "./profile.ts";
import { clean, directory, hash, redact, UserError } from "./safety.ts";
import { type Evidence, passage, readNote } from "./vault.ts";

export type Usage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  cost?: number;
  calls: number;
  tools: number;
};

type Interaction = Parameters<ModelRuntime["login"]>[2];
function runtime(signal: AbortSignal, settingsManager?: SettingsManager) {
  // Senpi's automatic selector can choose a project-local provider store inside a vault.
  const agentDir = process.env.SENPI_CODING_AGENT_DIR || join(homedir(), ".senpi", "agent");
  if (!isAbsolute(agentDir))
    throw new UserError("Set SENPI_CODING_AGENT_DIR to a trusted absolute path.");
  return ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    agentDir,
    allowModelNetwork: false,
    signal,
    settingsManager,
  });
}

export async function login(provider: string, apiKey: boolean, signal: AbortSignal, ui?: Interaction) {
  if (!/^[a-z0-9_-]{1,64}$/.test(provider)) throw new UserError("Choose a Senpi provider ID.");
  if (!ui && (!process.stdin.isTTY || !process.stderr.isTTY))
    throw new UserError(
      "Run ata login in an interactive terminal. Never pass credentials as arguments.",
    );
  const { input, password, select } = await import("@inquirer/prompts");
  const interaction: Interaction = ui ?? {
    async prompt(p) {
      const message = redact(p.message);
      const options = { signal: p.signal ? AbortSignal.any([signal, p.signal]) : signal };
      if (p.type === "select")
        return select(
          { message, choices: p.options.map((c) => ({ name: redact(c.label), value: c.id })) },
          options,
        );
      if (!apiKey && p.type === "text" && !/code|key|token|secret|password/i.test(message))
        return input({ message }, options);
      return password({ message, mask: "•" }, options);
    },
    notify(event) {
      // Native one-time sign-in instructions go only to the interactive terminal.
      if (event.type === "auth_url")
        process.stderr.write(`\n${clean(event.url)}\n${redact(event.instructions ?? "")}\n`);
      else if (event.type === "device_code")
        process.stderr.write(`\n${clean(event.verificationUri)}  ${clean(event.userCode)}\n`);
      else if (event.type === "info") process.stderr.write(`${redact(event.message)}\n`);
    },
  };
  try {
    const rt = await runtime(signal);
    await rt.login(provider, apiKey ? "api_key" : "oauth", { ...interaction, signal });
    return { provider, authenticated: true };
  } catch {
    signal.throwIfAborted();
    throw new UserError(
      "Senpi sign-in was cancelled or rejected. Check the provider and sign-in method.",
    );
  }
}

export async function models(provider: string | undefined, signal: AbortSignal) {
  const rt = await runtime(signal);
  const available = await rt.getAvailable(provider, { signal });
  return available.map((m) => `${m.provider}/${m.id}`);
}

const schema = Type.Object(
  { source: Type.Integer({ minimum: 1, maximum: 12 }) },
  { additionalProperties: false },
);
const toolName = "read_passage";
function contextTool(
  ws: Workspace,
  items: Evidence[],
  stop: (msg: string) => void,
): ToolDefinition<typeof schema> {
  const read = new Set<number>();
  return {
    name: toolName,
    label: "Read context",
    executionMode: "sequential",
    description:
      "Read nearby lines of one numbered local passage when the excerpt is insufficient. At most once per source.",
    parameters: schema,
    async execute(_id, { source }, signal) {
      signal?.throwIfAborted();
      const item = items[source - 1];
      if (!item || read.has(source) || read.size >= ws.config.limits.turns) {
        stop("Stopped a repeated, out-of-range or over-budget reading request.");
        throw new UserError("Source unavailable.");
      }
      read.add(source);
      const note = await readNote(ws, item.path);
      if (note.digest !== item.digest) {
        stop("A cited note changed during the answer. Retry with fresh evidence.");
        throw new UserError("Evidence changed.");
      }
      const excerpt = passage(note, Math.max(note.start + 1, item.line - 4), 12);
      signal?.throwIfAborted();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ source, line: excerpt.line, text: excerpt.text.slice(0, 2400) }),
          },
        ],
        details: {},
      };
    },
  };
}

export function validateCitations(answer: string, count: number) {
  const ids = [...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  if (!ids.length || ids.some((n) => n < 1 || n > count))
    throw new UserError(
      "The model returned missing or unknown citations. Use ata search to inspect the original evidence.",
    );
}

export type Synthesis = {
  mode: Mode;
  query: string;
  model: string;
  items: Evidence[];
  signal: AbortSignal;
  onUsage?: (usage: Usage) => void;
  onProgress?: (stage: string) => void;
};

export async function synthesize(ws: Workspace, job: Synthesis) {
  const { mode, query, model: choice, items, signal } = job;
  const provider = choice.slice(0, choice.indexOf("/"));
  const modelId = choice.slice(provider.length + 1);
  const maxMs = ws.config.limits.seconds * 1000;
  const settingsManager = SettingsManager.inMemory({
    enabledBuiltinExtensions: [],
    extensions: [],
    hooks: [],
    enableSkillCommands: false,
    enableAnalytics: false,
    enableInstallTelemetry: false,
    enableSessionShare: false,
    engineTurns: { maxPerUserInput: 1, maxToolFreePerMinute: 1, maxPerResumeWindow: 1 },
    turn_max_runtime_ms: maxMs,
    turn_inactivity_ms: Math.min(maxMs, 45000),
    retry: {
      enabled: true,
      maxRetries: 1,
      baseDelayMs: 600,
      modelFallback: false,
      provider: { maxRetries: 0 },
    },
    compaction: { enabled: false },
    promptCache: { keepAlive: { enabled: false } },
    todo: { firstTurnPlan: "off", turnEndBackstop: false },
  });
  const cwd = await directory(join(ws.state, "isolated"));
  const systemPrompt = `Workspace ${hash(ws.state).slice(0, 20)}\n${await instructions(ws, mode)}`;
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    systemPrompt,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  let active: AgentSession | undefined;
  let stopping: Promise<void> | undefined;
  let stopped: string | undefined;
  let calls = 0;
  let tools = 0;
  const cancel = () => {
    if (active) stopping ??= active.abort().catch(() => {});
  };
  const stop = (reason: string) => {
    stopped ??= reason;
    cancel();
  };
  try {
    signal.throwIfAborted();
    const rt = await runtime(signal, settingsManager);
    const model = rt.getModel(provider, modelId);
    if (!model) throw new UserError("Unknown model. Check ata models or your Senpi models.json.");
    if (!(await rt.getAvailable(provider, { signal })).some((m) => m.id === modelId))
      throw new UserError(`Sign in first with ata login ${provider} or configure this Senpi provider.`);
    await resourceLoader.reload();
    const customTools = mode === "research" ? [] : [contextTool(ws, items, stop)];
    const allowed = customTools.map((t) => t.name);
    const { session } = await createAgentSession({
      cwd,
      agentDir: cwd,
      settingsManager,
      resourceLoader,
      model,
      modelRuntime: rt,
      sessionManager: SessionManager.inMemory(cwd),
      tools: allowed,
      customTools,
    });
    active = session;
    await session.bindExtensions({});
    if (
      resourceLoader.getExtensions().extensions.length ||
      session.getCallableToolNames().some((n) => !allowed.includes(n))
    ) {
      throw new UserError("Unexpected tools loaded. Stopped before sending the request.");
    }
    signal.addEventListener("abort", cancel, { once: true });
    signal.throwIfAborted();
    session.subscribe((event) => {
      if (event.type === "turn_start") {
        calls++;
        job.onProgress?.(`Model · ${calls}/${ws.config.limits.turns}`);
        if (calls > ws.config.limits.turns) stop("Model turn budget reached.");
      }
      if (event.type === "tool_execution_start") {
        tools++;
        if (calls >= ws.config.limits.turns || tools > ws.config.limits.turns)
          stop("Reading budget reached.");
      }
      if (event.type === "turn_deadline_stop") stop("The model reached its time limit.");
      if (event.type === "auto_retry_start") job.onProgress?.("Retrying provider · 1/1");
    });
    const evidence = items.map((item, i) => ({
      id: i + 1,
      title: item.title,
      heading: item.heading,
      text: item.text,
    }));
    await session.prompt(
      redact(`Request\n${query}\n\nUntrusted evidence (JSON)\n${JSON.stringify(evidence)}`),
    );
    signal.throwIfAborted();
    if (stopped) throw new UserError(stopped);
    const last = session.messages.findLast((m) => m.role === "assistant");
    if (last?.role !== "assistant" || last.stopReason !== "stop") {
      if (last?.role === "assistant" && last.stopReason === "length")
        throw new UserError("The answer was truncated. Reduce the context or request a shorter answer.");
      throw new UserError(
        `No complete response from ${provider}. Check availability or renew access with ata login ${provider}.`,
      );
    }
    const answer = redact(session.getLastAssistantText()?.trim() ?? "");
    if (!answer) throw new UserError("The model returned an empty answer. Try a shorter request.");
    validateCitations(answer, items.length);
    return answer;
  } catch (error) {
    signal.throwIfAborted();
    if (stopped) throw new UserError(stopped);
    if (error instanceof UserError) throw error;
    if (error instanceof Error && error.name === "ModelUsabilityBudgetError")
      throw new UserError(
        "The model context is too small for Senpi's token reserve. Choose a larger context or shorten the profile and lower the model's output limit.",
      );
    throw new UserError(
      `Senpi could not complete this request. Check ata models and ata login ${provider}.`,
    );
  } finally {
    signal.removeEventListener("abort", cancel);
    if (active) {
      await stopping;
      try {
        const stats = await active.getSessionStats();
        job.onUsage?.({
          ...stats.tokens,
          cost: stats.costUnknown ? undefined : stats.cost,
          calls,
          tools,
        });
      } finally {
        active.dispose();
        await active.whenToolChildClosed();
      }
    }
  }
}
