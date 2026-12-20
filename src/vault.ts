import { glob, lstat, realpath } from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { setImmediate as yieldEventLoop } from "node:timers/promises";
import MiniSearch from "minisearch";
import { parse } from "yaml";
import type { Workspace } from "./config.ts";
import { clean, hash, publicUrl, readBounded, redact, relativeName, UserError } from "./safety.ts";

export const MAX_NOTE = 2 * 1024 * 1024;
export type Note = {
  path: string;
  title: string;
  tags: string[];
  source?: string;
  digest: string;
  meta: Record<string, unknown>;
  lines: string[];
  start: number;
  bytes: number;
};
export type Evidence = {
  path: string;
  title: string;
  source?: string;
  line: number;
  end: number;
  text: string;
  digest: string;
  heading?: string;
};

export function markdown(path: string, bytes: Buffer): Note {
  const lines = bytes
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r\n?|\n/);
  let meta: Record<string, unknown> = {};
  let start = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.slice(1, 501).findIndex((s) => /^(---|\.\.\.)\s*$/.test(s)) + 1;
    const yaml = lines.slice(1, end).join("\n");
    if (end > 0 && yaml.length <= 32768) {
      try {
        const data = parse(yaml, { maxAliasCount: 0, prettyErrors: false });
        if (data && typeof data === "object" && !Array.isArray(data)) meta = data;
        start = end + 1;
      } catch {
        /* Other editors can emit nonstandard frontmatter. Keep the text searchable. */
      }
    }
  }
  const title =
    typeof meta.title === "string" && meta.title.trim()
      ? meta.title
      : lines
          .slice(start, start + 80)
          .find((line) => /^#\s+\S/.test(line))
          ?.replace(/^#\s+/, "") || basename(path, extname(path));
  const tags =
    typeof meta.tags === "string"
      ? meta.tags.split(/[,\s]+/)
      : Array.isArray(meta.tags)
        ? meta.tags.filter((v): v is string => typeof v === "string")
        : [];
  let source: string | undefined;
  const url = meta.source ?? meta.url;
  if (typeof url === "string") {
    try {
      publicUrl(url);
      source = url;
    } catch {
      /* A file path or an unsafe URL is not an external citation. */
    }
  }
  return {
    path,
    title: redact(title).replace(/\s+/g, " ").slice(0, 240),
    tags,
    source,
    digest: hash(bytes),
    meta,
    lines,
    start,
    bytes: bytes.length,
  };
}

const isMarkdown = (path: string) => /\.(?:md|markdown)$/i.test(path);

export async function readNote(ws: Workspace, path: string): Promise<Note> {
  if (!relativeName(path) || !isMarkdown(path))
    throw new UserError("Choose a visible .md or .markdown file in this folder.");
  const absolute = resolve(ws.vault, path);
  const canonical = await realpath(absolute).catch(() => undefined);
  if (
    !canonical ||
    canonical.normalize("NFC") !== absolute.normalize("NFC") ||
    canonical === ws.home ||
    canonical.startsWith(ws.home + sep) ||
    !canonical.startsWith(ws.vault + sep)
  ) {
    throw new UserError("Note not found or outside the authorized vault.");
  }
  const info = await lstat(absolute);
  if (!info.isFile() || info.nlink > 1) throw new UserError("Links are excluded from the vault.");
  return markdown(path, await readBounded(absolute, MAX_NOTE));
}

export function passage(note: Note, line = 1, count = 60): Evidence {
  if (
    !Number.isInteger(line) ||
    line < 1 ||
    line > note.lines.length ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 200
  )
    throw new UserError("Choose an existing line and a count between 1 and 200.");
  const lines = note.lines.slice(line - 1, line - 1 + count);
  const raw = lines.join("\n");
  const text = raw.length > 12_000 ? `${raw.slice(0, 12_000)}…` : raw;
  return {
    path: note.path,
    title: note.title,
    source: note.source,
    digest: note.digest,
    line,
    end: line + text.split("\n").length - 1,
    text: redact(text),
  };
}

export const citation = (e: Evidence) =>
  e.source === e.path
    ? e.path
    : `${e.path}:${e.line}${e.end !== e.line ? `–${e.end}` : ""}${e.source ? ` · ${e.source}` : ""}`;

export async function* markdownPaths(ws: Workspace, signal?: AbortSignal) {
  const exclude = (name: string) =>
    name.split(sep).some((part) => part.startsWith(".") || part === "node_modules") ||
    join(ws.vault, name) === ws.home;
  for await (const name of glob("**/*.[mM]*", { cwd: ws.vault, exclude })) {
    signal?.throwIfAborted();
    const path = name.split(sep).join("/");
    if (isMarkdown(path) && relativeName(path)) yield path;
  }
}

type Indexed = {
  id: number;
  title: string;
  tags: string;
  heading: string;
  path: string;
  text: string;
  line: number;
  end: number;
  source?: string;
  digest: string;
};

function* sections(note: Note) {
  let heading = "";
  let from = note.start;
  let length = 0;
  let code = false;
  for (let i = from; i <= note.lines.length; i++) {
    const line = note.lines[i] ?? "";
    const head = !code && /^#{1,6}\s+(.+)/.exec(line);
    if (i === note.lines.length || head || (!code && !line.trim()) || length > 780 || i - from >= 12) {
      if (length > 0) {
        const text = note.lines.slice(from, i).join("\n").trim();
        if (text) yield { text: redact(text), line: from + 1, end: i, heading };
      }
      length = 0;
      from = line.trim() ? i : i + 1;
    }
    if (head) {
      heading = redact(head[1] ?? "").slice(0, 140);
      from = i + 1;
      continue;
    }
    if (/^\s*(?:\x60{3}|~{3})/.test(line)) code = !code;
    if (line.trim()) length += line.length;
  }
}

// Keep the original word. Add a form without one common Korean particle for natural questions.
export function forms(word: string) {
  const term = word.normalize("NFC").toLowerCase();
  const stem = term.replace(
    /^([가-힣]{2,}?)(?:에서는|으로는|에서|에게|으로|에는|이란|이|가|은|는|을|를|와|과|에|의|도|로)$/u,
    "$1",
  );
  return term === stem ? term : [term, stem];
}
const filler = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "by",
  "does",
  "do",
  "for",
  "from",
  "in",
  "is",
  "of",
  "on",
  "the",
  "to",
  "what",
  "where",
  "which",
  "why",
  "how",
  "내",
  "왜",
  "무엇",
  "뭐야",
  "무엇인가",
  "어떻게",
  "알려줘",
  "대해",
  "대한",
  "했지",
]);

export function searchTerms(query: string, context: "topic" | "notes" = "topic") {
  const terms = clean(query)
    .trim()
    .split(/[\p{P}\p{Z}\s]+/u)
    .filter(Boolean)
    .slice(0, 40);
  const useful = terms.filter((term) => {
    const key = term.toLowerCase();
    if (context === "notes" && (key === "when" || key === "we")) return false;
    return !filler.has(key);
  });
  return (useful.length ? useful : terms).join(" ");
}

export async function buildIndex(ws: Workspace, signal?: AbortSignal) {
  const index = new MiniSearch<Indexed>({
    fields: ["title", "tags", "heading", "path", "text"],
    processTerm: forms,
  });
  const rows: Indexed[] = [];
  let skipped = 0,
    notes = 0,
    bytes = 0,
    limited = false;
  for await (const path of markdownPaths(ws, signal)) {
    let note: Note;
    try {
      note = await readNote(ws, path);
    } catch {
      skipped++;
      continue;
    }
    if (notes >= 5000 || bytes + note.bytes > 48 * 1024 * 1024 || rows.length > 80_000) {
      limited = true;
      break;
    }
    bytes += note.bytes;
    notes++;
    const { title, tags, source, digest } = note;
    const before = rows.length;
    for (const part of sections(note)) {
      if (rows.length >= 80_000) {
        limited = true;
        break;
      }
      const row = { id: rows.length, path, title, tags: tags.join(" "), source, digest, ...part };
      rows.push(row);
      // Keep the heading for citations, but score a repeated note title only once.
      index.add(row.heading.toLowerCase() === title.toLowerCase() ? { ...row, heading: "" } : row);
      if (rows.length % 128 === 0) {
        await yieldEventLoop();
        signal?.throwIfAborted();
      }
    }
    if (rows.length === before && !limited) {
      const row = {
        id: rows.length,
        path,
        title,
        tags: tags.join(" "),
        source,
        digest,
        heading: "",
        text: title,
        line: 1,
        end: 1,
      };
      rows.push(row);
      index.add(row);
    }
    if (limited) break;
  }
  signal?.throwIfAborted();
  return {
    notes,
    skipped,
    limited,
    search(query: string, limit = ws.config.limits.results): Evidence[] {
      const terms = searchTerms(query, "notes");
      if (!terms) return [];
      const results = index.search(terms, {
        prefix: (term) => term.length >= 2,
        boost: { title: 2.1, heading: 1.3, tags: 1.8, path: 0.65 },
      });
      const seen = new Set<string>();
      const evidence: Evidence[] = [];
      for (const hit of results) {
        const row = rows[Number(hit.id)];
        if (!row || seen.has(row.path)) continue;
        seen.add(row.path);
        const { title, heading, path, line, end, source, digest } = row;
        const lower = row.text.toLowerCase();
        const match = hit.terms.map((t) => lower.indexOf(t)).find((i) => i >= 0) ?? 0;
        const first = Math.max(0, match - 130);
        const text =
          (first ? "…" : "") +
          row.text.slice(first, first + 560) +
          (row.text.length > first + 560 ? "…" : "");
        evidence.push({ title, heading, path, line, end, source, digest, text });
        if (evidence.length >= limit) break;
      }
      return evidence;
    },
  };
}

export type Index = Awaited<ReturnType<typeof buildIndex>>;
