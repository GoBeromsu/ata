// Writes release notes from commit subjects, because GitHub's generated notes only list merged pull requests.
import { execFileSync } from "node:child_process";

const install =
  "Install with Node.js 24.15+ and npm. See the [quick start](https://github.com/GoBeromsu/ata#start).";

export function releaseNotes(repository: string, base: string, head: string, subjects: string[]) {
  const changes = subjects.map((subject) => `- ${subject.replaceAll("@", "@\u200b")}`);
  return `${[
    install,
    "",
    `## Changes since ${base}`,
    "",
    ...(changes.length ? changes : ["- No changes"]),
    "",
    `[Full comparison](https://github.com/${repository}/compare/${base}...${head})`,
  ].join("\n")}\n`;
}

if (import.meta.main) {
  const text = (command: string, ...args: string[]) =>
    execFileSync(command, args, { encoding: "utf8" }).trim();
  const repository = process.env.GITHUB_REPOSITORY ?? "GoBeromsu/ata";
  // The latest published release, not the latest tag: a tag whose release failed never reached users.
  const base = text("gh", "api", `repos/${repository}/releases/latest`, "--jq", ".tag_name");
  const head = text("git", "rev-parse", "HEAD");
  const log = text("git", "log", "--no-merges", "--format=%s", `${base}..HEAD`);
  process.stdout.write(releaseNotes(repository, base, head, log.split("\n").filter(Boolean)));
}
