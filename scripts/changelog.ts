// Change notes live in changelog.d/ until a release folds them into CHANGELOG.md. The same text becomes
// the GitHub release body. Runs before `npm ci`, so built-ins only.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const sections = ["Breaking", "Added", "Changed", "Fixed", "Removed", "Security"] as const;
type Section = (typeof sections)[number];
export type Notes = Partial<Record<Section, string[]>>;

const install =
  "Install with Node.js 24.15+ and npm. See the [quick start](https://github.com/GoBeromsu/ata#start). Upgrade with `ata update`.";

/** Parses one fragment: `### Section` headings, each followed by `- ` entries. */
export function parseFragment(content: string, file: string): Notes {
  const notes: Notes = {};
  let entries: string[] | undefined;
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    const where = `${file}:${index + 1}`;
    if (!line.trim()) continue;
    if (line.startsWith("#")) {
      const section = sections.find((name) => line.trim() === `### ${name}`);
      if (!section) throw new Error(`${where}: use a heading from ### ${sections.join(", ### ")}`);
      entries = notes[section] ??= [];
    } else if (!entries) throw new Error(`${where}: start with a ### heading`);
    else if (/^- \S/.test(line)) entries.push(line.trimEnd());
    else if (/^ {2}\S/.test(line) && entries.length) entries.push(`${entries.pop()}\n${line.trimEnd()}`);
    else throw new Error(`${where}: write each change as a "- " entry`);
  }
  if (!Object.keys(notes).length) throw new Error(`${file}: no changes listed`);
  for (const [section, list] of Object.entries(notes))
    if (!list.length) throw new Error(`${file}: ### ${section} is empty`);
  return notes;
}

export function render(all: Notes[]) {
  return sections
    .map((section) => ({ section, entries: all.flatMap((notes) => notes[section] ?? []) }))
    .filter(({ entries }) => entries.length)
    .map(({ section, entries }) => `### ${section}\n\n${entries.join("\n")}`)
    .join("\n\n");
}

export function pending(root = ".") {
  const folder = join(root, "changelog.d");
  const files = existsSync(folder) ? readdirSync(folder).sort() : [];
  return files.map((name) => {
    if (!/^[a-z0-9][a-z0-9-]*\.md$/.test(name))
      throw new Error(`changelog.d/${name}: use a-z, 0-9 and -`);
    const path = join(folder, name);
    return { path, notes: parseFragment(readFileSync(path, "utf8"), `changelog.d/${name}`) };
  });
}

/** What would erase released text or a pending note, or hide one from the next release. */
export function guard(changes: { status: string; path: string }[], tracked: string[]) {
  const problems: string[] = [];
  for (const { status, path } of changes) {
    if (path === "CHANGELOG.md")
      problems.push(
        "CHANGELOG.md is written by the release script. Restore it and describe the change in changelog.d/<name>.md.",
      );
    if ((status === "D" || status === "T") && path.startsWith("changelog.d/"))
      problems.push(
        `Restore ${path}. A pending note stays until a release publishes it; edit it in place.`,
      );
  }
  for (const path of tracked) {
    const parts = path.split("/");
    if (
      parts.slice(0, -1).includes("changelog.d") &&
      !(parts.length === 2 && parts[0] === "changelog.d")
    )
      problems.push(`Move ${path} to changelog.d/. Notes elsewhere are never released.`);
  }
  return problems;
}

/** The heading of one version, dated or not. */
const heading = (version: string) =>
  new RegExp(`^## ${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`, "m");

/** Adds a release above the previous ones, which stay untouched. */
export function fold(changelog: string, version: string, date: string, body: string) {
  if (!body)
    throw new Error("No change notes in changelog.d/. Users need to know what this release changes.");
  if (heading(version).test(changelog)) throw new Error(`CHANGELOG.md already describes ${version}`);
  const first = changelog.search(/^## /m);
  const at = first < 0 ? changelog.length : first;
  return `${changelog.slice(0, at).trimEnd()}\n\n## ${version} - ${date}\n\n${body}\n\n${changelog.slice(at)}`.replace(
    /\n+$/,
    "\n",
  );
}

export function released(changelog: string, version: string) {
  const [, ...entries] = `\n${changelog}`.split(/\n(?=## )/);
  const entry = entries.find((text) => heading(version).test(text));
  if (!entry) throw new Error(`CHANGELOG.md has no entry for ${version}`);
  return entry.slice(entry.indexOf("\n")).trim();
}

export const releaseBody = (body: string) => `${body || "No user-facing changes."}\n\n${install}\n`;

/** Splits NUL-separated git output. A git error throws, so it can never pass as "no changes". */
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" }).split("\0").slice(0, -1);

/** Fails on what a pull request (with `base`) or a checkout (without) would lose. */
function check(base?: string) {
  const fields = base ? git("diff", "--no-renames", "--name-status", "-z", base, "HEAD") : [];
  const changes = [];
  for (let at = 0; at < fields.length; at += 2)
    changes.push({ status: fields[at] ?? "", path: fields[at + 1] ?? "" });
  const problems = guard(changes, git("ls-files", "-z"));
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  }
  pending();
}

if (import.meta.main && process.argv[2] === "--check") check(process.argv[3]);
else if (import.meta.main) {
  // A stable release prints its committed entry. Every other run previews what is still pending.
  const version = process.argv[2];
  const body = version
    ? released(readFileSync("CHANGELOG.md", "utf8"), version)
    : render(pending().map(({ notes }) => notes));
  process.stdout.write(releaseBody(body));
}
