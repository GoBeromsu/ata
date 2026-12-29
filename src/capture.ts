import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { stringify } from "yaml";
import {
  archive,
  identity,
  type Receipt,
  receipt,
  type Source,
  type Stored,
  snapshotName,
  verifyArchived,
  version,
  versions,
} from "./capture-archive.ts";
import { checkSensitive, privateFolder } from "./capture-state.ts";
import { render, select } from "./capture-template.ts";
import { extraFields, type Workspace } from "./config.ts";
import { type CaptureDraft, HeldDraftError, saveDraft, withDraft } from "./drafts.ts";
import { type GitApproval, publishCapture } from "./history.ts";
import {
  authorize,
  authorizeDestination,
  type CapturePolicy,
  capturePolicy,
  checkMetadata,
  type Execution,
  localDate,
  ruleLocation,
  stampExecution,
  Unconfirmed,
} from "./policy.ts";
import { diagnose } from "./rules.ts";
import { clean, exclusive, hash, publicUrl, statIfPresent, subdirectory, UserError } from "./safety.ts";
import { requireNote } from "./scope.ts";
import { MAX_NOTE, markdown, readNote } from "./vault.ts";

export { provenance, type Receipt, type Source, textSource } from "./capture-archive.ts";

export type CaptureOptions = {
  evidence?: CaptureDraft["evidence"];
  git?: GitApproval;
  template?: string;
  reflection?: string;
  fields?: Record<string, unknown>;
  execution?: Execution;
};

function prepare(ws: Workspace, src: Source, options: CaptureOptions, policy: CapturePolicy | null) {
  const { key, template } = policy === null ? {} : select(ws, options, policy);
  const title = clean(src.title).replace(/\s+/g, " ").trim().slice(0, 220);
  const id = identity(src);
  const digest = hash(src.raw);
  const slug =
    Array.from(
      title
        .replace(/[^\p{L}\p{N} -]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
      .slice(0, 48)
      .join("") || "Source";
  const folder = template?.folder ?? ws.config.templates[ws.config.defaultTemplate]?.folder;
  const path = `${folder}/${slug} · ${id.slice(0, 8)}-${digest.slice(0, 10)}.md`;
  if (
    !title ||
    !src.content.trim() ||
    !src.raw.length ||
    src.raw.length > MAX_NOTE ||
    src.content.length > MAX_NOTE
  )
    throw new UserError("A title and non-empty source up to 2 MiB are required.");
  if (src.resolvedUrl) publicUrl(src.resolvedUrl);
  const { source, ...rest } = options.fields ?? {};
  const fields = extraFields.safeParse(policy && source !== undefined ? rest : (options.fields ?? {}));
  if (!fields.success || (source !== undefined && typeof source !== "string"))
    throw new UserError("Unsupported or reserved frontmatter field.");
  const data: CaptureDraft = {
    kind: "capture",
    path,
    policyRequired: policy !== undefined,
    ruleDigest: policy?.digest,
    evidence: options.evidence,
    sha256: digest,
    source: { ...src, raw: src.raw.toString("base64") },
    template: options.template,
    reflection: options.reflection,
    fields: { ...fields.data, ...(source !== undefined ? { source } : {}) },
    execution: options.execution,
  };
  return { data, policy, key, template, id, title, git: options.git };
}

type Prepared = ReturnType<typeof prepare> & { policyError?: string };

async function checkEvidence(ws: Workspace, data: CaptureDraft) {
  const stamps = new Map<string, string>();
  for (const { path, digest, route } of data.evidence ?? []) {
    for (const via of route ?? []) stamps.set(via, requireNote(ws, via));
    stamps.set(path, requireNote(ws, path));
    if ((await readNote(ws, path)).digest !== digest)
      throw new UserError("Verification source changed. Verify again.");
  }
  for (const [path, stamp] of stamps)
    if (requireNote(ws, path) !== stamp)
      throw new UserError("Verification source changed. Verify again.");
}

async function commitCapture(ws: Workspace, input: Prepared, signal?: AbortSignal): Promise<Receipt> {
  const { data, policy, key, template, id, title } = input;
  if (!template || !key || policy === null || (data.policyRequired && !policy))
    throw new Unconfirmed("Choose an approved template.");
  const { source: src, path, sha256: digest, execution: stamp } = data;
  const raw = Buffer.from(src.raw, "base64");
  await checkEvidence(ws, data);
  const history = await versions(ws, id, signal);
  const contentHash = hash(src.content);
  const same = history.find(
    (item) =>
      item.sha256 === digest || (src.mediaType === "text/html" && item.content_sha256 === contentHash),
  );
  if (same) {
    authorize(ws, same.path);
    if (!(await verifyArchived(ws, same)))
      throw new UserError("Existing snapshot is missing or damaged.");
    const fields = Object.entries(data.fields);
    const existing = fields.length ? await readNote(ws, same.path) : undefined;
    if (data.reflection || fields.some(([k, v]) => !isDeepStrictEqual(existing?.meta[k], v)) || stamp) {
      data.target = same.path;
      throw new Unconfirmed("Review the proposed addition.");
    }
    return receipt(same, false);
  }
  const now = new Date();
  const captured = now.toISOString();
  const snapshot = snapshotName(id, digest, !!policy);
  const record: Stored = {
    path,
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
  const values = {
    title,
    content: src.content,
    reflection: data.reflection ?? "",
    source: src.url ?? "",
    captured,
    snapshot: policy ? "" : snapshot,
    defuddle_content: src.content,
    url: src.url ?? "",
    date_iso: localDate(now),
  };
  const pattern = template.body ?? "# {{title}}\n\n{{content}}";
  const templatePath = policy?.rules ? `${ws.config.knowledge?.directory}/${key}.md` : undefined;
  const { body, defaults, warnings } = render(pattern, values, !!policy, templatePath);
  if (policy?.rules) {
    const conflict = diagnose(policy.rules, path, { ...defaults, template: key }, true)[0];
    if (conflict)
      throw new Unconfirmed(`${templatePath}: Template default conflict: ${conflict.property}`);
    if (Array.isArray(defaults.tags)) record.tags = defaults.tags;
  }
  const custom = { ...defaults, ...template.fields, ...data.fields };
  if (
    policy &&
    (custom.sourceIdentity !== undefined ||
      custom.source_url !== undefined ||
      (custom.type !== undefined && custom.type !== policy.templates[key]?.type))
  )
    throw new Unconfirmed("Conflicting source or type.");
  const meta = policy
    ? {
        date_created: values.date_iso,
        date_modified: values.date_iso,
        ...stamp,
        ...custom,
        title,
        tags: record.tags,
        type: policy.templates[key]?.type,
        template: key,
        source_url: src.url,
        sourceIdentity: `${id}-${digest}`,
      }
    : { ...custom, ...record, path: custom.path };
  const bytes = Buffer.from(`---\n${stringify(meta, { lineWidth: 0 })}---\n\n${body}\n`);
  checkSensitive(bytes.toString());
  const note = markdown(path, bytes);
  if (bytes.length > MAX_NOTE || !note.start || (!policy && !version(note)))
    throw new Unconfirmed("Invalid rendered note.");
  checkMetadata(ws, note, { policy, execution: stamp });
  signal?.throwIfAborted();
  if (JSON.stringify(await capturePolicy(ws)) !== JSON.stringify(policy))
    throw new Unconfirmed("Capture policy changed.");
  await authorizeDestination(ws, path, stamp);
  if (await statIfPresent(join(ws.vault, path))) throw new Unconfirmed("Name occupied.");
  await publishCapture(ws, {
    path,
    next: bytes,
    options: { git: input.git, execution: stamp },
    signal,
    prepare: async () => {
      await checkEvidence(ws, data);
      await subdirectory(ws.vault, dirname(path));
      await archive(ws, record, raw);
      if (policy?.digest && (await capturePolicy(ws))?.digest !== policy.digest)
        throw new Unconfirmed("Rules or template changed.");
      authorize(ws, path, stamp);
    },
    checkEvidence: data.evidence?.length ? () => checkEvidence(ws, data) : undefined,
  });
  return { ...receipt(record, true), warnings };
}

async function stage(
  ws: Workspace,
  request: { src: Source; options: CaptureOptions; prior?: CaptureDraft },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  let policyError: string | undefined;
  const policy = await capturePolicy(ws).catch((error) => {
    if (error instanceof Unconfirmed) {
      policyError = error.message;
      return null;
    }
    throw error;
  });
  const input = prepare(ws, request.src, request.options, policy);
  if (request.prior?.ruleDigest && request.prior.ruleDigest !== policy?.digest)
    throw new Unconfirmed("Rules or template changed. Review again.");
  await authorizeDestination(ws, input.data.path, input.data.execution);
  if (request.prior?.policyRequired) input.data.policyRequired = true;
  return { ...input, policyError };
}

async function submit(ws: Workspace, input: Prepared, id: string, signal?: AbortSignal) {
  try {
    return await exclusive(join(await privateFolder(ws, "drafts"), input.id), () =>
      commitCapture(ws, input, signal),
    );
  } catch (error) {
    if (!(error instanceof Unconfirmed)) throw error;
    if (input.data.target) await saveDraft(ws, input.data, id);
    throw new HeldDraftError(
      id,
      ws.config.knowledge ? (input.policyError ?? `${ruleLocation(ws)} ${error.message}`) : undefined,
    );
  }
}

export async function capture(
  ws: Workspace,
  src: Source,
  options: CaptureOptions = {},
  signal?: AbortSignal,
): Promise<Receipt> {
  const input = await stage(ws, { src, options }, signal);
  const id = await saveDraft(ws, input.data);
  return withDraft(ws, id, () => submit(ws, input, id, signal));
}

export async function resumeDraft(
  ws: Workspace,
  id: string,
  changes: CaptureOptions = {},
  signal?: AbortSignal,
): Promise<Receipt> {
  return withDraft(ws, id, async (prior) => {
    if (prior.kind !== "capture" || prior.target) throw new HeldDraftError(id);
    const src = { ...prior.source, raw: Buffer.from(prior.source.raw, "base64") };
    const options = {
      git: changes.git,
      template: changes.template ?? prior.template,
      reflection: changes.reflection ?? prior.reflection,
      fields: { ...prior.fields, ...changes.fields },
      execution: prior.execution ? stampExecution(prior.execution) : changes.execution,
      evidence: prior.evidence,
    };
    const input = await stage(ws, { src, options, prior }, signal);
    await saveDraft(ws, input.data, id);
    return submit(ws, input, id, signal);
  });
}
