import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SessionManager } from "@code-yeongyu/senpi";
import lockfile from "proper-lockfile";
import { z } from "zod";
import type { Source } from "./capture.ts";
import { modelName, type Workspace } from "./config.ts";
import type { Mode } from "./profile.ts";
import { research } from "./research.ts";
import { clean, directory, exclusive, publicUrl, redact, statIfPresent, UserError } from "./safety.ts";
import { synthesize, type Usage } from "./senpi.ts";
import { buildIndex, type Evidence } from "./vault.ts";

const record = z.object({
  mode: z.enum(["ask", "verify", "compose", "research"]),
  query: z.string().min(1).max(4000),
  model: modelName.optional(),
  status: z.enum(["running", "completed", "interrupted", "failed"]),
  started: z.string(),
  ended: z.string().optional(),
  attempt: z.number().int().positive(),
  sources: z.array(z.object({ path: z.string(), line: z.number(), digest: z.string() })).default([]),
  usage: z
    .object({
      input: z.number(),
      output: z.number(),
      cacheRead: z.number(),
      cacheWrite: z.number(),
      total: z.number(),
      cost: z.number().optional(),
      calls: z.number(),
      tools: z.number(),
    })
    .optional(),
});
type Run = z.infer<typeof record>;
export type Job = Run & { id: string };
export type Answer = {
  job: Job;
  summary?: string;
  items: Evidence[];
  notices: string[];
  source?: Source;
};

type Hooks = {
  signal: AbortSignal;
  onProgress?: (stage: string) => void;
  onStart?: (id: string) => void;
  onModelFailure?: (answer: Answer) => void;
};

const marker = "ata-run-v1";
const pathToSessions = (ws: Workspace) => join(ws.state, "sessions");

async function latest(manager: SessionManager) {
  const entry = (await manager.getEntries()).findLast(
    (e) => e.type === "custom" && e.customType === marker,
  );
  if (entry?.type !== "custom") return;
  const data = record.safeParse(entry.data);
  if (data.success) return data.data;
}

async function recent(ws: Workspace, limit: number, signal?: AbortSignal, id?: string) {
  const dir = pathToSessions(ws);
  if (!(await statIfPresent(dir))) return [];
  const sessions = await SessionManager.list(await realpath(ws.state), dir, undefined, signal);
  const result: { file: string; job: Job }[] = [];
  for (const s of sessions.sort((a, b) => Number(b.modified) - Number(a.modified))) {
    signal?.throwIfAborted();
    if (result.length >= limit) break;
    if (id && !s.id.startsWith(id)) continue;
    if (!(await statIfPresent(s.path))?.isFile()) continue;
    const data = await latest(SessionManager.open(s.path, dir));
    if (!data) continue;
    if (
      data.status === "running" &&
      !(await lockfile.check(`${s.path}.run`, { realpath: false, stale: 30000 }))
    )
      data.status = "interrupted";
    if (id && result.length) throw new UserError("Use more characters of the run ID.");
    result.push({ file: s.path, job: { ...data, id: s.id } });
  }
  return result;
}

export async function history(ws: Workspace, limit = 20, signal?: AbortSignal, id?: string) {
  return (await recent(ws, id ? 2 : limit, signal, id)).map((entry) => entry.job);
}

function checked(mode: Mode, raw: string) {
  const query = clean(raw).trim();
  if (!query || query.length > 4000 || query !== redact(query))
    throw new UserError("Enter a question without credentials (up to 4000 characters).");
  if (mode === "research" && /^[a-z][a-z0-9+.-]*:\/\//i.test(query)) publicUrl(query);
  return query;
}

async function collect(ws: Workspace, run: Run, hooks: Hooks) {
  if (run.mode === "research") {
    hooks.onProgress?.("Public sources");
    return research(run.query, ws.config.limits.results, hooks.signal);
  }
  hooks.onProgress?.("Searching Markdown");
  const index = await buildIndex(ws, hooks.signal);
  const notices: string[] = [];
  if (index.skipped) notices.push(`${index.skipped} unreadable or oversized notes skipped.`);
  if (index.limited)
    notices.push("Index limit reached. Narrow the vault to search the remaining files.");
  return { items: index.search(run.query), notices, source: undefined };
}

async function execute(ws: Workspace, manager: SessionManager, run: Run, hooks: Hooks): Promise<Answer> {
  const { signal, onProgress } = hooks;
  const id = manager.getSessionId();
  manager.appendCustomEntry(marker, run);
  const deadline = AbortSignal.timeout(ws.config.limits.seconds * 1000);
  const combined = AbortSignal.any([signal, deadline]);
  let evidence: Awaited<ReturnType<typeof collect>> | undefined;
  try {
    hooks.onStart?.(id);
    combined.throwIfAborted();
    evidence = await collect(ws, run, { ...hooks, signal: combined });
    const { source, items, notices } = evidence;
    run.sources = items.map(({ path, line, digest }) => ({ path: redact(path), line, digest }));
    combined.throwIfAborted();
    let summary: string | undefined;
    if (!items.length) notices.push("No matching evidence. Try a shorter query or another source.");
    else if (run.model) {
      onProgress?.("Reading evidence");
      summary = await synthesize(ws, {
        query: source
          ? `What is this page for? Summarize its key point and cite [1].\n${run.query}`
          : run.query,
        model: run.model,
        mode: run.mode,
        items,
        signal: combined,
        onProgress,
        onUsage: (usage: Usage) => {
          run.usage = usage;
        },
      });
    } else if (run.mode !== "research")
      notices.push("Source excerpts only. Choose a model with ata model for synthesis.");
    combined.throwIfAborted();
    run.status = "completed";
    run.ended = new Date().toISOString();
    return { job: { id, ...run }, summary, items, notices, source };
  } catch (error) {
    const interrupted =
      combined.aborted ||
      (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name));
    run.status = interrupted ? "interrupted" : "failed";
    if (interrupted)
      throw new UserError(
        `${signal.aborted && combined.reason?.name !== "TimeoutError" ? "Cancelled" : "Time limit reached"}. Retry explicitly with ata resume ${id.slice(0, 18)}.`,
      );
    if (evidence?.items.length && run.model) {
      run.ended = new Date().toISOString();
      hooks.onModelFailure?.({ job: { id, ...run }, ...evidence });
    }
    throw error;
  } finally {
    run.ended ??= new Date().toISOString();
    manager.appendCustomEntry(marker, run);
  }
}

export async function runTask(ws: Workspace, mode: Mode, query: string, hooks: Hooks) {
  const request = checked(mode, query);
  const dir = await directory(pathToSessions(ws));
  const manager = SessionManager.create(dirname(dir), dir);
  const file = manager.getSessionFile();
  if (!file) throw new UserError("No persistent work session available.");
  return exclusive(
    `${file}.run`,
    async () => {
      await manager.persistHeaderNow();
      return execute(
        ws,
        manager,
        {
          mode,
          query: request,
          status: "running",
          model: ws.config.model,
          attempt: 1,
          started: new Date().toISOString(),
          sources: [],
        },
        hooks,
      );
    },
    false,
  );
}

export async function resume(ws: Workspace, id: string | undefined, hooks: Hooks) {
  const rows = await recent(ws, id ? 2 : 100, hooks.signal, id);
  const entry = id ? rows[0] : rows.find(({ job }) => job.status === "interrupted");
  if (!entry) throw new UserError("No interrupted work found. See ata history for run IDs.");
  return exclusive(
    `${entry.file}.run`,
    async () => {
      const manager = SessionManager.open(entry.file, pathToSessions(ws));
      const previous = await latest(manager);
      if (!previous || previous.status === "completed")
        throw new UserError("Only interrupted or failed work can be retried.");
      const { mode, model, query, attempt } = previous;
      if (model && model !== ws.config.model)
        throw new UserError(
          `Resume requires the original model ${model}. Select it explicitly or start a new local question.`,
        );
      return execute(
        ws,
        manager,
        {
          mode,
          model,
          query: checked(mode, query),
          attempt: attempt + 1,
          status: "running",
          started: new Date().toISOString(),
          sources: [],
        },
        hooks,
      );
    },
    false,
  );
}
