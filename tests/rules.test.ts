import assert from "node:assert/strict";
import fs, { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { audit } from "../src/audit.ts";
import { capture, resumeDraft, textSource } from "../src/capture.ts";
import { HeldDraftError } from "../src/drafts.ts";
import { capturePolicy, validateEdit } from "../src/policy.ts";
import { auditPage } from "../src/terminal/views.ts";
import { buildIndex, readNote } from "../src/vault.ts";
import { fixture } from "./fixture.ts";

test("vault rules require a rating and preserve edited status and unknown fields", async (t) => {
  const { ws } = await fixture(t);
  ws.config.knowledge = { directory: "Forms", rules: "rules.yaml" };
  await mkdir(join(ws.vault, "Forms"));
  await writeFile(
    join(ws.vault, "Forms/book.md"),
    "---\nstatus: 읽는 중\naliases: [B]\ncssclasses: [wide]\ntags: [book]\nfinished: false\nday: 2025-01-01\nwhen: 2025-01-01T12:30\nextra: untouched\n---\n{{content}}",
  );
  await writeFile(
    join(ws.vault, "rules.yaml"),
    `types: {status: Text, rating: Number, finished: Checkbox, day: Date, when: DateTime}
templates:
  book:
    folder: Books
    properties:
      status: {allowed: [읽는 중, 읽음]}
      rating: {required: true, min: 1, max: 5}
`,
  );
  const src = textSource("Book", "body");
  await assert.rejects(capture(ws, src, { template: "book" }), /rating/);
  const { path } = await capture(ws, src, { template: "book", fields: { rating: 4 } });
  const before = await readFile(join(ws.vault, path));
  assert.equal((await readNote(ws, path)).meta.status, "읽는 중");
  const after = Buffer.from(`${before.toString().replace("읽는 중", "읽음")}quote`);
  const note = await validateEdit(ws, path, { before, after });
  assert.equal(note.meta.status, "읽음");
  assert.equal(note.meta.extra, "untouched");
  assert.deepEqual(note.tags, ["book"]);
  await assert.rejects(
    validateEdit(ws, path, {
      before,
      after: Buffer.from(after.toString().replace("rating: 4", "rating: 9")),
    }),
  );
  assert.deepEqual(await readFile(join(ws.vault, path)), before);
});
test("rules do not follow links or affect another vault", async (t) => {
  const { ws, root } = await fixture(t);
  const other = await fixture(t);
  ws.config.knowledge = { directory: "Forms", rules: "rules.yaml" };
  await symlink(join(root, "outside"), join(ws.vault, "rules.yaml"));
  await assert.rejects(capturePolicy(ws));
  assert.equal(await capturePolicy(other.ws), undefined);
});

test("empty rating asks for input, stale rules block recovery and invalid defaults are distinct", async (t) => {
  const { ws } = await fixture(t);
  ws.config.knowledge = { directory: "Forms", rules: "rules.yaml" };
  await mkdir(join(ws.vault, "Forms"));
  const file = join(ws.vault, "rules.yaml");
  const yaml =
    "types: {rating: Number, status: Text}\ntemplates: {book: {folder: Books, properties: {rating: {required: true}, status: {allowed: [reading, finished]}}}}";
  await writeFile(file, yaml);
  await writeFile(join(ws.vault, "Forms/book.md"), "---\nrating:\nstatus: reading\n---\n{{content}}");
  const input = textSource("Title", "Content");
  const draft = await capture(ws, input).catch((e) => e);
  assert.ok(draft instanceof HeldDraftError);
  assert.match(draft.message, /rating/);
  await writeFile(join(ws.vault, "Evidence.md"), "Evidence");
  const index = await buildIndex(ws);
  assert.equal(index.search("Evidence").length, 1);
  await writeFile(file, yaml.replace("reading, ", ""));
  assert.throws(() => index.search("Evidence"), /changed/);
  await assert.rejects(resumeDraft(ws, draft.draftId, { fields: { rating: 3 } }), /changed/);
  await assert.rejects(
    capture(ws, input, { fields: { rating: 3, status: "finished" } }),
    /Forms\/book\.md.*default conflict: status/,
  );
  await mkdir(join(ws.vault, "Books"));
  await writeFile(
    join(ws.vault, "Books/one.md"),
    "---\ntemplate: book\nstatus: finished\nrating: 3\n---\nkept",
  );
  const report = await audit(ws);
  const findings = report.items.find((item) => item.path === "Books/one.md")?.findings;
  assert.ok(findings?.some((f) => f.reason === "default-conflict" && f.value === "reading"));
  assert.ok(!findings?.some((f) => f.reason === "range"));
  const page = auditPage(report, [], (_, en) => en);
  assert.match(
    page.rows?.find((row) => row.label === "Books/one.md")?.detail ?? "",
    /Forms\/book\.md.*status: default-conflict/,
  );
  for (const field of ["tags: 42", "status: {nested: true}"]) {
    await writeFile(join(ws.vault, "Forms/book.md"), `---\n${field}\n---\n{{content}}`);
    await assert.rejects(capture(ws, input), /Forms\/book\.md: Malformed template frontmatter/);
    assert.deepEqual(await readdir(join(ws.vault, "Books")), ["one.md"]);
  }
});

test("evidence changed after draft approval blocks publication", async (t) => {
  const { ws } = await fixture(t);
  ws.config.knowledge = { directory: "Forms", rules: "rules.yaml" };
  const rulesFile = join(ws.vault, "rules.yaml");
  const evidencePath = "Evidence.md";
  const evidenceFile = join(ws.vault, evidencePath);
  await mkdir(join(ws.vault, "Forms"));
  await writeFile(join(ws.vault, "Forms/book.md"), "{{content}}");
  await writeFile(
    rulesFile,
    "types: {rating: Number}\ntemplates: {book: {folder: Books, properties: {rating: {required: true}}}}",
  );
  await writeFile(evidenceFile, "Verified evidence");
  const digest = (await readNote(ws, evidencePath)).digest;
  const draft = await capture(ws, textSource("Title", "Content"), {
    evidence: [{ path: evidencePath, digest }],
  }).catch((error) => error);
  assert.ok(draft instanceof HeldDraftError);
  assert.match(draft.message, /rating/);

  const temporaryPrefix = join(ws.vault, "Books", ".ata-");
  const open = fs.open;
  const race = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const [path, flags] = args;
    if (typeof path === "string" && path.startsWith(temporaryPrefix) && flags === "wx")
      await writeFile(evidenceFile, "Changed evidence");
    return open(...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      resumeDraft(ws, draft.draftId, { fields: { rating: 3 } }),
      /Verification source changed/,
    );
  } finally {
    race.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(evidenceFile, "utf8"), "Changed evidence");
  assert.deepEqual(await readdir(join(ws.vault, "Books")), []);
});
