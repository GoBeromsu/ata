import MiniSearch from "minisearch";
import { forms } from "./search-terms.ts";
import type { Evidence } from "./vault.ts";

export type Row = Evidence & {
  readonly id: number;
  readonly tags: string;
  readonly heading: string;
  readonly vector?: readonly number[];
};
export type Hit = {
  readonly row: Row;
  readonly score: number;
  readonly terms?: readonly string[];
  readonly route?: readonly string[];
};

function compare(a: Hit, b: Hit) {
  return (
    b.score - a.score ||
    (a.row.path < b.row.path ? -1 : a.row.path > b.row.path ? 1 : 0) ||
    a.row.line - b.row.line
  );
}

export function best(hits: Hit[]) {
  const notes = new Map<string, Hit>();
  for (const hit of hits) {
    const prior = notes.get(hit.row.path);
    if (!prior || compare(hit, prior) < 0) notes.set(hit.row.path, hit);
  }
  return [...notes.values()].sort(compare);
}

export function lexicalIndex() {
  const shards: MiniSearch<Row>[] = [];
  const rows: Row[] = [];
  const queries = new Map<string, Hit[]>();
  const ids = new Map<string, number[]>();
  const indexed = (row: Row) =>
    row.heading.toLowerCase() === row.title.toLowerCase() ? { ...row, heading: "" } : row;
  function add(row: Row) {
    if (rows.length % 20000 === 0) {
      shards.push(
        new MiniSearch<Row>({
          fields: ["title", "tags", "heading", "path", "text"],
          processTerm: forms,
        }),
      );
    }
    rows.push(row);
    shards.at(-1)?.add(indexed(row));
    const bucket = ids.get(row.path) ?? [];
    bucket.push(row.id);
    ids.set(row.path, bucket);
    queries.clear();
  }
  function remove(path: string) {
    for (const id of ids.get(path) ?? []) {
      const row = rows[id];
      if (row) shards[Math.floor(id / 20000)]?.remove(indexed(row));
      delete rows[id];
    }
    ids.delete(path);
    queries.clear();
  }
  function search(terms: string) {
    const previous = queries.get(terms);
    if (previous) return previous;
    const hits: Hit[] = [];
    for (const shard of shards) {
      for (const hit of shard.search(terms, {
        prefix: (term) => term.length >= 2,
        boost: { title: 2.1, heading: 1.3, tags: 1.8, path: 0.65 },
      })) {
        const row = rows[Number(hit.id)];
        if (row) hits.push({ row, score: hit.score, terms: hit.terms });
      }
    }
    const ranked = best(hits);
    if (queries.size >= 64) queries.delete(queries.keys().next().value ?? "");
    if (ranked.length <= 2048) queries.set(terms, ranked);
    return ranked;
  }
  return { rows, add, remove, search };
}

export function fuse(lists: readonly Hit[][]) {
  const scores = new Map<string, Hit>();
  for (const list of lists) {
    list.forEach((hit, i) => {
      const prior = scores.get(hit.row.path);
      scores.set(hit.row.path, {
        ...(prior ?? hit),
        route: hit.route ?? prior?.route,
        score: (prior?.score ?? 0) + 1 / (61 + i),
      });
    });
  }
  return [...scores.values()].sort(compare);
}

export function excerpt(hit: Hit): Evidence {
  const { title, heading, path, line, end, source, digest, text } = hit.row;
  const lower = text.toLowerCase();
  const match = hit.terms?.map((t) => lower.indexOf(t)).find((i) => i >= 0) ?? 0;
  const first = Math.max(0, match - 130);
  return {
    title,
    heading,
    path,
    line,
    end,
    source,
    digest,
    text: (first ? "…" : "") + text.slice(first, first + 560) + (text.length > first + 560 ? "…" : ""),
    ...(hit.route ? { route: [...hit.route] } : {}),
  };
}
