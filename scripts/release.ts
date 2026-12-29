// Cuts a stable release: npm run release -- 0.6.0
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { fold, pending, render } from "./changelog.ts";
import { compareStable, parseStable } from "./release-metadata.ts";

const text = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: "utf8" }).trim();
const run = (command: string, ...args: string[]) => execFileSync(command, args, { stdio: "inherit" });
const files = ["package.json", "npm-shrinkwrap.json", "CHANGELOG.md", "changelog.d"];

const version = process.argv[2] ?? "";
parseStable(version);
const tag = `v${version}`;

if (text("git", "branch", "--show-current") !== "main") throw new Error("Releases are cut from main.");
if (text("git", "status", "--porcelain")) throw new Error("The working tree has uncommitted changes.");
run("git", "fetch", "origin");
if (text("git", "rev-parse", "HEAD") !== text("git", "rev-parse", "origin/main"))
  throw new Error("main and origin/main differ. Release only what CI has already seen.");
for (const line of text("git", "ls-remote", "--tags", "--refs", "origin", "v*").split("\n")) {
  const existing = /refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(line)?.[1];
  if (existing && compareStable(version, existing) <= 0)
    throw new Error(
      `${version} must be newer than the existing tag v${existing}. Tags are never reused.`,
    );
}

const fragments = pending();
const date = new Date().toISOString().slice(0, 10);
const body = render(fragments.map(({ notes }) => notes));
const changelog = fold(readFileSync("CHANGELOG.md", "utf8"), version, date, body);

try {
  writeFileSync("CHANGELOG.md", changelog);
  for (const { path } of fragments) rmSync(path);
  run("npm", "version", version, "--no-git-tag-version", "--ignore-scripts");
  run("npm", "run", "lint");
  run("npm", "run", "verify");
} catch (error) {
  run("git", "restore", ...files);
  throw error;
}
run("git", "commit", "-m", `Release Ataraxia ${version}`, "--", ...files);
run("git", "tag", "-a", tag, "-m", `Ataraxia ${version}`);
// Atomic: a rejected main push must not leave a public tag that starts a release.
run("git", "push", "--atomic", "origin", "main", `refs/tags/${tag}`);

let id = "";
for (let attempt = 0; attempt < 24 && !id; attempt++) {
  await setTimeout(5000);
  id = text(
    ...(["gh", "run", "list", "--workflow", "ci.yml", "--branch", tag] as const),
    ...["--json", "databaseId", "--jq", ".[0].databaseId // empty"],
  );
}
if (!id) throw new Error(`${tag} is pushed but no CI run appeared. Check GitHub Actions.`);
run("gh", "run", "watch", id, "--exit-status", "--interval", "15");

if (text("git", "ls-remote", "--heads", "origin", "dev"))
  run(
    ...(["gh", "pr", "create", "--base", "dev", "--head", "main"] as const),
    ...["--title", `Merge ${tag} back into dev`, "--body", `Brings the ${tag} version bump into dev.`],
  );
console.log(`${tag} is published.`);
