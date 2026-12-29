import { randomUUID } from "node:crypto";
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { checkSensitive, privateBytes, privateFolder } from "./capture-state.ts";
import type { Workspace } from "./config.ts";
import { authorize, execution } from "./policy.ts";
import { exclusive, hash, publish, replaceOwned, UserError } from "./safety.ts";
import { allowed } from "./scope.ts";
import { MAX_NOTE } from "./vault.ts";

export class HeldDraftError extends UserError {
  readonly status = "held";
  readonly draftId: string;
  constructor(id: string, reason?: string) {
    super(`Draft held: ${id}${reason ? ` — ${reason}` : ""}`);
    this.draftId = id;
  }
}

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const draft = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("capture"),
    path: z.string(),
    target: z.string().optional(),
    policyRequired: z.boolean(),
    ruleDigest: digest.optional(),
    evidence: z
      .array(z.strictObject({ path: z.string(), digest, route: z.array(z.string()).optional() }))
      .optional(),
    source: z.strictObject({
      title: z.string(),
      raw: z.string(),
      content: z.string(),
      url: z.string().optional(),
      resolvedUrl: z.string().optional(),
      mediaType: z.enum(["text/html", "text/plain", "text/markdown"]),
    }),
    sha256: digest,
    template: z.string().optional(),
    reflection: z.string().optional(),
    fields: z.record(z.string(), z.unknown()),
    execution: execution.optional(),
  }),
  z.strictObject({
    kind: z.literal("edit"),
    path: z.string(),
    beforeDigest: digest,
    after: z.string(),
  }),
]);
export type Draft = z.infer<typeof draft>;
export type CaptureDraft = Extract<Draft, { kind: "capture" }>;
const limit = 16 * MAX_NOTE;

function encode(ws: Workspace, data: Draft) {
  authorize(ws, data.path);
  if (data.kind === "capture") {
    if (data.target) authorize(ws, data.target);
    for (const ref of data.evidence ?? []) {
      authorize(ws, ref.path);
      for (const via of ref.route ?? []) authorize(ws, via);
    }
    const raw = Buffer.from(data.source.raw, "base64");
    if (hash(raw) !== data.sha256) throw new UserError("Draft source digest mismatch.");
    checkSensitive(raw.toString(), data.source.content, data.reflection ?? "");
  } else checkSensitive(data.after);
  const json = JSON.stringify(data);
  checkSensitive(json);
  if (Buffer.byteLength(json) > limit) throw new UserError("Draft exceeds the storage limit.");
  return json;
}

const identifier = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
async function location(ws: Workspace, id: string) {
  if (!identifier.test(id)) throw new UserError("Invalid draft identifier.");
  return join(await privateFolder(ws, "drafts"), `${id}.json`);
}

export async function readDraft(ws: Workspace, id: string): Promise<Draft> {
  const bytes = await privateBytes(await location(ws, id), limit);
  const data = draft.parse(JSON.parse(bytes.toString()));
  encode(ws, data);
  return data;
}

export async function listDrafts(ws: Workspace) {
  const rows = [];
  for (const name of await readdir(await privateFolder(ws, "drafts"))) {
    const id = name.slice(0, -5);
    if (!name.endsWith(".json") || !identifier.test(id)) continue;
    const data = draft.parse(JSON.parse((await privateBytes(await location(ws, id), limit)).toString()));
    if (!allowed(ws, data.path) || (data.kind === "capture" && data.target && !allowed(ws, data.target)))
      continue;
    rows.push({ id, kind: data.kind === "capture" && data.target ? "proposal" : data.kind });
  }
  return rows;
}

// The caller has already authorized the operation. Never accept serialized execution stamps.
export async function saveDraft(ws: Workspace, data: Draft, id?: string) {
  if (data.kind === "capture") authorize(ws, data.path, data.execution);
  const json = encode(ws, draft.parse(data));
  const key = id ?? randomUUID();
  const path = await location(ws, key);
  if (id) await replaceOwned(path, json);
  else if (!(await publish(path, json))) throw new UserError("Draft already exists.");
  return key;
}

export async function holdDraft(ws: Workspace, data: Draft): Promise<never> {
  throw new HeldDraftError(await saveDraft(ws, data));
}

export async function withDraft<T>(ws: Workspace, id: string, apply: (data: Draft) => Promise<T>) {
  const path = await location(ws, id);
  return exclusive(path, async () => {
    const result = await apply(await readDraft(ws, id));
    await unlink(path);
    return result;
  });
}
