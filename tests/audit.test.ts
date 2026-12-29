import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { audit, formatFindings, watchAudit } from "../src/audit.ts";
import { capture, textSource } from "../src/capture.ts";
import { withScope } from "../src/scope.ts";
import { MAX_NOTE } from "../src/vault.ts";
import { fixture } from "./fixture.ts";

test("lint rechecks template impact, deleted links and revoked targets without rewriting", async (t) => {
  const { ws } = await fixture(t);
  ws.config.knowledge = { directory: "Forms", rules: "rules.yaml" };
  await mkdir(join(ws.vault, "Forms"));
  const form = join(ws.vault, "Forms/book.md");
  await writeFile(form, "{{content}}");
  await writeFile(
    join(ws.vault, "rules.yaml"),
    "types: {rating: Number}\ntemplates: {book: {folder: Books, properties: {rating: {required: true}}}}",
  );
  const body = "---\ntemplate: book\n---\n[[B]]";
  const a = join(ws.vault, "A.md");
  await writeFile(a, body);
  await writeFile(join(ws.vault, "B.md"), "target");
  const report = await audit(ws);
  assert.equal(report.items.length, 2);
  assert.deepEqual(
    report.items.find((x) => x.path === "A.md")?.findings?.map((x) => x.reason),
    ["location", "required"],
  );
  await writeFile(form, "# changed\n{{content}}");
  await audit(withScope(ws, { host: { exclude: ["A.md"] } }));
  await audit(ws, undefined, { watching: true });
  const changed = await audit(ws);
  const affected = changed.items.find((x) => x.path === "A.md");
  assert.ok(affected);
  assert.ok(affected.findings?.some((x) => x.reason === "template-changed" && x.path === "A.md"));
  assert.match(formatFindings(affected), /Forms\/book\.md: template: template-changed/);
  const limited = await audit(withScope(ws, { host: { exclude: ["B.md"] } }));
  assert.ok(!limited.items.some((x) => x.path === "B.md"));
  await rm(join(ws.vault, "B.md"));
  assert.ok(
    (await audit(ws)).items
      .find((x) => x.path === "A.md")
      ?.findings?.some((x) => x.reason === "broken-link"),
  );
  assert.equal(await readFile(a, "utf8"), body);
});

test("standalone metadata refuses forged authors and reports broken rule locations", async (t) => {
  const { ws } = await fixture(t);
  ws.config.knowledge = { directory: "Forms", rules: "rules.yaml" };
  await mkdir(join(ws.vault, "Forms"));
  await writeFile(join(ws.vault, "Forms/book.md"), "{{content}}");
  await writeFile(join(ws.vault, "rules.yaml"), "types: {}\ntemplates: {book: {folder: Books}}");
  await assert.rejects(
    capture(ws, textSource("Book", "original"), {
      fields: { created_by: "agent", authorship: "agent" },
    }),
    /attribution/,
  );

  for (const [yaml, location] of [
    ["types: [", /rules\.yaml:\d+:\d+/],
    ["types: {tags: Number}\ntemplates: {}", /rules\.yaml: types\.tags/],
    [
      "types: {rating: Number}\ntemplates: {book: {folder: Books, properties: {rating: {min: 5, max: 1}}}}",
      /rules\.yaml: templates\.book\.properties\.rating/,
    ],
  ] as const) {
    await writeFile(join(ws.vault, "rules.yaml"), yaml);
    assert.match((await audit(ws)).policyError ?? "", location);
    await assert.rejects(capture(ws, textSource("Book", "other")), location);
  }
});

test("live audit inspects startup and a subsequent uncommitted external write", {
  timeout: 10000,
}, async (t) => {
  const { ws } = await fixture(t);
  const file = join(ws.vault, "live.md");
  await writeFile(file, "baseline");
  const stop = new AbortController();
  t.after(() => stop.abort());
  const changes: string[] = [];
  await watchAudit(
    ws,
    async ({ items }) => {
      const change = items[0]?.change;
      if (!change || change === "unchanged") return;
      changes.push(change);
      if (change === "new") await writeFile(file, "edited");
      else stop.abort();
    },
    AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
  );
  assert.deepEqual(changes, ["new", "external"]);
});

test("watcher retains a new directory and subsequent note while the preceding report is busy", async (t) => {
  const { ws } = await fixture(t);
  const stop = new AbortController();
  const dir = join(ws.vault, "Raw");
  const file = join(dir, "new.md");
  const changes: string[] = [];
  let started = false;
  await watchAudit(
    ws,
    async ({ items }) => {
      if (!started) {
        started = true;
        await mkdir(dir);
        await writeFile(file, "first");
        return;
      }
      const change = items.find((item) => item.path === "Raw/new.md")?.change;
      if (change === "new") {
        changes.push(change);
        await writeFile(file, "outside");
      } else if (change === "external") {
        changes.push(change);
        stop.abort();
      }
    },
    AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
  );
  assert.deepEqual(changes, ["new", "external"]);
});

test("startup audit distinguishes malformed, unreadable, excluded and template notes without copying bodies", async (t) => {
  const { ws } = await fixture(t);
  const malformed = "---\nbroken: [\n---\nprivate marker";
  const file = join(ws.vault, "Bad.md");
  await writeFile(file, malformed);
  await writeFile(join(ws.vault, "Oversize.md"), Buffer.alloc(MAX_NOTE + 1));
  await writeFile(join(ws.vault, "omit.md"), "private marker");
  await mkdir(join(ws.vault, "02 Templates"));
  await writeFile(join(ws.vault, "02 Templates", "template.md"), malformed);
  await writeFile(join(ws.vault, "article.template.md"), malformed);
  const report = await audit(withScope(ws, { project: { exclude: ["omit.md"] } }));
  assert.deepEqual(
    report.items.sort((a, b) => a.path.localeCompare(b.path)),
    [
      { path: "Bad.md", change: "new", status: "parse-error" },
      { path: "Oversize.md", change: "unknown", status: "unverifiable" },
    ],
  );
  assert.equal(report.excluded, 3);
  assert.equal(report.incomplete, 2);
  assert.equal(await readFile(file, "utf8"), malformed);
  assert.doesNotMatch(await readFile(join(ws.state, "note-audit.json"), "utf8"), /private marker|omit/);
});

test("a scoped audit or watch keeps the baseline of notes it cannot see", async (t) => {
  const { ws } = await fixture(t);
  const write = (path: string, text: string) => writeFile(join(ws.vault, path), text);
  for (const folder of ["Work", "Home"]) await mkdir(join(ws.vault, folder));
  for (const path of ["Work/A.md", "Home/B.md", "Home/C.md"]) await write(path, "first");
  await audit(ws);
  await write("Work/A.md", "second");
  await write("Home/B.md", "second");
  await rm(join(ws.vault, "Home/C.md"));
  await write("Home/D.md", "unseen");

  const work = withScope(ws, { project: { allow: ["Work"] } });
  assert.deepEqual((await audit(work)).items, [{ path: "Work/A.md", change: "external", status: "ok" }]);
  const stop = new AbortController();
  const seen: string[] = [];
  await watchAudit(
    work,
    ({ items }) => {
      seen.push(...items.map((i) => `${i.path} ${i.change}`));
      stop.abort();
    },
    AbortSignal.any([stop.signal, AbortSignal.timeout(8000)]),
  );
  assert.deepEqual(seen, ["Work/A.md unchanged"]);

  const changes = async () => Object.fromEntries((await audit(ws)).items.map((i) => [i.path, i.change]));
  assert.deepEqual(await changes(), {
    "Work/A.md": "unchanged",
    "Home/B.md": "external",
    "Home/C.md": "missing",
    "Home/D.md": "new",
  });
  assert.equal((await changes())["Home/C.md"], undefined);
});

test("audit detects uncommitted external edits even before first scan and tracks later deletion", async (t) => {
  const { ws } = await fixture(t);
  const { path } = await capture(ws, textSource("audit", "first"));
  const file = join(ws.vault, path);
  await writeFile(file, "another Mac");
  assert.deepEqual((await audit(ws)).items, [{ path, change: "external", status: "ok" }]);
  assert.equal((await audit(ws)).items[0]?.change, "unchanged");
  await rm(file);
  assert.deepEqual((await audit(ws)).items, [{ path, change: "missing", status: "missing" }]);
});
