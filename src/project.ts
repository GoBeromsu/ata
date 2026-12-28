import { lstatSync, readFileSync } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import type { Workspace } from "./config.ts";
import {
  clean,
  directory,
  exclusive,
  hash,
  readBounded,
  redact,
  relativeName,
  replaceOwned,
  statIfPresent,
  subdirectory,
  UserError,
} from "./safety.ts";
import { allowed, type PathRules, withScope } from "./scope.ts";
import { type Evidence, type Note, passage, readNote } from "./vault.ts";

const line = z.string().refine((v) => v === clean(v).trim().replace(/\s+/g, " ") && v === redact(v));
const reason = line.min(1).max(200).optional();
const path = z.string().refine(relativeName);
const position = z.number().int().positive();
const record = z.strictObject({
  version: z.literal(1),
  name: line.min(1).max(80),
  // Omitted means every note the caller may already see.
  folders: z.array(path).min(1).max(40).optional(),
  code: z.array(z.string().min(1).max(4096)).max(20).default([]),
  exclude: z.array(z.strictObject({ path, reason })).max(400).default([]),
  pin: z
    .array(z.strictObject({ path, line: position.optional(), reason }))
    .max(12)
    .default([]),
  style: z
    .array(z.strictObject({ path, line: position, end: position, digest: z.string(), reason }))
    .max(5)
    .default([]),
  prefer: z
    .array(
      z.strictObject({
        source: z
          .string()
          .max(200)
          .regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[a-z0-9._()-]+)*$/),
        reason,
      }),
    )
    .max(20)
    .default([]),
});
type Data = z.infer<typeof record>;
export type Project = Data & { readonly revision: string };
export type Preference = Data["prefer"][number];
export type StyleExample = Data["style"][number] & { readonly text: string };

const MAX_PROJECT = 256 * 1024;
const MAX_STYLE = 2000;
const same = (a: string, b: string) => a.normalize("NFC") === b.normalize("NFC");
const within = (root: string, value: string) => value === root || value.startsWith(root + sep);

async function storage(ws: Workspace, create = false) {
  if (!ws.vault) throw new UserError("Choose a folder before selecting a project.");
  if (!create && !(await statIfPresent(join(ws.state, "projects")))) return;
  const folder = await subdirectory(
    await directory(ws.home),
    `${relative(ws.home, ws.state).split(sep).join("/")}/projects`,
  );
  if (within(ws.vault, folder)) throw new UserError("Project storage must be outside the vault.");
  if ((await stat(folder)).mode & 0o077) throw new UserError("Unsafe project storage permissions.");
  return folder;
}

const fileName = (name: string) => `${hash(name).slice(0, 24)}.json`;

function decode(bytes: Buffer, file: string): Project {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    raw = undefined;
  }
  const parsed = record.safeParse(raw);
  if (!parsed.success || !file.endsWith(sep + fileName(parsed.data.name)))
    throw new UserError("Project settings are unreadable. Work with this project is on hold.");
  return { ...parsed.data, revision: hash(bytes) };
}

async function load(file: string) {
  const info = await statIfPresent(file);
  if (!info) throw new UserError("Unknown project. Create it first.");
  if (!info.isFile() || info.nlink !== 1 || info.mode & 0o077)
    throw new UserError("Unsafe project settings file.");
  return decode(await readBounded(file, MAX_PROJECT), file);
}

async function store(file: string, data: Omit<Data, "version">) {
  const parsed = record.safeParse({ ...data, version: 1 });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".") || "settings";
    throw new UserError(`Invalid project ${field}. Use short visible values without credentials.`);
  }
  const bytes = Buffer.from(`${JSON.stringify(parsed.data, null, 2)}\n`);
  if (bytes.length > MAX_PROJECT) throw new UserError("Project settings are too large.");
  await replaceOwned(file, bytes.toString("utf8"));
  return decode(bytes, file);
}

const key = (name: string) => clean(name).trim().replace(/\s+/g, " ");

export async function loadProject(ws: Workspace, name: string): Promise<Project> {
  const folder = await storage(ws);
  if (!folder) throw new UserError("Unknown project. Create it first.");
  return load(join(folder, fileName(key(name))));
}

export async function projects(ws: Workspace): Promise<Project[]> {
  const folder = await storage(ws);
  if (!folder) return [];
  const files = (await readdir(folder)).filter((f) => /^[a-f0-9]{24}\.json$/.test(f));
  const rows = await Promise.all(files.map((f) => load(join(folder, f))));
  return rows.sort((a, b) => (a.name < b.name ? -1 : 1));
}

const unchanged = (project: Project, expected?: string) => {
  if (expected !== undefined && project.revision !== expected)
    throw new UserError("This project changed since you opened it. Reload it before editing.");
};

// Without a revision this only creates. With one it replaces the folders and keeps curated entries.
export async function saveProject(
  ws: Workspace,
  input: { name: string; folders?: string[] },
  expected?: string,
): Promise<Project> {
  const name = key(input.name);
  for (const folder of input.folders ?? []) {
    if (!relativeName(folder)) throw new UserError("Choose a visible folder inside the vault.");
    const target = join(ws.vault, folder);
    const actual = await realpath(target).catch(() => undefined);
    if (!actual || !same(actual, target) || !(await stat(actual)).isDirectory())
      throw new UserError("Choose a visible folder inside the vault.");
  }
  const root = await storage(ws, true);
  if (!root) throw new UserError("Project storage is unavailable.");
  const file = join(root, fileName(name));
  return exclusive(file, async () => {
    if (expected === undefined) {
      if (await statIfPresent(file)) throw new UserError("A project with this name already exists.");
      return store(file, {
        name,
        folders: input.folders,
        code: [],
        exclude: [],
        pin: [],
        style: [],
        prefer: [],
      });
    }
    const { revision: _, ...current } = await load(file).then((project) => {
      unchanged(project, expected);
      return project;
    });
    return store(file, { ...current, folders: input.folders });
  });
}

async function change(
  ws: Workspace,
  name: string,
  edit: (project: Project) => Partial<Data> | Promise<Partial<Data>>,
  expected?: string,
) {
  const { name: known } = await loadProject(ws, name);
  const folder = await storage(ws);
  if (!folder) throw new UserError("Unknown project. Create it first.");
  const file = join(folder, fileName(known));
  return exclusive(file, async () => {
    const project = await load(file);
    unchanged(project, expected);
    const { revision: _, ...data } = project;
    return store(file, { ...data, ...(await edit(project)) });
  });
}

const without = <T extends { path: string }>(rows: T[], value: string) =>
  rows.filter((row) => !same(row.path, value));

const evidenceRules = (project: Data): PathRules => ({
  allow: project.folders && [...project.folders, ...project.pin.map((p) => p.path)],
  exclude: project.exclude.map((e) => e.path),
});
// Style may come from outside the project folders, but an exclusion still wins.
const styleRules = (project: Data): PathRules => ({ exclude: project.exclude.map((e) => e.path) });

function requireIncluded(ws: Workspace, project: Project, value: string) {
  const scoped = withScope(ws, { project: styleRules(project) });
  if (allowed(ws, value) && !allowed(scoped, value))
    throw new UserError("This note is excluded from the project. Include it first.");
  return scoped;
}

export const pin = (
  ws: Workspace,
  name: string,
  entry: { path: string; line?: number; reason?: string },
  expected?: string,
) =>
  change(
    ws,
    name,
    async (project) => {
      const note = await readNote(requireIncluded(ws, project, entry.path), entry.path);
      if (entry.line !== undefined) passage(note, entry.line, 1);
      return { pin: [...without(project.pin, entry.path), entry] };
    },
    expected,
  );
export const unpin = (ws: Workspace, name: string, value: string, expected?: string) =>
  change(ws, name, (project) => ({ pin: without(project.pin, value) }), expected);

export const exclude = (
  ws: Workspace,
  name: string,
  entry: { path: string; reason?: string },
  expected?: string,
) =>
  change(
    ws,
    name,
    (project) => ({ exclude: [...without(project.exclude, entry.path), entry] }),
    expected,
  );
export const include = (ws: Workspace, name: string, value: string, expected?: string) =>
  change(ws, name, (project) => ({ exclude: without(project.exclude, value) }), expected);

const declaredAgent = (note: Note) => note.meta.authorship === "agent";

export const addStyle = (
  ws: Workspace,
  name: string,
  entry: { path: string; line?: number; end?: number; reason?: string },
  expected?: string,
) =>
  change(
    ws,
    name,
    async (project) => {
      const note = await readNote(requireIncluded(ws, project, entry.path), entry.path);
      if (declaredAgent(note)) throw new UserError("Choose an example you wrote yourself.");
      const start = entry.line ?? note.start + 1;
      const { text, end } = passage(note, start, (entry.end ?? note.lines.length) - start + 1);
      if (!text.trim() || text.length > MAX_STYLE)
        throw new UserError(`Choose a passage of up to ${MAX_STYLE} characters.`);
      const row = { path: entry.path, line: start, end, digest: hash(text), reason: entry.reason };
      return { style: [...without(project.style, entry.path), row] };
    },
    expected,
  );
export const removeStyle = (ws: Workspace, name: string, value: string, expected?: string) =>
  change(ws, name, (project) => ({ style: without(project.style, value) }), expected);

export const prefer = (ws: Workspace, name: string, entry: Preference, expected?: string) =>
  change(
    ws,
    name,
    (project) => ({
      prefer: [...project.prefer.filter((p) => p.source !== entry.source), entry],
    }),
    expected,
  );
export const unprefer = (ws: Workspace, name: string, source: string, expected?: string) =>
  change(
    ws,
    name,
    (project) => ({ prefer: project.prefer.filter((p) => p.source !== source) }),
    expected,
  );

export async function pair(ws: Workspace, name: string, folder: string, expected?: string) {
  const root = await realpath(folder).catch(() => undefined);
  const home = await realpath(ws.home);
  if (
    !root ||
    !(await stat(root)).isDirectory() ||
    root === dirname(root) ||
    root === (await realpath(homedir()).catch(() => homedir())) ||
    within(home, root) ||
    within(root, home)
  )
    throw new UserError("Choose one code folder, not a home, profile or system root.");
  return change(
    ws,
    name,
    (project) => ({ code: [...project.code.filter((c) => c !== root), root] }),
    expected,
  );
}
export const unpair = (ws: Workspace, name: string, root: string, expected?: string) =>
  change(ws, name, (project) => ({ code: project.code.filter((c) => c !== root) }), expected);

// The deepest paired code folder wins. Two projects on the same folder need an explicit choice.
export async function projectFor(ws: Workspace, folder: string): Promise<Project | undefined> {
  const cwd = await realpath(folder);
  const matches = (await projects(ws))
    .flatMap((project) =>
      project.code.filter((root) => within(root, cwd)).map((root) => ({ project, root })),
    )
    .sort((a, b) => b.root.length - a.root.length);
  if (matches[0] && matches[0].root === matches[1]?.root)
    throw new UserError("Several projects use this code folder. Choose one by name.");
  return matches[0]?.project;
}

// Follow edits made during a request. Missing or unreadable settings deny every note.
function live(file: string, rules: (project: Project) => PathRules) {
  let seen: string | undefined;
  let current: PathRules = { allow: [] };
  return () => {
    try {
      const info = lstatSync(file, { bigint: true });
      if (!info.isFile() || info.size > MAX_PROJECT) throw new UserError("Unsafe project settings.");
      const stamp = `${info.dev}:${info.ino}:${info.ctimeNs}:${info.size}`;
      if (stamp !== seen) {
        current = rules(decode(readFileSync(file), file));
        seen = stamp;
      }
    } catch {
      seen = undefined;
      current = { allow: [] };
    }
    return { project: current };
  };
}

export type ProjectRequest = {
  readonly project: Project;
  // For evidence: search, read, graph and chat tools.
  readonly ws: Workspace;
  // For style examples only. Never search or cite through this workspace.
  readonly styles: Workspace;
};

// The opening snapshot and the live settings intersect, so an edit can only narrow this request.
export async function openProject(ws: Workspace, name: string): Promise<ProjectRequest> {
  const project = await loadProject(ws, name);
  const file = join(await realpath(join(ws.state, "projects")), fileName(project.name));
  const bind = (rules: (data: Project) => PathRules) =>
    withScope(withScope(ws, { project: rules(project) }), live(file, rules));
  return { project, ws: bind(evidenceRules), styles: bind(styleRules) };
}

const unreadable = (error: unknown) =>
  error instanceof UserError || (error instanceof Error && "code" in error);

export async function pinnedEvidence({ ws, project }: ProjectRequest, found: readonly Evidence[]) {
  const items: Evidence[] = [];
  let unavailable = 0;
  for (const entry of project.pin) {
    if (!allowed(ws, entry.path)) continue;
    const hit = entry.line === undefined && found.find((e) => same(e.path, entry.path));
    if (hit) {
      items.push(hit);
      continue;
    }
    try {
      const note = await readNote(ws, entry.path);
      const start = entry.line ?? Math.min(note.start + 1, note.lines.length);
      const item = passage(note, start, 12);
      items.push({
        ...item,
        text: item.text.length > 2400 ? `${item.text.slice(0, 2400)}…` : item.text,
      });
    } catch (error) {
      if (!unreadable(error)) throw error;
      unavailable++;
    }
  }
  return { items, unavailable };
}

// An example is approved by its exact text. Later edits need a new approval.
export async function styleExamples({ styles, project }: ProjectRequest) {
  const examples: StyleExample[] = [];
  let changed = 0;
  for (const entry of project.style) {
    if (!allowed(styles, entry.path)) continue;
    try {
      const note = await readNote(styles, entry.path);
      const { text } = passage(note, entry.line, entry.end - entry.line + 1);
      if (declaredAgent(note) || hash(text) !== entry.digest) changed++;
      else examples.push({ ...entry, text });
    } catch (error) {
      if (!unreadable(error)) throw error;
      changed++;
    }
  }
  return { examples, changed };
}

const permitted = (ws: Workspace, ref: { readonly path: string }) =>
  /^https?:\/\//.test(ref.path) || allowed(ws, ref.path);
// Recheck stored excerpts after a project switch or a rule change.
export const visibleEvidence = <T extends { readonly path: string }>(
  ws: Workspace,
  items: readonly T[],
) => items.filter((item) => permitted(ws, item));
// Text derived from several sources is reusable only while every one of them is visible.
export const reusable = (ws: Workspace, sources: readonly { readonly path: string }[]) =>
  sources.every((source) => permitted(ws, source));
