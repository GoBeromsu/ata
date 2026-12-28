import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { checkSensitive } from "./capture-state.ts";
import { templateName, type Workspace } from "./config.ts";
import {
  changePermissions,
  checkedGrant,
  entry,
  permissionReader,
  readPermissions,
  without,
} from "./permissions.ts";
import { hash, readBounded, statIfPresent, UserError } from "./safety.ts";

export type Skill = { readonly name: string; readonly digest: string; readonly text: string };
const MAX_SKILL = 16_384;
const MAX_SELECTED = 4;
const selection = Symbol("explicitly selected skills");
type Bound = Workspace & { readonly [selection]?: readonly string[] };

// Static Markdown in the profile only. Nothing in the vault or a code folder is ever a skill.
export async function readSkill(ws: Workspace, name: string): Promise<Skill> {
  const id = checkedGrant(templateName, name);
  const folder = join(await realpath(ws.home), "skills");
  const path = join(folder, `${id}.md`);
  const info = (await statIfPresent(folder))?.isDirectory() ? await statIfPresent(path) : undefined;
  if (!info) throw new UserError(`Skill not found: ${id}`);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.mode & 0o022 ||
    (process.getuid && info.uid !== process.getuid())
  )
    throw new UserError(`Skill ${id} must be your own regular file that others cannot edit.`);
  const bytes = await readBounded(path, MAX_SKILL);
  const text = bytes.toString("utf8").trim();
  if (!text) throw new UserError(`Skill ${id} is empty.`);
  checkSensitive(text);
  return { name: id, digest: hash(bytes), text };
}

// Pass the digest the user reviewed, so an edit made in between is not approved.
export async function approveSkill(ws: Workspace, name: string, digest: string) {
  const skill = await readSkill(ws, name);
  if (skill.digest !== digest) throw new UserError("The skill changed. Review it again.");
  await changePermissions(ws, ({ skills }) => ({ skills: { ...skills, [skill.name]: digest } }));
}

export const revokeSkill = (ws: Workspace, name: string) =>
  changePermissions(ws, ({ skills }) => ({ skills: without(skills, name) }));

export type SkillState = "approved" | "changed" | "unapproved" | "unavailable";
export async function listSkills(ws: Workspace) {
  const { skills } = await readPermissions(ws);
  const folder = join(ws.home, "skills");
  const files = (await statIfPresent(folder))?.isDirectory() ? await readdir(folder) : [];
  const found = files
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3).normalize("NFC"))
    .filter((name) => templateName.safeParse(name).success);
  const names = [...new Set([...Object.keys(skills), ...found])].sort();
  return Promise.all(
    names.map(async (name): Promise<{ name: string; state: SkillState; digest?: string }> => {
      try {
        const { digest } = await readSkill(ws, name);
        const approved = entry(skills, name);
        const state = !approved ? "unapproved" : approved === digest ? "approved" : "changed";
        return { name, state, digest };
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        return { name, state: "unavailable" };
      }
    }),
  );
}

// Selection is per workspace object and explicit. Approval alone never applies a skill.
export function withSkills(ws: Bound, names: readonly string[]): Workspace {
  const unique = [...new Set(names)];
  if (unique.length > MAX_SELECTED) throw new UserError(`Choose up to ${MAX_SELECTED} skills.`);
  const bound: Bound = { ...ws, [selection]: unique };
  return bound;
}

export async function selectedSkills(ws: Bound): Promise<Skill[]> {
  const names = ws[selection] ?? [];
  if (!names.length) return [];
  const { skills } = (await permissionReader(ws))();
  return Promise.all(
    names.map(async (name) => {
      const skill = await readSkill(ws, name);
      if (entry(skills, name) !== skill.digest)
        throw new UserError(`Skill ${skill.name} is not approved in its current form. Review it first.`);
      return skill;
    }),
  );
}

export const skillPrompt = (skills: readonly Skill[]) =>
  skills.length
    ? `\n\n${skills.map(({ name, text }) => `Approved skill · ${name}\n${text}`).join("\n\n")}\n\nSkills guide method and wording only. They grant no tools, sources or permissions.`
    : "";
