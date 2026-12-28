import { watch } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { privateBytes, privateFolder } from "./capture-state.ts";
import type { Workspace } from "./config.ts";
import { listHistory } from "./history-store.ts";
import { capturePolicy, checkMetadata, Unconfirmed } from "./policy.ts";
import { exclusive, hash, replaceOwned, statIfPresent } from "./safety.ts";
import { allowed, inventory } from "./scope.ts";
import { MAX_NOTE, readNote } from "./vault.ts";

export type AuditItem = {
  path: string;
  change: "new" | "unchanged" | "external" | "ata" | "missing" | "unknown";
  status: "ok" | "parse-error" | "unverifiable" | "invalid" | "missing";
};
export type AuditReport = { items: AuditItem[]; excluded: number; incomplete: number };
const baseline = z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/));
const template = (path: string) =>
  /(?:^|\/)(?:\d+\.?\s*)?templates?\/|\.template\.(?:md|markdown)$/i.test(path);

async function inspect(
  ws: Workspace,
  path: string,
  policy: Awaited<ReturnType<typeof capturePolicy>> | null,
) {
  const note = await readNote(ws, path);
  let status: AuditItem["status"] = "ok";
  if (!note.start && note.lines[0]?.trim() === "---") status = "parse-error";
  else if (policy === null || note.lines.some((line) => line.includes("\uFFFD")))
    status = "unverifiable";
  else if (policy) {
    try {
      if (note.meta.authorship === "agent") status = "unverifiable";
      else checkMetadata(ws, note, { policy, previous: note });
      if (note.meta.sourceIdentity !== undefined) {
        const ref = String(note.meta.sourceIdentity);
        if (
          !/^[0-9a-f]{64}-[0-9a-f]{64}$/.test(ref) ||
          hash(await privateBytes(join(await privateFolder(ws, "sources"), `${ref}.bin`), MAX_NOTE)) !==
            ref.slice(65)
        )
          status = "unverifiable";
      }
    } catch (error) {
      status = error instanceof Unconfirmed ? "invalid" : "unverifiable";
    }
  }
  return { status, digest: note.digest };
}

// Always rescan on startup: file events can be coalesced or missed while offline.
export async function audit(ws: Workspace, signal?: AbortSignal): Promise<AuditReport> {
  const file = join(await privateFolder(ws), "note-audit.json");
  return exclusive(file, async () => {
    const previous = (await statIfPresent(file))
      ? baseline.parse(JSON.parse((await privateBytes(file, 32 * 1024 * 1024)).toString()))
      : {};
    const policy = await capturePolicy(ws).catch(() => null);
    const known = new Map<string, string | null>();
    for (const row of await listHistory(ws)) {
      if (!known.has(row.path) && row.status !== "prepared") known.set(row.path, row.afterDigest);
    }
    const missing = new Set([...Object.keys(previous), ...known.keys()]);
    // Entries this scope cannot see stay as they are, so a wider audit still reports their changes.
    const next = { ...previous };
    const items: AuditItem[] = [];
    let excluded = 0;
    for await (const { path, stamp } of inventory(ws, signal)) {
      missing.delete(path);
      if (!allowed(ws, path) || template(path)) {
        excluded++;
        continue;
      }
      const result = stamp ? await inspect(ws, path, policy).catch(() => null) : null;
      if (!result) {
        items.push({ path, status: "unverifiable", change: "unknown" });
        continue;
      }
      const { digest, status } = result;
      next[path] = digest;
      const change =
        previous[path] === digest
          ? "unchanged"
          : known.get(path) === digest
            ? "ata"
            : previous[path] || known.has(path)
              ? "external"
              : "new";
      items.push({ path, status, change });
    }
    for (const path of missing) {
      if (!allowed(ws, path)) continue;
      delete next[path];
      if (!template(path) && known.get(path) !== null)
        items.push({ path, change: "missing", status: "missing" });
    }
    signal?.throwIfAborted();
    await replaceOwned(file, JSON.stringify(next));
    const visible = items.filter(({ path }) => allowed(ws, path));
    return {
      items: visible,
      excluded,
      incomplete: visible.filter((item) => item.status !== "ok").length,
    };
  });
}

export async function watchAudit(
  ws: Workspace,
  report: (result: AuditReport) => void,
  signal: AbortSignal,
) {
  await privateFolder(ws);
  if (signal.aborted) return;
  // Keep listening during scans. A directory creation and the first note inside it can arrive together.
  let changed = Promise.withResolvers<void>();
  const wake = () => changed.resolve();
  let failure: Error | undefined;
  const watcher = watch(ws.vault, { recursive: true }, wake);
  watcher.on("error", (error) => {
    failure = error;
    wake();
  });
  signal.addEventListener("abort", wake, { once: true });
  try {
    while (!signal.aborted) {
      await report(await audit(ws, signal));
      await changed.promise;
      if (failure) throw failure;
      changed = Promise.withResolvers<void>();
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    signal.removeEventListener("abort", wake);
    watcher.close();
  }
}
