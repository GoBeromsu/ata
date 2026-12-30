import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import semver from "semver";
import { parse } from "yaml";
import { fold, guard, parseFragment, pending, released, render } from "../scripts/changelog.ts";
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
