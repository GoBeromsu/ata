import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import Mustache from "mustache";
import { stringify } from "yaml";
import { z } from "zod";
import { extraFields, templateName, type Workspace } from "./config.ts";
import {
  clean,
  exclusive,
  hash,
  publicUrl,
  publish,
  readBounded,
  redact,
  subdirectory,
  UserError,
} from "./safety.ts";
import { MAX_NOTE, markdown, markdownPaths, type Note, readNote } from "./vault.ts";

export type Source = {
  title: string;
  url?: string;
  resolvedUrl?: string;
  raw: Buffer;
  content: string;
  mediaType: "text/html" | "text/plain" | "text/markdown";
};

export type CaptureOptions = {
  template?: string;
  reflection?: string;
  fields?: Record<string, unknown>;
};
export type Receipt = {
  path: string;
  title: string;
  snapshot: string;
  sha256: string;
  previous?: string;
  created: boolean;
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
type Stored = Version & { path: string };

export function textSource(title: string, text: string, url?: string): Source {
  return { title, content: text, url, raw: Buffer.from(text), mediaType: "text/markdown" };
}

function identity(source: Source): string {
  if (!source.url) return hash(source.raw);
  const url = publicUrl(source.url);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
  }
  return hash(url.href);
}

function snapshotName(id: string, digest: string) {
  return `.ata/sources/${id}/${digest}.txt`;
}

function version(note: Note) {
  const result = metadata.safeParse(note.meta);
  if (!result.success) return;
  const info = result.data;
  if (info.snapshot !== snapshotName(info.ata_id, info.sha256)) return;
  return { ...info, path: note.path };
}

// Existing Markdown is the catalog. A moved note still participates in de-duplication.
async function versions(ws: Workspace, id: string, signal?: AbortSignal) {
  const matches: Stored[] = [];
  for await (const path of markdownPaths(ws, signal)) {
    const note = await readNote(ws, path).catch(() => undefined);
    if (note?.meta.ata_id !== id) continue;
    const record = version(note);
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
  const record = version(note);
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
  return { path, title: note.title, source: note.source, archived: true, history: result };
}

async function verifyArchived(ws: Workspace, record: Stored) {
  const file = join(ws.vault, record.snapshot);
  if ((await realpath(file).catch(() => undefined)) !== file) return false;
  return verifyBytes(join(ws.vault, ".ata", "sources", record.ata_id), record.sha256).then(
    () => true,
    () => false,
  );
}

function receipt(info: Stored, created: boolean): Receipt {
  return {
    title: redact(info.title),
    path: info.path,
    snapshot: info.snapshot,
    sha256: info.sha256,
    previous: info.previous_sha256,
    created,
  };
}

export async function capture(
  ws: Workspace,
  src: Source,
  options: CaptureOptions = {},
  signal?: AbortSignal,
): Promise<Receipt> {
  signal?.throwIfAborted();
  const key = options.template ?? ws.config.defaultTemplate;
  const template = Object.hasOwn(ws.config.templates, key) && ws.config.templates[key];
  if (!template) throw new UserError("Unknown template. See templates in config.yaml.");
  const fields = extraFields.safeParse(options.fields ?? {});
  if (!fields.success) throw new UserError("Unsupported or reserved frontmatter field.");
  const title = clean(src.title).replace(/\s+/g, " ").trim().slice(0, 220);
  if (
    !title ||
    !src.content.trim() ||
    !src.raw.length ||
    src.raw.length > MAX_NOTE ||
    src.content.length > MAX_NOTE
  )
    throw new UserError("A title and non-empty source up to 2 MiB are required.");
  if (src.resolvedUrl) publicUrl(src.resolvedUrl);
  const reflection = options.reflection ?? "";
  if (reflection.trim() && !template.body.includes("{{reflection}}"))
    throw new UserError("This template does not include {{reflection}}. Choose another template.");
  const id = identity(src);
  const digest = hash(src.raw);
  const contentHash = hash(src.content);
  const folder = await subdirectory(ws.vault, `.ata/sources/${id}`);
  return exclusive(join(folder, "capture"), async () => {
    signal?.throwIfAborted();
    const files = (await readdir(folder)).filter((p) => /^[a-f0-9]{64}\.txt$/.test(p));
    const history = files.length ? await versions(ws, id, signal) : [];
    const same = history.find(
      (record) =>
        record.sha256 === digest ||
        (src.mediaType === "text/html" && record.content_sha256 === contentHash),
    );
    if (same) {
      if (!(await verifyArchived(ws, same)))
        throw new UserError(
          "Existing snapshot is missing or damaged. Check ata provenance before retrying.",
        );
      return receipt(same, false);
    }
    const snapshot = snapshotName(id, digest);
    const captured = new Date().toISOString();
    const info = {
      ...template.fields,
      ...fields.data,
      title,
      tags: template.tags,
      template: key,
      source: src.url,
      resolved_url: src.resolvedUrl !== src.url ? src.resolvedUrl : undefined,
      media_type: src.mediaType,
      captured,
      ata_id: id,
      sha256: digest,
      content_sha256: contentHash,
      previous_sha256: history.at(0)?.sha256,
      snapshot,
    };
    const body = Mustache.render(
      template.body,
      { title, content: src.content, reflection, source: src.url ?? "", captured, snapshot },
      undefined,
      { escape: (s: string) => s },
    );
    const bytes = Buffer.from(`---\n${stringify(info, { lineWidth: 0 })}---\n\n${body}\n`);
    if (bytes.length > MAX_NOTE)
      throw new UserError("Rendered note exceeds 2 MiB. Try a shorter source.");
    const slug =
      Array.from(
        title
          .normalize("NFC")
          .replace(/[^\p{L}\p{N} -]+/gu, " ")
          .replace(/\s+/g, " ")
          .trim(),
      )
        .slice(0, 48)
        .join("") || "Source";
    const name = `${slug} · ${id.slice(0, 8)}-${digest.slice(0, 10)}.md`;
    const path = `${template.folder}/${name}`;
    const rendered = version(markdown(path, bytes));
    if (!rendered || rendered.sha256 !== digest || rendered.ata_id !== id)
      throw new UserError("Invalid generated metadata. Check your template and field sizes.");
    const destination = await subdirectory(ws.vault, template.folder);
    if (!(await publish(join(ws.vault, snapshot), src.raw, signal))) await verifyBytes(folder, digest);
    if (!(await publish(join(destination, name), bytes, signal))) {
      throw new UserError("A file already occupies this name. No existing note was replaced.");
    }
    return receipt(rendered, true);
  });
}
