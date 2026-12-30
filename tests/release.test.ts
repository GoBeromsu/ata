import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import semver from "semver";
import { parse } from "yaml";
import { fold, guard, parseFragment, pending, released, render } from "../scripts/changelog.ts";
import * as release from "../scripts/release.ts";
import { type Run, resolveRelease } from "../scripts/release-metadata.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";
const base: Run = {
  event: "push",
  ref: "refs/tags/v1.2.3",
  sha,
  mode: "",
  packageVersion: "1.2.3",
  shrinkwrapVersion: "1.2.3",
  committedAt: "2026-12-29T21:20:00+09:00",
  onMain: true,
  tagsAtCommit: ["v1.2.3"],
  latest: "v1.2.2",
};

test("a stable tag publishes only from main, with matching and non-decreasing versions", () => {
  const expected = { channel: "stable", version: "1.2.3", tag: "v1.2.3" };
  assert.deepEqual(resolveRelease(base), expected);
  assert.deepEqual(resolveRelease({ ...base, latest: "v1.2.3" }), expected);
  assert.throws(() => resolveRelease({ ...base, onMain: false }), /not on main/);
  assert.throws(() => resolveRelease({ ...base, ref: "refs/tags/v1.2.4" }), /does not match/);
  assert.throws(() => resolveRelease({ ...base, ref: "refs/tags/v1.2.3-rc.1" }), /does not match/);
  assert.throws(() => resolveRelease({ ...base, shrinkwrapVersion: "1.2.2" }), /shrinkwrap/);
  assert.throws(() => resolveRelease({ ...base, latest: "v1.10.0" }), /older than/);
});

test("nightlies are stable per commit, sort between releases and skip shipped commits", () => {
  const nightly: Run = { ...base, event: "schedule", ref: "refs/heads/main", tagsAtCommit: [] };
  const result = resolveRelease(nightly);
  assert.deepEqual(result, {
    channel: "nightly",
    version: "1.2.4-nightly.20261229122000.g0123456789ab",
    tag: "v1.2.4-nightly.20261229122000.g0123456789ab",
  });
  assert.ok(semver.gt(result.version, "1.2.3") && semver.lt(result.version, "1.2.4"));
  assert.equal(resolveRelease({ ...nightly, tagsAtCommit: [result.tag] }).channel, "none");
  const manual: Run = { ...nightly, event: "workflow_dispatch", mode: "nightly" };
  assert.equal(resolveRelease({ ...manual, ref: "refs/heads/main" }).channel, "nightly");
  assert.throws(() => resolveRelease({ ...manual, ref: "refs/heads/dev" }), /from main, not/);
  assert.throws(() => resolveRelease({ ...manual, ref: "refs/heads/topic" }), /from main, not/);
});

test("pull requests, branch pushes and rehearsals never publish", () => {
  for (const [event, ref, mode] of [
    ["pull_request", "refs/pull/1/merge", ""],
    ["push", "refs/heads/main", ""],
    ["workflow_dispatch", "refs/heads/main", "rehearsal"],
    ["workflow_dispatch", "refs/tags/v1.2.3", "rehearsal"],
  ] as const)
    assert.equal(resolveRelease({ ...base, event, ref, mode, tagsAtCommit: [] }).channel, "none");
});

const main = `${sha}\trefs/heads/main`;
const other = "b".repeat(40);
const lightweight = `${main}\n${sha}\trefs/tags/v1.2.3`;
const annotated = `${main}\n${other}\trefs/tags/v1.2.3\n${sha}\trefs/tags/v1.2.3^{}`;

test("only the newest stable tag is followed, even without local history", () => {
  const nightly = `${other}\trefs/tags/v2.0.0-nightly.1`;
  for (const refs of [lightweight, annotated, `${annotated}\n${nightly}`])
    assert.deepEqual(
      release.stage("1.2.3", release.parseRemote(refs), () => assert.fail()),
      {
        kind: "follow",
        commit: sha,
      },
    );
  const newer = release.parseRemote(`${annotated}\n${sha}\trefs/tags/v1.10.0`);
  assert.throws(() => release.stage("1.2.3", newer, () => assert.fail()), /must be newer/);
});

test("a local tag or the release commit left after pruning requires manual recovery", () => {
  const subject = "Release Ataraxia 1.2.3";
  for (const [parent, title, tagged, kind] of [
    [other, "Work", true, "leftover"],
    [sha, subject, false, "leftover"],
    [other, subject, false, "prepare"],
    [sha, "Work", false, "prepare"],
  ] as const) {
    const local = () => ({ parent, subject: title, tagged });
    assert.equal(release.stage("1.2.3", release.parseRemote(main), local).kind, kind);
  }
});

test("only a successful newest main push passes the release gate", () => {
  const green = { databaseId: 1, status: "completed", conclusion: "success", url: "run/1" };
  const red = { ...green, databaseId: 2, conclusion: "failure", url: "run/2" };
  for (const [list, reason] of [
    [[], /No push CI run/],
    [[{ ...green, status: "in_progress", conclusion: "" }], /still running.*run\/1/],
    [[red], /failure.*run\/2/],
    [[green, red], /failure.*run\/2/],
  ] as const)
    assert.throws(() => release.checkCI(list), reason);
  release.checkCI([green]);
  release.checkCI([{ ...green, databaseId: 3 }, red]);
});

/** A repository with one change note and its own origin. `npm run verify` runs the given shell line. */
function scratch(t: TestContext, conclusion: string, verify = "exit 0") {
  const root = mkdtempSync(join(tmpdir(), "ata-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "repo");
  const bin = join(root, "bin");
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.org",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.org",
    // npm test sets a relative cache folder, which would show up as a change in this repository.
    NODE_DISABLE_COMPILE_CACHE: "1",
    PATH: `${bin}${delimiter}${process.env.PATH}`,
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
  const list = JSON.stringify([{ databaseId: 1, status: "completed", conclusion, url: "run/1" }]);
  mkdirSync(join(cwd, "changelog.d"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '${list}'\n`, { mode: 0o755 });
  writeFileSync(join(bin, "npm"), `#!/bin/sh\n[ "$1" = run ] || exit 0\n${verify}\n`, { mode: 0o755 });
  for (const file of ["package.json", "npm-shrinkwrap.json"]) writeFileSync(join(cwd, file), "{}\n");
  writeFileSync(join(cwd, "CHANGELOG.md"), "# Changelog\n");
  writeFileSync(join(cwd, "changelog.d/note.md"), "### Fixed\n\n- One\n");
  git("init", "-q", "--bare", "-b", "main", join(root, "origin"));
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(root, "origin"));
  git("add", ".");
  git("commit", "-qm", "Work");
  git("push", "-q", "origin", "main");
  const script = fileURLToPath(new URL("../scripts/release.ts", import.meta.url));
  const cut = () => spawnSync(process.execPath, [script, "1.2.3"], { cwd, env, encoding: "utf8" });
  return { git, cut };
}

test("a red main stops the release command before it changes anything", (t) => {
  const { git, cut } = scratch(t, "failure");
  const { status, stderr } = cut();
  assert.equal(status, 1);
  assert.match(stderr, /Main CI: failure\. run\/1/);
  assert.equal(git("status", "--porcelain") + git("tag", "-l"), "");
});

test("Ctrl-C while verifying leaves the repository ready for the same command", (t) => {
  const { git, cut } = scratch(t, "success", "kill -INT $PPID; exit 130");
  assert.equal(cut().status, 1);
  assert.equal(git("status", "--porcelain") + git("tag", "-l"), "");
});

test("the printed recovery reaches origin's main when it moved while verifying", (t) => {
  const { git, cut } = scratch(
    t,
    "success",
    'git push -q origin "$(git commit-tree "HEAD^{tree}" -p HEAD -m Other):refs/heads/main"',
  );
  const { status, stderr } = cut();
  assert.equal(status, 1);
  assert.match(stderr, /Nothing is public/);
  for (const line of stderr.split("\n").filter((text) => text.startsWith("git ")))
    git(...line.split(" ").slice(1));
  assert.equal(git("rev-parse", "HEAD"), git("ls-remote", "origin", "refs/heads/main").slice(0, 40));
  assert.equal(git("status", "--porcelain") + git("tag", "-l"), "");
});

test("a lost push reply is resolved by the remote tag's commit", () => {
  for (const [refs, expected] of [
    [undefined, "unknown"],
    [main, "absent"],
    [annotated, "pushed"],
    [`${main}\n${other}\trefs/tags/v1.2.3`, "taken"],
  ] as const)
    assert.equal(
      release.pushOutcome("v1.2.3", sha, refs ? release.parseRemote(refs) : undefined),
      expected,
    );
});

test("the release endpoint's HTTP status distinguishes absence from an unreadable response", () => {
  for (const [stdout, status, expected] of [
    ["HTTP/2.0 200 OK\r\n\r\n{}", 0, "public"],
    ["HTTP/2.0 404 Not Found\n", 1, "missing"],
    ["HTTP/2.0 500 Internal Server Error", 1, undefined],
    ["", 1, undefined],
  ] as const) {
    const response = { stdout, status };
    if (expected) assert.equal(release.releaseState(response), expected);
    else assert.throws(() => release.releaseState(response), /Unreadable/);
  }
});

test("publication, download verification and unconfirmed releases have distinct outcomes", () => {
  const run = { id: 42, url: "run/42" };
  const job = { name: "Publish GitHub release", status: "completed", steps: [{}] };
  for (const [conclusion, state, code, message] of [
    ["success", undefined, 0, /is published/],
    ["failure", "public", 1, /public, but checking the download failed/],
    ["skipped", "missing", 1, /not published/],
    ["failure", undefined, 2, /could not be confirmed/],
  ] as const) {
    const outcome = release.result("v1.2.3", { ...run, jobs: [{ ...job, conclusion }] }, state);
    assert.equal(outcome.code, code);
    assert.match(outcome.message, message);
    assert.doesNotMatch(outcome.message, /skipped/);
    if (code === 1) assert.match(outcome.message, /run\/42\ngh run rerun 42 --failed/);
  }
  assert.equal(release.result("v1.2.3", undefined, "public").code, 0);
  assert.equal(release.result("v1.2.3", undefined, "missing").code, 2);
});

test("cancelled jobs without steps never started, but skipped jobs are not failures", () => {
  const names = [
    "Verify · macos-15 · Node 24.x",
    "Approve stable release",
    "Attest package",
    "Publish GitHub release",
  ];
  const jobs = names.map((name) => ({ name, status: "completed", conclusion: "cancelled", steps: [] }));
  jobs.push({ name: "Skipped", status: "completed", conclusion: "skipped", steps: [] });
  const outcome = release.result("v1.2.3", { id: 42, url: "run/42", jobs }, "missing");
  assert.equal(outcome.code, 1);
  for (const name of names)
    assert.ok(
      outcome.message.includes(
        `${name} never started: it was cancelled or rejected, or GitHub did not assign a runner.`,
      ),
    );
  assert.doesNotMatch(outcome.message, /Skipped/);
});

test("unparsable reads recover on attempt three or stop after eight with capped backoff", async () => {
  for (const succeeds of [true, false]) {
    let attempts = 0;
    const delays: number[] = [];
    const observed = release.observe(
      "run",
      () => JSON.parse(++attempts === 3 && succeeds ? "42" : "{"),
      async (ms) => {
        delays.push(ms);
      },
    );
    if (succeeds) assert.equal(await observed, 42);
    else await assert.rejects(observed, /run after 8 attempts/);
    assert.equal(attempts, succeeds ? 3 : 8);
    assert.deepEqual(delays, succeeds ? [2000, 4000] : [2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  }
});

test("change notes merge by section and become the release entry without touching older ones", () => {
  const body = render([
    parseFragment("### Fixed\n\n- One\n  continued\n", "a.md"),
    parseFragment("### Added\n- Two\n\n### Fixed\n- Three\n", "b.md"),
  ]);
  assert.equal(body, "### Added\n\n- Two\n\n### Fixed\n\n- One\n  continued\n- Three");
  const first = fold("# Changelog\n\nIntro.\n", "1.0.0", "2026-12-01", "### Added\n\n- Start");
  const second = fold(first, "1.0.1", "2026-12-29", body);
  assert.ok(second.endsWith(first.slice(first.indexOf("## 1.0.0"))));
  assert.equal(released(second, "1.0.1"), body);
  assert.equal(released(second, "1.0.0"), "### Added\n\n- Start");
  assert.throws(() => released(second, "1.0.2"), /no entry/);
  assert.throws(() => fold(second, "1.0.1", "2026-12-29", body), /already describes/);
  assert.throws(() => fold(second, "1.0.2", "2026-12-29", ""), /No change notes/);
});

test("malformed change notes are rejected and the pending ones are valid", () => {
  for (const text of ["", "- No heading", "### Bug Fixes\n- X", "### Fixed\n", "### Fixed\nprose"])
    assert.throws(() => parseFragment(text, "x.md"), /x\.md/);
  pending();
});

test("a pull request cannot rewrite released text, drop a pending note or hide one", () => {
  const changelog = /^CHANGELOG\.md is written by the release script/;
  for (const status of ["M", "D", "A", "T"]) {
    const problems = guard([{ status, path: "CHANGELOG.md" }], []);
    assert.equal(problems.length, 1);
    assert.match(problems.join(), changelog);
  }
  for (const status of ["D", "T"])
    assert.match(
      guard([{ status, path: "changelog.d/a.md" }], []).join(),
      /^Restore changelog\.d\/a\.md\./,
    );
  // --no-renames reports a rename as the deletion it is for the next release.
  const renamed = [
    { status: "D", path: "changelog.d/a.md" },
    { status: "A", path: "changelog.d/c.md" },
  ];
  assert.equal(guard(renamed, ["changelog.d/c.md"]).length, 1);
  for (const path of ["docs/changelog.d/x.md", "changelog.d/next/x.md", "changelog.d/changelog.d/x.md"])
    assert.deepEqual(guard([], [path]), [
      `Move ${path} to changelog.d/. Notes elsewhere are never released.`,
    ]);
  const allowed = [
    { status: "M", path: "changelog.d/a.md" },
    { status: "A", path: "changelog.d/b.md" },
    { status: "M", path: "docs/CHANGELOG.md" },
  ];
  assert.deepEqual(guard(allowed, ["CHANGELOG.md", "changelog.d/a.md", "changelog.d/b.md"]), []);
});

test("a version heading is found with or without a date and never by prefix", () => {
  const changelog = "## 1.0.10 - 2026-12-02\n\nTen\n\n## 1.0.0\n\nStart\n";
  assert.equal(released(changelog, "1.0.0"), "Start");
  assert.throws(() => fold(changelog, "1.0.0", "2026-12-29", "x"), /already describes/);
  assert.throws(() => fold("## 1.0.0", "1.0.0", "2026-12-29", "x"), /already describes/);
  assert.throws(() => released(changelog, "1.0.1"), /no entry/);
  assert.throws(() => released(changelog, "1.0"), /no entry/);
});

type Step = { uses?: string; run?: string };
type Job = {
  permissions?: Record<string, string>;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean };
  "timeout-minutes"?: number;
  steps: Step[];
};

test("workflow actions are pinned and write access never meets repository code", () => {
  const folder = new URL("../.github/workflows/", import.meta.url);
  const writers: Record<string, string[]> = {};
  for (const file of readdirSync(folder)) {
    const workflow = parse(readFileSync(new URL(file, folder), "utf8"));
    assert.deepEqual(workflow.permissions, { contents: "read" }, file);
    for (const [name, job] of Object.entries<Job>(workflow.jobs)) {
      assert.equal(typeof job["timeout-minutes"], "number", `${file} ${name}`);
      // write-all and read-all are strings, which would hide the scopes from the check below.
      assert.notEqual(typeof job.permissions, "string", `${file} ${name}`);
      if (file === "ci.yml" && name === "publish")
        assert.deepEqual(job.concurrency, {
          group: `publish-\${{ needs.metadata.outputs.tag }}`,
          "cancel-in-progress": false,
        });
      for (const step of job.steps)
        if (step.uses) assert.match(step.uses, /^[\w-]+\/[\w-]+@[a-f0-9]{40}$/, `${file} ${name}`);
      const writes = Object.entries(job.permissions ?? {}).filter(([, level]) => level === "write");
      if (!writes.length) continue;
      writers[`${file} ${name}`] = writes.map(([scope]) => scope);
      for (const step of job.steps) {
        assert.doesNotMatch(step.uses ?? "", /^actions\/checkout@/, `${file} ${name}`);
        assert.doesNotMatch(step.run ?? "", /\b(node|npm|npx|bun)\b/, `${file} ${name}`);
      }
    }
  }
  const ci = parse(readFileSync(new URL("ci.yml", folder), "utf8"));
  const notes = ci.jobs.metadata.steps.find((step: Step) => step.run?.includes("changelog.ts --check"));
  // The first parent is the base GitHub merged with; any other base blames main's releases on the PR.
  assert.match(notes.run, /--check HEAD\^1$/m);
  assert.deepEqual(writers, {
    "ci.yml attest": ["id-token", "attestations"],
    "ci.yml publish": ["contents"],
  });
});

test("the four Senpi packages stay on one version", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const names = [
    "@code-yeongyu/senpi",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-tui",
    "@earendil-works/pi-pty",
  ];
  const installed = { ...manifest.dependencies, ...manifest.devDependencies };
  // Aliases read npm:<name>@<version>, so the version follows the last @.
  const versions = names.map((name) => {
    const spec = installed[name];
    assert.equal(typeof spec, "string", `${name} is missing from package.json`);
    return spec.slice(spec.lastIndexOf("@") + 1);
  });
  assert.equal(
    new Set(versions).size,
    1,
    `Packages disagree: ${names.map((name, i) => `${name}@${versions[i]}`).join(", ")}`,
  );
});
