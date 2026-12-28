import { UserError } from "./safety.ts";
import { best, type Hit, type Row } from "./search-rank.ts";

export type LocalEmbedding = {
  readonly kind: "local";
  readonly provider: string;
  readonly model: string;
  readonly dimensions: number;
  readonly embed: (text: string) => readonly number[];
};

export function normalizeVector(values: readonly number[], dimensions: number) {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  if (values.length !== dimensions || !values.every(Number.isFinite) || !Number.isFinite(norm) || !norm)
    throw new UserError("Invalid local embedding.");
  return values.map((value) => value / norm);
}

export function localVectors(adapter: LocalEmbedding) {
  const { kind, provider, model, dimensions, embed } = adapter;
  if (
    kind !== "local" ||
    !provider.trim() ||
    !model.trim() ||
    !Number.isSafeInteger(dimensions) ||
    dimensions < 1
  )
    throw new UserError("Specify a local embedding provider, model and dimension.");
  return {
    identity: JSON.stringify([provider, model, dimensions]),
    dimensions,
    encode: (text: string) => normalizeVector(embed(text), dimensions),
  };
}

export function vectorHits(
  target: readonly number[],
  rows: readonly Row[],
  visible: (path: string) => boolean,
) {
  const hits: Hit[] = [];
  for (const row of rows) {
    if (!visible(row.path) || row.vector?.length !== target.length) continue;
    const score = row.vector.reduce((sum, value, i) => sum + value * (target[i] ?? 0), 0);
    if (score > 0) hits.push({ row, score });
  }
  return best(hits);
}
