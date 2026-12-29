import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Chat, converse, restoreChat } from "../src/chat.ts";
import { HeldDraftError, listDrafts } from "../src/drafts.ts";
import { previewEdit } from "../src/history.ts";
import { grantHost, openAccess } from "../src/permissions.ts";
import { exclude, saveProject } from "../src/project.ts";
import { hash } from "../src/safety.ts";
import { cancelSaveTurn, confirmSaveTurn, previewSaveTurn, type SavePreview } from "../src/save-turn.ts";
import { withScope } from "../src/scope.ts";
import { runTask } from "../src/tasks.ts";
import { MAX_NOTE, readNote } from "../src/vault.ts";
import { provider } from "./provider.ts";

const signal = () => AbortSignal.timeout(15000);
const approve = (preview: SavePreview) => ({
  preview,
  interactive: true as const,
  expectedDigest: preview.digest,
});
const quote = "Retrieval tests use spaced intervals.";
const reply = `“${quote}” [1] 모델의 해석입니다.`;
const query = "내 발화\n\n```\n/save\n```";

test("Verification preserves both views and refuses cancellation or changed evidence", async (t) => {
  const f = await provider(t);
  f.behavior.servedModel = "actual-response";
  await writeFile(join(f.ws.vault, "Other.md"), "Retrieval tests never use intervals.");
  f.behavior.answer =
    "supported: Retrieval tests use intervals [1]\ncontradicted: Retrieval tests use intervals [2]";
  const answer = await runTask(f.ws, "verify", "Retrieval tests", { signal: signal() });
  assert.deepEqual(
    answer.claims?.map((c) => c.verdict),
    ["supported", "contradicted"],
  );
  assert.equal(new Set(answer.claims?.flatMap((c) => c.references.map((r) => r.path))).size, 2);
  const initial = await readdir(f.ws.vault);
  const preview = await previewSaveTurn(f.ws, answer);
  cancelSaveTurn(preview);
  await assert.rejects(confirmSaveTurn(f.ws, answer, approve(preview)));
  const next = await previewSaveTurn(f.ws, answer);
  await writeFile(join(f.ws.vault, "Other.md"), "changed");
  await assert.rejects(confirmSaveTurn(f.ws, answer, approve(next)));
  assert.deepEqual(await readdir(f.ws.vault), initial);
});

for (const mode of ["answer", "expired"])
  test(`Verification rejects evidence changed during provider ${mode}`, async (t) => {
    const { ws, behavior, requests } = await provider(t);
    behavior.mode = mode;
    behavior.answer = "supported: Retrieval tests use intervals [1]";
    behavior.onStart = () => {
      writeFileSync(join(ws.vault, "Evidence.md"), "Retrieval tests do not use intervals.");
    };
    await assert.rejects(
      runTask(ws, "verify", "Retrieval tests", {
        signal: signal(),
        onModelFailure: () => assert.fail("Changed evidence must not be shown as a fallback"),
      }),
      /evidence changed/i,
    );
    assert.equal(requests.length, 1);
  });

test("Verification rejects a captured excerpt changed before the provider request", async (t) => {
  const { ws, requests } = await provider(t);
  await assert.rejects(
    runTask(ws, "verify", "Retrieval tests", {
      signal: signal(),
      onProgress(stage) {
        if (stage === "Reading evidence")
          writeFileSync(join(ws.vault, "Evidence.md"), "Retrieval tests do not use intervals.");
      },
    }),
    /evidence changed/i,
  );
  assert.equal(requests.length, 0);
});

test("Verification rejects a revoked graph route even when the source is still authorized", async (t) => {
  const { ws, behavior, requests } = await provider(t);
  await writeFile(join(ws.vault, "Anchor.md"), "routeanchor\n\n[[Evidence]]");
  const exclude: string[] = [];
  const scoped = withScope(ws, () => ({ policy: { exclude } }));
  behavior.answer = "supported: Retrieval tests use intervals [1]";
  behavior.onStart = () => {
    exclude.push("Anchor.md");
  };
  await assert.rejects(
    runTask(scoped, "verify", "routeanchor", { signal: signal(), searchMode: "graph" }),
    /evidence changed/i,
  );
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests[0]?.messages), /Retrieval tests use spaced intervals/);
});

async function conversation(t: TestContext) {
  const f = await provider(t, { reasoning: true });
  f.behavior.mode = "search";
  f.behavior.servedModel = "actual-response";
  f.behavior.answer = reply;
  const chat: Chat = { turns: [] };
  const turn = await converse(f.ws, chat, query, { signal: signal(), thinking: "high" });
  assert.ok(chat.id && chat.file && turn.turnId);
  return { ...f, chat, id: chat.id, file: chat.file, turnId: turn.turnId };
}

test("Live preview and selected restored turn save exact speech, quote, interpretation and served execution", async (t) => {
  const { ws, chat, id, turnId, behavior } = await conversation(t);
  const first = await previewSaveTurn(ws, { chat });
  assert.equal(first.userText, query);
  assert.equal(first.interpretation, reply);
  assert.deepEqual(first.quotes, [
    {
      id: 1,
      text: quote,
      path: "Evidence.md",
      line: 3,
      digest: hash(await readFile(join(ws.vault, "Evidence.md"))),
    },
  ]);
  behavior.answer = "another reply";
  await converse(ws, chat, "another message", { signal: signal() });
  const input = { chat: await restoreChat(ws, id, signal()), turnId };
  const preview = await previewSaveTurn(ws, input);
  assert.deepEqual(preview, first);
  assert.deepEqual(await listDrafts(ws), []);
  const saved = await confirmSaveTurn(ws, input, approve(preview));
  assert.equal(saved.status, "published");
  const bytes = await readFile(join(ws.vault, saved.snapshot), "utf8");
  assert.equal(bytes, preview.content);
  assert.ok(bytes.includes(query) && bytes.includes(reply) && bytes.includes(`\n${quote}\n`));
  assert.doesNotMatch(bytes, /another reply|PRIVATE_PASSAGE/);
  const note = await readNote(ws, saved.path);
  assert.equal(note.meta.model, "actual-response");
  assert.equal(note.meta.turnId, turnId);
  assert.equal(note.meta.effort, "high");
  assert.equal(note.meta.authorship, "mixed");
  const markdown = await readFile(join(ws.vault, saved.path), "utf8");
  await assert.rejects(
    previewEdit(ws, saved.path, markdown.replace(query, "replacement"), { allowBody: true }),
    /protected/,
  );
});

test("Only the original in-memory composition can publish; legacy profile and task log stay intact", async (t) => {
  const { ws, behavior } = await provider(t);
  const profile = join(ws.home, "skills/compose.md");
  await writeFile(profile, "existing skill");
  behavior.servedModel = "served-compose";
  behavior.answer = reply;
  const raw = "  retrieval  \n";
  const answer = await runTask(ws, "compose", raw, { signal: signal() });
  const preview = await previewSaveTurn(ws, answer);
  assert.equal(preview.userText, raw);
  assert.equal(preview.quotes[0]?.text, quote);
  assert.doesNotMatch(JSON.stringify(answer), /served-compose/);
  const folder = join(ws.state, "sessions");
  for (const name of await readdir(folder))
    assert.doesNotMatch(await readFile(join(folder, name), "utf8"), /served-compose|모델의 해석/);
  await assert.rejects(previewSaveTurn(ws, structuredClone(answer)), /unavailable/);
  await assert.rejects(previewSaveTurn({ ...ws }, answer), /unavailable/);
  const save = confirmSaveTurn(ws, answer, approve(preview));
  await assert.rejects(confirmSaveTurn(ws, answer, approve(preview)), /confirm/);
  const receipt = await save;
  assert.equal((await readNote(ws, receipt.path)).meta.model, "served-compose");
  assert.ok((await readFile(join(ws.vault, receipt.snapshot), "utf8")).includes(raw));
  assert.equal(await readFile(profile, "utf8"), "existing skill");
});

test("Changed whitespace, short invented quotes and unsupported links never become sourced", async (t) => {
  const { ws, behavior } = await provider(t);
  behavior.servedModel = "verified-response";
  const before = await readdir(ws.vault);
  for (const text of ["“Retrieval  tests use spaced intervals.”", "“거짓”", "[[invented]]"]) {
    behavior.answer = `${text} [1]`;
    const answer = await runTask(ws, "compose", "retrieval", { signal: signal() });
    const preview = await previewSaveTurn(ws, answer);
    assert.equal(preview.model, "verified-response");
    assert.equal(preview.status, "unverified");
    assert.deepEqual(preview.quotes, []);
    await assert.rejects(confirmSaveTurn(ws, answer, approve(preview)), /confirm/);
  }
  assert.deepEqual(await readdir(ws.vault), before);
  assert.deepEqual(await listDrafts(ws), []);
});

test("A multiline quotation cannot replace original CRLF bytes with LF", async (t) => {
  const { ws, behavior } = await provider(t);
  await writeFile(join(ws.vault, "Evidence.md"), "# Test\r\n\r\nretrieval one\r\ntwo");
  behavior.servedModel = "served";
  behavior.answer = "> retrieval one\n> two [1]";
  const answer = await runTask(ws, "compose", "retrieval", { signal: signal() });
  assert.equal(answer.items[0]?.end, 4);
  const preview = await previewSaveTurn(ws, answer);
  assert.equal(preview.status, "unverified");
  assert.deepEqual(preview.quotes, []);
});

test("Cancel, forged approval, digest mismatch, modified answer and missing conversation fail closed", async (t) => {
  const { ws, chat, file } = await conversation(t);
  const input = { chat };
  const before = await readdir(ws.vault);
  const cancelled = await previewSaveTurn(ws, input);
  cancelSaveTurn(cancelled);
  await assert.rejects(confirmSaveTurn(ws, input, approve(cancelled)), /confirm/);
  const preview = await previewSaveTurn(ws, input);
  await assert.rejects(confirmSaveTurn(ws, input, approve({ ...preview })), /confirm/);
  await assert.rejects(
    confirmSaveTurn(ws, input, { ...approve(preview), expectedDigest: "wrong" }),
    /confirm/,
  );
  const pending = await previewSaveTurn(ws, input);
  await unlink(file);
  await assert.rejects(confirmSaveTurn(ws, input, approve(pending)), /conversation/);
  const answer = await runTask(ws, "compose", "retrieval", { signal: signal() });
  const original = await previewSaveTurn(ws, answer);
  answer.summary = "fake [1]";
  await assert.rejects(confirmSaveTurn(ws, answer, approve(original)), /changed/);
  assert.deepEqual(await readdir(ws.vault), before);
  assert.deepEqual(await listDrafts(ws), []);
});

test("Changing uncited bytes or removing the original file blocks confirmation", async (t) => {
  const { ws, chat } = await conversation(t);
  const preview = await previewSaveTurn(ws, { chat });
  const file = join(ws.vault, "Evidence.md");
  await writeFile(file, `${await readFile(file, "utf8")}\n`);
  await assert.rejects(confirmSaveTurn(ws, { chat }, approve(preview)), /unavailable/);
  await unlink(file);
  await assert.rejects(previewSaveTurn(ws, { chat }), /unavailable/);
  assert.deepEqual(await readdir(ws.vault), ["AGENTS.md"]);
});

test("Project-only destinations, project switches, host grants and revocation cannot widen save rights", async (t) => {
  const { ws, behavior } = await provider(t);
  await saveProject(ws, { name: "A" });
  await saveProject(ws, { name: "B" });
  const project = "A";
  const access = await openAccess(ws, { project });
  const chat: Chat = { turns: [] };
  behavior.servedModel = "local-response";
  behavior.answer = "local interpretation";
  await converse(access.ws, chat, query, { signal: signal() });
  await assert.rejects(previewSaveTurn(access.ws, { chat }, { project: "B" }), /project/);
  await grantHost(ws, "code", { project });
  const host = await openAccess(ws, { host: "code" });
  await assert.rejects(previewSaveTurn(host.ws, { chat }, { project }), /fixed approval/);
  const preview = await previewSaveTurn(access.ws, { chat }, { project });
  assert.equal(preview.status, "ready");
  await exclude(ws, project, { path: "Sources" });
  await assert.rejects(
    confirmSaveTurn(access.ws, { chat }, { ...approve(preview), project }),
    /Unauthorized/,
  );
  behavior.answer = reply;
  const answer = await runTask(ws, "compose", "retrieval", { signal: signal(), project });
  const draft = await previewSaveTurn(ws, answer, { project });
  assert.equal(draft.status, "ready");
  await exclude(ws, project, { path: "Evidence.md" });
  await assert.rejects(confirmSaveTurn(ws, answer, { ...approve(draft), project }), /changed|project/);
  assert.deepEqual(await listDrafts(ws), []);
});

test("Redacted model output is not a savable original", async (t) => {
  const { ws, behavior } = await provider(t);
  behavior.answer = "password=synthetic-value [1]";
  const answer = await runTask(ws, "compose", "retrieval", { signal: signal() });
  await assert.rejects(previewSaveTurn(ws, answer), /redacted/);
  assert.deepEqual(await listDrafts(ws), []);
});

test("An explicitly identical response model survives restore and publication", async (t) => {
  const { ws, behavior, requests } = await provider(t);
  behavior.answer = "Same model answer";
  behavior.servedModel = "fixture";
  const chat: Chat = { turns: [] };
  const turn = await converse(ws, chat, query, { signal: signal() });
  assert.equal(requests[0]?.model, "fixture");
  assert.equal(turn.reply.responseModel, "fixture");
  assert.equal(turn.execution?.servedModel, "fixture");
  assert.ok(chat.id);
  const input = { chat: await restoreChat(ws, chat.id, signal()) };
  const preview = await previewSaveTurn(ws, input);
  assert.equal(preview.status, "ready");
  const saved = await confirmSaveTurn(ws, input, approve(preview));
  assert.equal((await readNote(ws, saved.path)).meta.model, "fixture");
});

test("An answer without a model cannot inherit the tool response model", async (t) => {
  const { ws, behavior, requests } = await provider(t);
  behavior.mode = "search";
  behavior.onStart = () => {
    if (requests.length === 2) Reflect.deleteProperty(behavior, "servedModel");
  };
  const chat: Chat = { turns: [] };
  const turn = await converse(ws, chat, query, { signal: signal() });
  assert.equal(requests.length, 2);
  assert.equal(turn.reply.responseModel, undefined);
  assert.equal(turn.execution?.servedModel, undefined);
  const preview = await previewSaveTurn(ws, { chat });
  assert.equal(preview.status, "unverified");
  await assert.rejects(confirmSaveTurn(ws, { chat }, approve(preview)), /confirm/);
});

test("A missing served ID never defaults to the requested model", async (t) => {
  const { ws, behavior } = await provider(t);
  behavior.servedModel = "";
  const answer = await runTask(ws, "compose", "retrieval", { signal: signal() });
  const preview = await previewSaveTurn(ws, answer);
  assert.equal(preview.model, undefined);
  assert.equal(preview.status, "unverified");
  await assert.rejects(confirmSaveTurn(ws, answer, approve(preview)), /confirm/);
  assert.deepEqual(await listDrafts(ws), []);
});

test("Partial search in a project keeps coverage visible without inventing a quotation", async (t) => {
  const { ws, behavior } = await provider(t);
  await writeFile(join(ws.vault, "Large.md"), Buffer.alloc(MAX_NOTE + 1));
  const project = "local";
  await saveProject(ws, { name: project });
  const access = await openAccess(ws, { project });
  behavior.mode = "search";
  behavior.servedModel = "served-local";
  const chat: Chat = { turns: [] };
  await converse(access.ws, chat, query, { signal: signal() });
  const preview = await previewSaveTurn(access.ws, { chat }, { project });
  assert.equal(preview.partial, true);
  assert.deepEqual(preview.quotes, []);
  assert.equal(preview.references[0]?.path, "Evidence.md");
  const receipt = await confirmSaveTurn(access.ws, { chat }, { ...approve(preview), project });
  assert.match(await readFile(join(ws.vault, receipt.path), "utf8"), /coverage may be incomplete/);
});

test("Policy changes invalidate approval and missing required fields stay held, never published", async (t) => {
  const { ws, chat } = await conversation(t);
  const preview = await previewSaveTurn(ws, { chat });
  const before = await readdir(ws.vault);
  await writeFile(
    join(ws.state, "policy.json"),
    JSON.stringify({
      version: 1,
      capture: {
        mode: "ataraxia",
        templates: { note: { folder: "Notes", tags: ["note"], type: "note", requireStatus: true } },
      },
    }),
    { mode: 0o600 },
  );
  await assert.rejects(confirmSaveTurn(ws, { chat }, approve(preview)), /changed/);
  const reviewed = await previewSaveTurn(ws, { chat });
  await assert.rejects(confirmSaveTurn(ws, { chat }, approve(reviewed)), HeldDraftError);
  assert.equal((await listDrafts(ws)).length, 1);
  assert.deepEqual(await readdir(ws.vault), before);
});
