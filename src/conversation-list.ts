import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Workspace } from "./config.ts";
import { statIfPresent, UserError } from "./safety.ts";

// Senpi's list persists message text in .session-summaries.index. Read only
// metadata records here. Message decoding belongs to readConversation.
function metadata(path: string, state: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) return;
    const lines = readFileSync(fd, "utf8").trimEnd().split("\n");
    const header: unknown = JSON.parse(lines[0] ?? "");
    if (
      !header ||
      typeof header !== "object" ||
      !("type" in header) ||
      header.type !== "session" ||
      !("id" in header) ||
      typeof header.id !== "string" ||
      !header.id ||
      !("cwd" in header) ||
      header.cwd !== state
    )
      return;
    let name = "",
      project: string | undefined,
      count = 0,
      review = false;
    for (const line of lines) {
      if (line.startsWith('{"type":"message"')) {
        if (line.includes('"message":{"role":"user"')) count++;
        continue;
      }
      if (line.startsWith('{"type":"custom","customType":"ata-references"')) {
        if (!line.includes('"sources":[]') || !line.includes('"paths":[]')) review = true;
        continue;
      }
      if (
        !line.startsWith('{"type":"session_info"') &&
        !line.startsWith('{"type":"custom","customType":"ata-project"')
      )
        continue;
      const item: unknown = JSON.parse(line);
      if (!item || typeof item !== "object") continue;
      if ("name" in item && typeof item.name === "string") name = item.name;
      if ("data" in item && typeof item.data === "string") project = item.data;
    }
    const end: unknown = JSON.parse(lines.at(-1) ?? "");
    if (!name || !end || typeof end !== "object" || !("id" in end) || typeof end.id !== "string") return;
    return {
      id: header.id,
      path,
      name,
      project,
      count,
      review,
      modified: info.mtime,
      inode: info.ino,
      leaf: end.id,
    };
  } finally {
    closeSync(fd);
  }
}
export async function sessions(ws: Workspace, signal: AbortSignal) {
  const dir = join(ws.state, "conversations");
  if (!(await statIfPresent(dir))) return [];
  if ((await realpath(dir)).normalize() !== dir.normalize())
    throw new UserError("Unsafe conversation path.");
  const result = [];
  for (const [index, file] of (await readdir(dir, { withFileTypes: true })).entries()) {
    if (index % 32 === 31) await setImmediate();
    signal.throwIfAborted();
    if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
    try {
      const row = metadata(join(dir, file.name), ws.state);
      if (row) result.push(row);
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      if (
        error instanceof Error &&
        "code" in error &&
        ["ENOENT", "ELOOP", "EACCES"].includes(String(error.code))
      )
        continue;
      throw error;
    }
  }
  return result.sort((a, b) => +b.modified - +a.modified || b.path.localeCompare(a.path));
}
