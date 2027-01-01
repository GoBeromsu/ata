import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SessionManager } from "@code-yeongyu/senpi";
import lockfile from "proper-lockfile";
import { z } from "zod";
import type { Source } from "./capture.ts";
import { modelName, type Workspace } from "./config.ts";
import { currentScope } from "./context.ts";
import { checkFidelity, type Fidelity, type FidelitySource, unverified } from "./fidelity.ts";
import { type Mode, styledRequest } from "./profile.ts";
import {
  openProject,
  type ProjectRequest,
  pinnedEvidence,
  reusable,
  type StyleExample,
  styleExamples,
  visibleEvidence,
} from "./project.ts";
import { type Ranking, research, type Transport } from "./research.ts";
import {
  clean,
  directory,
  exclusive,
  hash,
  publicUrl,
  RejectedQuestion,
  readBounded,
  redact,
  statIfPresent,
  UserError,
} from "./safety.ts";
import { noteStamp } from "./scope.ts";
import type { LocalEmbedding } from "./search-embedding.ts";
import type { SearchMode } from "./search-index.ts";
import { type Effort, type Execution, synthesize, type Usage } from "./senpi.ts";
import { buildIndex, type Evidence, MAX_NOTE, readNote } from "./vault.ts";

const reference = z.object({ path: z.string(), line: z.number(), digest: z.string() });
const record = z.object({
  mode: z.enum(["ask", "verify", "compose", "research"]),
  query: z.string().min(1).max(4000),
  model: modelName.optional(),
  status: z.enum(["running", "completed", "interrupted", "failed"]),
  started: z.string(),
  ended: z.string().optional(),
  attempt: z.number().int().positive(),
  sources: z.array(reference).default([]),
  project: z.object({ name: z.string(), revision: z.string() }).optional(),
  search: z.enum(["lexical", "graph", "semantic", "hybrid"]).optional(),
  // Examples that shaped the wording. They are never part of sources.
  style: z.array(reference).optional(),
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
  claims?: ReturnType<typeof verificationClaims>;
  job: Job;
  summary?: string;
  items: Evidence[];
  notices: string[];
  source?: Source;
  methods?: SearchMode[];
  ranking?: Ranking[];
  fidelity?: Fidelity;
};

function verificationClaims(summary: string, items: Evidence[]) {
  return summary
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const label = /^(supported|contradicted|unresolved):\s*(.+)$/i.exec(line.trim());
      const ids = [...line.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
      const references = ids.flatMap((id) => {
        const source = items[id - 1];
        if (!source) return [];
        const { path, line, end, digest } = source;
        return [{ id, path, line, end, digest }];
      });
      const verdict =
        references.length && references.length === ids.length ? label?.[1]?.toLowerCase() : undefined;
      return { claim: label?.[2] ?? line, verdict: verdict ?? "unresolved", references };
    });
}

// Not part of Job, JSON output or the session log. Only the actual returned Answer can be saved.
const compositions = new WeakMap<
  Answer,
  {
    readonly base: Workspace;
    readonly workspace: Workspace;
    readonly scope: string;
    readonly digest: string;
    readonly query: string;
    readonly execution: Execution;
    readonly paths: readonly { path: string; stamp?: string }[];
  }
>();

const scopeKey = (ws: Workspace) => {
  const { project, revision } = currentScope(ws);
  return hash(JSON.stringify([ws.state, project, revision]));
};

export function composition(ws: Workspace, answer: Answer) {
  const saved = compositions.get(answer);
  if (
    !saved ||
    saved.base !== ws ||
    saved.scope !== scopeKey(ws) ||
    saved.digest !== hash(JSON.stringify(answer)) ||
    saved.paths.some(({ path, stamp }) => !stamp || stamp !== noteStamp(saved.workspace, path))
  )
    throw new UserError("Original composition unavailable or changed.");
  return { query: saved.query, execution: structuredClone(saved.execution) };
}

export type Hooks = {
  signal: AbortSignal;
  // Name of a saved project. A retry keeps the project of the original run.
  project?: string;
  searchMode?: SearchMode;
  embedding?: LocalEmbedding;
  transport?: Transport;
  thinking?: Effort;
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
    throw new RejectedQuestion(
      "Enter a question without credentials (up to 4000 characters).",
      query,
      4000,
    );
  if (mode === "research" && /^[a-z][a-z0-9+.-]*:\/\//i.test(query)) publicUrl(query);
  return query;
}

type Collected = Pick<Answer, "items" | "notices" | "source" | "methods" | "ranking"> & {
  examples: StyleExample[];
};

// The numbered source tools accept at most twelve passages.
const MAX_ITEMS = 12;
async function collect(
  ws: Workspace,
  run: Run,
  hooks: Hooks,
  request?: ProjectRequest,
): Promise<Collected> {
  const limit = ws.config.limits.results;
  if (run.mode === "research") {
    hooks.onProgress?.("Public sources");
    const { transport } = hooks;
    const found = await research(run.query, limit, hooks.signal, {
      transport,
      prefer: request?.project.prefer,
    });
    return { ...found, examples: [] };
  }
  hooks.onProgress?.("Searching Markdown");
  const index = await buildIndex(ws, hooks.signal, { embedding: hooks.embedding });
  const notices: string[] = [];
  if (index.skipped) notices.push(`${index.skipped} unreadable or oversized notes skipped.`);
  if (index.limited)
    notices.push("Index limit reached. Narrow the vault to search the remaining files.");
  const style =
    request && run.mode === "compose" ? await styleExamples(request) : { examples: [], changed: 0 };
  if (style.changed)
    notices.push(`${style.changed} style examples changed since approval and were not used.`);
  const { examples } = style;
  const { items: found, methods } = index.retrieve(run.query, run.search, limit + examples.length);
  const pins = request ? await pinnedEvidence(request, found) : { items: [], unavailable: 0 };
  if (pins.unavailable) notices.push(`${pins.unavailable} pinned notes could not be read.`);
  // A style example is evidence only if it was also pinned.
  const skip = new Set([...pins.items, ...examples].map((e) => e.path));
  const others = found.filter((e) => !skip.has(e.path)).slice(0, limit);
  return { items: [...pins.items, ...others].slice(0, MAX_ITEMS), notices, methods, examples };
}

async function originals(ws: Workspace, items: Evidence[]): Promise<FidelitySource[]> {
  return Promise.all(
    items.map(async ({ path, digest, source, line, text }) => {
      const note = await readNote(ws, path).catch((error) => {
        // The draft already exists. Fall back to the excerpt the model received.
        if (error instanceof UserError) return;
        throw error;
      });
      return note?.digest === digest
        ? { path, digest, source, line: 1, lines: note.lines }
        : { path, digest, source, line, lines: text.split("\n") };
    }),
  );
}

async function execute(
  base: Workspace,
  manager: SessionManager,
  run: Run,
  hooks: Hooks,
  request?: ProjectRequest,
  original = run.query,
): Promise<Answer> {
  const ws = request?.ws ?? base;
  const scope = scopeKey(base);
  const { signal, onProgress } = hooks;
  const id = manager.getSessionId();
  manager.appendCustomEntry(marker, run);
  const deadline = AbortSignal.timeout(ws.config.limits.seconds * 1000);
  const combined = AbortSignal.any([signal, deadline]);
  let evidence: Collected | undefined;
  let validateFailure: (() => Promise<void>) | undefined;
  const verificationChanged = new UserError(
    "Verification evidence changed during this request. Retry it.",
  );
  const recheck = ({ items, examples }: Collected) => {
    if (!reusable(ws, items) || !reusable(request?.styles ?? ws, examples))
      throw new UserError("Access to a selected note changed during this request. Retry it.");
  };
  try {
    hooks.onStart?.(id);
    combined.throwIfAborted();
    evidence = await collect(ws, run, { ...hooks, signal: combined }, request);
    const { source, items, notices, methods, ranking, examples } = evidence;
    if (examples.length)
      run.style = examples.map(({ path, line, digest }) => ({ path: redact(path), line, digest }));
    recheck(evidence);
    run.sources = items.map(({ path, line, digest }) => ({ path: redact(path), line, digest }));
    combined.throwIfAborted();
    let summary: string | undefined;
    let execution: Execution | undefined;
    const saveable = run.mode === "compose" || run.mode === "verify";
    const paths = saveable
      ? items
          .flatMap((item) => [item.path, ...(item.route ?? [])])
          .map((path) => ({ path, stamp: noteStamp(ws, path) }))
      : [];
    const checkVerificationEvidence = async () => {
      const unchanged = () => paths.every(({ path, stamp }) => stamp && noteStamp(ws, path) === stamp);
      if (!unchanged()) throw verificationChanged;
      const matches = await Promise.all(
        items.map(async ({ path, digest }) => {
          try {
            return hash(await readBounded(join(ws.vault, path), MAX_NOTE)) === digest;
          } catch (error) {
            if (error instanceof UserError || (error instanceof Error && "code" in error)) return false;
            throw error;
          }
        }),
      );
      if (!matches.every(Boolean) || !unchanged()) throw verificationChanged;
      combined.throwIfAborted();
    };
    let fidelity: Fidelity | undefined;
    if (!items.length) notices.push("No matching evidence. Try a shorter query or another source.");
    else if (run.model) {
      onProgress?.("Reading evidence");
      if (run.mode === "verify") {
        validateFailure = checkVerificationEvidence;
        await checkVerificationEvidence();
      }
      summary = await synthesize(ws, {
        query: source
          ? `What is this page for? Summarize its key point and cite [1].\n${run.query}`
          : styledRequest(run.query, examples),
        model: run.model,
        mode: run.mode,
        items,
        signal: combined,
        thinking: hooks.thinking,
        onProgress,
        onExecution(value) {
          execution = value;
        },
        onUsage: (usage: Usage) => {
          run.usage = usage;
        },
      });
      if (run.mode === "verify") await checkVerificationEvidence();
      recheck(evidence);
      if (run.mode === "compose") {
        fidelity = checkFidelity(summary, run.query, await originals(ws, items));
        const count = unverified(fidelity);
        if (count) notices.push(`${count} quotations or links do not match the evidence exactly.`);
      }
    } else if (run.mode !== "research") {
      if (run.mode === "verify") await checkVerificationEvidence();
      notices.push("Source excerpts only. Choose a model with ata model for synthesis.");
    }
    combined.throwIfAborted();
    run.status = "completed";
    run.ended = new Date().toISOString();
    const claims = run.mode === "verify" && summary ? verificationClaims(summary, items) : undefined;
    const answer = {
      job: { id, ...run },
      summary,
      items,
      notices,
      source,
      methods,
      ranking,
      fidelity,
      claims,
    };
    if (saveable && execution && summary)
      compositions.set(answer, {
        base,
        workspace: ws,
        scope,
        digest: hash(JSON.stringify(answer)),
        query: original,
        execution,
        paths,
      });
    return answer;
  } catch (error) {
    const interrupted =
      combined.aborted ||
      (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name));
    run.status = interrupted ? "interrupted" : "failed";
    if (interrupted)
      throw new UserError(
        `${signal.aborted && combined.reason?.name !== "TimeoutError" ? "Cancelled" : "Time limit reached"}. Retry explicitly with ata resume ${id.slice(0, 18)}.`,
      );
    if (error !== verificationChanged && evidence?.items.length && run.model) {
      if (run.mode === "verify") {
        if (!validateFailure) throw error;
        await validateFailure();
      }
      run.ended = new Date().toISOString();
      const { examples: _, ...answer } = evidence;
      const items = visibleEvidence(ws, evidence.items);
      hooks.onModelFailure?.({ job: { id, ...run }, ...answer, items });
    }
    throw error;
  } finally {
    run.ended ??= new Date().toISOString();
    manager.appendCustomEntry(marker, run);
  }
}

export async function runTask(ws: Workspace, mode: Mode, query: string, hooks: Hooks) {
  const text = checked(mode, query);
  const request = hooks.project === undefined ? undefined : await openProject(ws, hooks.project);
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
          query: text,
          project: request && { name: request.project.name, revision: request.project.revision },
          search: hooks.searchMode,
          status: "running",
          model: ws.config.model,
          attempt: 1,
          started: new Date().toISOString(),
          sources: [],
        },
        hooks,
        request,
        query,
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
      const { mode, model, query, attempt, project, search } = previous;
      if (model && model !== ws.config.model)
        throw new UserError(
          `Resume requires the original model ${model}. Select it explicitly or start a new local question.`,
        );
      if (hooks.project !== undefined && hooks.project !== project?.name)
        throw new UserError("Resume requires the original project. Start a new question instead.");
      const request = project && (await openProject(ws, project.name));
      return execute(
        ws,
        manager,
        {
          mode,
          model,
          query: checked(mode, query),
          project: request && { name: request.project.name, revision: request.project.revision },
          search,
          attempt: attempt + 1,
          status: "running",
          started: new Date().toISOString(),
          sources: [],
        },
        hooks,
        request,
      );
    },
    false,
  );
}
