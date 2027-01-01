import { createHash } from "node:crypto";
import type { Workspace } from "./config.ts";
import { inventory } from "./scope.ts";
import { buildIndex, type Index, type SearchMode } from "./search-index.ts";

async function fingerprint(ws: Workspace, signal?: AbortSignal) {
  const digest = createHash("sha256");
  for await (const { path, stamp } of inventory(ws, signal))
    digest.update(`${JSON.stringify([path, stamp])}\n`);
  return digest.digest("hex");
}

// Reuses one index while every visible path, file stamp and permission is the same.
export function noteSearch(ws: Workspace, options?: Parameters<typeof buildIndex>[2]) {
  let held: { key: string; index: Index } | undefined;
  return async (query: string, mode?: SearchMode, limit?: number, signal?: AbortSignal) => {
    // Taken before building, so a change during the build forces another build next time.
    const key = await fingerprint(ws, signal);
    if (held?.key !== key) held = { key, index: await buildIndex(ws, signal, options) };
    const { index } = held;
    // Retry failed notes on the next call instead of remembering the gap.
    if (index.skipped || index.limited) held = undefined;
    try {
      return { index, found: await index.retrieveAsync(query, mode, limit, signal) };
    } catch (error) {
      held = undefined;
      throw error;
    }
  };
}

// Chat creates new tool definitions on every turn. Keep only the local
// lexical/graph index, never a result list or a tool's numbered passages.
const sessions = new WeakMap<Workspace, { index: Index; idle?: NodeJS.Timeout }>();
function releaseAfterIdle(owner: WeakRef<Workspace>) {
  const timer = setTimeout(() => {
    const ws = owner.deref();
    if (ws && sessions.get(ws)?.idle === timer) sessions.delete(ws);
  }, 5 * 60_000);
  return timer.unref();
}
export async function searchNotes(
  ws: Workspace,
  query: string,
  { signal, building }: { signal: AbortSignal; building: (active: boolean) => void },
) {
  const prior = sessions.get(ws);
  clearTimeout(prior?.idle);
  let index = prior?.index;
  // A concurrent lookup must never observe a partially refreshed index.
  sessions.delete(ws);
  if (!index || !(await index.refresh(signal))) {
    signal.throwIfAborted();
    building(true);
    try {
      index = await buildIndex(ws, signal);
    } finally {
      building(false);
    }
  }
  const result = await index.retrieveAsync(query, "hybrid", undefined, signal);
  signal.throwIfAborted();
  sessions.set(ws, {
    index,
    idle: index.notes >= 20000 ? releaseAfterIdle(new WeakRef(ws)) : undefined,
  });
  return result;
}
