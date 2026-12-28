import assert from "node:assert/strict";
import { lstat, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { capture, provenance, resumeDraft, textSource } from "../src/capture.ts";
import { type Workspace, workspace } from "../src/config.ts";
import { HeldDraftError, holdDraft, listDrafts, readDraft } from "../src/drafts.ts";
import { stampExecution, Unconfirmed, validateEdit } from "../src/policy.ts";
import { hash } from "../src/safety.ts";
import { withScope } from "../src/scope.ts";
import { readNote } from "../src/vault.ts";
import { fixture } from "./fixture.ts";

const article = {
  folder: "Raw",
  type: "article",
  tags: ["reading"],
  requireStatus: true,
  requireUrl: true,
  body: '---\ndate_created: "{{date_iso}}"\n---\n{{url}}\n{{defuddle_content}}\n{{unknown}}',
};
const fields = { created_by: "user", authorship: "user", status: "new", description: "설명" };
const source = textSource("Title", "  기록\r\n{{url}}\n  ", "https://example.org/item");
const execution = stampExecution({ runtime: "test", model: "actual", effort: "high", turnId: "t1" });

test("Repeated identical fields are idempotent but a changed field remains recoverable", async (t) => {
  const { ws } = await fixture(t);
  const original = { year: 2025, axes: ["연구", "자료"] };
  const saved = await capture(ws, source, { fields: original });
  const again = await capture(ws, source, { fields: { axes: [...original.axes], year: 2025 } });
  assert.equal(again.path, saved.path);
  assert.equal(again.created, false);
  assert.deepEqual(await listDrafts(ws), []);
  await assert.rejects(capture(ws, source, { fields: { year: 2026 } }), HeldDraftError);
  assert.equal((await listDrafts(ws)).length, 1);
  assert.equal((await readNote(ws, saved.path)).meta.year, 2025);
});
const agent = { ...fields, created_by: "agent", authorship: "agent" };

async function policy(ws: Workspace, templates: Record<string, unknown> = { article }) {
  await writeFile(
    join(ws.state, "policy.json"),
    JSON.stringify({
      version: 1,
      capture: { mode: "ataraxia", templates },
    }),
    { mode: 0o600 },
  );
}

async function held(action: Promise<unknown>) {
  try {
    await action;
    assert.fail("Expected a held draft");
  } catch (error) {
    assert.ok(error instanceof HeldDraftError);
    assert.equal(error.status, "held");
    return error.draftId;
  }
}

test("G1 resumes after restart without retranscribing; originals and receipts stay outside", async (t) => {
  const { ws } = await fixture(t);
  await policy(ws);
  const reflection = "  새 생각  ";
  const id = await held(
    capture(ws, source, { fields: { ...fields, description: "", score: 4 }, reflection }),
  );
  assert.deepEqual(await readdir(ws.vault, { recursive: true }), []);
  const restarted = await workspace({ home: ws.home, vault: ws.vault });
  assert.deepEqual(await listDrafts(restarted), [{ id, kind: "capture" }]);
  assert.equal((await lstat(join(ws.state, "drafts"))).mode & 0o777, 0o700);
  assert.equal((await lstat(join(ws.state, "drafts", `${id}.json`))).mode & 0o777, 0o600);
  const result = await resumeDraft(restarted, id, { fields: { description: "보완" } });
  assert.equal(result.status, "published");
  assert.deepEqual(await listDrafts(ws), []);
  assert.deepEqual(await readFile(join(ws.state, result.snapshot)), source.raw);
  assert.equal(result.sha256, hash(source.raw));
  assert.deepEqual(await readdir(ws.vault, { recursive: true }), ["Raw", result.path]);
  const note = await readNote(ws, result.path);
  assert.equal(note.meta.score, 4);
  assert.equal(note.meta.description, "보완");
  assert.equal(note.meta.source_url, source.url);
  assert.equal(note.meta.source, undefined);
  assert.equal(note.meta.model, undefined);
  assert.equal(note.meta.snapshot, undefined);
  assert.match(String(note.meta.sourceIdentity), /^[a-f0-9]{64}-[a-f0-9]{64}$/);
  assert.equal(result.warnings?.length, 2);
  const text = await readFile(join(ws.vault, result.path), "utf8");
  assert.ok(text.includes(`${source.url}\n${source.content}\n{{unknown}}`));
  assert.ok(text.includes(`## Reflection\n${reflection}`));
  assert.equal((await provenance(ws, result.path)).history?.[0]?.valid, true);
  const other = await workspace({ home: `${ws.home}-other`, vault: ws.vault });
  assert.equal((await provenance(other, result.path)).history?.[0]?.valid, false);
});

test("Plain slotless template saves; a later reflection survives as a separate proposal", async (t) => {
  const { ws } = await fixture(t);
  const template = ws.config.templates.reference;
  assert.ok(template);
  template.body = "{{content}}";
  const first = await capture(ws, source, { reflection: "first", fields: { model: "catalog" } });
  const original = await readFile(join(ws.vault, first.path), "utf8");
  assert.ok(original.includes("## Reflection\nfirst"));
  assert.equal((await readNote(ws, first.path)).meta.model, "catalog");
  const id = await held(capture(ws, source, { reflection: "second" }));
  const restored = await workspace(ws);
  assert.deepEqual(await listDrafts(restored), [{ id, kind: "proposal" }]);
  const data = await readDraft(restored, id);
  assert.ok(data.kind === "capture");
  assert.equal(data.target, first.path);
  assert.equal(data.reflection, "second");
  assert.equal(await readFile(join(ws.vault, first.path), "utf8"), original);
  assert.deepEqual(
    (await readdir(ws.vault, { recursive: true })).filter((p) => p.endsWith(".txt")),
    [first.snapshot],
  );
});

test("Only runtime evidence stamps the saved agent note; leap day and mixed edits round-trip", async (t) => {
  const { ws } = await fixture(t);
  await policy(ws);
  const saved = await capture(ws, source, {
    execution,
    fields: { ...agent, date_created: "2024-02-29" },
  });
  const note = await readNote(ws, saved.path);
  assert.equal(note.meta.model, "actual");
  assert.equal(note.meta.effort, "high");
  assert.equal(note.meta.runtime, "test");
  assert.equal(note.meta.turnId, "t1");
  assert.equal(note.meta.date_created, "2024-02-29");
  const before = await readFile(join(ws.vault, saved.path));
  const after = Buffer.from(before.toString().replace("authorship: agent", "authorship: mixed"));
  assert.equal((await validateEdit(ws, saved.path, { before, after })).meta.created_by, "agent");
  await assert.rejects(
    validateEdit(ws, saved.path, {
      before,
      after: Buffer.from(after.toString().replace("created_by: agent", "created_by: user")),
    }),
    Unconfirmed,
  );
  await assert.rejects(
    validateEdit(ws, saved.path, { before, after: Buffer.from("---\na: [\n---\n") }),
    Unconfirmed,
  );
  const id = await held(
    holdDraft(ws, {
      kind: "edit",
      path: saved.path,
      beforeDigest: note.digest,
      after: after.toString(),
    }),
  );
  assert.equal((await readDraft(ws, id)).kind, "edit");
});

test("Missing facts, bad dates, conflicting stamps and malformed policies never publish", async (t) => {
  const { ws } = await fixture(t);
  await policy(ws);
  for (const change of [
    { date_created: "2026-02-30" },
    { date_modified: "2025-02-29" },
    { model: "fake" },
    { created_by: "" },
    { description: "가".repeat(101) },
    { status: "" },
    { ...agent },
  ])
    await held(capture(ws, source, { fields: { ...fields, ...change } }));
  await held(capture(ws, source, { execution, fields: { ...agent, effort: "low" } }));
  await held(capture(ws, source, { execution, fields: { ...agent, model: "other" } }));
  await assert.rejects(
    capture(ws, source, { execution: { ...execution }, fields: agent }),
    /Unauthorized/,
  );
  await policy(ws, { article: { ...article, body: "---\nbad: [\n---\n{{content}}" } });
  await held(capture(ws, source, { fields }));
  await policy(ws, { article, another: article });
  const id = await held(capture(ws, source, { fields }));
  await writeFile(join(ws.state, "policy.json"), "{");
  await held(capture(ws, source, { template: "article", fields }));
  assert.deepEqual(await readdir(ws.vault, { recursive: true }), []);
  await policy(ws, { article, another: article });
  assert.equal((await resumeDraft(ws, id, { template: "another" })).created, true);
});

test("Secrets, denied paths and linked draft storage leave no draft or vault bytes", async (t) => {
  const { ws } = await fixture(t);
  const initial = await readdir(ws.state, { recursive: true });
  await assert.rejects(capture(ws, source, { reflection: "Bearer test-only" }), /Sensitive/);
  await assert.rejects(capture(ws, { ...source, raw: Buffer.from("password=synthetic") }), /Sensitive/);
  await assert.rejects(capture(ws, source, { fields: { api_key: "synthetic" } }), /Sensitive/);
  await assert.rejects(
    capture(withScope(ws, { project: { exclude: ["Sources"] } }), source),
    /Unauthorized/,
  );
  assert.deepEqual(await readdir(ws.state, { recursive: true }), initial);
  await symlink(ws.vault, join(ws.state, "drafts"));
  await assert.rejects(capture(ws, source), /links/);
  assert.deepEqual(await readdir(ws.vault), []);
});

test("Resume checks current scope, source hash and policy before writing", async (t) => {
  const { ws } = await fixture(t);
  await policy(ws);
  const id = await held(capture(ws, source));
  const narrowed = withScope(ws, { host: { allow: ["Other"] } });
  assert.deepEqual(await listDrafts(narrowed), []);
  await assert.rejects(resumeDraft(narrowed, id, { fields }), /Unauthorized/);
  await writeFile(join(ws.state, "policy.json"), '{"version":1}');
  assert.equal(await held(resumeDraft(ws, id, { fields })), id);
  const data = await readDraft(ws, id);
  assert.ok(data.kind === "capture");
  data.source.raw = Buffer.from("altered").toString("base64");
  await writeFile(join(ws.state, "drafts", `${id}.json`), JSON.stringify(data));
  await policy(ws);
  await assert.rejects(resumeDraft(ws, id), /digest mismatch/);
  assert.deepEqual(await readdir(ws.vault), []);
});
