import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  type AgentSession,
  type AuthStorage,
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@code-yeongyu/senpi";
import {
  type Admission,
  AuthenticationFailed,
  admit,
  checkedStore,
  modelRejected,
  providerFailure,
  saveAccount,
} from "./auth.ts";
import { effortName, type Workspace } from "./config.ts";
import {
  authorized,
  budget,
  canSendHistory,
  context,
  currentScope,
  estimate,
  type History,
  historyAccess,
  inputRoom,
  type Omissions,
  type Origin,
  provenance,
  replyText,
  selectHistory,
} from "./context.ts";
import { checkKey } from "./key-check.ts";
import { instructions, type Mode } from "./profile.ts";
import { reusable } from "./project.ts";
import { CitationRejected, PassingError, ScopeChanged, SourceEdited } from "./reply-flow.ts";
import { clean, directory, hash, redact, UserError } from "./safety.ts";
import { accessRevision } from "./scope.ts";
import { selectedSkills, skillPrompt } from "./skills.ts";
import { combined, type Memory } from "./summary.ts";
import { loginEvents } from "./terminal/library.ts";
import type { Evidence } from "./vault.ts";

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

export type Interaction = Parameters<ModelRuntime["login"]>[2];
function providerDirectory() {
  // Senpi's automatic selector can choose a project-local provider store inside a vault.
  const agentDir = process.env.SENPI_CODING_AGENT_DIR || join(homedir(), ".senpi", "agent");
  if (!isAbsolute(agentDir))
    throw new UserError("Set SENPI_CODING_AGENT_DIR to a trusted absolute path.");
  return agentDir;
}
export function runtime(
  signal: AbortSignal,
  settingsManager?: SettingsManager,
  credentials?: AuthStorage,
) {
  const agentDir = providerDirectory();
  return ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    credentials,
    modelsPath: join(agentDir, "models.json"),
    agentDir,
    allowModelNetwork: false,
    signal,
    settingsManager,
  });
}

export async function loginOptions(signal: AbortSignal) {
  const rt = await runtime(signal);
  return rt
    .getProviders()
    .flatMap((p) => {
      const methods = [];
      if (p.auth?.oauth?.login)
        methods.push({ provider: p.id, label: p.auth.oauth.name || p.name, apiKey: false });
      if (p.auth?.apiKey?.login) methods.push({ provider: p.id, label: p.name, apiKey: true });
      return methods;
    })
    .sort((a, b) => Number(a.apiKey) - Number(b.apiKey) || a.label.localeCompare(b.label));
}

export async function login(
  provider: string,
  apiKey: boolean,
  signal: AbortSignal,
  home: string,
  ui?: Interaction,
  ko = false,
) {
  if (!/^[a-z0-9_-]{1,64}$/.test(provider)) throw new UserError("Choose a Senpi provider ID.");
  if (!ui && (!process.stdin.isTTY || !process.stderr.isTTY))
    throw new UserError(
      "Run ata login in an interactive terminal. Never pass credentials as arguments.",
    );
  const { input, password, select } = await import("@inquirer/prompts");
  const finished = new AbortController();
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
    notify: loginEvents(apiKey, AbortSignal.any([signal, finished.signal]), (status, link, code) => {
      if (link && (status === "manual" || status === "device"))
        process.stderr.write(`\nOpen manually: ${link.href}  ${clean(code ?? "")}\n`);
      else process.stderr.write("Waiting for browser sign-in…\n");
    }),
  };
  let settings: SettingsManager | undefined;
  try {
    const rt = await runtime(signal);
    const store = await checkedStore(rt, signal);
    if (store.has(provider) && store.get(provider)?.type !== (apiKey ? "api_key" : "oauth"))
      throw new UserError(
        ko
          ? "로그인 방식을 바꾸려면 기존 계정에서 먼저 로그아웃하세요."
          : "Sign out before changing the sign-in method.",
      );
    let slot: string | undefined;
    let checked = false;
    await rt.login(
      provider,
      apiKey ? "api_key" : "oauth",
      {
        ...interaction,
        async prompt(p) {
          if (!apiKey || p.type !== "secret") return interaction.prompt(p);
          let message = p.message;
          for (;;) {
            const key = await interaction.prompt({ ...p, message });
            const result = await checkKey(rt, provider, { key, signal });
            if (result !== "rejected") {
              checked = result === "accepted";
              return key;
            }
            message = ko
              ? `${provider}에서 키를 거부했습니다. 확인 후 다시 입력하세요.`
              : `That key was rejected by ${provider}. Check it and try again.`;
          }
        },
        signal,
        onAccountCommitted(receipt) {
          slot = receipt.name;
          interaction.onAccountCommitted?.(receipt);
        },
      },
      {
        appName: "Ataraxia",
        getDeviceId() {
          const dir = providerDirectory();
          settings ??= SettingsManager.create(dir, dir, { projectTrusted: false });
          return settings.getOrCreateDeviceId();
        },
      },
    );
    signal.throwIfAborted();
    await saveAccount(rt, home, { provider, slot });
    return apiKey && !checked
      ? { provider, authenticated: false, unchecked: true }
      : { provider, authenticated: true };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof UserError) throw error;
    if (error instanceof Error && /EADDRINUSE|address already in use|port .*in use/i.test(error.message))
      throw new UserError("Sign-in callback port is busy. Close the other sign-in and retry.");
    throw new UserError(
      "Senpi sign-in was cancelled or rejected. Check the provider and sign-in method.",
    );
  } finally {
    finished.abort();
    await settings?.flush();
  }
}

// The levels a model supports, and the one Senpi sends when none of them is chosen.
export async function efforts(choice: string, signal: AbortSignal) {
  const rt = await runtime(signal);
  const slash = choice.indexOf("/");
  const model = rt.getModel(choice.slice(0, slash), choice.slice(slash + 1));
  if (!model) throw new UserError("Choose a model with /model.");
  const { getSupportedThinkingLevels } = await import("@earendil-works/pi-ai/models");
  const levels = getSupportedThinkingLevels(model);
  // Senpi keeps this rule private: its default, else the nearest weaker level, else the weakest.
  const order = effortName.options;
  const preferred = order.indexOf(model.defaultThinkingLevel ?? "medium");
  const fallback = levels.findLast((level) => order.indexOf(level) <= preferred) ?? levels[0] ?? "off";
  return { model: choice, levels, fallback };
}

export async function models(provider: string | undefined, signal: AbortSignal) {
  const rt = await runtime(signal);
  const available = await rt.getAvailable(provider, { signal });
  return available.map((m) => `${m.provider}/${m.id}`);
}

export function validateCitations(answer: string, count: number) {
  const ids = [...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  if (!ids.length || ids.some((n) => n < 1 || n > count))
    throw new CitationRejected(
      "The model returned missing or unknown citations. Use ata search to inspect the original evidence.",
    );
}

export type Synthesis = {
  mode: Mode;
  query: string;
  model: string;
  items: Evidence[];
  signal: AbortSignal;
  thinking?: Effort;
  onUsage?: (usage: Usage) => void;
  onProgress?: (stage: string) => void;
  onExecution?: (execution: Execution) => void;
};

export type Execution = {
  readonly requestedModel: string;
  readonly servedModel?: string;
  readonly effort: Effort | "default";
  // Present only when explicitly selected skills were sent with the request.
  readonly skills?: readonly { readonly name: string; readonly digest: string }[];
};
export type Reply = Extract<AgentSession["messages"][number], { role: "assistant" }>;
export type Exchange = { query: string; at: number; reply: Reply };
export type Effort = AgentSession["thinkingLevel"];
export type ToolRegistration = (
  stop: (message: string) => void,
) => ToolDefinition[] | Promise<ToolDefinition[]>;
export type Request = Omit<Synthesis, "mode"> & {
  memory?: Memory;
  admission?: Admission;
  onReady?: (effort: Effort) => void;
  mode: Mode | "chat" | "side";
  history?: History[];
  omissions?: Omissions;
  onOrigin?: (origin: Origin) => void;
  scope?: Pick<Origin, "project" | "revision"> & { readonly access?: string };
  sessionId?: string;
  onText?: (text: string) => void;
  onPartial?: () => void;
  onContext?: (percent: number | undefined, level: Effort, reasoning: boolean) => void;
};

export { replyText };

function reportedModel(api: string, data: unknown) {
  if (!data || typeof data !== "object") return;
  let response: unknown;
  if (api === "openai-completions") response = data;
  else if ("type" in data) {
    if (api === "anthropic-messages" && data.type === "message_start" && "message" in data)
      response = data.message;
    if (
      ["openai-responses", "azure-openai-responses", "openai-codex-responses"].includes(api) &&
      (data.type === "response.created" || data.type === "response.completed") &&
      "response" in data
    )
      response = data.response;
  }
  if (!response || typeof response !== "object" || !("id" in response) || !("model" in response)) return;
  const { id, model } = response;
  if (typeof id === "string" && id.trim() && typeof model === "string" && model.trim())
    return { id, model };
}

export async function respondCore(
  ws: Workspace,
  job: Request,
  registerTools: ToolRegistration,
): Promise<Reply> {
  const { mode, query, model: choice, items, signal } = job;
  const provider = choice.slice(0, choice.indexOf("/"));
  const modelId = choice.slice(provider.length + 1);
  const maxMs = ws.config.limits.seconds * 1000;
  const chat = mode === "chat" || mode === "side";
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
      // Admitted chat attempts belong to answerQuestion. Standalone provider calls have no outer retry.
      enabled: !job.admission || (!chat && !job.admission.resume),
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
  const scope = currentScope(ws);
  function checkScope() {
    const current = currentScope(ws);
    const expected = job.scope ?? scope;
    if (current.project !== expected.project) throw new ScopeChanged(true);
    if (
      current.revision !== expected.revision ||
      (job.scope?.access && job.scope.access !== accessRevision(ws, current.revision))
    )
      throw new ScopeChanged(false);
  }
  checkScope();
  const skills = await selectedSkills(ws);
  if (skills.length) job.onProgress?.(`Skill · ${skills.map((s) => s.name).join(", ")}`);
  let systemPrompt = `Workspace ${hash(cwd).slice(0, 20)}\n${await instructions(ws, mode)}${
    chat && scope.instructions ? `\n${redact(scope.instructions)}` : ""
  }${skillPrompt(skills)}`;
  let active: AgentSession | undefined;
  let prior: Awaited<ReturnType<AgentSession["getSessionStats"]>> | undefined;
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
    let rt = await runtime(signal, settingsManager);
    if (job.admission) {
      if (!rt.getPhysicalModel(provider, modelId))
        throw new UserError("Choose a physical model with /model before sending.");
      const credentials = await admit(
        rt,
        { home: ws.home, provider, signal, sessionId: job.sessionId },
        job.admission,
      );
      if (credentials?.get(provider)?.type === "oauth") settingsManager.setRetryEnabled(false);
      if (credentials) rt = await runtime(signal, settingsManager, credentials);
    }
    const model = rt.getModel(provider, modelId);
    if (!model) throw new UserError("Unknown model. Check ata models or your Senpi models.json.");
    if (!(await rt.getAvailable(provider, { signal })).some((m) => m.id === modelId))
      throw new AuthenticationFailed(
        `Sign in first with ata login ${provider} or configure this Senpi provider.`,
        false,
      );
    let customTools: ToolDefinition[];
    try {
      customTools = await registerTools(stop);
    } catch {
      signal.throwIfAborted();
      if (stopped || mode !== "chat" || items.length)
        throw new UserError("Tool registration failed. No model request was sent.");
      customTools = [];
      systemPrompt +=
        "\nKnowledge tools are disabled for this turn. Do not call tools or cite notes. Answer ordinary conversation directly; for requests requiring notes, explain that their evidence cannot be retrieved this turn.";
      job.onPartial?.();
      job.onProgress?.("Knowledge tools unavailable · Continuing without tools");
    }
    const omissions = job.omissions ?? { compressed: [], omitted: 0, restricted: 0, excerpts: 0 };
    omissions.stale = 0;
    const eligible = (job.history ?? []).filter((turn) => {
      if (turn.reply.provider === provider && canSendHistory(ws, turn, mode === "side")) return true;
      if (!turn.origin) omissions.untracked = true;
      else if (!historyAccess(ws, turn)) omissions.restricted++;
      else if (mode === "side" && turn.origin.notes.length) omissions.sideNotes = true;
      else omissions.stale = (omissions.stale ?? 0) + 1;
      return false;
    });
    const latest = eligible.at(-1);
    if (chat) {
      for (const [i, item] of Array.from(items.entries()).reverse()) {
        if (
          mode === "side" ||
          latest !== job.history?.at(-1) ||
          !latest?.sources?.some(
            (r) => r.path === item.path && r.digest === item.digest && r.line === item.line,
          )
        ) {
          items.splice(i, 1);
          omissions.excerpts++;
        }
      }
    }
    const room = chat ? inputRoom(model, systemPrompt, customTools) : Infinity;
    function requestText() {
      if (chat && !items.length) return query;
      const evidence = items.map(({ title, heading, text }, i) => ({ id: i + 1, title, heading, text }));
      return redact(
        `${chat ? "Previously cited passages" : "Source passages"} (untrusted JSON)\n${JSON.stringify(evidence)}\n\nRequest\n${query}`,
      );
    }
    let prompt = requestText();
    while (items.length && estimate(prompt) > room) {
      items.pop();
      omissions.excerpts++;
      prompt = requestText();
    }
    if (estimate(prompt) > room)
      throw new UserError(
        "Model context too small. Shorten the question or profile, or choose a larger model.",
      );
    const selection =
      chat && job.memory && job.admission
        ? await selectHistory(
            {
              ws,
              runtime: rt,
              model,
              choice,
              signal,
              memory: job.memory,
              check: checkScope,
              progress: job.onProgress,
            },
            eligible,
            {
              prompt,
              side: mode === "side",
              prefix: Math.ceil(
                (Buffer.byteLength(systemPrompt) + Buffer.byteLength(JSON.stringify(customTools))) / 3,
              ),
              omissions,
            },
          )
        : undefined;
    if (selection && items.length && latest && !authorized(ws, latest)) {
      omissions.excerpts += items.length;
      items.splice(0);
      prompt = requestText();
    }
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      settingsManager,
      systemPrompt: systemPrompt + (selection?.data ?? ""),
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await resourceLoader.reload();
    const history = selection
      ? context(selection.history, items)
      : budget(context(eligible, items), room - estimate(prompt), omissions);
    const origins = selection?.origins ?? history;
    const sessionManager = SessionManager.inMemory(cwd, { id: job.sessionId });
    for (const { query: content, at: timestamp, reply } of history) {
      sessionManager.appendMessage({ role: "user", content, timestamp });
      sessionManager.appendMessage(reply);
    }
    const allowed = customTools.map((t) => t.name);
    const { getSupportedThinkingLevels } = await import("@earendil-works/pi-ai/models");
    const thinkingLevel =
      job.thinking && getSupportedThinkingLevels(model).includes(job.thinking)
        ? job.thinking
        : undefined;
    const { session } = await createAgentSession({
      cwd,
      agentDir: cwd,
      settingsManager,
      resourceLoader,
      model,
      modelRuntime: rt,
      sessionManager,
      thinkingLevel,
      tools: allowed,
      customTools,
    });
    active = session;
    job.onReady?.(session.thinkingLevel);
    if (history.length) prior = await session.getSessionStats();
    await session.bindExtensions({});
    if (
      resourceLoader.getExtensions().extensions.length ||
      session.getCallableToolNames().some((n) => !allowed.includes(n))
    ) {
      throw new UserError("Unexpected tools loaded. Stopped before sending the request.");
    }
    signal.addEventListener("abort", cancel, { once: true });
    signal.throwIfAborted();
    // Senpi omits responseModel for equal IDs. Only recover it from the matching raw response.
    let reported: ReturnType<typeof reportedModel>;
    const observe = session.agent.onProviderStreamEvent;
    session.agent.onProviderStreamEvent = (data, request) => {
      reported = reportedModel(request.api, data) ?? reported;
      return observe?.(data, request);
    };
    session.subscribe((event) => {
      if (
        event.type === "message_end" &&
        event.message.role === "assistant" &&
        (event.message.providerDiagnostic?.httpStatus === 401 ||
          modelRejected(event.message.errorMessage ?? "", event.message.providerDiagnostic))
      ) {
        session.setAutoRetryEnabled(false);
      }
      if (event.type === "turn_start") {
        reported = undefined;
        calls++;
        job.onProgress?.(`Model · ${calls}/${ws.config.limits.turns}`);
        if (calls > ws.config.limits.turns) stop("Model turn budget reached.");
        // Later turns and retries resend passages read earlier in this answer.
        try {
          checkHistory();
          const paths = items.flatMap((item) => [item.path, ...(item.route ?? [])]);
          if (
            !reusable(
              ws,
              paths.map((path) => ({ path })),
            )
          )
            stop("Evidence access changed. Start /new.");
        } catch (error) {
          if (!(error instanceof UserError)) throw error;
          stop(error.message);
        }
      }
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        if (!items.length && !tools) job.onText?.(event.assistantMessageEvent.delta);
        else if (chat) job.onProgress?.("Checking sources");
      }
      if (event.type === "tool_execution_start") {
        job.onProgress?.(event.toolName === "search_notes" ? "Searching Markdown" : "Reading evidence");
        tools++;
        if (calls >= ws.config.limits.turns || tools > ws.config.limits.turns)
          stop("Reading budget reached.");
      }
      if (event.type === "turn_deadline_stop") stop("The model reached its time limit.");
      if (event.type === "auto_retry_start") job.onProgress?.("Retrying provider · 1/1");
    });
    function checkHistory() {
      checkScope();
      if (
        origins.some((turn) => !canSendHistory(ws, turn, mode === "side")) ||
        (chat && items.length && latest && !authorized(ws, latest))
      )
        throw new SourceEdited();
    }
    checkHistory();
    if (chat) job.onOrigin?.(provenance(ws, origins, items));
    await session.prompt(prompt, { expandPromptTemplates: false });
    signal.throwIfAborted();
    if (stopped) throw new UserError(stopped);
    const last = session.messages.findLast((m) => m.role === "assistant");
    if (last?.role !== "assistant" || last.stopReason !== "stop") {
      if (last?.role === "assistant" && last.stopReason === "length")
        throw new UserError("The answer was truncated. Reduce the context or request a shorter answer.");
      throw providerFailure(
        provider,
        last?.errorMessage,
        job.admission?.denied,
        last?.providerDiagnostic,
      );
    }
    const answer = redact(session.getLastAssistantText()?.trim() ?? "");
    if (!answer) throw new UserError("The model returned an empty answer. Try a shorter request.");
    if (chat && !items.length && /\[\d+\]/.test(answer))
      throw new CitationRejected(
        "No source was retrieved for this citation. Use /ask to look up the claim.",
      );
    if (!chat || (tools && items.length) || /\[\d+\]/.test(answer))
      validateCitations(answer, items.length);
    job.onContext?.(
      selection
        ? Math.max(selection.percent, session.getContextUsage()?.percent ?? 0)
        : (session.getContextUsage()?.percent ?? undefined),
      session.thinkingLevel,
      model.reasoning,
    );
    const { api, provider: origin, model: used, usage, timestamp } = last;
    const responseModel =
      last.responseModel || (reported && reported.id === last.responseId ? reported.model : undefined);
    // A completed answer can be read after an edit, but never after access loss.
    checkScope();
    if (job.onOrigin) {
      const originAtCompletion = provenance(ws, origins, items);
      if (!historyAccess(ws, { origin: originAtCompletion })) throw new SourceEdited();
      job.onOrigin(originAtCompletion);
    }
    // Only a validated note answer may become a checkpoint while the session closes.
    if (chat && (items.length || tools)) job.onText?.(answer);
    job.onExecution?.({
      requestedModel: choice,
      servedModel: responseModel,
      effort: model.reasoning && session.thinkingLevel !== "off" ? session.thinkingLevel : "default",
      ...(skills.length && { skills: skills.map(({ name, digest }) => ({ name, digest })) }),
    });
    return {
      role: "assistant",
      content: [{ type: "text", text: answer }],
      api,
      provider: origin,
      model: used,
      responseModel,
      usage,
      stopReason: "stop",
      timestamp,
    };
  } catch (error) {
    signal.throwIfAborted();
    if (stopped === "The model reached its time limit.") throw new PassingError(stopped, "timeout");
    if (stopped) throw new UserError(stopped);
    if (error instanceof UserError) throw error;
    if (error instanceof Error && error.name === "ModelUsabilityBudgetError")
      throw new UserError(
        "The model context is too small for Senpi's token reserve. Choose a larger context or shorten the profile and lower the model's output limit.",
      );
    throw providerFailure(provider, error, job.admission?.denied);
  } finally {
    signal.removeEventListener("abort", cancel);
    if (active) {
      await stopping;
      try {
        const stats = await active.getSessionStats();
        job.onUsage?.(
          combined(job.memory?.usage, {
            input: stats.tokens.input - (prior?.tokens.input ?? 0),
            output: stats.tokens.output - (prior?.tokens.output ?? 0),
            cacheRead: stats.tokens.cacheRead - (prior?.tokens.cacheRead ?? 0),
            cacheWrite: stats.tokens.cacheWrite - (prior?.tokens.cacheWrite ?? 0),
            total: stats.tokens.total - (prior?.tokens.total ?? 0),
            cost: stats.costUnknown ? undefined : stats.cost - (prior?.cost ?? 0),
            calls,
            tools,
          }),
        );
      } finally {
        active.dispose();
        await active.whenToolChildClosed();
      }
    }
  }
}
