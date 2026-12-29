// Change notes live in changelog.d/ until a release folds them into CHANGELOG.md. The same text becomes
// the GitHub release body. Runs before `npm ci`, so built-ins only.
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

/** Adds a release above the previous ones, which stay untouched. */
export function fold(changelog: string, version: string, date: string, body: string) {
  if (!body)
    throw new Error("No change notes in changelog.d/. Users need to know what this release changes.");
  if (changelog.includes(`\n## ${version} `))
    throw new Error(`CHANGELOG.md already describes ${version}`);
  const first = changelog.search(/^## /m);
  const at = first < 0 ? changelog.length : first;
  return `${changelog.slice(0, at).trimEnd()}\n\n## ${version} - ${date}\n\n${body}\n\n${changelog.slice(at)}`.replace(
    /\n+$/,
    "\n",
  );
}

export function released(changelog: string, version: string) {
  const [, ...entries] = `\n${changelog}`.split(/\n(?=## )/);
  const entry = entries.find((text) => text.startsWith(`## ${version} `));
  if (!entry) throw new Error(`CHANGELOG.md has no entry for ${version}`);
  return entry.slice(entry.indexOf("\n")).trim();
}

export const releaseBody = (body: string) => `${body || "No user-facing changes."}\n\n${install}\n`;

if (import.meta.main) {
  // A stable release prints its committed entry. Every other run previews what is still pending.
  const version = process.argv[2];
  const body = version
    ? released(readFileSync("CHANGELOG.md", "utf8"), version)
    : render(pending().map(({ notes }) => notes));
  process.stdout.write(releaseBody(body));
}
