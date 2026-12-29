import { watch } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { privateBytes, privateFolder } from "./capture-state.ts";
import { render } from "./capture-template.ts";
import type { Workspace } from "./config.ts";
import { adjacency, relations } from "./graph.ts";
import { listHistory } from "./history-store.ts";
import { capturePolicy, checkMetadata, ruleLocation, Unconfirmed } from "./policy.ts";
import { diagnose, type Finding } from "./rules.ts";
import { exclusive, hash, redact, replaceOwned, statIfPresent, UserError } from "./safety.ts";
import { allowed, inventory, noteStamp } from "./scope.ts";
import { MAX_NOTE, readNote } from "./vault.ts";

class StaleAudit extends UserError {}

export type AuditItem = {
  path: string;
  findings?: Finding[];
  change: "new" | "unchanged" | "external" | "ata" | "missing" | "unknown";
  status: "ok" | "parse-error" | "unverifiable" | "invalid" | "missing";
};
export type AuditReport = {
  items: AuditItem[];
  excluded: number;
  incomplete: number;
  policyError?: string;
};
export function formatFindings(item: AuditItem) {
  return (
    item.findings
      ?.map((f) => {
        const source = f.reason === "template-changed" ? f.rule : f.path;
        const location = source === item.path ? "" : `${source}: `;
        return redact(` · ${location}${f.property}: ${f.reason}`);
      })
      .join("") ?? ""
  );
}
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
      if (note.meta.authorship === "agent" || (policy.rules && note.meta.created_by === "agent"))
        status = "unverifiable";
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
  return {
    status,
    digest: note.digest,
    meta: note.meta,
    links: ws.config.knowledge ? relations(note) : [],
  };
}

type Inspection = Awaited<ReturnType<typeof inspect>>;
type Snapshot = { policy: string; entries: Map<string, { stamp: string; result: Inspection }> };
const snapshots = new WeakMap<Workspace, Snapshot>();

// Reconcile every path even after missed events. Never cache decisions involving
// another source file or archived bytes: their dependencies can change separately.
export async function audit(
  ws: Workspace,
  signal?: AbortSignal,
  options?: { watching: boolean },
): Promise<AuditReport> {
  const file = join(await privateFolder(ws), "note-audit.json");
  return exclusive(file, async () => {
    let previous: Record<string, string> = {};
    if (await statIfPresent(file)) {
      const bytes = await privateBytes(file, 32 * 1024 * 1024);
      try {
        previous = baseline.parse(JSON.parse(bytes.toString()));
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
        snapshots.delete(ws);
      }
    }
    let policyError: string | undefined;
    const policy = await capturePolicy(ws).catch((error) => {
      policyError = error instanceof Unconfirmed ? error.message : ruleLocation(ws);
      return null;
    });
    const identity = hash(JSON.stringify([1, ws.vault, policy]));
    const old = snapshots.get(ws);
    const fresh: Snapshot = { policy: identity, entries: new Map() };
    const stamps = new Map<string, string>();
    const links = new Map<string, string[]>();
    const byPath = new Map<string, AuditItem>();
    const directory = ws.config.knowledge?.directory;
    const excludedTemplate = (path: string) =>
      directory ? path.startsWith(`${directory}/`) : template(path);
    const known = new Map<string, string | null>();
    for (const row of await listHistory(ws)) {
      if (!known.has(row.path) && row.status !== "prepared") known.set(row.path, row.afterDigest);
    }
    const impactKey = (path: string) => `\0template:${path}`;
    const missing = new Set([
      ...Object.keys(previous).filter((key) => !key.startsWith("\0")),
      ...known.keys(),
    ]);
    // Entries this scope cannot see stay as they are, so a wider audit still reports their changes.
    const next = { ...previous };
    const templates = new Map<string, string>();
    const conflicts = new Map<string, Finding[]>();
    if (policy?.rules) {
      for (const [key, mapping] of Object.entries(policy.templates)) {
        const path = `${directory}/${key}.md`;
        templates.set(key, hash(JSON.stringify([key, mapping.body])));
        try {
          const { defaults } = render(mapping.body ?? "", {}, true, path);
          const issues = diagnose(policy.rules, path, { ...defaults, template: key }, true)
            .filter((f) => typeof f.value !== "string" || !f.value.includes("{{"))
            .map((f) => ({ ...f, reason: "default-conflict" }));
          if (issues.length) conflicts.set(key, issues);
        } catch {
          conflicts.set(key, [
            {
              path,
              property: "template",
              value: key,
              rule: path,
              reason: "invalid-template",
              unchecked: true,
            },
          ]);
        }
      }
    }
    const items: AuditItem[] = [];
    let excluded = 0;
    for await (const { path, stamp } of inventory(ws, signal)) {
      missing.delete(path);
      if (!allowed(ws, path) || excludedTemplate(path)) {
        excluded++;
        continue;
      }
      const prior = old?.policy === identity ? old.entries.get(path) : undefined;
      const result = !stamp
        ? null
        : prior?.stamp === stamp && prior.result.digest === previous[path]
          ? prior.result
          : await inspect(ws, path, policy).catch(() => null);
      if (!result) {
        items.push({ path, status: "unverifiable", change: "unknown" });
        continue;
      }
      const { digest, status } = result;
      if (stamp) {
        stamps.set(path, stamp);
        if (
          result.meta.sourceIdentity === undefined &&
          result.meta.source === undefined &&
          status !== "unverifiable"
        )
          fresh.entries.set(path, { stamp, result });
      }
      next[path] = digest;
      const change =
        previous[path] === digest
          ? "unchanged"
          : known.get(path) === digest
            ? "ata"
            : previous[path] || known.has(path)
              ? "external"
              : "new";
      const item: AuditItem = { path, status, change };
      if (policy?.rules) {
        links.set(path, result.links);
        byPath.set(path, item);
        item.findings = structuredClone(diagnose(policy.rules, path, result.meta));
        const key = result.meta.template;
        if (typeof key === "string") {
          const problems = conflicts.get(key);
          if (problems) item.findings.push(...structuredClone(problems));
        }
        const digestKey = impactKey(path);
        const templateDigest = typeof key === "string" ? templates.get(key) : undefined;
        if (templateDigest && (!options?.watching || !previous[digestKey]))
          next[digestKey] = templateDigest;
        if (templateDigest && previous[digestKey] && previous[digestKey] !== templateDigest)
          item.findings.push({
            path,
            property: "template",
            value: key,
            rule: `${directory}/${key}.md`,
            reason: "template-changed",
            unchecked: false,
          });
      }
      items.push(item);
    }
    for (const path of missing) {
      if (!allowed(ws, path)) continue;
      delete next[path];
      delete next[impactKey(path)];
      if (!excludedTemplate(path) && known.get(path) !== null)
        items.push({ path, change: "missing", status: "missing" });
    }
    signal?.throwIfAborted();
    if (policy?.rules) {
      const edges = adjacency(links, (path, target) =>
        byPath.get(path)?.findings?.push({
          path,
          property: "links",
          value: target,
          rule: "visible target",
          reason: "broken-link",
          unchecked: true,
        }),
      );
      for (const [path, neighbors] of edges)
        if (!neighbors.size)
          byPath.get(path)?.findings?.push({
            path,
            property: "links",
            value: [],
            rule: "connected",
            reason: "orphan",
            unchecked: false,
          });
      if ((await capturePolicy(ws))?.digest !== policy.digest)
        throw new StaleAudit("Rules changed during audit.");
    }
    signal?.throwIfAborted();
    for (const [path, stamp] of stamps)
      if (noteStamp(ws, path) !== stamp) throw new StaleAudit("Access or note changed during audit.");
    if (JSON.stringify(previous) !== JSON.stringify(next))
      await replaceOwned(file, JSON.stringify(next));
    if ([...links.keys()].some((path) => !allowed(ws, path)))
      throw new StaleAudit("Access changed during audit.");
    snapshots.set(ws, fresh);
    const visible = items.filter(({ path }) => allowed(ws, path));
    return {
      items: visible,
      ...(policyError ? { policyError } : {}),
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
      try {
        await report(await audit(ws, signal, { watching: true }));
      } catch (error) {
        if (!(error instanceof StaleAudit)) throw error;
        wake();
      }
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
