import { lstat, mkdir, realpath } from "node:fs/promises";
import { join, parse, sep } from "node:path";
import type { Workspace } from "./config.ts";
import { clean, hash, readBounded, redact, statIfPresent, UserError } from "./safety.ts";

export function checkSensitive(...values: string[]) {
  for (const value of values) {
    if (redact(value) !== clean(value)) throw new UserError("Sensitive input rejected.");
  }
}

export async function privateFolder(ws: Workspace, child?: "sources" | "drafts") {
  const state = join(ws.home, "workspaces", hash(ws.vault).slice(0, 24));
  if (
    !ws.vault ||
    ws.state !== state ||
    (await realpath(ws.vault)).normalize() !== ws.vault.normalize() ||
    state === ws.vault ||
    state.startsWith(ws.vault + sep) ||
    ws.vault.startsWith(ws.home + sep)
  )
    throw new UserError("Unsafe capture workspace.");
  const folder = child ? join(state, child) : state;
  let current = parse(folder).root;
  for (const part of folder.slice(current.length).split(sep)) {
    current = join(current, part);
    if (!(await statIfPresent(current))) await mkdir(current, { recursive: true, mode: 0o700 });
    const info = await lstat(current);
    if (!info.isDirectory() || ((current === state || current === folder) && info.mode & 0o077))
      throw new UserError("Expected private workspace directories without links.");
  }
  if ((await realpath(folder)).normalize() !== folder.normalize())
    throw new UserError("Workspace directory changed.");
  return folder;
}

export async function privateBytes(path: string, limit: number) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077)
    throw new UserError("Expected private workspace file without links.");
  return readBounded(path, limit);
}
