import { setImmediate as yieldEventLoop } from "node:timers/promises";
import type { Workspace } from "./config.ts";
import { graph } from "./graph.ts";
import { indexStore } from "./index-store.ts";
import { loadRules } from "./rules.ts";
import { UserError } from "./safety.ts";
import { inventory, noteStamp, requireNote } from "./scope.ts";
import { type LocalEmbedding, localVectors, normalizeVector, vectorHits } from "./search-embedding.ts";
import { loopbackVectors } from "./search-loopback.ts";
import { excerpt, fuse, type Hit, lexicalIndex, type Row } from "./search-rank.ts";
import { searchTerms } from "./search-terms.ts";

export type SearchMode = "lexical" | "graph" | "semantic" | "hybrid";
type Options = { readonly embedding?: LocalEmbedding | "loopback"; readonly chunkSize?: number };

export async function buildIndex(ws: Workspace, signal?: AbortSignal, options: Options = {}) {
  signal?.throwIfAborted();
  const chunkSize = options.chunkSize ?? 780;
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new UserError("Invalid section size.");
  const vectors =
    options.embedding === "loopback"
      ? await loopbackVectors(ws)
      : options.embedding && localVectors(options.embedding);
  const rules = await loadRules(ws);
  const load = await indexStore(ws, chunkSize, vectors?.identity ?? "", rules?.digest);
  const lexical = lexicalIndex();
  const stamps = new Map<string, string>();
  const links = new Map<string, string[]>();
  const first = new Map<string, Row>();
  let total = 0,
    excluded = 0,
    failed = 0,
    reused = 0,
    incomplete = 0;
  async function read(path: string, stamp: string) {
    try {
      const entry = await load(path, stamp);
      if (!vectors && !entry.reused) {
        try {
          await entry.save();
        } catch (error) {
          if (!(error instanceof Error && "code" in error)) throw error;
          incomplete++;
        }
      }
      return { path, stamp, entry };
    } catch (error) {
      if (!(error instanceof UserError || (error instanceof Error && "code" in error))) throw error;
      failed++;
    }
  }
  async function* batches(signal?: AbortSignal) {
    const batch: { path: string; stamp: string }[] = [];
    const removed = new Set(stamps.keys());
    for await (const { path, stamp } of inventory(ws, signal)) {
      total++;
      if (!stamp || path.startsWith(`${ws.config.knowledge?.directory ?? ""}/`)) {
        excluded++;
        continue;
      }
      removed.delete(path);
      if (stamps.get(path) === stamp) {
        reused++;
        continue;
      }
      if (stamps.has(path)) drop(path);
      batch.push({ path, stamp });
      if (batch.length === 8)
        yield* await Promise.all(batch.splice(0).map((item) => read(item.path, item.stamp)));
    }
    yield* await Promise.all(batch.map((item) => read(item.path, item.stamp)));
    for (const path of removed) drop(path);
  }
  let dirty = true;
  function drop(path: string) {
    lexical.remove(path);
    first.delete(path);
    links.delete(path);
    stamps.delete(path);
    dirty = true;
  }
  async function update(signal?: AbortSignal) {
    total = excluded = failed = reused = incomplete = 0;
    for await (const loaded of batches(signal)) {
      if (!loaded) continue;
      signal?.throwIfAborted();
      const { path, stamp, entry } = loaded;
      const { title, source, digest, tags, parts } = entry.data;
      if (requireNote(ws, path) !== stamp) {
        failed++;
        continue;
      }
      if (vectors && entry.reused) {
        for (const part of parts) part.vector = normalizeVector(part.vector ?? [], vectors.dimensions);
      } else if (vectors && "batch" in vectors) {
        const authorize = () => {
          if (requireNote(ws, path) !== stamp) throw new UserError("Embedding input changed.");
        };
        for (let i = 0; i < parts.length; i += 32) {
          const batch = parts.slice(i, i + 32);
          const values = await vectors.batch(
            batch.map((part) => part.text),
            signal,
            authorize,
          );
          authorize();
          batch.forEach((part, j) => {
            part.vector = values[j];
          });
        }
      } else if (vectors) {
        for (const part of parts) {
          signal?.throwIfAborted();
          if (!part.vector) part.vector = vectors.encode(part.text);
        }
      }
      if (entry.reused) reused++;
      else if (vectors) {
        try {
          await entry.save?.();
        } catch (error) {
          if (!(error instanceof Error && "code" in error)) throw error;
          incomplete++;
        }
      }
      dirty = true;
      stamps.set(path, stamp);
      links.set(path, entry.data.links);
      for (const part of parts) {
        const id = lexical.rows.length;
        const row = { id, path, title, source, digest, tags, ...part };
        if (!first.has(path)) first.set(path, row);
        lexical.add(row);
        if (id % 128 === 127) {
          await yieldEventLoop();
          signal?.throwIfAborted();
        }
      }
    }
    if (vectors && "batch" in vectors) await vectors.check();
    signal?.throwIfAborted();
  }
  await update(signal);
  let traverse = graph(links);
  dirty = false;
  const coverage = () => ({ total, indexed: stamps.size, excluded, failed, incomplete, reused });
  async function refresh(signal?: AbortSignal) {
    if (vectors || rules?.digest !== (await loadRules(ws))?.digest) return false;
    rules?.check();
    previous = undefined;
    await update(signal);
    if (dirty) traverse = graph(links);
    dirty = false;
    return true;
  }
  function validate(mode: SearchMode, limit: number) {
    rules?.check();
    if (
      !["lexical", "graph", "semantic", "hybrid"].includes(mode) ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    )
      throw new UserError("Invalid search mode or limit.");
  }
  let previous:
    | {
        query: string;
        mode: SearchMode;
        limit: number;
        paths: string[];
        hits: Hit[];
        methods: SearchMode[];
      }
    | undefined;
  function rank(query: string, mode: SearchMode, limit: number, target?: readonly number[]) {
    rules?.check();
    const folders = new Set<string>();
    const checked = new Map<string, boolean>();
    const visible = (path: string) => {
      const valid =
        checked.get(path) ?? (stamps.has(path) && noteStamp(ws, path, folders) === stamps.get(path));
      checked.set(path, valid);
      return valid;
    };
    if (
      previous?.query === query &&
      previous.mode === mode &&
      previous.limit === limit &&
      previous.paths.every(visible)
    ) {
      return { items: previous.hits.map(excerpt), methods: [...previous.methods], ...coverage() };
    }
    const terms = searchTerms(query, "notes");
    const take = (hits: Hit[]) => {
      const result: Hit[] = [];
      for (const hit of hits) {
        if (visible(hit.row.path)) result.push(hit);
        if (result.length >= limit) break;
      }
      return result;
    };
    const methods: SearchMode[] = [];
    const ranked: Hit[][] = [];
    if (terms && mode !== "semantic") {
      const seeds = take(lexical.search(terms));
      methods.push("lexical");
      if (mode !== "graph") ranked.push(seeds);
      if (mode !== "lexical") {
        const paths = traverse(
          seeds.map(({ row }) => row.path),
          visible,
        );
        const neighbors: Hit[] = [];
        for (const route of paths) {
          const row = first.get(route.at(-1) ?? "");
          if (row) neighbors.push({ row, route, score: 0 });
        }
        methods.push("graph");
        ranked.push(neighbors);
      }
    }
    if (terms && (mode === "semantic" || mode === "hybrid")) {
      if (vectors) {
        methods.push("semantic");
        if ("encode" in vectors) ranked.push(vectorHits(vectors.encode(query), lexical.rows, visible));
        else if (target) ranked.push(vectorHits(target, lexical.rows, visible));
        else throw new UserError("Use retrieveAsync for loopback embeddings.");
      } else if (mode === "semantic") throw new UserError("No local embedding adapter configured.");
    }
    const hits = ranked.length > 1 ? fuse(ranked) : (ranked[0] ?? []);
    const stale = [...checked.values()].filter((valid) => !valid).length;
    if (!vectors && !stale && checked.size <= 128 && query.length <= 4000) {
      previous = {
        query,
        mode,
        limit,
        paths: [...checked.keys()],
        hits: hits.slice(0, limit),
        methods: [...methods],
      };
    }
    return {
      items: hits.slice(0, limit).map(excerpt),
      methods,
      ...coverage(),
      incomplete: incomplete + stale,
    };
  }
  function retrieve(query: string, mode: SearchMode = "hybrid", limit = ws.config.limits.results) {
    validate(mode, limit);
    return rank(query, mode, limit);
  }
  async function retrieveAsync(
    query: string,
    mode: SearchMode = "hybrid",
    limit = ws.config.limits.results,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    validate(mode, limit);
    if (
      vectors &&
      "batch" in vectors &&
      (mode === "semantic" || mode === "hybrid") &&
      searchTerms(query, "notes")
    ) {
      const [target] = await vectors.batch([query], signal);
      signal?.throwIfAborted();
      return rank(query, mode, limit, target);
    }
    return rank(query, mode, limit);
  }
  return {
    ...coverage(),
    refresh,
    get notes() {
      return stamps.size;
    },
    get skipped() {
      return failed;
    },
    get limited() {
      return incomplete > 0;
    },
    retrieve,
    retrieveAsync,
    search(query: string, limit = ws.config.limits.results) {
      return retrieve(query, "lexical", limit).items;
    },
  };
}

export type Index = Awaited<ReturnType<typeof buildIndex>>;
