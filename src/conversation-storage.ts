import { lstatSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Workspace } from "./config.ts";
import { currentScope } from "./context.ts";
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
async function drafts(ws: Workspace, digest: string) {
  const path = join(ws.state, "composer");
  const info = await statIfPresent(path);
  if (!info) return [];
  if (
    !info.isDirectory() ||
    info.mode & 0o077 ||
    (await realpath(path)).normalize() !== path.normalize()
  )
    throw unsafe();
  const match = new RegExp(`^(?:\\.reading-)?(?:[a-f0-9]{64}\\.)?${digest}-\\d+-[a-f0-9-]{36}\\.json$`);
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
type Target = { path: string; id: string; inode: number };
// Persist identities, never executable paths. A retry intersects the confirmed
// set with files that are still eligible under today's ownership checks.
function identity(path: string) {
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1) throw unsafe();
  return hash(
    JSON.stringify([basename(path), info.dev, info.ino, info.birthtimeMs, info.mtimeMs, info.size]),
  );
}
function intent(ws: Workspace, path: string, digest: string) {
  return `${path}.cleanup-${currentScope(ws).project}-${digest}`;
}
export class IncompleteDeletion extends UserError {}
async function caches(folder: string) {
  const files = [];
  for (const name of await readdir(folder)) {
    if (!/^\.session-summaries\.index(?:\.tmp-[\w.-]+)?$/.test(name)) continue;
    const path = join(folder, name);
    const info = await lstat(path);
    if (!info.isFile() || info.nlink !== 1) throw unsafe();
    files.push(path);
  }
  return files;
}
async function cleanUp(ws: Workspace, path: string, digest: string) {
  const marker = intent(ws, path, digest);
  if (await statIfPresent(path)) return false;
  const info = await lstat(marker);
  if (!info.isFile() || info.nlink !== 1) throw unsafe();
  // Older empty markers give no authority over a draft that exists now.
  if (!info.size) return false;
  const confirmed = new Set((await readBounded(marker, 1024 * 1024)).toString("utf8").split("\n"));
  const listed = (file: string) => confirmed.has(identity(file));
  const left = [];
  try {
    for (const file of await drafts(ws, digest)) if (listed(file)) await unlink(file);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    left.push("draft and queue");
  }
  try {
    // Another deletion may replace the shared index between attempts.
    // forget removes only this transcript's row from the live index.
    const indexes = (await caches(dirname(path))).filter(
      (file) => basename(file) === ".session-summaries.index" || listed(file),
    );
    if (left.length && indexes.length) left.push("index");
    else for (const file of indexes) await forget(file, path);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    left.push("index");
  }
  try {
    for (const file of await expired(path))
      if (listed(file) && markerFile(file) !== undefined) unlinkSync(file);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    left.push("open marker");
  }
  if (!left.length) {
    try {
      await unlink(marker);
      return true;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      left.push("cleanup marker");
    }
  }
  throw new IncompleteDeletion(
    `Conversation deleted. Remaining: ${left.join(", ")}. Use /delete retry.`,
  );
}
export async function retryDeletion(ws: Workspace, only?: Target) {
  const folder = join(ws.state, "conversations");
  if (!(await statIfPresent(folder))) return 0;
  if ((await realpath(folder)).normalize() !== folder.normalize()) throw unsafe();
  let count = 0;
  for (const name of await readdir(folder)) {
    const parts = /^(.+\.jsonl)\.cleanup-([a-f0-9]{64})-([a-f0-9]{64})$/.exec(name);
    if (!parts?.[1] || parts[2] !== currentScope(ws).project || !parts[3]) continue;
    const path = join(folder, parts[1]),
      digest = parts[3];
    if (only && (only.path !== path || hash(only.id) !== digest)) continue;
    if (await statIfPresent(path)) continue;
    const completed = await exclusive(
      `${path}.run`,
      () => exclusive(join(ws.state, "composer"), () => cleanUp(ws, path, digest)),
      false,
    );
    if (completed) count++;
  }
  return count;
}
export async function removeConversation(ws: Workspace, row: Target) {
  const digest = hash(row.id);
  const marker = intent(ws, row.path, digest);
  await exclusive(join(ws.state, "composer"), async () => {
    const confirmed = [
      ...(await expired(row.path)),
      ...(await drafts(ws, digest)),
      ...(await caches(dirname(row.path))),
    ].map(identity);
    const manifest = ["v1", ...confirmed].join("\n");
    if (manifest.length > 1024 * 1024) throw unsafe();
    if ((await owned(ws, row.path)) !== row.inode) throw unsafe();
    await replaceOwned(marker, manifest);
    try {
      await unlink(row.path);
    } catch (error) {
      unlinkSync(marker);
      throw error;
    }
    await cleanUp(ws, row.path, digest);
  });
}
