import type { ToolDefinition } from "@code-yeongyu/senpi";
import { Type } from "typebox";
import type { Workspace } from "./config.ts";
import { bindEvidence } from "./context.ts";
import type { Mode } from "./profile.ts";
import { clean, redact, UserError } from "./safety.ts";
import { buildIndex, type Evidence, passage, readNote } from "./vault.ts";

export type KnowledgeToolJob = {
  mode: Mode | "chat" | "side";
  signal: AbortSignal;
  onPartial?: () => void;
};

const searchSchema = Type.Object(
  { query: Type.String({ minLength: 1, maxLength: 256 }) },
  { additionalProperties: false },
);

function searchTool(
  ws: Workspace,
  items: Evidence[],
  stop: (message: string) => void,
  job: KnowledgeToolJob,
): ToolDefinition<typeof searchSchema> {
  let index: Awaited<ReturnType<typeof buildIndex>> | undefined;
  const seen = new Set<string>();
  return {
    name: "search_notes",
    label: "Search notes",
    executionMode: "sequential",
    description:
      "Find relevant passages in the user's Markdown notes. Use short keywords in the language of the notes, only when local evidence is needed. Cite results by number.",
    parameters: searchSchema,
    async execute(_id, { query }, signal) {
      const key = clean(query).trim().toLowerCase();
      if (!key || seen.has(key) || items.length >= 12 || key !== redact(key)) {
        stop("Stopped a repeated or invalid search.");
        throw new UserError("Search unavailable.");
      }
      seen.add(key);
      const s = signal ? AbortSignal.any([job.signal, signal]) : job.signal;
      s.throwIfAborted();
      index ??= await buildIndex(ws, s);
      s.throwIfAborted();
      const found = await index.retrieveAsync(key, "hybrid", undefined, s);
      const passages = [];
      const incomplete = found.incomplete > 0 || !!index.skipped;
      if (incomplete) job.onPartial?.();
      for (const item of found.items) {
        bindEvidence(item, index.version);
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

function contextTool(
  ws: Workspace,
  items: Evidence[],
  stop: (message: string) => void,
  chat: boolean,
): ToolDefinition<typeof schema> {
  const read = new Set<number>();
  return {
    name: "read_passage",
    label: "Read context",
    executionMode: "sequential",
    description:
      "Read nearby lines of one numbered local passage when the excerpt is insufficient. At most once per source.",
    parameters: schema,
    async execute(_id, { source }, signal) {
      signal?.throwIfAborted();
      const item = items[source - 1];
      if (!item || read.has(source) || read.size >= ws.config.limits.turns) {
        stop("Stopped a repeated, out-of-range or over-budget reading request.");
        throw new UserError("Source unavailable.");
      }
      read.add(source);
      const note = await readNote(ws, item.path);
      if (!chat && note.digest !== item.digest) {
        stop("A cited note changed during the answer. Retry with fresh evidence.");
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
  return [
    ...(job.mode === "chat" ? [searchTool(ws, items, stop, job)] : []),
    contextTool(ws, items, stop, job.mode === "chat"),
  ];
}
