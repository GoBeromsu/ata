import type { ToolDefinition } from "@code-yeongyu/senpi";
import { Type } from "typebox";
import type { Workspace } from "./config.ts";
import { searchNotes } from "./note-search.ts";
import type { Mode } from "./profile.ts";
import { clean, redact, UserError } from "./safety.ts";
import { allowed } from "./scope.ts";
import { type Evidence, passage, readNote } from "./vault.ts";

export type SearchIssue = "stopped" | "permission" | "missing" | "storage" | "index";
export type SearchEvents = {
  onSearch?: (cancel: (() => void) | undefined, building: boolean) => void;
  onSearchIssue?: (issue: SearchIssue) => void;
};

export type KnowledgeToolJob = SearchEvents & {
  mode: Mode | "chat" | "side";
  signal: AbortSignal;
  onPartial?: () => void;
};
type Lookup = KnowledgeToolJob & { stop: (message: string) => void; claim: () => void };

const searchSchema = Type.Object(
  { query: Type.String({ minLength: 1, maxLength: 256 }) },
  { additionalProperties: false },
);

function searchTool(ws: Workspace, items: Evidence[], job: Lookup): ToolDefinition<typeof searchSchema> {
  const seen = new Set<string>();
  return {
    name: "search_notes",
    label: "Search notes",
    executionMode: "sequential",
    description:
      "Search the user's Markdown notes when asked about them or when the answer needs them. Use short keywords in the language of the notes.",
    parameters: searchSchema,
    async execute(_id, { query }, signal) {
      job.claim();
      const key = clean(query).trim().toLowerCase();
      if (!key || seen.has(key) || items.length >= 12 || key !== redact(key)) {
        job.stop("Stopped a repeated or invalid search.");
        throw new UserError("Repeated or invalid search. Answer with what you already know.");
      }
      seen.add(key);
      const search = new AbortController();
      const s = AbortSignal.any([job.signal, signal ?? job.signal, search.signal]);
      s.throwIfAborted();
      const cancel = () => search.abort();
      const building = (active: boolean) => {
        if (!s.aborted) job.onSearch?.(cancel, active);
      };
      building(false);
      const cancelled = Promise.withResolvers<never>();
      const interrupt = () => cancelled.reject(s.reason);
      s.addEventListener("abort", interrupt, { once: true });
      const found = await Promise.race([
        searchNotes(ws, key, { signal: s, building }),
        cancelled.promise,
      ])
        .finally(() => {
          s.removeEventListener("abort", interrupt);
          job.onSearch?.(undefined, false);
        })
        .catch((error: unknown) => {
          job.signal.throwIfAborted();
          signal?.throwIfAborted();
          const reason = error instanceof Error ? error.message : "";
          job.onSearchIssue?.(
            search.signal.aborted
              ? "stopped"
              : /EACCES|EPERM|permission denied/i.test(reason)
                ? "permission"
                : /ENOENT|ENOTDIR/.test(reason)
                  ? "missing"
                  : /ENOSPC/.test(reason)
                    ? "storage"
                    : "index",
          );
          job.stop("Search unavailable.");
          throw new UserError(
            "Search unavailable. Answer without the notes and explain the limitation.",
          );
        });
      const passages = [];
      const incomplete = found.incomplete > 0 || !!found.failed;
      if (incomplete) job.onPartial?.();
      for (const item of found.items) {
        if (!allowed(ws, item.path) || item.route?.some((path) => !allowed(ws, path))) continue;
        let n = items.findIndex((e) => e.path === item.path && e.line === item.line);
        if (n < 0) {
          if (items.length >= 12) break;
          n = items.push(item) - 1;
        }
        passages.push({ source: n + 1, title: item.title, heading: item.heading, text: item.text });
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ passages, incomplete }),
          },
        ],
        details: {},
      };
    },
  };
}

const schema = Type.Object(
  { source: Type.Integer({ minimum: 1, maximum: 12 }) },
  { additionalProperties: false },
);

function contextTool(ws: Workspace, items: Evidence[], job: Lookup): ToolDefinition<typeof schema> {
  const read = new Set<number>();
  return {
    name: "read_passage",
    label: "Read context",
    executionMode: "sequential",
    description:
      "Read nearby lines for a result from this answer's search. Search first. At most once per result.",
    parameters: schema,
    async execute(_id, { source }, signal) {
      job.claim();
      const chat = job.mode === "chat";
      signal?.throwIfAborted();
      const item = items[source - 1];
      if (chat && !item)
        throw new UserError("Unknown result. Search first with search_notes in this turn.");
      if (!item || read.has(source) || read.size >= ws.config.limits.turns) {
        job.stop("Stopped a repeated, out-of-range or over-budget reading request.");
        throw new UserError("Source unavailable or already read. Answer without further lookups.");
      }
      read.add(source);
      if (chat && item.route?.some((path) => !allowed(ws, path)))
        throw new UserError("Result unavailable. Search again.");
      const note = await readNote(ws, item.path).catch((error) => {
        if (!chat) throw error;
        signal?.throwIfAborted();
        throw new UserError("Note unavailable. Search again or answer without it.");
      });
      if (!chat && note.digest !== item.digest) {
        job.stop("A cited note changed during the answer. Retry with fresh evidence.");
        throw new UserError("Evidence changed.");
      }
      const excerpt = passage(note, Math.max(note.start + 1, item.line - 4), 12);
      signal?.throwIfAborted();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ source, line: excerpt.line, text: excerpt.text.slice(0, 2400) }),
          },
        ],
        details: {},
      };
    },
  };
}

export function registerKnowledgeTools(
  ws: Workspace,
  items: Evidence[],
  stop: (message: string) => void,
  job: KnowledgeToolJob,
): ToolDefinition[] {
  // One assistant turn can request multiple calls before the next tool
  // list is sent. Bound actual reads as well as model round trips.
  let remaining = ws.config.limits.turns - 1;
  const session = {
    ...job,
    stop,
    claim() {
      if (job.mode === "chat" && remaining-- <= 0)
        throw new UserError("Search limit reached. Answer without further lookups.");
    },
  };
  return [
    ...(job.mode === "chat" ? [searchTool(ws, items, session)] : []),
    contextTool(ws, items, session),
  ];
}
