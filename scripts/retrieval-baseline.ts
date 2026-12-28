import { setImmediate as yieldEventLoop } from "node:timers/promises";
import MiniSearch from "minisearch";
import type { Workspace } from "../src/config.ts";
import { excerpt, type Row } from "../src/search-rank.ts";
import { materialize, sections } from "../src/search-sections.ts";
import { type Evidence, forms, markdownPaths, readNote, searchTerms } from "../src/vault.ts";

// b526953 lexical control. Share scoped reading and parsing, not ranking or query caching.
export async function baseline(ws: Workspace) {
  const index = new MiniSearch<Row>({
    fields: ["title", "tags", "heading", "path", "text"],
    processTerm: forms,
  });
  const rows: Row[] = [];
  let notes = 0;
  let bytes = 0;
  let limited = false;
  for await (const path of markdownPaths(ws)) {
    const note = await readNote(ws, path);
    if (bytes + note.bytes > 48 * 1024 * 1024 || rows.length >= 80_000) {
      limited = true;
      break;
    }
    notes++;
    bytes += note.bytes;
    const { title, tags, source, digest } = note;
    const parts = [...sections(note, 780)].map((range) => materialize(note, range));
    if (!parts.length) parts.push({ heading: "", text: title, line: 1, end: 1, headingLine: 0 });
    for (const part of parts) {
      if (rows.length >= 80_000) {
        limited = true;
        break;
      }
      const row = { id: rows.length, path, title, tags: tags.join(" "), source, digest, ...part };
      rows.push(row);
      index.add(row.heading.toLowerCase() === title.toLowerCase() ? { ...row, heading: "" } : row);
      if (rows.length % 128 === 0) await yieldEventLoop();
    }
    if (limited) break;
  }
  return {
    notes,
    limited,
    reused: 0,
    search(query: string, limit = ws.config.limits.results) {
      const terms = searchTerms(query, "notes");
      const items: Evidence[] = [];
      if (!terms) return items;
      const seen = new Set<string>();
      for (const hit of index.search(terms, {
        prefix: (term) => term.length >= 2,
        boost: { title: 2.1, heading: 1.3, tags: 1.8, path: 0.65 },
      })) {
        const row = rows[Number(hit.id)];
        if (!row || seen.has(row.path)) continue;
        seen.add(row.path);
        items.push(excerpt({ row, terms: hit.terms, score: hit.score }));
        if (items.length >= limit) break;
      }
      return items;
    },
  };
}
