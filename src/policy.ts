import { join } from "node:path";
import { z } from "zod";
import { checkSensitive, privateBytes, privateFolder } from "./capture-state.ts";
import { extraFields, templateName, type Workspace } from "./config.ts";
import { hash, publicUrl, relativeName, statIfPresent, UserError } from "./safety.ts";
import { allowed, requireNote } from "./scope.ts";
import { MAX_NOTE, markdown, type Note, readNote } from "./vault.ts";

const mapping = z.strictObject({
  folder: z.string().refine(relativeName),
  type: templateName,
  tags: z
    .array(z.string().regex(/^[\p{L}\p{N}_/-]{1,80}$/u))
    .min(1)
    .max(40),
  fields: extraFields.default({}),
  body: z.string().max(32768).optional(),
  requireStatus: z.boolean().default(false),
  requireUrl: z.boolean().default(false),
});
const policy = z.object({
  version: z.literal(1),
  capture: z
    .strictObject({
      mode: z.literal("ataraxia"),
      templates: z.record(templateName, mapping),
    })
    .optional(),
});
export type CapturePolicy = z.infer<typeof policy>["capture"];
export class Unconfirmed extends UserError {}

export async function capturePolicy(ws: Workspace): Promise<CapturePolicy> {
  const path = join(await privateFolder(ws), "policy.json");
  try {
    if (!(await statIfPresent(path))) return;
    const data = JSON.parse((await privateBytes(path, 262144)).toString());
    const result = policy.safeParse(data);
    if (result.success) return result.data.capture;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
  }
  throw new Unconfirmed("Cannot confirm capture policy.");
}

const name = z.string().trim().min(1).max(180);
export const execution = z.strictObject({
  runtime: name,
  model: name,
  effort: name.default("default"),
  turnId: name,
});
export type Execution = Readonly<z.infer<typeof execution>>;
const trusted = new WeakSet<Execution>();

// Trusted runtime only: supply the actual response model, never the requested model or client fields.
export function stampExecution(record: z.input<typeof execution>): Execution {
  const stamp = Object.freeze(execution.parse(record));
  checkSensitive(JSON.stringify(stamp));
  trusted.add(stamp);
  return stamp;
}

export function authorize(ws: Workspace, path: string, stamp?: Execution) {
  if (!allowed(ws, path) || !/\.(md|markdown)$/i.test(path) || (stamp && !trusted.has(stamp)))
    throw new UserError("Unauthorized path or execution evidence.");
}

export async function authorizeDestination(ws: Workspace, path: string, stamp?: Execution) {
  authorize(ws, path, stamp);
  let parent = ws.vault;
  for (const part of path.split("/").slice(0, -1)) {
    parent = join(parent, part);
    const entry = await statIfPresent(parent);
    if (!entry) break;
    if (!entry.isDirectory()) throw new UserError("Destination contains a link or file.");
  }
  const file = await statIfPresent(join(ws.vault, path));
  if (file && (!file.isFile() || file.nlink !== 1)) throw new UserError("Invalid destination or link.");
}

export function localDate(now: Date) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}

const date = z
  .string()
  .regex(/^(?!0000)\d{4}-\d\d-\d\d$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.valueOf()) && parsed.toISOString().startsWith(value);
  });
const facts = z.object({
  tags: mapping.shape.tags,
  type: templateName,
  description: z.string().refine((s) => !!s.trim() && Array.from(s).length <= 100 && !s.includes("{{")),
  date_created: date,
  date_modified: date,
  created_by: z.enum(["user", "agent"]),
  authorship: z.enum(["user", "agent", "mixed"]),
  status: name.optional(),
  source: name.optional(),
  source_url: z.string().optional(),
});
const provenanceKeys = ["runtime", "model", "effort", "turnId"] as const;

export function checkMetadata(
  ws: Workspace,
  note: Note,
  context: {
    policy: CapturePolicy;
    previous?: Note;
    execution?: Execution;
  },
) {
  const { policy, previous, execution: stamp } = context;
  authorize(ws, note.path, stamp);
  const meta = note.meta;
  const prior = previous?.meta;
  if (!policy) return;
  const parsed = facts.safeParse(meta);
  const rule =
    typeof meta.template === "string" && Object.hasOwn(policy.templates, meta.template)
      ? policy.templates[meta.template]
      : undefined;
  if (!parsed.success || !rule || !note.path.startsWith(`${rule.folder}/`))
    throw new Unconfirmed("Unconfirmed template or required metadata.");
  const f = parsed.data;
  const creator = prior?.created_by ?? (stamp ? "agent" : "user");
  const contribution = stamp ? "agent" : "user";
  const authorship = prior && prior.authorship !== contribution ? "mixed" : contribution;
  if (
    f.type !== rule.type ||
    f.date_modified < f.date_created ||
    (rule.requireStatus && !f.status) ||
    (rule.requireUrl && !f.source_url) ||
    f.created_by !== creator ||
    (prior &&
      (meta.sourceIdentity !== prior.sourceIdentity ||
        f.date_created !== prior.date_created ||
        meta.source_url !== prior.source_url ||
        f.created_by !== prior.created_by)) ||
    (f.authorship !== authorship && !(stamp && f.authorship === "mixed")) ||
    provenanceKeys.some((key) => meta[key] !== (stamp ? stamp[key] : prior?.[key]))
  )
    throw new Unconfirmed("Unconfirmed metadata or execution evidence.");
  if (f.source_url !== undefined) publicUrl(f.source_url);
  if (f.source !== undefined) {
    const internal = /^\[\[([^[\]|#]+)\]\]$/.exec(f.source)?.[1];
    if (!internal) throw new Unconfirmed("Expected a verified internal source.");
    requireNote(ws, /\.md$/i.test(internal) ? internal : `${internal}.md`);
  }
}

export async function validateEdit(
  ws: Workspace,
  path: string,
  change: {
    before: Buffer;
    after: Buffer;
    execution?: Execution;
  },
) {
  const stamp = requireNote(ws, path);
  if ((await readNote(ws, path)).digest !== hash(change.before)) throw new UserError("Stale edit.");
  checkSensitive(change.after.toString());
  const previous = markdown(path, change.before);
  const note = markdown(path, change.after);
  if (
    change.after.length > MAX_NOTE ||
    [note, previous].some((n) => n.lines[0]?.trim() === "---" && n.start === 0)
  )
    throw new Unconfirmed("Invalid frontmatter or note size.");
  checkMetadata(ws, note, { previous, execution: change.execution, policy: await capturePolicy(ws) });
  if (stamp !== requireNote(ws, path)) throw new UserError("Note changed during validation.");
  return note;
}
