import { basename, extname, join } from "node:path";
import { parse } from "yaml";
import type { Workspace } from "./config.ts";
import { hash, publicUrl, readBounded, redact, UserError } from "./safety.ts";
import { requireNote } from "./scope.ts";

export { markdownPaths } from "./scope.ts";
export { buildIndex, type Index } from "./search-index.ts";
export { forms, searchTerms } from "./search-terms.ts";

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
  route?: string[];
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

export async function readNote(ws: Workspace, path: string): Promise<Note> {
  const stamp = requireNote(ws, path);
  const bytes = await readBounded(join(ws.vault, path), MAX_NOTE);
  if (requireNote(ws, path) !== stamp) throw new UserError("Note changed while reading.");
  return markdown(path, bytes);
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
