// Cuts a stable release: npm run release -- 0.6.0
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { fold, pending, render } from "./changelog.ts";
import { compareStable, parseStable } from "./release-metadata.ts";

const text = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: "utf8", stdio: "pipe", timeout: 30000 }).trim();
const run = (command: string, ...args: string[]) => execFileSync(command, args, { stdio: "inherit" });
const files = ["package.json", "npm-shrinkwrap.json", "CHANGELOG.md", "changelog.d"];
const rerun = "gh run rerun <id> --failed";
const publish = "Publish GitHub release";

export function parseRemote(output: string) {
  const refs = new Map<string, string>();
  for (const line of output.trim().split("\n")) {
    const [sha, ref] = line.split(/\s+/);
    if (!sha || !ref || !/^[a-f0-9]{40}$/.test(sha)) throw new Error("Invalid remote ref");
    refs.set(ref, sha);
  }
  const main = refs.get("refs/heads/main");
  if (!main) throw new Error("No remote main branch");
  const tags = new Map<string, string>();
  for (const [ref, sha] of refs) {
    const version = /^refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(ref)?.[1];
    if (version) tags.set(version, refs.get(`${ref}^{}`) ?? sha);
  }
  return { main, tags };
}

type Remote = ReturnType<typeof parseRemote>;
type Local = { readonly tagged: boolean; readonly parent: string; readonly subject: string };

export function stage(version: string, remote: Remote, local: () => Local) {
  for (const existing of remote.tags.keys())
    if (compareStable(version, existing) < 0)
      throw new Error(
        `${version} must be newer than the existing tag v${existing}. Tags are never reused.`,
      );
  const commit = remote.tags.get(version);
  if (commit) return { kind: "follow", commit } as const;
  const { tagged, parent, subject } = local();
  // A fetch with pruneTags can remove the local tag but leave the release commit.
  if (tagged || (parent === remote.main && subject === `Release Ataraxia ${version}`))
    return { kind: "leftover", tagged } as const;
  return { kind: "prepare" } as const;
}

function leftover(tag: string, main: string, tagged: boolean) {
  console.error(`Nothing is public. ${tag} is not on origin.`);
  if (tagged) console.error(`git tag -d ${tag}`);
  // The commit may be newer than the last fetch, and a reset needs it locally.
  console.error(`git fetch origin\ngit reset --keep ${main}`);
  console.error("Run the same command again.");
  return 1;
}

export function pushOutcome(tag: string, commit: string, remote?: Remote) {
  if (!remote) return "unknown";
  const actual = remote.tags.get(tag.slice(1));
  if (!actual) return "absent";
  return actual === commit ? "pushed" : "taken";
}

export async function observe<T>(
  what: string,
  read: () => T,
  sleep: (ms: number) => Promise<void> = setTimeout,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (cause) {
      if (attempt === 7) throw new Error(`Could not read ${what} after 8 attempts.`, { cause });
      await sleep(Math.min(2000 * 2 ** attempt, 30000));
    }
  }
}

const remoteState = () =>
  observe("origin", () =>
    parseRemote(text("git", "ls-remote", "origin", "refs/heads/main", "refs/tags/v*")),
  );

type State = { readonly status: string; readonly conclusion: string | null };
type Run = State & { readonly databaseId: number; readonly url: string };
type Job = State & { readonly name: string; readonly steps: readonly unknown[] };
type View = State & { readonly url: string; readonly jobs: readonly Job[] };

function validState({ status, conclusion }: State) {
  if (typeof status !== "string" || !status) return false;
  return typeof conclusion === "string" || (status !== "completed" && conclusion === null);
}

function runs(branch: string, commit: string) {
  return observe(`CI runs for ${branch}`, () => {
    const filter = ["--workflow", "ci.yml", "--branch", branch, "--event", "push", "--commit", commit];
    const json = text("gh", "run", "list", ...filter, "--json", "databaseId,status,conclusion,url");
    const list: Run[] = JSON.parse(json);
    if (!Array.isArray(list)) throw new Error("Invalid CI runs");
    for (const r of list)
      if (!validState(r) || !Number.isSafeInteger(r.databaseId) || typeof r.url !== "string")
        throw new Error("Invalid CI run");
    return list;
  });
}

const newest = (list: readonly Run[]) => list.toSorted((a, b) => b.databaseId - a.databaseId)[0];

export function checkCI(list: readonly Run[]) {
  const latest = newest(list);
  if (!latest)
    throw new Error(
      "No push CI run for main. https://github.com/GoBeromsu/ata/actions/workflows/ci.yml",
    );
  if (latest.status !== "completed") throw new Error(`Main CI is still running. ${latest.url}`);
  if (latest.conclusion !== "success") throw new Error(`Main CI: ${latest.conclusion}. ${latest.url}`);
}

export function releaseState(response: { readonly stdout: string }) {
  // gh exits 1 for a missing release, but the HTTP status is still on stdout.
  const status = /^HTTP\/[\d.]+ (\d{3})\b/.exec(response.stdout)?.[1];
  if (status === "200") return "public";
  if (status === "404") return "missing";
  throw new Error("Unreadable release status");
}

function publication(tag: string) {
  const args = ["api", "-i", `repos/GoBeromsu/ata/releases/tags/${tag}`];
  return observe(tag, () => releaseState(spawnSync("gh", args, { encoding: "utf8", timeout: 30000 })));
}

type CompletedRun = { readonly id: number; readonly url: string; readonly jobs: readonly Job[] };
const published = (job: Job) => job.name === publish && job.conclusion === "success";

export function result(tag: string, completed?: CompletedRun, state?: "public" | "missing") {
  if (completed?.jobs.some(published) || (!completed && state === "public"))
    return { code: 0, message: `${tag} is published.` };
  if (!completed || !state)
    return {
      code: 2,
      message: `${tag} is pushed, but its release could not be confirmed. Run the same command again.`,
    };
  const lines =
    state === "public"
      ? [
          `${tag} is public, but checking the download failed. Do not cut a new version yet; inspect the job.`,
        ]
      : [`${tag} is not published.`];
  if (state === "missing") {
    for (const job of completed.jobs) {
      if (job.conclusion !== "failure" && job.conclusion !== "cancelled") continue;
      lines.push(`${job.name}: ${job.conclusion}`);
      if (!job.steps.length)
        lines.push(
          `${job.name} never started: it was cancelled or rejected, or GitHub did not assign a runner.`,
        );
    }
  }
  lines.push(completed.url, rerun.replace("<id>", String(completed.id)));
  return { code: 1, message: lines.join("\n") };
}

async function watch(tag: string, commit: string) {
  const deadline = Date.now() + 120000;
  let latest = newest(await runs(tag, commit));
  for (let i = 0; !latest && i < 24 && Date.now() < deadline; i++) {
    await setTimeout(Math.min(5000, deadline - Date.now()));
    latest = newest(await runs(tag, commit));
  }
  if (!latest) return result(tag, undefined, await publication(tag));
  const id = latest.databaseId;
  let previous = "";
  let prompted = false;
  for (;;) {
    const view = await observe(`run ${id}`, () => {
      const data: View = JSON.parse(
        text("gh", "run", "view", String(id), "--json", "status,conclusion,url,jobs"),
      );
      if (
        !validState(data) ||
        typeof data.url !== "string" ||
        !data.jobs.every((j) => validState(j) && typeof j.name === "string" && Array.isArray(j.steps))
      )
        throw new Error("Invalid CI run");
      return data;
    });
    if (view.status === "completed") {
      const state = view.jobs.some(published) ? undefined : await publication(tag);
      return result(tag, { id, ...view }, state);
    }
    if (!prompted && (view.status === "waiting" || view.jobs.some((j) => j.status === "waiting"))) {
      console.log(`${tag} is waiting for approval. ${view.url}`);
      prompted = true;
    } else if (view.status !== previous) console.log(`${tag}: ${view.status} ${view.url}`);
    previous = view.status;
    await setTimeout(15000);
  }
}

function prepare(version: string) {
  const fragments = pending();
  const date = new Date().toISOString().slice(0, 10);
  const body = render(fragments.map(({ notes }) => notes));
  const changelog = fold(readFileSync("CHANGELOG.md", "utf8"), version, date, body);
  // Ctrl-C also stops the running npm. Staying alive lets the catch below restore the files.
  const stay = () => {};
  process.on("SIGINT", stay);
  try {
    writeFileSync("CHANGELOG.md", changelog);
    for (const { path } of fragments) rmSync(path);
    run("npm", "version", version, "--no-git-tag-version", "--ignore-scripts");
    run("npm", "run", "verify");
  } catch (error) {
    run("git", "restore", ...files);
    throw error;
  } finally {
    process.off("SIGINT", stay);
  }
  run("git", "commit", "-m", `Release Ataraxia ${version}`, "--", ...files);
  run("git", "tag", "-a", `v${version}`, "-m", `Ataraxia ${version}`);
  return text("git", "rev-parse", "HEAD");
}

async function release(version: string) {
  parseStable(version);
  const tag = `v${version}`;
  const remote = await remoteState();
  const next = stage(version, remote, () => {
    if (text("git", "branch", "--show-current") !== "main")
      throw new Error("Releases are cut from main.");
    const [parents = "", subject = ""] = text("git", "log", "-1", "--format=%P%x00%s").split("\0");
    return {
      tagged: Boolean(text("git", "tag", "-l", tag)),
      parent: parents.split(" ")[0] ?? "",
      subject,
    };
  });
  let commit: string;
  if (next.kind === "follow") {
    console.log(`${tag} is already pushed; following its release.`);
    commit = next.commit;
  } else {
    if (next.kind === "leftover") return leftover(tag, remote.main, next.tagged);
    if (text("git", "status", "--porcelain"))
      throw new Error("The working tree has uncommitted changes.");
    if (text("git", "rev-parse", "HEAD") !== remote.main)
      throw new Error("main and origin/main differ. Release only what CI has already seen.");
    checkCI(await runs("main", remote.main));
    commit = prepare(version);
    // A lost connection can hide a successful atomic push. Never retry the write.
    const push = ["push", "--atomic", "origin", "main", `refs/tags/${tag}`];
    if (spawnSync("git", push, { stdio: "inherit" }).status !== 0) {
      const after = await remoteState().catch(() => undefined);
      switch (pushOutcome(tag, commit, after)) {
        case "unknown":
          console.error(
            "The push result is unknown. Keep the local commit and tag, and run the same command again.",
          );
          return 2;
        case "absent":
          // Another commit reaching main during verify is what usually rejects the push.
          return leftover(tag, after?.main ?? remote.main, true);
        case "taken":
          console.error(`${tag} is taken: origin has ${after?.tags.get(version)}, not ${commit}.`);
          return 1;
        case "pushed":
          console.log(`${tag} was pushed at ${commit}; following its release.`);
      }
    }
  }
  const outcome = await watch(tag, commit).catch(() => result(tag));
  console.log(outcome.message);
  return outcome.code;
}

if (import.meta.main) {
  try {
    process.exitCode = await release(process.argv[2] ?? "");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
