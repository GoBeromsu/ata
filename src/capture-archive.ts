import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { privateBytes, privateFolder } from "./capture-state.ts";
import { templateName, type Workspace } from "./config.ts";
import { hash, publicUrl, publish, readBounded, redact, subdirectory, UserError } from "./safety.ts";
import { MAX_NOTE, markdownPaths, type Note, readNote } from "./vault.ts";

export type Source = {
  title: string;
  url?: string;
  resolvedUrl?: string;
  raw: Buffer;
  content: string;
  mediaType: "text/html" | "text/plain" | "text/markdown";
};

export type Receipt = {
  path: string;
  title: string;
  snapshot: string;
  sha256: string;
  previous?: string;
  created: boolean;
  status?: "published" | "duplicate";
  warnings?: string[];
};

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const metadata = z.object({
  title: z.string().min(1).max(220),
  source: z.string().optional(),
  resolved_url: z.string().optional(),
  captured: z.iso.datetime(),
  template: templateName,
  tags: z.array(z.string()),
  ata_id: sha,
  sha256: sha,
  content_sha256: sha,
  previous_sha256: sha.optional(),
  snapshot: z.string(),
  media_type: z.enum(["text/plain", "text/markdown", "text/html"]),
});
type Version = z.infer<typeof metadata>;
export type Stored = Version & { path: string };

export function textSource(title: string, text: string, url?: string): Source {
  return { title, content: text, url, raw: Buffer.from(text), mediaType: "text/markdown" };
}

export function identity(source: Source): string {
  if (!source.url) return hash(source.raw);
  const url = publicUrl(source.url);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  }
  return hash(url.href);
}

export function snapshotName(id: string, digest: string, local = false) {
  if (local) return `sources/${id}-${digest}.bin`;
  return `.ata/sources/${id}/${digest}.txt`;
}

export function version(note: Note) {
  const result = metadata.safeParse(note.meta);
  if (!result.success) return;
  const info = result.data;
  if (info.snapshot !== snapshotName(info.ata_id, info.sha256)) return;
  return { ...info, path: note.path };
}

async function localVersion(ws: Workspace, note: Note) {
  const ref = note.meta.sourceIdentity;
  if (typeof ref !== "string" || !/^[a-f0-9]{64}-[a-f0-9]{64}$/.test(ref)) return;
  const path = join(await privateFolder(ws, "sources"), `${ref}.json`);
  try {
    const info = metadata.parse(JSON.parse((await privateBytes(path, 32768)).toString()));
    if (
      `${info.ata_id}-${info.sha256}` === ref &&
      info.snapshot === snapshotName(info.ata_id, info.sha256, true)
    )
      return { ...info, path: note.path, title: note.title };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
  }
}

export async function versions(ws: Workspace, id: string, signal?: AbortSignal) {
  const matches: Stored[] = [];
  for await (const path of markdownPaths(ws, signal)) {
    const note = await readNote(ws, path).catch(() => undefined);
    if (!note) continue;
    const record =
      note.meta.ata_id === id
        ? version(note)
        : typeof note.meta.sourceIdentity === "string" && note.meta.sourceIdentity.startsWith(`${id}-`)
          ? await localVersion(ws, note)
          : undefined;
    if (record) matches.push(record);
  }
  return matches.sort((a, b) => b.captured.localeCompare(a.captured));
}

async function verifyBytes(folder: string, digest: string) {
  const bytes = await readBounded(join(folder, `${digest}.txt`), MAX_NOTE);
  if (hash(bytes) !== digest)
    throw new UserError(
      "Source snapshot failed its SHA-256 check. Preserve the file and inspect it before retrying.",
    );
}

export async function provenance(ws: Workspace, path: string, signal?: AbortSignal) {
  const note = await readNote(ws, path);
  const record = version(note) ?? (await localVersion(ws, note));
  if (!record && note.meta.sourceIdentity)
    return {
      path,
      title: note.title,
      archived: false,
      verified: false,
      sha256: note.digest,
      source: note.source,
      history: [{ path, valid: false, captured: "unverified", sha256: note.digest }],
    };
  if (!record)
    return { path, title: note.title, source: note.source, sha256: note.digest, archived: false };
  const history = await versions(ws, record.ata_id, signal);
  const result = [];
  for (const item of history) {
    signal?.throwIfAborted();
    const valid = await verifyArchived(ws, item);
    result.push({
      path: item.path,
      captured: item.captured,
      snapshot: item.snapshot,
      sha256: item.sha256,
      previous: item.previous_sha256,
      valid,
    });
  }
  return {
    path,
    title: note.title,
    source: record.source ?? note.source,
    archived: true,
    history: result,
  };
}

export async function verifyArchived(ws: Workspace, record: Stored) {
  if (record.snapshot.startsWith("sources/")) {
    await privateFolder(ws, "sources");
    return privateBytes(join(ws.state, record.snapshot), MAX_NOTE).then(
      (bytes) => hash(bytes) === record.sha256,
      () => false,
    );
  }
  const file = join(ws.vault, record.snapshot);
  if ((await realpath(file).catch(() => undefined)) !== file) return false;
  return verifyBytes(join(ws.vault, ".ata", "sources", record.ata_id), record.sha256).then(
    () => true,
    () => false,
  );
}

export function receipt(info: Stored, created: boolean): Receipt {
  return {
    title: redact(info.title),
    path: info.path,
    snapshot: info.snapshot,
    sha256: info.sha256,
    previous: info.previous_sha256,
    created,
    status: created ? "published" : "duplicate",
  };
}

export async function archive(ws: Workspace, record: Stored, raw: Buffer) {
  const { ata_id: id, sha256: digest, snapshot } = record;
  if (snapshot.startsWith("sources/")) {
    const folder = await privateFolder(ws, "sources");
    if (!(await publish(join(ws.state, snapshot), raw)) && !(await verifyArchived(ws, record)))
      throw new UserError("Existing snapshot is damaged.");
    const file = join(folder, `${id}-${digest}.json`);
    if (!(await publish(file, JSON.stringify(metadata.parse(record))))) {
      const existing = metadata.parse(JSON.parse((await privateBytes(file, 32768)).toString()));
      if (existing.ata_id !== id || existing.sha256 !== digest || existing.snapshot !== snapshot)
        throw new UserError("Existing receipt is damaged.");
    }
  } else {
    const folder = await subdirectory(ws.vault, `.ata/sources/${id}`);
    if (!(await publish(join(ws.vault, snapshot), raw))) await verifyBytes(folder, digest);
  }
}
