import { lstatSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Workspace } from "./config.ts";
import { exclusive, hash, readBounded, replaceOwned, statIfPresent, UserError } from "./safety.ts";

const unsafe = () => new UserError("Unsafe conversation path.");
export async function owned(ws: Workspace, file: string) {
  const info = await lstat(file);
  if (
    dirname(file) !== join(ws.state, "conversations") ||
    (await realpath(file)).normalize() !== file.normalize() ||
    !info.isFile() ||
    info.nlink !== 1 ||
    !file.endsWith(".jsonl")
  )
    throw unsafe();
  return info.ino;
}
function markerFile(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return;
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size ||
    realpathSync(path).normalize() !== path.normalize()
  )
    throw unsafe();
  return info.ino;
}
export function presence() {
  let active: { path: string; inode: number } | undefined;
  function close() {
    if (active && markerFile(active.path) === active.inode) unlinkSync(active.path);
    active = undefined;
  }
  return {
    close,
    open(ws: Workspace, chat: { file?: string }) {
      const file = chat.file;
      if (!file) return;
      const path = `${file}.open-${process.pid}`;
      if (active?.path === path) return;
      if (
        dirname(file) !== join(ws.state, "conversations") ||
        realpathSync(file).normalize() !== file.normalize() ||
        !lstatSync(file).isFile()
      )
        throw unsafe();
      close();
      try {
        // A PID is unique while live. A marker left by a previous incarnation is ours to reclaim.
        if (markerFile(path) === undefined) writeFileSync(path, "", { flag: "wx", mode: 0o600 });
        const inode = markerFile(path);
        if (inode !== undefined) active = { path, inode };
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            "code" in error &&
            ["EACCES", "EPERM", "EROFS"].includes(String(error.code))
          )
        )
          throw error;
        // A read-only viewer doesn't own the file and cannot block its writer.
      }
    },
  };
}
async function expired(file: string) {
  const stale: string[] = [];
  const prefix = `${file}.open-`;
  for (const name of await readdir(dirname(file))) {
    const path = join(dirname(file), name);
    if (!path.startsWith(prefix)) continue;
    const suffix = path.slice(prefix.length);
    if (!/^[1-9]\d{0,9}$/.test(suffix)) continue;
    const pid = Number(suffix);
    if (pid === process.pid || pid > 2147483647) continue;
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") {
        if (markerFile(path) !== undefined) stale.push(path);
        continue;
      }
    }
    throw new UserError("Conversation open in another terminal.");
  }
  return stale;
}
async function drafts(ws: Workspace, id: string) {
  const path = join(ws.state, "composer");
  const info = await statIfPresent(path);
  if (!info) return [];
  if (
    !info.isDirectory() ||
    info.mode & 0o077 ||
    (await realpath(path)).normalize() !== path.normalize()
  )
    throw unsafe();
  const match = new RegExp(
    `^(?:\\.reading-)?(?:[a-f0-9]{64}\\.)?${hash(id)}-\\d+-[a-f0-9-]{36}\\.json$`,
  );
  const files = [];
  for (const name of await readdir(path)) {
    if (!match.test(name)) continue;
    const file = join(path, name);
    const entry = await lstat(file);
    if (!entry.isFile() || entry.nlink !== 1 || entry.mode & 0o077) throw unsafe();
    files.push(file);
  }
  return files;
}
// Old Senpi list records are newline-delimited, one per file. Never leave
// a second copy if this expendable cache is unreadable or cannot be replaced.
async function forget(cache: string, file: string) {
  try {
    const text = (await readBounded(cache, 64 * 1024 * 1024)).toString("utf8");
    const lines = text.trimEnd().split("\n");
    const header: unknown = JSON.parse(lines[0] ?? "");
    if (header && typeof header === "object" && "version" in header && header.version === 2) {
      const keep = lines.filter((line, i) => {
        if (!i) return true;
        const row: unknown = JSON.parse(line);
        if (!row || typeof row !== "object" || !("file" in row) || typeof row.file !== "string")
          throw new SyntaxError("Invalid cached file");
        return basename(row.file) !== basename(file);
      });
      if (keep.length === lines.length) return;
      if (keep.length > 1) {
        await replaceOwned(cache, `${keep.join("\n")}\n`);
        return;
      }
    }
  } catch (error) {
    if (!(error instanceof Error)) throw error;
  }
  await unlink(cache);
}
export async function removeConversation(
  ws: Workspace,
  row: { id: string; path: string; inode: number },
) {
  // Lock the same namespace as draft restoration. Never read or delete general drafts.
  const composer = join(ws.state, "composer");
  await exclusive(composer, async () => {
    const stale = await expired(row.path);
    const saved = await drafts(ws, row.id);
    const cache = join(dirname(row.path), ".session-summaries.index");
    const info = await statIfPresent(cache);
    if (info && (!info.isFile() || info.nlink !== 1)) throw unsafe();
    if ((await owned(ws, row.path)) !== row.inode) throw unsafe();
    if (info) await forget(cache, row.path);
    for (const path of stale) if (markerFile(path) !== undefined) unlinkSync(path);
    for (const path of saved) await unlink(path);
    await unlink(row.path);
  });
}
