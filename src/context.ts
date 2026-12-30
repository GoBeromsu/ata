import type { Workspace } from "./config.ts";
import { hash, UserError } from "./safety.ts";
import { noteStamp } from "./scope.ts";
import type { Exchange, Reply } from "./senpi.ts";
import type { Evidence } from "./vault.ts";

export type ChatScope = {
  readonly project: string;
  readonly revision: string;
  readonly instructions?: string;
};
type Bound = Workspace & { readonly chatScope?: () => ChatScope };
export function withChatScope(ws: Workspace, current: () => ChatScope): Workspace {
  const bound: Bound = { ...ws, chatScope: current };
  return bound;
}

export function currentScope(ws: Bound) {
  const scope = ws.chatScope?.();
  return {
    project: hash(JSON.stringify([ws.vault, scope?.project])),
    revision: hash(JSON.stringify([scope?.revision, scope?.instructions])),
    instructions: scope?.instructions,
  };
}

export type Origin = {
  readonly project: string;
  readonly revision: string;
  readonly notes: readonly { path: string; stamp: string }[];
};
export type History = Exchange & {
  turnId?: string;
  sources?: Omit<Evidence, "text">[];
  origin?: Origin;
};
export type Omissions = {
  compressed: string[];
  omitted: number;
  restricted: number;
  excerpts: number;
};

export function authorized(ws: Workspace, turn: Pick<History, "origin" | "sources">, side = false) {
  const scope = currentScope(ws);
  const origin = turn.origin;
  if (!origin || origin.project !== scope.project || origin.revision !== scope.revision) return false;
  if (!Array.isArray(origin.notes) || (side && origin.notes.length)) return false;
  return (
    origin.notes.every((n) => !!n.stamp && n.stamp === noteStamp(ws, n.path)) &&
    (turn.sources ?? []).every((ref) => origin.notes.some((n) => n.path === ref.path))
  );
}

// Private to live evidence: never expose filesystem stamps in tool output.
const versions = new WeakMap<Evidence, Map<string, string>>();
export function bindEvidence(item: Evidence, version: (path: string) => string | undefined) {
  const reads = new Map<string, string>();
  for (const path of [item.path, ...(item.route ?? [])]) {
    const stamp = version(path);
    if (!stamp) throw new UserError("Evidence access changed. Start /new.");
    reads.set(path, stamp);
  }
  versions.set(item, reads);
}

export function readable(ws: Workspace, turn: History & { earlier?: boolean }) {
  if (!turn.earlier) return authorized(ws, turn);
  const scope = currentScope(ws);
  const origin = turn.origin;
  return (
    origin &&
    origin.project === scope.project &&
    origin.revision === scope.revision &&
    origin.notes.every((n) => !!noteStamp(ws, n.path)) &&
    (turn.sources ?? []).every((ref) => origin.notes.some((n) => n.path === ref.path))
  );
}

export function provenance(ws: Workspace, history: History[], items: Evidence[]): Origin {
  const { project, revision } = currentScope(ws);
  const notes = new Map<string, string>();
  for (const turn of history)
    for (const n of turn.origin?.notes ?? []) if (!notes.has(n.path)) notes.set(n.path, n.stamp);
  for (const item of items)
    for (const path of [item.path, ...(item.route ?? [])]) {
      const stamp = noteStamp(ws, path);
      if (!stamp) throw new UserError("Evidence access changed. Start /new.");
      if (!notes.has(path)) notes.set(path, versions.get(item)?.get(path) ?? stamp);
    }
  return { project, revision, notes: Array.from(notes, ([path, stamp]) => ({ path, stamp })) };
}

export function replyText(reply: Reply) {
  return reply.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
}

export function context(turns: History[], available: Evidence[] = []): History[] {
  return turns.map((turn) => {
    if (!turn.sources?.length) return turn;
    const text = replyText(turn.reply).replace(/\[(\d+)\]/g, (_, n) => {
      const ref = turn.sources?.[Number(n) - 1];
      if (!ref) return "";
      const current = available.findIndex(
        (item) => item.digest === ref.digest && item.line === ref.line && item.path === ref.path,
      );
      return current >= 0 ? `[${current + 1}]` : `〈${ref.title}〉`;
    });
    return { ...turn, reply: { ...turn.reply, content: [{ type: "text", text }] } };
  });
}

// Input estimate only. Budget two tokens per composed Hangul syllable rather
// than charging its three UTF-8 bytes. Other text uses the conservative byte bound.
export function estimate(text: string) {
  return Buffer.byteLength(text) - (text.match(/[가-힣]/g)?.length ?? 0);
}

export function inputRoom(
  model: { contextWindow: number; maxTokens: number },
  system: string,
  tools: readonly unknown[],
) {
  const room = model.contextWindow - model.maxTokens - 512 - Buffer.byteLength(JSON.stringify(tools));
  const remaining = room - Buffer.byteLength(system);
  if (!Number.isFinite(remaining) || remaining < 1)
    throw new UserError(
      "Model context too small. Shorten SOUL, USER, MEMORY or project rules, reduce tools or choose a larger model.",
    );
  return remaining;
}

function edge(text: string) {
  const points = Array.from(text);
  return points.length <= 96 ? text : `${points.slice(0, 64).join("")}…${points.slice(-32).join("")}`;
}

export function budget(turns: History[], remaining: number, omissions: Omissions) {
  const selected: History[] = [];
  let room = remaining;
  let compact = false;
  for (const turn of turns.toReversed()) {
    const text = replyText(turn.reply);
    const size = estimate(turn.query) + estimate(text) + 64;
    if (!compact && size <= room) {
      selected.push(turn);
      room -= size;
      continue;
    }
    compact = true;
    if (turn.turnId && room > 64) {
      const query = `[Extract ${turn.turnId}] ${edge(turn.query)}`;
      const extract = edge(text);
      const cost = estimate(query) + estimate(extract) + 64;
      if (cost <= room && cost < size) {
        selected.push({
          ...turn,
          query,
          reply: { ...turn.reply, content: [{ type: "text", text: extract }] },
        });
        omissions.compressed.push(turn.turnId);
        room -= cost;
        continue;
      }
    }
    omissions.omitted++;
  }
  return selected.reverse();
}
