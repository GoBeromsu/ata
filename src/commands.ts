// Typed actions shared by the CLI and the terminal. Nothing here prints, prompts or saves by default:
// a caller shows the returned proposal and passes back the digest the user reviewed.
import { join } from "node:path";
import { audit } from "./audit.ts";
import { type CaptureOptions, type Receipt, resumeDraft } from "./capture.ts";
import type { Workspace } from "./config.ts";
import { type Draft, HeldDraftError, listDrafts, readDraft, withDraft } from "./drafts.ts";
import {
  applyChange,
  type ChangePreview,
  type GitApproval,
  type HistoryEntry,
  PartialChangeError,
  previewEdit,
  previewRestore,
} from "./history.ts";
import { current, loadOperation } from "./history-store.ts";
import { type ExternalClient, openClient } from "./mcp-client.ts";
import { noteSearch } from "./note-search.ts";
import { type Access, openAccess } from "./permissions.ts";
import { Unconfirmed } from "./policy.ts";
import {
  addStyle,
  exclude,
  include,
  openProject,
  type Project,
  pair,
  pin,
  pinnedEvidence,
  prefer,
  projectFor,
  removeStyle,
  saveProject,
  styleExamples,
  unpair,
  unpin,
  unprefer,
} from "./project.ts";
import { explain, hash, readBounded, statIfPresent, UserError } from "./safety.ts";
import { allowed } from "./scope.ts";
import type { SearchMode } from "./search-index.ts";

export { listHistory as listVersions } from "./history.ts";
export { grantClient, revokeClient } from "./mcp-client.ts";
export { grantHost, readPermissions, revokeHost } from "./permissions.ts";
export { loadProject, projects } from "./project.ts";
export { approveSkill, listSkills, readSkill, revokeSkill, withSkills } from "./skills.ts";

// An explicit project wins. Otherwise a folder can select the project it was paired with.
export async function openKnowledge(
  base: Workspace,
  request: { project?: string; folder?: string } = {},
): Promise<Access> {
  const paired =
    request.project === undefined && request.folder && base.vault
      ? await projectFor(base, request.folder)
      : undefined;
  return openAccess(base, { project: request.project ?? paired?.name });
}

export const searchModes: readonly SearchMode[] = ["lexical", "semantic", "graph", "hybrid"];
export function searchMode(value: string): SearchMode {
  const mode = searchModes.find((m) => m === value);
  if (!mode) throw new UserError(`Choose a search mode: ${searchModes.join(", ")}.`);
  return mode;
}

export type SearchRequest = { mode?: SearchMode; limit?: number; signal?: AbortSignal };
// Keep one per open project. Hybrid combines keywords and links; note text reaches the configured
// loopback embedding server only for semantic mode, or for hybrid when embedding is on.
export function openSearch(access: Access, options: { embedding?: boolean; local?: boolean } = {}) {
  const plain = noteSearch(access.ws);
  const embedded = noteSearch(access.ws, { embedding: "loopback" });
  return async (query: string, { mode = "hybrid", limit, signal }: SearchRequest = {}) => {
    const send = mode === "semantic" || (mode === "hybrid" && !!options.embedding);
    if (send && options.local)
      throw new UserError("Semantic search sends note text to your embedding server. Omit --local.");
    const { index, found } = await (send ? embedded : plain)(query, mode, limit, signal);
    const { items, methods, total, indexed, excluded, failed, incomplete } = found;
    return {
      items,
      notes: index.notes,
      skipped: index.skipped,
      limited: incomplete > 0,
      mode,
      methods,
      coverage: { total, indexed, excluded, failed, incomplete },
      project: access.project?.project.name,
    };
  };
}

export type ProjectChange =
  | { action: "folders"; folders?: string[] }
  | { action: "pair" | "unpair"; folder: string }
  | { action: "pin"; path: string; line?: number; reason?: string }
  | { action: "exclude"; path: string; reason?: string }
  | { action: "style"; path: string; line?: number; end?: number; reason?: string }
  | { action: "prefer"; source: string; reason?: string }
  | { action: "unpin" | "include" | "unstyle"; path: string }
  | { action: "unprefer"; source: string };

export const createProject = (ws: Workspace, name: string, folders?: string[]) =>
  saveProject(ws, { name, folders });

// Pass the unscoped workspace: a pin or an example may come from outside the project folders.
export async function editProject(
  ws: Workspace,
  name: string,
  change: ProjectChange,
  expected?: string,
): Promise<Project> {
  switch (change.action) {
    case "folders":
      if (expected === undefined)
        throw new UserError("Replacing project folders needs the revision you reviewed.");
      return saveProject(ws, { name, folders: change.folders }, expected);
    case "pair":
      return pair(ws, name, change.folder, expected);
    case "unpair":
      return unpair(ws, name, change.folder, expected);
    case "pin": {
      const { path, line, reason } = change;
      return pin(ws, name, { path, line, reason }, expected);
    }
    case "exclude": {
      const { path, reason } = change;
      // A misspelled exclusion would look like protection without giving any.
      if (!allowed(ws, path) || !(await statIfPresent(join(ws.vault, path))))
        throw new UserError("Choose an existing folder or note to exclude.");
      return exclude(ws, name, { path, reason }, expected);
    }
    case "style": {
      const { path, line, end, reason } = change;
      return addStyle(ws, name, { path, line, end, reason }, expected);
    }
    case "prefer":
      return prefer(ws, name, { source: change.source, reason: change.reason }, expected);
    case "unpin":
      return unpin(ws, name, change.path, expected);
    case "include":
      return include(ws, name, change.path, expected);
    case "unstyle":
      return removeStyle(ws, name, change.path, expected);
    case "unprefer":
      return unprefer(ws, name, change.source, expected);
  }
}

export async function describeProject(ws: Workspace, name: string) {
  const request = await openProject(ws, name);
  const { unavailable } = await pinnedEvidence(request, []);
  const { changed } = await styleExamples(request);
  return { ...request.project, unavailablePins: unavailable, changedStyles: changed };
}

export type Difference = {
  line: number;
  removedLines: number;
  addedLines: number;
  // The first lines only. Compare their length with the counts above.
  removed: string[];
  added: string[];
};
const SHOWN = 40;
function difference(before: string | null, after: string | null): Difference {
  const a = before?.split("\n") ?? [];
  const b = after?.split("\n") ?? [];
  let start = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  let tail = 0;
  while (tail < Math.min(a.length, b.length) - start && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const removed = a.slice(start, a.length - tail);
  const added = b.slice(start, b.length - tail);
  return {
    line: start + 1,
    removedLines: removed.length,
    addedLines: added.length,
    removed: removed.slice(0, SHOWN),
    added: added.slice(0, SHOWN),
  };
}

export type Approval = { expect: string | null; confirmDelete?: boolean };
export type Proposal = {
  readonly preview: ChangePreview;
  readonly diff: Difference;
  // Writes the note. Call it only after the user confirmed this exact proposal.
  readonly apply: (approval: Approval) => Promise<HistoryEntry>;
};

function proposal(
  ws: Workspace,
  preview: ChangePreview,
  texts: { before: string | null; after: string | null },
): Proposal {
  return {
    preview,
    diff: difference(texts.before, texts.after),
    async apply({ expect, confirmDelete }) {
      if (expect !== preview.expectedDigest)
        throw new UserError("This is not the version you reviewed. Preview the change again.");
      if (preview.deletes && !confirmDelete)
        throw new UserError("This restore removes the note. Confirm the deletion separately.");
      return applyChange(ws, preview, { expectedDigest: expect, confirmDelete });
    },
  };
}

async function reviewed(ws: Workspace, preview: ChangePreview) {
  const now = await current(ws, preview.path);
  if ((now?.digest ?? null) !== preview.expectedDigest)
    throw new UserError("The note changed during the preview. Try again.");
  return now?.bytes.toString() ?? null;
}

export type ChangeOptions = { allowBody?: boolean; git?: GitApproval };
// after is the complete new text. Only properties may change unless allowBody is set.
export async function proposeEdit(
  ws: Workspace,
  path: string,
  after: string,
  { allowBody, git }: ChangeOptions = {},
): Promise<Proposal> {
  const preview = await previewEdit(ws, path, after, { allowBody, git });
  return proposal(ws, preview, { before: await reviewed(ws, preview), after });
}

export async function proposeRestore(ws: Workspace, id: string, git?: GitApproval): Promise<Proposal> {
  const preview = await previewRestore(ws, id, git);
  const stored = (await loadOperation(ws, id))?.before ?? null;
  return proposal(ws, preview, {
    before: await reviewed(ws, preview),
    after: stored?.toString() ?? null,
  });
}

async function gitRemotes(ws: Workspace) {
  const file = join(ws.vault, ".git", "config");
  if (!(await statIfPresent(file))?.isFile()) return [];
  const text = (await readBounded(file, 1024 * 1024)).toString();
  return [...text.matchAll(/^\s*\[remote "([^"\n]+)"\]/gm)].flatMap(([, name]) => name ?? []);
}

// Consent for one change. ata commits the note and never pushes, but another tool could push it later.
export async function gitConsent(
  ws: Workspace,
  consent: { paths: string[]; hooks?: boolean; acknowledgedPushRisk?: boolean },
): Promise<GitApproval> {
  if (consent.acknowledgedPushRisk !== true) {
    const remotes = await gitRemotes(ws);
    throw new UserError(
      `ata would commit this note and never push. ${
        remotes.length ? `This repository has remotes (${remotes.join(", ")})` : "No remote was found"
      }, and another tool may push the commit later. Accept that risk explicitly to use Git.`,
    );
  }
  return {
    repository: ws.vault,
    paths: consent.paths,
    hooks: consent.hooks === true,
    acknowledgeRemotePushRisk: true,
  };
}

const revision = (draft: Draft) => hash(JSON.stringify(draft));

export async function describeDraft(ws: Workspace, id: string) {
  const draft = await readDraft(ws, id);
  const common = { id, path: draft.path, revision: revision(draft) };
  if (draft.kind === "edit") {
    const now = await current(ws, draft.path);
    return {
      ...common,
      kind: draft.kind,
      stale: now?.digest !== draft.beforeDigest,
      diff: difference(now?.bytes.toString() ?? null, draft.after),
    };
  }
  const { source, target, template, reflection, fields } = draft;
  return {
    ...common,
    kind: target ? ("proposal" as const) : draft.kind,
    target,
    title: source.title,
    url: source.url,
    template,
    fields,
    reflection,
    content: source.content,
  };
}
export type DraftDetail = Awaited<ReturnType<typeof describeDraft>>;

// Titles and paths only. Read one draft to see its text.
export async function draftList(ws: Workspace) {
  return Promise.all(
    (await listDrafts(ws)).map(async ({ id, kind }) => {
      const draft = await readDraft(ws, id);
      const title = draft.kind === "capture" ? draft.source.title : undefined;
      return { id, kind, path: draft.path, title, revision: revision(draft) };
    }),
  );
}

export type DraftChanges = Pick<CaptureOptions, "template" | "reflection" | "fields"> & ChangeOptions;
export type Recovered =
  { status: "applied"; entry: HistoryEntry } | { status: Receipt["status"]; receipt: Receipt };

// Publishes a held draft after the user reviewed the revision from describeDraft.
export async function recoverDraft(
  ws: Workspace,
  id: string,
  expect: string,
  changes: DraftChanges = {},
  signal?: AbortSignal,
): Promise<Recovered> {
  const { allowBody, git, ...capture } = changes;
  const draft = await readDraft(ws, id);
  const review = (data: Draft) => {
    if (revision(data) !== expect) throw new UserError("This draft changed. Review it again.");
  };
  review(draft);
  if (draft.kind === "capture") {
    if (draft.target)
      throw new UserError(
        "This source is already saved. Read the proposal, then edit the existing note yourself.",
      );
    const receipt = await resumeDraft(ws, id, { ...capture, git }, signal);
    return { status: receipt.status, receipt };
  }
  if (Object.values(capture).some((value) => value !== undefined))
    throw new UserError("A held edit takes no template, reflection or fields.");
  try {
    return await withDraft(ws, id, async (data) => {
      review(data);
      if (data.kind !== "edit") throw new UserError("This draft changed. Review it again.");
      const preview = await previewEdit(ws, data.path, data.after, { allowBody, git });
      if (preview.expectedDigest !== data.beforeDigest)
        throw new UserError("The note changed after this edit was held. Compare them and edit again.");
      signal?.throwIfAborted();
      return { status: "applied", entry: await applyChange(ws, preview, preview) };
    });
  } catch (error) {
    // The same edit was held a second time. Keep the original draft only.
    if (!(error instanceof HeldDraftError)) throw error;
    await withDraft(ws, error.draftId, async () => {});
    throw new HeldDraftError(id);
  }
}

export const auditNotes = (access: Access, signal?: AbortSignal) => audit(access.ws, signal);

// For calls the user starts. The returned text is untrusted output from another program.
export async function withClient<T>(
  ws: Workspace,
  name: string,
  options: { signal: AbortSignal; project?: string },
  use: (client: ExternalClient) => Promise<T>,
) {
  const client = await openClient(ws, name, options);
  try {
    return await use(client);
  } finally {
    await client.close();
  }
}

export type Failure = {
  error: string;
  status?: "held" | "partial";
  draftId?: string;
  operationId?: string;
};
// Held and partial results are failures. Never show either as saved.
export function failure(error: unknown): Failure {
  const message = explain(error);
  if (error instanceof HeldDraftError)
    return { error: message, status: error.status, draftId: error.draftId };
  if (error instanceof PartialChangeError)
    return { error: message, status: error.status, operationId: error.operationId };
  if (error instanceof Unconfirmed) return { error: message, status: "held" };
  return { error: message };
}
