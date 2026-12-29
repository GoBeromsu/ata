import { randomUUID } from "node:crypto";
import { chmod, link, lstat, mkdir, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { checkSensitive, privateBytes, privateFolder } from "./capture-state.ts";
import type { Workspace } from "./config.ts";
import { authorizeDestination, Unconfirmed } from "./policy.ts";
import { hash, publish, readBounded, statIfPresent, UserError } from "./safety.ts";
import { allowed, requireNote } from "./scope.ts";
import { MAX_NOTE } from "./vault.ts";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z.string().regex(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
const entry = z.strictObject({
  id: identifier,
  path: z.string(),
  kind: z.enum(["create", "edit", "restore"]),
  time: z.iso.datetime(),
  beforeDigest: digest.nullable(),
  afterDigest: digest.nullable(),
  scope: z.string(),
  policyDigest: digest,
  head: z.string().optional(),
  restores: identifier.optional(),
});
const outcome = z.strictObject({
  status: z.enum(["applied", "partial"]),
  commit: z.string().optional(),
});
export type HistoryEntry = z.infer<typeof entry> & {
  status: "prepared" | "applied" | "partial";
  commit?: string;
};

async function folder(path: string, create = false) {
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || info.mode & 0o077) throw new UserError("Unsafe recovery directory.");
  return path;
}

export async function historyRoot(ws: Workspace) {
  return folder(join(await privateFolder(ws), "note-history"), true);
}

export async function current(ws: Workspace, path: string) {
  await authorizeDestination(ws, path);
  const file = join(ws.vault, path);
  if (!(await statIfPresent(file))) return null;
  const stamp = requireNote(ws, path);
  const bytes = await readBounded(file, MAX_NOTE);
  if (requireNote(ws, path) !== stamp) throw new UserError("Note changed while reading.");
  checkSensitive(bytes.toString());
  if (!Buffer.from(bytes.toString()).equals(bytes) || bytes.includes(0))
    throw new UserError("Expected a UTF-8 Markdown note.");
  return { stamp, bytes, digest: hash(bytes) };
}

export type Original = Awaited<ReturnType<typeof current>>;

export async function begin(
  root: string,
  data: Omit<z.infer<typeof entry>, "id" | "time">,
  original: Original,
) {
  const id = randomUUID();
  const dir = join(root, id);
  await mkdir(dir, { mode: 0o700 });
  const row = entry.parse({ ...data, id, time: new Date().toISOString() });
  const json = JSON.stringify({ ...row, bytes: original?.bytes.toString("base64") ?? null });
  if (!(await publish(join(dir, "operation.json"), json))) throw new UserError("History conflict.");
  return { dir, row };
}

export async function finish(dir: string, result: z.infer<typeof outcome>) {
  if (!(await publish(join(dir, "result.json"), JSON.stringify(result))))
    throw new UserError("Recovery outcome conflict.");
}

export async function loadOperation(ws: Workspace, id: string) {
  if (!identifier.safeParse(id).success) throw new UserError("Invalid operation identifier.");
  const dir = await folder(join(await historyRoot(ws), id));
  const raw = await privateBytes(join(dir, "operation.json"), 2 * MAX_NOTE);
  const { bytes, ...data } = z
    .object({ bytes: z.string().nullable() })
    .passthrough()
    .parse(JSON.parse(raw.toString()));
  const row = entry.parse(data);
  if (row.id !== id || row.scope !== row.path || !allowed(ws, row.path)) return;
  const before = bytes === null ? null : Buffer.from(bytes, "base64");
  if ((before ? hash(before) : null) !== row.beforeDigest)
    throw new UserError("Damaged recovery bytes.");
  const file = join(dir, "result.json");
  const result = (await statIfPresent(file))
    ? outcome.parse(JSON.parse((await privateBytes(file, 4096)).toString()))
    : { status: "prepared" as const };
  return { info: { ...row, ...result }, before };
}

export async function listHistory(ws: Workspace, path?: string): Promise<HistoryEntry[]> {
  if (path) await authorizeDestination(ws, path);
  const root = await historyRoot(ws);
  const rows: HistoryEntry[] = [];
  for (const id of await readdir(root)) {
    if (!identifier.safeParse(id).success) continue;
    await folder(join(root, id));
    if (!(await statIfPresent(join(root, id, "operation.json")))) continue;
    const record = await loadOperation(ws, id);
    if (record && (!path || record.info.path === path)) rows.push(record.info);
  }
  return rows.sort((a, b) => b.time.localeCompare(a.time));
}

// Move into a fresh private directory, never rename OVER a vault file. Keep the
// old inode even after success: an editor may still have a writable descriptor.
export async function install(
  ws: Workspace,
  change: {
    path: string;
    original: Original;
    next: Buffer | null;
    checkEvidence?: () => Promise<void>;
    signal?: AbortSignal;
  },
  dir: string,
) {
  const { path, original, next } = change;
  const target = join(ws.vault, path);
  const displaced = join(dir, "displaced");
  const fresh = await current(ws, path);
  if (fresh?.stamp !== original?.stamp || fresh?.digest !== original?.digest)
    throw new Unconfirmed("Note changed before publication.");
  if (original) {
    if ((await lstat(dir)).dev !== (await lstat(target)).dev)
      throw new Unconfirmed("Recovery requires the same filesystem.");
    if (requireNote(ws, path) !== original.stamp) throw new Unconfirmed("Note changed.");
    await rename(target, displaced);
  }
  try {
    if (original) {
      const info = await lstat(displaced, { bigint: true });
      if (
        !info.isFile() ||
        info.nlink !== 1n ||
        !original.stamp.startsWith(`${info.dev}:${info.ino}:`) ||
        !(await readBounded(displaced, MAX_NOTE)).equals(original.bytes)
      )
        throw new UserError("Displaced file changed; preserved for recovery.");
      await chmod(displaced, 0o600);
    }
    await authorizeDestination(ws, path);
    if (next && !(await publish(target, next, change.signal, change.checkEvidence)))
      throw new UserError("Target occupied.");
  } catch (error) {
    if (original && (await lstat(displaced)).isFile()) {
      await authorizeDestination(ws, path);
      if (!(await statIfPresent(target))) {
        await link(displaced, target);
        await unlink(displaced);
      }
    }
    throw error;
  }
}
