import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SessionManager } from "@code-yeongyu/senpi";
import type { Workspace } from "./config.ts";
import { clean, directory, exclusive, redact, statIfPresent, UserError } from "./safety.ts";
import { type Effort, type Exchange, replyText, respond, type Usage } from "./senpi.ts";
import type { Evidence } from "./vault.ts";

type Details = {
  sources: Omit<Evidence, "text">[];
  partial?: boolean;
  usage?: Usage;
  percent?: number;
  reasoning?: boolean;
  thinking?: Effort;
};
export type Turn = Exchange & Details;
export type Chat = {
  turns: Turn[];
  id?: string;
  file?: string;
  leaf?: string | null;
  model?: string;
  pending?: string;
  excerpts?: Evidence[];
};
type Hooks = {
  signal: AbortSignal;
  thinking?: Effort;
  onText?: (delta: string) => void;
  onProgress?: (stage: string) => void;
  onSources?: (items: Evidence[]) => void;
  background?: Exchange[];
};

const dir = (ws: Workspace) => join(ws.state, "conversations");

export async function sessions(ws: Workspace, signal: AbortSignal) {
  if (!(await statIfPresent(dir(ws)))) return [];
  const rows = await SessionManager.list(await realpath(ws.state), dir(ws), undefined, signal);
  signal.throwIfAborted();
  return rows.filter((row) => row.name).sort((a, b) => +b.modified - +a.modified);
}

export async function restoreChat(ws: Workspace, id: string, signal: AbortSignal): Promise<Chat> {
  const rows = (await sessions(ws, signal)).filter((row) => row.id.startsWith(id));
  if (rows.length !== 1 || !rows[0]) throw new UserError("Choose one conversation in this folder.");
  const { path: file } = rows[0];
  const sm = SessionManager.open(file, dir(ws));
  const chat: Chat = { turns: [], file, id: sm.getSessionId() };
  let at = 0;
  let details: Details = { sources: [] };
  for (const entry of await sm.getEntries()) {
    signal.throwIfAborted();
    if (entry.type === "custom" && entry.customType === "ata-model" && typeof entry.data === "string")
      chat.model = entry.data;
    if (entry.type === "custom" && entry.customType === "ata-references")
      details = entry.data as Details;
    if (entry.type !== "message") continue;
    const m = entry.message;
    if (m.role === "user" && typeof m.content === "string") {
      chat.pending = m.content;
      at = m.timestamp;
      details = { sources: [] };
    }
    if (m.role === "assistant" && chat.pending && m.stopReason === "stop") {
      chat.turns.push({ query: chat.pending, at, reply: m, ...details });
      delete chat.pending;
    }
  }
  chat.leaf = sm.getLeafId();
  return chat;
}

export function context(turns: (Exchange & Partial<Details>)[], available: Evidence[] = []) {
  let remaining = 32 * 1024;
  const recent: Exchange[] = [];
  for (const turn of turns.slice(-12).reverse()) {
    let reply = turn.reply;
    if (turn.sources?.length) {
      const text = replyText(reply).replace(/\[(\d+)\]/g, (_, n) => {
        const ref = turn.sources?.[Number(n) - 1];
        if (!ref) return "";
        const current = available.findIndex(
          (item) => item.digest === ref.digest && item.line === ref.line && item.path === ref.path,
        );
        return current >= 0 ? `[${current + 1}]` : `〈${ref.title}〉`;
      });
      reply = { ...reply, content: [{ type: "text", text }] };
    }
    remaining -= Buffer.byteLength(turn.query) + Buffer.byteLength(replyText(reply));
    if (remaining < 0) break;
    recent.unshift({ query: turn.query, at: turn.at, reply });
  }
  return recent;
}

export async function converse(ws: Workspace, chat: Chat, input: string, hooks: Hooks) {
  const query = clean(input).trim();
  const model = ws.config.model;
  if (!query || query.length > 16000 || query !== redact(query))
    throw new UserError("Use a message without credentials, up to 16,000 characters.");
  if (!model) throw new UserError("Choose a model with /model or sign in with /login.");
  if (chat.model && model.split("/")[0] !== chat.model.split("/")[0])
    throw new UserError("Start /new before sending a conversation to another provider.");
  const side = hooks.background !== undefined;
  const at = Date.now();
  const signal = AbortSignal.any([hooks.signal, AbortSignal.timeout(ws.config.limits.seconds * 1000)]);
  const send = async (sm?: SessionManager) => {
    signal.throwIfAborted();
    if (sm) {
      if (chat.file && sm.getLeafId() !== chat.leaf)
        throw new UserError("This session changed in another terminal. Reopen it with /sessions.");
      if (!chat.file) {
        await sm.persistHeaderNow();
        sm.appendSessionInfo(query.replace(/\s+/g, " ").slice(0, 96));
        chat.file = sm.getSessionFile();
        chat.id = sm.getSessionId();
      }
      sm.appendCustomEntry("ata-model", model);
      sm.appendMessage({ role: "user", content: query, timestamp: at });
      chat.pending = query;
      chat.leaf = sm.getLeafId();
    }
    const items = !side && chat.model === model ? [...(chat.excerpts ?? [])] : [];
    chat.model = model;
    const meta: Details = { sources: [] };
    try {
      const reply = await respond(ws, {
        mode: side ? "side" : "chat",
        query,
        model,
        items,
        signal,
        sessionId: chat.id,
        history: context([...(hooks.background ?? []), ...chat.turns], items),
        thinking: hooks.thinking,
        onProgress: hooks.onProgress,
        onText: hooks.onText,
        onUsage: (usage) => {
          meta.usage = usage;
        },
        onPartial: () => {
          meta.partial = true;
        },
        onContext: (percent, thinking, reasoning) => {
          meta.reasoning = reasoning;
          meta.percent = percent;
          meta.thinking = thinking;
        },
      });
      signal.throwIfAborted();
      const cited = new Set([...replyText(reply).matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
      if (cited.size) meta.sources = items.map(({ text: _, ...ref }) => ref);
      chat.excerpts = items.filter((_, i) => cited.has(i + 1)).slice(0, 5);
      if (sm) {
        sm.appendCustomEntry("ata-references", meta);
        sm.appendMessage(reply);
        chat.leaf = sm.getLeafId();
        delete chat.pending;
      }
      const turn = { query, at, reply, ...meta };
      chat.turns.push(turn);
      return turn;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (items.length) hooks.onSources?.(items);
      throw error;
    }
  };
  if (side) return send();
  const folder = await directory(dir(ws));
  const sm = chat.file ? undefined : SessionManager.create(dirname(folder), folder);
  const file = chat.file ?? sm?.getSessionFile();
  if (!file) throw new UserError("Unable to create a conversation.");
  return exclusive(`${file}.run`, () => send(sm ?? SessionManager.open(file, folder)), false);
}
