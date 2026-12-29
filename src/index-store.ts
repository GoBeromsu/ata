import { randomUUID } from "node:crypto";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join, parse, sep } from "node:path";
import { z } from "zod";
import type { Workspace } from "./config.ts";
import { relations } from "./graph.ts";
import { hash, readBounded, redact, statIfPresent, UserError } from "./safety.ts";
import { requireNote } from "./scope.ts";
import { materialize, sections } from "./search-sections.ts";
import { readNote } from "./vault.ts";

const record = z.strictObject({
  identity: z.string(),
  digest: z.string(),
  parts: z
    .array(
      z.strictObject({
        headingLine: z.number().int().nonnegative(),
        line: z.number().int().positive(),
        end: z.number().int().nonnegative(),
        vector: z.array(z.number()).optional(),
      }),
    )
    .min(1),
});
type SavedPart = z.infer<typeof record>["parts"][number];

async function storage(ws: Workspace) {
  const folder = join(ws.state, "search");
  if (!ws.state.startsWith(ws.home + sep) || !folder.startsWith(sep))
    throw new UserError("Invalid search storage.");
  let current = parse(folder).root;
  for (const part of folder.split(sep).filter(Boolean)) {
    current = join(current, part);
    if (current === ws.vault || current.startsWith(ws.vault + sep))
      throw new UserError("Search storage must be outside the vault.");
    if (!(await statIfPresent(current))) await mkdir(current, { recursive: true, mode: 0o700 });
    const info = await statIfPresent(current);
    if (
      !info?.isDirectory() ||
      (await realpath(current)).normalize() !== current.normalize() ||
      (current === folder && info.mode & 0o077)
    )
      throw new UserError("Unsafe search storage.");
  }
  return folder;
}

async function cached(file: string, identity: string) {
  const info = await statIfPresent(file);
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077)
    throw new UserError("Unsafe search cache entry.");
  if (info.size > 64 * 1024 * 1024) return;
  const data = await readBounded(file, info.size);
  try {
    const parsed = record.safeParse(JSON.parse(data.toString("utf8")));
    if (parsed.success && parsed.data.identity === identity) return parsed.data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export async function indexStore(ws: Workspace, chunkSize: number, model: string, rules?: string) {
  const folder = await storage(ws);
  return async (path: string, stamp: string) => {
    const file = join(folder, `${hash(path)}${model ? ".vectors" : ""}.json`);
    const identity = hash(JSON.stringify([3, ws.vault, path, stamp, chunkSize, model, rules]));
    if (requireNote(ws, path) !== stamp || (await realpath(folder)).normalize() !== folder.normalize())
      throw new UserError("Search input changed.");
    const [hit, note] = await Promise.all([cached(file, identity), readNote(ws, path)]);
    const { title, source, digest } = note;
    if (requireNote(ws, path) !== stamp) throw new UserError("Search input changed.");
    const reused = hit?.digest === digest;
    const ranges: SavedPart[] = reused ? hit.parts : [...sections(note, chunkSize)];
    if (!ranges.length) ranges.push({ headingLine: 0, line: 1, end: 0 });
    const parts = ranges.map((part) => ({ ...materialize(note, part), vector: part.vector }));
    const data = {
      identity,
      title,
      source,
      digest,
      tags: redact(note.tags.join(" ")),
      parts,
      links: relations(note),
    };
    return {
      data,
      reused,
      async save() {
        if (
          requireNote(ws, path) !== stamp ||
          (await realpath(folder)).normalize() !== folder.normalize()
        )
          throw new UserError("Search input changed.");
        const temporary = join(folder, `${randomUUID()}.tmp`);
        const saved = ranges.map((range, i) => ({ ...range, vector: parts[i]?.vector }));
        await writeFile(temporary, JSON.stringify({ identity, digest, parts: saved }), {
          flag: "wx",
          mode: 0o600,
        });
        try {
          await rename(temporary, file);
        } finally {
          await rm(temporary, { force: true });
        }
      },
    };
  };
}
