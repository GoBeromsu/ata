import { join } from "node:path";
import { checkSensitive } from "./capture-state.ts";
import type { Workspace } from "./config.ts";
import { holdDraft } from "./drafts.ts";
import { type GitApproval, prepareGit } from "./history-git.ts";
import {
  begin,
  current,
  finish,
  historyRoot,
  install,
  loadOperation,
  type Original,
} from "./history-store.ts";
import {
  authorizeDestination,
  capturePolicy,
  type Execution,
  Unconfirmed,
  validateEdit,
} from "./policy.ts";
import { exclusive, hash, UserError } from "./safety.ts";
import { MAX_NOTE, markdown } from "./vault.ts";

export type { GitApproval } from "./history-git.ts";
export { type HistoryEntry, listHistory } from "./history-store.ts";

export class PartialChangeError extends UserError {
  readonly status = "partial";
  readonly operationId: string;
  constructor(id: string) {
    super(`Publication interrupted. Inspect recovery operation ${id} before retrying.`);
    this.operationId = id;
  }
}

export type EditOptions = Readonly<{
  git?: GitApproval;
  execution?: Execution;
  allowBody?: boolean;
}>;
type Change = {
  path: string;
  original: Original;
  next: Buffer | null;
  restores?: string;
  options: EditOptions;
  prepare?: () => Promise<void>;
  checkEvidence?: () => Promise<void>;
  signal?: AbortSignal;
};
export type ChangePreview = Readonly<{
  path: string;
  kind: "edit" | "restore";
  expectedDigest: string | null;
  afterDigest: string | null;
  beforeBytes: number;
  afterBytes: number;
  deletes: boolean;
  head?: string;
  restores?: string;
}>;
const pending = new WeakMap<
  ChangePreview,
  { ws: Workspace; change: Change; policy: string | undefined }
>();

function protect(change: Change) {
  const { path, original, next, options } = change;
  if (!original || !next || change.restores) return;
  const before = markdown(path, original.bytes);
  const after = markdown(path, next);
  const body = (bytes: Buffer, start: number) => {
    const text = bytes.toString();
    const newline = /\r\n?|\n/g;
    for (let line = 0; line < start; line++) if (!newline.exec(text)) return "";
    return text.slice(newline.lastIndex);
  };
  const oldBody = body(original.bytes, before.start);
  const newBody = body(next, after.start);
  const userOutsideAI = before.meta.authorship === "user" && !path.startsWith("60. AI/");
  const locked = before.meta.protected === true || (userOutsideAI && !!options.execution);
  const appendOnly =
    before.meta.created_by === "user" ||
    ["mixed", "user"].includes(String(before.meta.authorship)) ||
    !!before.meta.ata_id ||
    !!before.meta.sourceIdentity ||
    !!options.execution;
  if (
    oldBody !== newBody &&
    (!options.allowBody || locked || (appendOnly && !newBody.startsWith(oldBody)))
  )
    throw new UserError("Body change not authorized or protected text changed.");
  for (const key of [
    "protected",
    "created_by",
    "date_created",
    "ata_id",
    "sourceIdentity",
    "sha256",
    "snapshot",
    "content_sha256",
    "previous_sha256",
    "captured",
    "source_url",
    ...(before.meta.ata_id ? ["source", "resolved_url", "media_type"] : []),
  ]) {
    if (before.meta[key] !== after.meta[key]) throw new UserError("Protected metadata changed.");
  }
  if (
    (userOutsideAI && after.meta.authorship !== "user") ||
    (["user", "mixed"].includes(String(before.meta.authorship)) &&
      !["user", "mixed"].includes(String(after.meta.authorship)))
  )
    throw new UserError("Protected authorship changed.");
}

async function validate(ws: Workspace, change: Change) {
  const { path, original, next, options } = change;
  await authorizeDestination(ws, path, options.execution);
  if (next) {
    checkSensitive(next.toString());
    if (next.includes(0) || next.length > MAX_NOTE)
      throw new UserError("Invalid note size or encoding.");
  }
  if (original && next) {
    protect(change);
    await validateEdit(ws, path, { before: original.bytes, after: next, execution: options.execution });
    if (!(await capturePolicy(ws))) {
      const prior = markdown(path, original.bytes).meta;
      const after = markdown(path, next).meta;
      for (const key of ["runtime", "effort", "model", "turnId"] as const) {
        if (
          !change.restores &&
          after[key] !== prior[key] &&
          (!options.execution || after[key] !== options.execution[key])
        )
          throw new Unconfirmed("Unverified attribution.");
      }
    }
  }
}

async function hold(ws: Workspace, change: Change): Promise<never> {
  if (change.original && change.next && !change.restores)
    return holdDraft(ws, {
      kind: "edit",
      path: change.path,
      beforeDigest: change.original.digest,
      after: change.next.toString(),
    });
  throw new Unconfirmed("Change held. Check recovery storage, policy and Git approval.");
}

async function preview(ws: Workspace, change: Change) {
  const { path, original, next, options, restores } = change;
  const expectedDigest = original?.digest ?? null;
  const afterDigest = next ? hash(next) : null;
  if (expectedDigest === afterDigest) throw new UserError("No change requested.");
  try {
    await validate(ws, change);
    const git = await prepareGit(ws, change, options.git);
    const result: ChangePreview = Object.freeze({
      path,
      kind: restores ? "restore" : "edit",
      restores,
      expectedDigest,
      afterDigest,
      beforeBytes: original?.bytes.length ?? 0,
      afterBytes: next?.length ?? 0,
      deletes: !next,
      head: git?.head,
    });
    pending.set(result, { ws, change, policy: JSON.stringify(await capturePolicy(ws)) });
    return result;
  } catch (error) {
    if (error instanceof Unconfirmed) return hold(ws, change);
    throw error;
  }
}

export async function previewEdit(
  ws: Workspace,
  path: string,
  after: string,
  options: EditOptions = {},
) {
  const original = await current(ws, path);
  if (!original) throw new UserError("Expected an existing note.");
  return preview(ws, { path, original, next: Buffer.from(after), options: { ...options } });
}

export async function previewRestore(ws: Workspace, id: string, git?: GitApproval) {
  const record = await loadOperation(ws, id);
  if (!record || record.info.status === "prepared") throw new UserError("No completed operation.");
  const { path, afterDigest } = record.info;
  if (record.info.policyDigest !== hash(JSON.stringify((await capturePolicy(ws)) ?? null)))
    throw new Unconfirmed("Recovery policy changed.");
  const original = await current(ws, path);
  if ((original?.digest ?? null) !== afterDigest) throw new UserError("Later edit; restore refused.");
  return preview(ws, { path, original, next: record.before, restores: id, options: { git } });
}

async function transact(ws: Workspace, change: Change, approval?: ChangePreview) {
  const { path, original, next, restores, options } = change;
  const root = await historyRoot(ws).catch(() => hold(ws, change));
  return exclusive(join(root, hash(path.normalize().toLowerCase())), async () => {
    const now = await current(ws, path);
    if (now?.stamp !== original?.stamp || now?.digest !== original?.digest)
      throw new UserError("Stale preview; note changed.");
    await validate(ws, change);
    const git = await prepareGit(ws, change, options.git);
    if (approval && approval.head !== git?.head) throw new Unconfirmed("Git HEAD changed.");
    const activePolicy = await capturePolicy(ws);
    if (approval && original && next && activePolicy?.rules && !restores) return hold(ws, change);
    const policyDigest = hash(JSON.stringify(activePolicy ?? null));
    const { dir, row } = await begin(
      root,
      {
        path,
        scope: path,
        policyDigest,
        kind: restores ? "restore" : original ? "edit" : "create",
        beforeDigest: original?.digest ?? null,
        afterDigest: next ? hash(next) : null,
        head: git?.head,
        restores,
      },
      original,
    ).catch(() => hold(ws, change));
    await change.prepare?.();
    await git?.check();
    if (policyDigest !== hash(JSON.stringify((await capturePolicy(ws)) ?? null)))
      throw new Unconfirmed("Policy changed before publication.");
    change.signal?.throwIfAborted();
    const verify = async () => {
      if (((await current(ws, path))?.digest ?? null) !== row.afterDigest)
        throw new UserError("Concurrent note change.");
    };
    let installed = false;
    try {
      await install(ws, change, dir);
      installed = true;
      await verify();
      const commit = await git?.commit(dir, row.id, verify);
      await verify();
      await finish(dir, { status: "applied", commit });
      return { ...row, status: "applied" as const, commit };
    } catch (error) {
      if (!installed && (error instanceof Unconfirmed || (!original && error instanceof UserError)))
        throw error;
      const failure = new PartialChangeError(row.id);
      await finish(dir, { status: "partial" }).catch(() => {
        throw failure;
      });
      throw failure;
    }
  });
}

export async function applyChange(
  ws: Workspace,
  proposal: ChangePreview,
  approval: { expectedDigest: string | null; confirmDelete?: boolean },
) {
  const state = pending.get(proposal);
  if (
    !state ||
    state.ws !== ws ||
    proposal.expectedDigest !== approval.expectedDigest ||
    (proposal.deletes && approval.confirmDelete !== true)
  )
    throw new UserError("Matching preview, digest and deletion confirmation required.");
  pending.delete(proposal);
  try {
    if (JSON.stringify(await capturePolicy(ws)) !== state.policy)
      throw new Unconfirmed("Policy changed.");
    return await transact(ws, state.change, proposal);
  } catch (error) {
    if (error instanceof Unconfirmed) return hold(ws, state.change);
    throw error;
  }
}

// Internal capture boundary: callers have already rendered and validated the exact bytes.
export async function publishCapture(
  ws: Workspace,
  input: {
    path: string;
    next: Buffer;
    options: EditOptions;
    prepare: () => Promise<void>;
    checkEvidence?: () => Promise<void>;
    signal?: AbortSignal;
  },
) {
  return transact(ws, { ...input, original: null });
}
