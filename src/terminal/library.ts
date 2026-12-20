import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "../config.ts";
import { markdownPaths, readNote } from "../vault.ts";

export type Shelf = {
  count: number;
  limited: boolean;
  latest: { path: string; title: string }[];
};

export async function shelf(ws: Workspace, signal: AbortSignal): Promise<Shelf> {
  const paths = [];
  let limited = false;
  for await (const path of markdownPaths(ws, signal)) {
    if (paths.length >= 5000) {
      limited = true;
      break;
    }
    const info = await lstat(join(ws.vault, path)).catch(() => undefined);
    if (info?.isFile() && info.nlink === 1) paths.push({ path, time: info.mtimeMs });
  }
  const latest = [];
  for (const row of paths.sort((a, b) => b.time - a.time || a.path.localeCompare(b.path)).slice(0, 12)) {
    const note = await readNote(ws, row.path).catch(() => undefined);
    if (note) latest.push({ path: note.path, title: note.title });
    if (latest.length === 3) break;
  }
  return { count: paths.length, limited, latest };
}
