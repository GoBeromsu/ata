import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Workspace } from "../config.ts";
import { UserError } from "../safety.ts";
import { markdownPaths, readNote } from "../vault.ts";

export async function shelf(ws: Workspace, signal: AbortSignal) {
  const recent: { path: string; time: number }[] = [];
  for await (const path of markdownPaths(ws, signal)) {
    const info = await lstat(join(ws.vault, path)).catch(() => undefined);
    if (!info?.isFile() || info.nlink !== 1) continue;
    recent.push({ path, time: info.mtimeMs });
    recent.sort((a, b) => b.time - a.time || a.path.localeCompare(b.path));
    if (recent.length > 12) recent.pop();
  }
  const latest = [];
  for (const row of recent) {
    signal.throwIfAborted();
    const note = await readNote(ws, row.path).catch(() => undefined);
    if (note) latest.push({ path: note.path, title: note.title });
    if (latest.length === 3) break;
  }
  return latest;
}

async function openDefault(target: string, signal: AbortSignal, failure: string) {
  signal.throwIfAborted();
  const command = process.platform === "darwin" ? "/usr/bin/open" : "/usr/bin/xdg-open";
  try {
    await promisify(execFile)(command, [target], { signal, timeout: 10000 });
  } catch {
    signal.throwIfAborted();
    throw new UserError(failure);
  }
}

export async function openInEditor(ws: Workspace, path: string, signal: AbortSignal) {
  const note = await readNote(ws, path);
  await openDefault(
    join(ws.vault, note.path),
    signal,
    "No Markdown editor opened. Use /read to inspect the source here.",
  );
}

export async function openLogin(url: URL, signal: AbortSignal) {
  if (url.protocol !== "https:" || url.username || url.password)
    throw new UserError("Invalid login URL.");
  await openDefault(url.href, signal, "Unable to open a browser. Use Ctrl+Y to copy the link.");
}
