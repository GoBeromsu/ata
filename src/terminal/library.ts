import { execFile } from "node:child_process";
import { writeSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Workspace } from "../config.ts";
import { UserError } from "../safety.ts";
import type { Interaction } from "../senpi.ts";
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

// pi-tui owns normal start/stop (including suspend). External launchers
// can overlap, and an uncaught exception need not unwind the UI's finally.
let launchers = 0;
let tracking: ((enabled: boolean) => void) | undefined;
const mouseOff = "\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l";
export function trackMouse(write: (data: string) => void) {
  const reset = () => writeSync(1, mouseOff);
  process.on("exit", reset);
  tracking = (enabled) => write(enabled ? "\x1b[?1000h\x1b[?1002h\x1b[?1006h" : mouseOff);
  return () => {
    tracking = undefined;
    process.off("exit", reset);
  };
}

async function openDefault(target: string, signal: AbortSignal, failure: string) {
  signal.throwIfAborted();
  const command = process.platform === "darwin" ? "/usr/bin/open" : "/usr/bin/xdg-open";
  if (++launchers === 1) tracking?.(false);
  try {
    await promisify(execFile)(command, [target], { signal, timeout: 10000 });
  } catch {
    signal.throwIfAborted();
    throw new UserError(failure);
  } finally {
    if (--launchers === 0) tracking?.(true);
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

export const overSsh = () =>
  !!(process.env.SSH_TTY || process.env.SSH_CLIENT || process.env.SSH_CONNECTION);
export async function openLogin(url: URL, signal: AbortSignal) {
  if (url.protocol !== "https:" || url.username || url.password)
    throw new UserError("Invalid login URL.");
  await openDefault(url.href, signal, "Unable to open a browser. Use Ctrl+Y to copy the link.");
}

export function loginEvents(
  apiKey: boolean,
  signal: AbortSignal,
  show: (status: "opening" | "manual" | "waiting" | "device", link?: URL, code?: string) => void,
): Interaction["notify"] {
  let link: URL | undefined;
  return (event) => {
    if (signal.aborted || apiKey) return;
    if (event.type === "progress" || event.type === "info") {
      if (!link) show("waiting");
      return;
    }
    if (link) return;
    const address = event.type === "auth_url" ? event.url : event.verificationUri;
    const url = URL.parse(address);
    if (url?.protocol !== "https:" || url.username || url.password)
      throw new UserError("Unexpected sign-in address.");
    link = url;
    if (event.type === "device_code") return show("device", url, event.userCode);
    if (overSsh()) return show("manual", url);
    show("opening", url);
    void openLogin(url, signal).catch(() => {
      if (!signal.aborted) show("manual", url);
    });
  };
}
