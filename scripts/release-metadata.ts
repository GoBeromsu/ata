// Decides whether a CI run may publish, and under which version. Runs before `npm ci`, so built-ins only.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

export type Channel = "none" | "stable" | "nightly";
export type Run = {
  event: string;
  ref: string;
  sha: string;
  mode: string;
  packageVersion: string;
  shrinkwrapVersion: string;
  /** Commit time in ISO 8601, so one commit always gets the same nightly version. */
  committedAt: string;
  onMain: boolean;
  /** Release tags that already point at this commit. */
  tagsAtCommit: string[];
  /** Tag of the current latest stable release. */
  latest?: string;
};

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseStable(version: string) {
  const match = stable.exec(version);
  if (!match) throw new Error(`${version} is not a stable X.Y.Z version`);
  return [Number(match[1]), Number(match[2]), Number(match[3])] as const;
}

export function compareStable(a: string, b: string) {
  const left = parseStable(a);
  const right = parseStable(b);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

export function nightlyVersion(base: string, committedAt: string, sha: string) {
  const [major, minor, patch] = parseStable(base);
  const time = new Date(committedAt).toISOString().replace(/\D/g, "").slice(0, 14);
  return `${major}.${minor}.${patch + 1}-nightly.${time}.g${sha.slice(0, 12)}`;
}

export function resolveRelease(run: Run): { channel: Channel; version: string; tag: string } {
  const version = run.packageVersion;
  parseStable(version);
  if (run.shrinkwrapVersion !== version)
    throw new Error(`npm-shrinkwrap.json is ${run.shrinkwrapVersion}, package.json is ${version}`);

  if (run.event === "push" && run.ref.startsWith("refs/tags/")) {
    const tag = run.ref.slice("refs/tags/".length);
    if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match package version ${version}`);
    if (!run.onMain) throw new Error(`Tag ${tag} is not on main. Merge the commit into main first.`);
    // Equal is allowed so that a failed run can be rerun after its release became public.
    if (run.latest && compareStable(version, run.latest.replace(/^v/, "")) < 0)
      throw new Error(`Tag ${tag} is older than the latest release ${run.latest}`);
    return { channel: "stable", version, tag };
  }

  const manual = run.event === "workflow_dispatch" && run.mode === "nightly";
  if (manual && !["refs/heads/main", "refs/heads/dev"].includes(run.ref))
    throw new Error(`Nightlies are published from main or dev, not ${run.ref}`);
  // A commit that already shipped has nothing new to publish; the run still verifies it.
  if ((manual || run.event === "schedule") && !run.tagsAtCommit.length) {
    const nightly = nightlyVersion(version, run.committedAt, run.sha);
    return { channel: "nightly", version: nightly, tag: `v${nightly}` };
  }
  return { channel: "none", version, tag: "" };
}

const text = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: "utf8" }).trim();

if (import.meta.main) {
  const env = (name: string) => process.env[name] ?? "";
  const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  const sha = env("GITHUB_SHA");
  const tagged = env("GITHUB_REF").startsWith("refs/tags/");
  const result = resolveRelease({
    event: env("GITHUB_EVENT_NAME"),
    ref: env("GITHUB_REF"),
    sha,
    mode: env("MODE"),
    packageVersion: json("package.json").version,
    shrinkwrapVersion: json("npm-shrinkwrap.json").version,
    committedAt: text("git", "show", "-s", "--format=%cI", "HEAD"),
    onMain: tagged && text("git", "branch", "-r", "--contains", sha, "--list", "origin/main") !== "",
    tagsAtCommit: text("git", "tag", "--list", "v*", "--points-at", "HEAD").split("\n").filter(Boolean),
    ...(tagged && {
      latest: text(
        "gh",
        "api",
        `repos/${env("GITHUB_REPOSITORY")}/releases/latest`,
        "--jq",
        ".tag_name",
      ),
    }),
  });
  console.log(result);
  appendFileSync(
    env("GITHUB_OUTPUT"),
    `channel=${result.channel}\nversion=${result.version}\ntag=${result.tag}\n`,
  );
}
