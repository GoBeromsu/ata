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
