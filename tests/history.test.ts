import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { link, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { capture, textSource } from "../src/capture.ts";
import { HeldDraftError, readDraft } from "../src/drafts.ts";
import {
  applyChange,
  type GitApproval,
  listHistory,
  PartialChangeError,
  previewEdit,
  previewRestore,
} from "../src/history.ts";
import { stampExecution } from "../src/policy.ts";
import { hash } from "../src/safety.ts";
import { withScope } from "../src/scope.ts";
import { fixture } from "./fixture.ts";

const name = "Note.md";
const original = "first\r\n";
const edited = "updated\n";
const consent = { expectedDigest: hash(original) };
async function note(t: TestContext) {
  const context = await fixture(t);
  const file = join(context.ws.vault, name);
  await writeFile(file, original);
  return { ...context, file };
}

test("Git off: edit and restore recover exact bytes and reject later Mac edits", async (t) => {
  const { ws, file } = await note(t);
  const preview = await previewEdit(ws, name, edited, { allowBody: true });
  await assert.rejects(applyChange(ws, preview, { expectedDigest: hash("wrong") }));
  assert.equal(await readFile(file, "utf8"), original);
  const row = await applyChange(ws, preview, consent);
  assert.equal((await listHistory(ws, name))[0]?.afterDigest, hash(edited));
  const restore = await previewRestore(ws, row.id);
  await applyChange(ws, restore, restore);
  assert.equal(await readFile(file, "utf8"), original);
  const latest = (await listHistory(ws, name))[0];
  assert.ok(latest);
  await writeFile(file, "second Mac");
  await assert.rejects(previewRestore(ws, latest.id), /Later edit/);
  assert.equal(await readFile(file, "utf8"), "second Mac");
});

test("creation records absence and requires separate deletion approval", async (t) => {
  const { ws } = await fixture(t);
  const receipt = await capture(ws, textSource("Test", "user"));
  const [row] = await listHistory(ws, receipt.path);
  assert.ok(row && row.beforeDigest === null);
  const restore = await previewRestore(ws, row.id);
  await assert.rejects(applyChange(ws, restore, restore));
  const file = join(ws.vault, receipt.path);
  assert.equal(hash(await readFile(file)), row.afterDigest);
  await applyChange(ws, restore, { ...restore, confirmDelete: true });
  await assert.rejects(readFile(file), { code: "ENOENT" });
});

test("properties may change but user prose and unsafe targets are refused", async (t) => {
  const { ws, file } = await note(t);
  const text = "---\nauthorship: user\ntitle: before\n---\nmy words";
  await writeFile(file, text);
  const proposal = await previewEdit(ws, name, text.replace("before", "after"));
  await applyChange(ws, proposal, proposal);
  await assert.rejects(previewEdit(ws, name, text.replace("words", "meaning"), { allowBody: true }));
  await assert.rejects(previewEdit(withScope(ws, { host: { allow: [] } }), name, edited));
  await symlink(file, join(ws.vault, "link.md"));
  await assert.rejects(previewEdit(ws, "link.md", edited));
  await link(file, join(ws.vault, "hard.md"));
  await assert.rejects(previewEdit(ws, name, edited));
  assert.equal(await readFile(file, "utf8"), text.replace("before", "after"));
});

const agent = {
  allowBody: true,
  execution: stampExecution({ runtime: "ata", model: "fixture", turnId: "demo" }),
};
const human = "---\nauthorship: user\n---\nmy words";

test("agent cannot append, replace or downgrade user prose outside 60. AI/", async (t) => {
  const { ws, file } = await note(t);
  await writeFile(file, human);
  await assert.rejects(previewEdit(ws, name, `${human}\nAI words`, agent), /Body change/);
  await assert.rejects(previewEdit(ws, name, human.replace("my", "AI"), agent), /Body change/);
  for (const author of ["mixed", "agent"]) {
    await assert.rejects(previewEdit(ws, name, human.replace("user", author), agent), /authorship/);
  }
  assert.equal(await readFile(file, "utf8"), human);
});

test("approved manual append to user prose restores exactly", async (t) => {
  const { ws, file } = await note(t);
  await writeFile(file, human);
  const after = `${human}\nmore words`;
  await assert.rejects(previewEdit(ws, name, after), /Body change/);
  const edit = await previewEdit(ws, name, after, { allowBody: true });
  const row = await applyChange(ws, edit, edit);
  assert.equal(await readFile(file, "utf8"), after);
  const restore = await previewRestore(ws, row.id);
  await applyChange(ws, restore, restore);
  assert.equal(await readFile(file, "utf8"), human);
});

test("only the exact AI folder permits agent appends, never rewriting user prose", async (t) => {
  const { ws } = await fixture(t);
  const after = `${human}\nAI words`;
  for (const folder of ["60. AI copy", "60. AI"]) {
    const path = `${folder}/${name}`;
    await mkdir(join(ws.vault, folder));
    await writeFile(join(ws.vault, path), human);
    if (folder === "60. AI copy") {
      await assert.rejects(previewEdit(ws, path, after, agent), /Body change/);
      continue;
    }
    await assert.rejects(previewEdit(ws, path, human.replace("my", "AI"), agent), /Body change/);
    const edit = await previewEdit(ws, path, after, agent);
    await applyChange(ws, edit, edit);
    assert.equal(await readFile(join(ws.vault, path), "utf8"), after);
  }
});

test("explicit protection blocks even approved appends and cannot be stripped", async (t) => {
  const { ws, file } = await note(t);
  const text = "---\nprotected: true\n---\nlocked";
  await writeFile(file, text);
  for (const options of [{ allowBody: true }, agent]) {
    await assert.rejects(previewEdit(ws, name, `${text}\nextra`, options), /Body change/);
    await assert.rejects(previewEdit(ws, name, text.replace("locked", ""), options), /Body change/);
    await assert.rejects(previewEdit(ws, name, "locked", options), /Protected metadata/);
    await assert.rejects(previewEdit(ws, name, "locked\nextra", options), /Body change/);
  }
  assert.equal(await readFile(file, "utf8"), text);
});

test("history storage failure holds the proposal before changing any note", async (t) => {
  const { ws, file } = await note(t);
  const proposal = await previewEdit(ws, name, edited, { allowBody: true });
  await symlink(ws.vault, join(ws.state, "note-history"));
  const error = await applyChange(ws, proposal, consent).catch((cause: unknown) => cause);
  assert.ok(error instanceof HeldDraftError);
  assert.deepEqual(await readDraft(ws, error.draftId), {
    kind: "edit",
    path: name,
    beforeDigest: hash(original),
    after: edited,
  });
  assert.deepEqual(await readdir(ws.vault), [name]);
  assert.equal(await readFile(file, "utf8"), original);
});

test("last-moment writer changing the inode at rename retains its own bytes", async (t) => {
  const { ws, file } = await note(t);
  const preview = await previewEdit(ws, name, edited, { allowBody: true });
  const rename = fs.rename;
  const race = t.mock.method(fs, "rename", async (...args: Parameters<typeof rename>) => {
    if (args[0] === file) await writeFile(file, "racing writer");
    return rename(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(applyChange(ws, preview, consent), PartialChangeError);
  } finally {
    race.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(file, "utf8"), "racing writer");
});

async function repository(t: TestContext) {
  const { ws, file, root, env } = await note(t);
  assert.equal(ws.vault, join(root, "vault"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: ws.vault,
      env: { ...env, GIT_CEILING_DIRECTORIES: root },
      encoding: "utf8",
    });
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("add", "--", name);
  git("commit", "-qm", "baseline");
  const approval: GitApproval = {
    repository: ws.vault,
    paths: [name, "Sources"],
    hooks: false,
    acknowledgeRemotePushRisk: true,
  };
  const hook = async (type: string, body: string) => {
    const dir = join(ws.vault, ".git", "hooks");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, type), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  };
  return { ws, file, git, approval, hook };
}

test("Unrelated Git filters do not block notes, but matching filters require approval", async (t) => {
  const { ws, git, approval } = await repository(t);
  git("config", "filter.lfs.clean", "false");
  const proposal = () => previewEdit(ws, name, edited, { allowBody: true, git: approval });
  assert.equal((await proposal()).kind, "edit");
  await writeFile(join(ws.vault, ".gitattributes"), "*.md filter=lfs\n");
  await assert.rejects(proposal(), HeldDraftError);
});

test("one-note commits for create, edit and restore leave unrelated staging intact", async (t) => {
  const { ws, git, approval } = await repository(t);
  await writeFile(join(ws.vault, "other.md"), "staged");
  git("add", "other.md");
  const receipt = await capture(ws, textSource("Git", "new"), { git: approval });
  assert.equal(git("diff", "--name-only", "-z", "HEAD^", "HEAD"), `${receipt.path}\0`);
  const preview = await previewEdit(ws, name, edited, { allowBody: true, git: approval });
  const row = await applyChange(ws, preview, consent);
  assert.equal(row.commit, git("rev-parse", "HEAD").trim());
  assert.equal(git("show", `HEAD:${name}`), edited);
  const restore = await previewRestore(ws, row.id, approval);
  await applyChange(ws, restore, restore);
  assert.equal(git("show", `HEAD:${name}`), original);
  assert.equal(git("diff", "--cached", "--name-only"), "other.md\n");
  assert.equal(git("show", ":other.md"), "staged");
});

test("HEAD movement after preview holds the edit and preserves the other commit", async (t) => {
  const { ws, git, approval, file } = await repository(t);
  const proposal = await previewEdit(ws, name, edited, { allowBody: true, git: approval });
  await writeFile(join(ws.vault, "other.md"), "different writer");
  git("add", "other.md");
  git("commit", "-qm", "other");
  await assert.rejects(applyChange(ws, proposal, consent), HeldDraftError);
  assert.equal(git("show", "HEAD:other.md"), "different writer");
  assert.equal(await readFile(file, "utf8"), original);
});

test("already dirty or staged target blocks publication before mutation", async (t) => {
  const { ws, git, approval, file } = await repository(t);
  await writeFile(file, "external");
  const propose = () => previewEdit(ws, name, edited, { allowBody: true, git: approval });
  await assert.rejects(propose(), HeldDraftError);
  git("add", name);
  await writeFile(file, original);
  await assert.rejects(propose(), HeldDraftError);
  assert.equal(git("show", `:${name}`), "external");
  assert.equal(await readFile(file, "utf8"), original);
});

test("unapproved hooks hold; approved rejecting hook produces recoverable partial result", async (t) => {
  const { ws, file, approval, hook, git } = await repository(t);
  await hook("pre-commit", "echo ran > marker\nexit 1");
  await assert.rejects(
    previewEdit(ws, name, edited, { allowBody: true, git: approval }),
    HeldDraftError,
  );
  await assert.rejects(readFile(join(ws.vault, "marker")), { code: "ENOENT" });
  assert.equal(await readFile(file, "utf8"), original);
  const proposal = await previewEdit(ws, name, edited, {
    allowBody: true,
    git: { ...approval, hooks: true },
  });
  await assert.rejects(applyChange(ws, proposal, consent), PartialChangeError);
  assert.equal(await readFile(join(ws.vault, "marker"), "utf8"), "ran\n");
  assert.equal(git("show", `HEAD:${name}`), original);
  const [row] = await listHistory(ws);
  assert.ok(row?.status === "partial");
  const restore = await previewRestore(ws, row.id);
  await applyChange(ws, restore, restore);
  assert.equal(await readFile(file, "utf8"), original);
});

test("external commit absorbing an edit is not reported as an ata commit", async (t) => {
  const { ws, git, hook, approval } = await repository(t);
  await hook(
    "post-commit",
    `test -e marker && exit 0
touch marker
export GIT_DIR="$PWD/.git" GIT_INDEX_FILE="$PWD/.git/index"
git add Note.md && git commit -qm external`,
  );
  const proposal = await previewEdit(ws, name, edited, {
    allowBody: true,
    git: { ...approval, hooks: true },
  });
  await assert.rejects(applyChange(ws, proposal, consent), PartialChangeError);
  assert.equal(git("log", "-1", "--format=%s"), "external\n");
  assert.equal(git("show", `HEAD:${name}`), edited);
  const [row] = await listHistory(ws);
  assert.ok(row?.status === "partial" && !row.commit);
  await assert.rejects(previewRestore(ws, row.id, approval));
  const restore = await previewRestore(ws, row.id, { ...approval, hooks: true });
  await applyChange(ws, restore, restore);
  assert.equal(git("show", `HEAD:${name}`), original);
});
