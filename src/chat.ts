import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { SessionManager } from "@code-yeongyu/senpi";
import {
  AdmissionFailure,
  type AdmissionFailureCode,
  AuthenticationFailed,
  admit,
  type Binding,
  DraftRequired,
  ModelUnavailable,
  type Refusal,
  restartedKey,
} from "./auth.ts";
import { sourceNumbers } from "./chat-references.ts";
import type { Workspace } from "./config.ts";
import {
  authorized,
  currentScope,
  type History,
  type Omissions,
  type Origin,
  selectHistory,
} from "./context.ts";
import { type Damage, sessions, transcript } from "./conversation-list.ts";
import { type Writer, writer } from "./conversation-writer.ts";
import {
  answerQuestion,
  type Cause,
  PassingError,
  preview,
  type RetryHooks,
  ScopeChanged,
} from "./reply-flow.ts";
import { clean, directory, exclusive, RejectedQuestion, redact, UserError } from "./safety.ts";
import { accessRevision } from "./scope.ts";
import { type Effort, type Exchange, type Execution, replyText, runtime, type Usage } from "./senpi.ts";
import {
  combined,
  delaySchema,
  type Memory,
  type Summary,
  type SummaryDelay,
  verified,
} from "./summary.ts";
import type { Evidence } from "./vault.ts";

export { withChatScope } from "./context.ts";

type Details = {
  sourceStarts?: number[];
  searchIssue?: import("./knowledge-tools.ts").SearchIssue;
  execution?: Execution;
  omissions?: Omissions;
  origin?: Origin;
  turnId?: string;
  attempt?: number;
  binding?: Binding;
  sources: Omit<Evidence, "text">[];
  partial?: boolean;
  usage?: Usage;
  percent?: number;
  reasoning?: boolean;
  thinking?: Effort;
};
export type Turn = Exchange & Details & { readonly sessionId?: string };
export class EscStop extends DOMException {
  constructor() {
    super("Stopped by user", "AbortError");
  }
}
export type PendingTurn = {
  stopped?: boolean;
  usage?: Usage;
  id: string;
  query: string;
  at: number;
  model?: string;
  thinking?: Effort;
  attempt: number;
  binding?: Binding;
  denied?: boolean;
  sessionId?: string;
  refused?: Refusal;
  recovery?: boolean;
  supersedes?: string[];
  failureCode?: AdmissionFailureCode | "model_not_found";
  cancelled?: boolean;
  review?: "access";
  fragment?: string;
  origin?: Origin;
  cause?: Cause;
  position?: number;
  revision?: string;
};
export type Chat = {
  damage?: Damage;
  backgroundRestricted?: number;
  title?: string;
  summaryDelay?: SummaryDelay;
  summary?: Summary;
  summaryInvalid?: boolean;
  compactUsage?: Usage;
  turns: Turn[];
  id?: string;
  file?: string;
  leaf?: string | null;
  model?: string;
  pending?: string;
  unanswered?: PendingTurn[];
  project?: string;
  restricted?: number;
  access?: string;
  binding?: Binding;
};
type Hooks = RetryHooks & {
  onSearch?: import("./knowledge-tools.ts").SearchEvents["onSearch"];
  onPending?: (id: string) => void;
  queued?: boolean | string;
  recovery?: boolean;
  onFailedTurn?: (id: string) => void;
  refused?: Refusal;
  supersedes?: string[];
  parent?: Pick<Chat, "id" | "binding">;
  confirmed?: boolean;
  resumeId?: string;
  signal: AbortSignal;
  thinking?: Effort;
  onText?: (delta: string, visible: string) => void;
  onProgress?: (stage: string) => void;
  background?: ConversationRow[];
};

export function hasProtectedContent(chat: Chat, background?: readonly History[]) {
  return !!(
    chat.turns.length ||
    chat.restricted ||
    background?.length ||
    chat.unanswered?.some((p) => p.stopped && p.cancelled && p.origin && p.binding)
  );
}

type ConversationRow = History & Pick<Turn, "binding" | "sessionId">;
// Open questions are not completed answers. Only an explicit user stop
// becomes part of model history, using the safe text actually displayed.
export function conversationRows(chat: Chat, omit?: string): ConversationRow[] {
  const rows: ConversationRow[] = [...chat.turns];
  for (const row of activePending(chat)) {
    if (row.id === omit || !row.stopped || !row.cancelled || !row.origin || !row.binding || !row.model)
      continue;
    rows.push({
      query: row.query,
      at: row.position ?? row.at,
      turnId: row.id,
      origin: row.origin,
      binding: row.binding,
      sessionId: chat.id ?? row.sessionId,
      reply: {
        stopped: true,
        provider: row.model.split("/")[0] ?? "",
        content: [{ type: "text", text: `${row.fragment ?? ""}\n[stopped by user]` }],
      },
    });
  }
  return rows.sort((a, b) => a.at - b.at);
}

function stoppedBindings(rows: ConversationRow[]) {
  return rows.flatMap((row) => ("stopped" in row.reply && row.binding ? [row.binding] : []));
}

export function needsRecovery(row: PendingTurn) {
  return (
    !row.cancelled &&
    row.failureCode !== "model_not_found" &&
    !!(row.recovery || row.refused || row.failureCode)
  );
}

const dir = (ws: Workspace) => join(ws.state, "conversations");

export function activePending(chat: Chat) {
  const hidden = new Set(chat.unanswered?.flatMap((row) => row.supersedes ?? []));
  return chat.unanswered?.filter((row) => !hidden.has(row.id)) ?? [];
}

function waiting(chat: Chat) {
  return activePending(chat).filter(
    (row) => !row.cancelled || !chat.turns.some((turn) => turn.at > row.at),
  );
}

function defaultPending(chat: Chat) {
  return waiting(chat)[0];
}

function syncPending(chat: Chat) {
  chat.pending = defaultPending(chat)?.query;
}

export function pendingTurn(chat: Chat, id?: string) {
  const pending = id === undefined ? defaultPending(chat) : activePending(chat).find((p) => p.id === id);
  if (!pending) throw new UserError("Choose an unanswered turn in this conversation.");
  return pending;
}

// A question goes back to its own model, unless the provider rejected that model.
export function resumable(row: PendingTurn, model: string | undefined) {
  return !!model && (!row.model || row.model === model || row.failureCode === "model_not_found");
}

// The unanswered question that this text repeats, or else the one that /resume sends with this model.
export function waitingQuestion(chat: Chat, model: string | undefined, input = "") {
  const rows = waiting(chat);
  if (!rows.length) return;
  const query = normalizeQuestion(input);
  const same = rows.filter((row) => row.query === query);
  return same.findLast(needsRecovery) ?? same.at(-1) ?? rows.find((row) => resumable(row, model));
}

// The level to ask for: the question's own, else the chosen one, else that of the last answer.
// respond() fits it to the model.
export function nextEffort(
  chat: Chat,
  model: string | undefined,
  choice?: Effort,
  question?: PendingTurn,
) {
  const last = chat.model === model ? chat.turns.at(-1)?.thinking : undefined;
  return question?.thinking ?? choice ?? last;
}

function recordAttempt(
  sm: Writer,
  chat: Chat,
  { query: _, at: __, fragment: _text, origin: _origin, ...attempt }: PendingTurn,
) {
  sm.appendCustomEntry("ata-attempt", attempt.stopped ? { ...attempt, origin: _origin } : attempt);
  chat.leaf = sm.getLeafId();
}

const changedElsewhere = "This session changed in another terminal. Reopen it with /sessions.";

// Under .run, accept only a contiguous chain of title entries. Even one
// additional attempt, binding, message or summary requires an explicit reopen.
async function followRenames(sm: Writer, chat: Chat) {
  if (sm.getLeafId() === chat.leaf) return;
  const entries = await sm.getEntries();
  let parent = chat.leaf;
  let title = chat.title;
  const index = entries.findIndex((entry) => entry.id === parent);
  if (index < 0 || chat.id !== sm.getSessionId()) throw new UserError(changedElsewhere);
  for (const entry of entries.slice(index + 1)) {
    if (entry.type !== "session_info" || entry.parentId !== parent || !entry.name)
      throw new UserError(changedElsewhere);
    parent = entry.id;
    title = entry.name;
  }
  if (parent !== sm.getLeafId()) throw new UserError(changedElsewhere);
  chat.leaf = parent;
  chat.title = title;
}
// Never put hidden content on Chat: views, /copy and side chats all use
// its public turns. Recheck those private rows when access is restored.
const hidden = new WeakMap<Chat, Map<number, Turn>>();
const withheld = new WeakMap<Chat, PendingTurn[]>();
export function refreshHistory(ws: Workspace, chat: Chat) {
  const prior = hidden.get(chat);
  const total = chat.turns.length + (prior?.size ?? 0);
  const held = new Map<number, Turn>();
  const visible: Turn[] = [];
  let cursor = 0;
  for (let i = 0; i < total; i++) {
    const turn = prior?.get(i) ?? chat.turns[cursor++];
    if (!turn) continue;
    if (
      authorized(ws, turn) ||
      (!turn.origin && !chat.project && !turn.sources.length && !("chatScope" in ws))
    )
      visible.push(turn);
    else held.set(i, turn);
  }
  chat.restricted = (chat.restricted ?? 0) - (prior?.size ?? 0) + held.size;
  hidden.set(chat, held);
  chat.turns = visible;
  const old = withheld.get(chat) ?? [];
  const blocked: PendingTurn[] = [];
  if (chat.unanswered || old.length) {
    const rows = [...(chat.unanswered ?? []), ...old];
    chat.unanswered = rows.filter((row) => {
      if ((!row.stopped && !row.fragment) || authorized(ws, row)) return true;
      if (!row.stopped) {
        row.fragment = undefined;
        row.origin = undefined;
        return true;
      }
      blocked.push(row);
      return false;
    });
    if (old.length) chat.unanswered.sort((a, b) => a.at - b.at);
    chat.restricted += blocked.length - old.length;
    withheld.set(chat, blocked);
    syncPending(chat);
  }
  if (chat.summary && !verified(ws, conversationRows(chat), chat.summary)) {
    chat.summaryInvalid = true;
    chat.summary = undefined;
  }
}

function sessionMemory(chat: Chat, sm?: Writer): Memory {
  const memory: Memory = {
    completed: chat.turns.length + (chat.restricted ?? 0),
    summary: chat.summary,
    invalid: chat.summaryInvalid,
    delay: chat.summaryDelay,
    save() {
      if (!sm) return;
      if (memory.summary !== chat.summary || chat.summaryInvalid) {
        sm.appendCustomEntry("ata-summary", memory.summary ?? null);
        chat.summary = memory.summary;
        chat.summaryInvalid = false;
      }
      if (memory.delay !== chat.summaryDelay) {
        sm.appendCustomEntry("ata-summary-delay", memory.delay ?? null);
        chat.summaryDelay = memory.delay;
      }
      chat.leaf = sm.getLeafId();
    },
  };
  return memory;
}

// /compact is not a question: never create an unanswered row or advance a retry.
export async function compactChat(ws: Workspace, chat: Chat, signal: AbortSignal) {
  const { file, id } = chat;
  const choice = ws.config.model;
  if (!file || !id || !choice || !hasProtectedContent(chat)) return false;
  const provider = choice.slice(0, choice.indexOf("/"));
  const modelId = choice.slice(provider.length + 1);
  const scope = currentScope(ws);
  const access = accessRevision(ws, scope.revision);
  function check() {
    signal.throwIfAborted();
    const current = currentScope(ws);
    if (current.project !== scope.project || (chat.project && chat.project !== current.project))
      throw new ScopeChanged(true);
    if (accessRevision(ws, current.revision) !== access || choice !== ws.config.model)
      throw new ScopeChanged(false);
  }
  return exclusive(
    `${file}.run`,
    async () => {
      check();
      const sm = writer(file, dir(ws));
      await followRenames(sm, chat);
      if (chat.model?.split("/")[0] !== provider)
        throw new UserError("Start /new before sending a conversation to another provider.");
      const base = await runtime(signal);
      if (!base.getPhysicalModel(provider, modelId))
        throw new UserError("Choose a physical model with /model before sending.");
      refreshHistory(ws, chat);
      const turns = conversationRows(chat).filter(
        (turn) => turn.reply.provider === provider && authorized(ws, turn),
      );
      if (!turns.length) return false;
      const stopped = stoppedBindings(turns);
      const credentials = await admit(
        base,
        { home: ws.home, provider, signal, sessionId: id },
        { expected: chat.binding ?? stopped.at(-1), stopped, continues: true },
      );
      if (!credentials) return false;
      const rt = await runtime(signal, undefined, credentials);
      const model = rt.getPhysicalModel(provider, modelId);
      if (!model) return false;
      const memory = sessionMemory(chat, sm);
      try {
        await selectHistory({ ws, runtime: rt, model, choice, signal, memory, check }, turns, {
          manual: true,
          prompt: "",
          prefix: 0,
          omissions: { compressed: [], omitted: 0, restricted: 0 },
        });
        check();
      } finally {
        chat.compactUsage = memory.usage;
      }
      return memory.failure ?? memory.updated ?? false;
    },
    false,
  );
}

// The latest choice replaces the level of every unanswered question, also after a restart.
export async function setPendingEffort(ws: Workspace, chat: Chat, thinking: Effort) {
  const rows = activePending(chat);
  const { file } = chat;
  if (!rows.length || !file) return;
  await exclusive(
    `${file}.run`,
    async () => {
      const sm = writer(file, dir(ws));
      await followRenames(sm, chat);
      for (const row of rows) {
        recordAttempt(sm, chat, { ...row, thinking });
        row.thinking = thinking;
      }
    },
    false,
  );
}

export { sessions };

export async function restoreChat(ws: Workspace, id: string, signal: AbortSignal): Promise<Chat> {
  const rows = (await sessions(ws, signal)).filter((row) => row.id.startsWith(id));
  if (rows.length !== 1 || !rows[0]) throw new UserError("Choose one conversation in this folder.");
  return readConversation(ws, rows[0], signal);
}

export async function readConversation(
  ws: Workspace,
  row: { readonly path: string; readonly id: string; readonly name?: string },
  signal: AbortSignal,
): Promise<Chat> {
  const file = row.path;
  signal.throwIfAborted();
  const snapshot = transcript(file, ws.state);
  if (!snapshot || snapshot.row.id !== row.id) throw new UserError(changedElsewhere);
  const { entries } = snapshot;
  const unanswered: PendingTurn[] = [];
  const chat: Chat = {
    turns: [],
    file,
    id: row.id,
    title: snapshot.row.name,
    damage: snapshot.row.damage,
    unanswered,
  };
  let details: Details = { sources: [] };
  let saved: unknown;
  for (const entry of entries) {
    signal.throwIfAborted();
    if (entry.type === "custom" && entry.customType === "ata-summary") saved = entry.data;
    if (entry.type === "custom" && entry.customType === "ata-summary-delay")
      chat.summaryDelay = delaySchema.safeParse(entry.data).data;
    if (entry.type === "custom" && entry.customType === "ata-project" && typeof entry.data === "string")
      chat.project = entry.data;
    if (entry.type === "custom" && entry.customType === "ata-model" && typeof entry.data === "string")
      chat.model = entry.data;
    if (entry.type === "custom" && entry.customType === "ata-references")
      details = entry.data as Details;
    if (entry.type === "custom" && entry.customType === "ata-fragment") {
      const data = entry.data as { id: string; origin?: Origin; text: string };
      const row = unanswered.find((p) => p.id === data?.id);
      if (row && typeof data.text === "string") {
        if (data.origin) {
          row.origin = data.origin;
          row.fragment = "";
          row.cancelled = false;
        }
        row.fragment = (row.fragment ?? "") + data.text;
      }
    }
    if (entry.type === "custom" && entry.customType === "ata-superseded" && Array.isArray(entry.data)) {
      const ids = new Set(entry.data);
      for (const row of unanswered.slice())
        if (ids.has(row.id)) unanswered.splice(unanswered.indexOf(row), 1);
    }
    if (entry.type === "custom" && entry.customType === "ata-attempt") {
      const data = entry.data as Omit<PendingTurn, "query" | "at">;
      const row = unanswered.find((p) => p.id === data?.id);
      if (row && Number.isSafeInteger(data.attempt) && data.attempt >= row.attempt) {
        row.attempt = data.attempt;
        row.usage = data.usage;
        if (data.model) row.model = data.model;
        row.thinking = data.thinking;
        row.binding = data.binding;
        row.denied = data.denied;
        row.refused = data.refused;
        row.recovery = data.recovery;
        row.supersedes = data.supersedes;
        row.failureCode = data.failureCode;
        row.cancelled = data.cancelled;
        row.stopped = data.stopped;
        if (data.stopped && data.origin) row.origin = data.origin;
        row.review = data.review;
        row.revision = data.revision;
        row.cause = data.cause;
        row.position = data.position;
      }
    }
    if (entry.type !== "message") continue;
    const m = entry.message;
    if (m.role === "user" && typeof m.content === "string") {
      unanswered.push({
        id: entry.id,
        query: m.content,
        at: m.timestamp,
        model: chat.model,
        attempt: 0,
      });
      details = { sources: [] };
    }
    if (m.role === "assistant" && m.stopReason === "stop") {
      const row = details.turnId ? unanswered.find((p) => p.id === details.turnId) : unanswered.at(-1);
      if (!row) continue;
      const turn: Turn = {
        ...details,
        query: row.query,
        at: row.position ?? row.at,
        turnId: row.id,
        reply: m,
        sessionId: chat.id,
      };
      chat.binding = turn.binding;
      chat.turns.push(turn);
      unanswered.splice(unanswered.indexOf(row), 1);
      details = { sources: [] };
    }
  }
  chat.leaf = snapshot.row.leaf;
  refreshHistory(ws, chat);
  if (saved) {
    chat.summary = verified(ws, conversationRows(chat), saved);
    chat.summaryInvalid = !chat.summary;
  }
  if (chat.project && chat.project !== currentScope(ws).project)
    throw new UserError("Different project. Start /new.");
  syncPending(chat);
  return chat;
}

export function normalizeQuestion(input: string) {
  return clean(input).trim().normalize("NFC");
}

export async function converse(ws: Workspace, chat: Chat, input: string, hooks: Hooks) {
  const query = normalizeQuestion(input);
  const model = ws.config.model;
  if (!query || query.length > 16000 || query !== redact(query))
    throw new RejectedQuestion(
      "Use a message without credentials, up to 16,000 characters.",
      query,
      16000,
    );
  if (!model) throw new UserError("Choose a model with /model or sign in with /login.");
  if (chat.model && model.split("/")[0] !== chat.model.split("/")[0])
    throw new UserError("Start /new before sending a conversation to another provider.");
  const side = hooks.background !== undefined;
  const { project, revision } = currentScope(ws);
  if (chat.project && chat.project !== project) throw new UserError("Different project. Start /new.");
  const access = accessRevision(ws, revision);
  const queuedAt = hooks.queued === true ? chat.access : hooks.queued;
  if (queuedAt && queuedAt !== access) throw new ScopeChanged(false);
  chat.access = access;
  const retry =
    hooks.resumeId !== undefined
      ? pendingTurn(chat, hooks.resumeId)
      : hooks.supersedes
        ? undefined
        : chat.unanswered?.findLast((p) => p.failureCode === "model_not_found" && p.query === query);
  const replacement = retry?.failureCode === "model_not_found";
  const refused = retry?.refused ?? hooks.refused;
  if (replacement && retry.model === model)
    throw new ModelUnavailable("Choose another model with /model before sending the draft.");
  const spent =
    retry &&
    !replacement &&
    retry.attempt !== 1 &&
    (retry.denied || (!retry.cancelled && !retry.cause && !retry.fragment && !retry.review));
  if (retry && (!retry.binding?.account || spent)) {
    hooks.onFailedTurn?.(retry.id);
    throw new DraftRequired();
  }
  if (replacement && retry.revision !== revision)
    throw new UserError("Permissions changed. Review the question in /new.");
  if (retry && (side || retry.query !== query || (!replacement && retry.model !== model) || !chat.file))
    throw new UserError("Select the original conversation and model with /model before retrying.");
  const at = retry?.at ?? Date.now();
  const prior = chat.unanswered?.find((p) => hooks.supersedes?.includes(p.id));
  const position = prior?.position ?? prior?.at;
  const thinking = nextEffort(chat, model, hooks.thinking, retry);
  const signal = hooks.signal;
  const send = async (sm?: Writer) => {
    signal.throwIfAborted();
    let row = retry;
    const record = () => {
      if (sm && row) recordAttempt(sm, chat, row);
    };
    if (sm) {
      if (retry && !chat.unanswered?.includes(retry))
        throw new UserError("This turn already resumed. Reopen it with /sessions.");
      if (chat.file) await followRenames(sm, chat);
      if (!chat.file) {
        await sm.persistHeaderNow();
        chat.title = query.replace(/\s+/g, " ").slice(0, 96);
        sm.appendSessionInfo(chat.title);
        chat.file = sm.getSessionFile();
        chat.id = sm.getSessionId();
      }
      if (!chat.project) sm.appendCustomEntry("ata-project", project);
      if (!row) {
        sm.appendCustomEntry("ata-model", model);
        const id = sm.appendMessage({ role: "user", content: query, timestamp: at });
        row = {
          id,
          query,
          at,
          model,
          attempt: 1,
          thinking,
          revision,
          supersedes: hooks.supersedes,
          position,
          recovery: hooks.recovery,
          refused,
        };
        chat.unanswered ??= [];
        chat.unanswered.push(row);
        if (row.recovery || row.supersedes?.length || refused) record();
        syncPending(chat);
      }
      chat.leaf = sm.getLeafId();
    }
    if (side) {
      row = {
        id: randomUUID(),
        position,
        query,
        at,
        model,
        refused,
        recovery: hooks.recovery,
        attempt: 1,
        revision,
        thinking,
        supersedes: hooks.supersedes,
      };
      chat.unanswered ??= [];
      chat.unanswered.push(row);
    }
    if (row) hooks.onPending?.(row.id);
    chat.project = project;
    const previous = chat.turns.at(-1);
    const items: Evidence[] = [];
    refreshHistory(ws, chat);
    chat.model = model;
    const omissions: Omissions = {
      compressed: [],
      omitted: 0,
      restricted: chat.restricted ?? 0,
    };
    const meta: Details = { sources: [], turnId: row?.id, omissions };
    const memory = sessionMemory(chat, sm);
    meta.usage = row?.usage;
    const own = conversationRows(chat, row?.id);
    const stopped = stoppedBindings(own);
    const background =
      chat.turns.length || chat.restricted || stopped.length ? undefined : hooks.background?.at(-1);
    const parent =
      hooks.parent ?? (background && { id: background.sessionId, binding: background.binding });
    const conversation =
      chat.binding ?? (background && (parent?.binding ?? background.binding)) ?? stopped.at(-1);
    const predecessor = chat.unanswered?.findLast((p) => p !== row && p.binding);
    const sessionId = chat.id ?? previous?.sessionId ?? predecessor?.sessionId ?? randomUUID();
    if (side && row) row.sessionId = sessionId;
    let observed: Binding | undefined;
    let key = false;
    try {
      let raw = "";
      let shown = "";
      const reply = await answerQuestion(
        ws,
        {
          mode: side ? "side" : "chat",
          memory,
          query,
          model,
          items,
          signal,
          sessionId,
          history: [...(hooks.background ?? []), ...own],
          scope: { project, revision, access },
          omissions,
          onOrigin(origin) {
            meta.origin = origin;
            if (items.length) {
              meta.sourceStarts ??= [];
              while (meta.sourceStarts.length < items.length)
                meta.sourceStarts.push(redact(raw).trimStart().length);
            }
          },
          onExecution(execution) {
            meta.execution = execution;
          },
          thinking,
          admission: {
            stopped,
            parentStops: hooks.background ? stoppedBindings(hooks.background) : undefined,
            parentId: parent?.id,
            anchor: hooks.queued && !conversation ? predecessor?.binding : undefined,
            resume: !!retry,
            denied: retry?.denied || !!refused,
            refused,
            observe(binding, usingKey) {
              observed = binding;
              key = usingKey;
            },
            continues: !!(own.length || chat.restricted || hooks.background?.length),
            backgroundSessionId: background && parent?.id,
            confirmed: hooks.confirmed,
            expected: retry ? retry.binding : conversation,
            conversation,
            accept(binding) {
              meta.binding = binding;
              if (!row) return;
              if (replacement) {
                row.model = model;
                sm?.appendCustomEntry("ata-model", model);
              }
              // Switching models keeps the original account check, not a consumed retry.
              if (retry && !replacement) row.attempt++;
              meta.attempt = row.attempt;
              row.binding = binding;
              row.cause = undefined;
              row.review = undefined;
              row.failureCode = undefined;
              record();
            },
          },
          onReady(level) {
            if (row && !row.thinking) {
              row.thinking = level;
              record();
            }
          },
          onProgress: hooks.onProgress,
          onSearch: hooks.onSearch,
          onSearchIssue(issue) {
            meta.searchIssue ??= issue;
          },
          onText(delta) {
            if (!row || signal.aborted || !meta.origin || !authorized(ws, meta)) return;
            raw += delta;
            const safe = preview(raw);
            if (!safe || safe === shown) return;
            const append = !!shown && safe.startsWith(shown);
            const text = append ? safe.slice(shown.length) : safe;
            if (sm) {
              const continuing = append && row.origin?.paths?.length === meta.origin.paths.length;
              sm.appendCustomEntry("ata-fragment", {
                id: row.id,
                text: continuing ? text : safe,
                origin: continuing ? undefined : meta.origin,
              });
              chat.leaf = sm.getLeafId();
            }
            row.fragment = safe;
            row.origin = meta.origin;
            row.cancelled = false;
            shown = safe;
            hooks.onText?.(text, safe);
          },
          onUsage: (usage) => {
            meta.usage = combined(meta.usage, usage);
            memory.usage = undefined;
            if (row) row.usage = meta.usage;
          },
          onPartial: () => {
            meta.partial = true;
          },
          onContext: (percent, thinking, reasoning) => {
            meta.reasoning = reasoning;
            meta.percent = percent;
            meta.thinking = thinking;
          },
        },
        hooks,
      );
      signal.throwIfAborted();
      const cited = sourceNumbers(replyText(reply), meta.sourceStarts);
      if (items.some((_, i) => cited.has(i + 1))) meta.sources = items.map(({ text: _, ...ref }) => ref);
      if (!authorized(ws, meta)) throw new ScopeChanged(false);
      if (side)
        chat.backgroundRestricted = Math.max(
          chat.backgroundRestricted ?? 0,
          omissions.restricted - (chat.restricted ?? 0),
        );
      if (sm) {
        if (omissions.invalid) memory.save?.();
        chat.compactUsage = undefined;
        sm.appendCustomEntry("ata-references", meta);
        sm.appendMessage(reply);
        const ids = new Set(row?.supersedes);
        if (ids.size) sm.appendCustomEntry("ata-superseded", [...ids]);
        chat.leaf = sm.getLeafId();
      }
      chat.unanswered = chat.unanswered?.filter(
        (p) => p.id !== row?.id && !row?.supersedes?.includes(p.id),
      );
      const turn = {
        query,
        at: row?.position ?? at,
        reply,
        ...meta,
        sessionId,
      };
      chat.binding = meta.binding;
      chat.turns.push(turn);
      syncPending(chat);
      return turn;
    } catch (error) {
      if (row && memory.usage) {
        row.usage = combined(row.usage, memory.usage);
        chat.compactUsage = row.usage;
      }
      if (row?.usage) record();
      if (row) hooks.onFailedTurn?.(row.id);
      if (row && error instanceof PassingError) {
        row.cause = error.cause;
        row.cancelled = false;
        record();
      }
      if (signal.aborted) {
        if (row && signal.reason?.name === "AbortError") {
          row.cancelled = true;
          row.stopped = signal.reason instanceof EscStop && !!row.binding && !!meta.origin;
          if (row.stopped && !row.fragment) row.origin = meta.origin;
          record();
        }
        throw signal.reason;
      }
      if (error instanceof AuthenticationFailed && observed) {
        error.refusal = {
          binding: observed,
          sessionId,
          key,
          signedIn:
            !!refused &&
            ((refused.signedIn && !restartedKey(refused)) ||
              (!!observed.stamp && observed.stamp !== refused.binding.stamp)),
        };
        if (row) {
          row.denied = error.denied;
          row.refused = error.refusal;
          record();
        }
      }
      if (row && (error instanceof AdmissionFailure || error instanceof ModelUnavailable)) {
        if (!replacement || row.failureCode !== "model_not_found")
          row.failureCode = error instanceof AdmissionFailure ? error.code : "model_not_found";
        record();
      }
      if (row && error instanceof ScopeChanged) {
        row.review = "access";
        row.cancelled = false;
        record();
      }
      if (error instanceof ScopeChanged) {
        if (row) row.fragment = undefined;
        throw error;
      }
      throw error;
    }
  };
  if (side) return send();
  const folder = await directory(dir(ws));
  const sm = chat.file ? undefined : SessionManager.create(dirname(folder), folder);
  const file = chat.file ?? sm?.getSessionFile();
  if (!file) throw new UserError("Unable to create a conversation.");
  return exclusive(`${file}.run`, () => send(sm ?? writer(file, folder)), false);
}
