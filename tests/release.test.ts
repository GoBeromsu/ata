import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import semver from "semver";
import { parse } from "yaml";
import { type Run, resolveRelease } from "../scripts/release-metadata.ts";
import { releaseNotes } from "../scripts/release-notes.ts";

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
  assert.equal(resolveRelease({ ...manual, ref: "refs/heads/dev" }).channel, "nightly");
  assert.throws(() => resolveRelease({ ...manual, ref: "refs/heads/topic" }), /main or dev/);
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

test("release notes list commits without notifying mentioned accounts", () => {
  const notes = releaseNotes("GoBeromsu/ata", "v1.2.2", sha, ["Pin @types/node", "Fix search"]);
  assert.match(notes, /Changes since v1\.2\.2/);
  assert.match(notes, /- Fix search/);
  assert.doesNotMatch(notes, /@types/);
});

type Step = { uses?: string; run?: string };
type Job = { permissions?: Record<string, string>; steps: Step[] };

test("workflow actions are pinned and write access never meets repository code", () => {
  const folder = new URL("../.github/workflows/", import.meta.url);
  const writers: Record<string, string[]> = {};
  for (const file of readdirSync(folder)) {
    const workflow = parse(readFileSync(new URL(file, folder), "utf8"));
    assert.deepEqual(workflow.permissions, { contents: "read" }, file);
    for (const [name, job] of Object.entries<Job>(workflow.jobs)) {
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
  assert.deepEqual(writers, {
    "ci.yml attest": ["id-token", "attestations"],
    "ci.yml publish": ["contents"],
  });
});
