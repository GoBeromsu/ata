import assert from "node:assert/strict";
import { link, mkdir, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { capture, provenance, textSource } from "../src/capture.ts";
import { configText, initialize, parseConfig, workspace } from "../src/config.ts";
import {
  decide,
  instructions,
  interviewText,
  pending,
  profileText,
  propose,
  revise,
} from "../src/profile.ts";
import { clean, hash, publicUrl, redact } from "../src/safety.ts";
import { buildIndex, citation, markdownPaths, passage, readNote } from "../src/vault.ts";
import { fixture } from "./fixture.ts";

test("Natural questions retrieve the matching paragraph with a reproducible original line", async (t) => {
  const { ws } = await fixture(t);
  const notes: Record<string, string> = {
    "질문.md":
      "---\ntitle: 검색 품질의 기준\ntags: [회고, 읽기]\nsource: https://example.org/reading\n---\n# 기록\n\n## 지난주 실험\n\n검색 품질의 핵심은 인용의 신뢰도다. [[원문]]\n\n세 번째 단락.",
    "Recall.MD":
      "# Spacing\n\nRetrieval practice beats rereading in the delayed quiz.\n\nAdditional text.",
    "Decisions.md": "---\ntags: product\n---\n# Decisions\n\nThe calibration threshold is 0.87.",
    "Weather.md": "# Weather\n\nHeavy rain is expected on Thursday.",
    "Broken.md": "---\nproblem: [\n---\n\nRobust parsing works.",
    "private.txt": "out of scope",
  };
  for (const [file, text] of Object.entries(notes)) await writeFile(join(ws.vault, file), text);
  const index = await buildIndex(ws);
  assert.equal(index.notes, 5);
  const queries = [
    ["검색 품질의 기준은 뭐야?", "질문.md", 10],
    ["신뢰도를 알려줘", "질문.md", 10],
    ["what is retrieval practice?", "Recall.MD", 3],
    ["calibration", "Decisions.md", 6],
    ["product", "Decisions.md", 6],
    ["When is heavy rain expected?", "Weather.md", 3],
    ["robust parsing", "Broken.md", 5],
  ] as const;
  for (const [q, path, line] of queries) {
    const best = index.search(q)[0];
    assert.equal(best?.path, path, q);
    assert.equal(best.line, line, q);
    assert.equal(best.text, passage(await readNote(ws, path), best.line, 1).text);
  }
  const match = index.search("신뢰도")[0];
  assert.ok(match);
  assert.equal(citation(match), "질문.md:10 · https://example.org/reading");
  assert.equal(index.search("definitelynotaword").length, 0);
  const aborted = AbortSignal.abort();
  await assert.rejects(buildIndex(ws, aborted), { name: "AbortError" });
});

test("Reader excludes hidden and traversed paths, symbolic links, hard links and the profile", async (t) => {
  const { root, ws } = await fixture(t);
  const outside = join(root, "private.md");
  await writeFile(outside, "private");
  await writeFile(join(ws.vault, ".hidden.md"), "private");
  await symlink(outside, join(ws.vault, "link.md"));
  await symlink(ws.home, join(ws.vault, "link-folder"));
  await link(outside, join(ws.vault, "hard.md"));
  for (const p of [
    outside,
    "../private.md",
    "link.md",
    "link-folder/USER.md",
    "hard.md",
    ".hidden.md",
    "a/../../private.md",
    "./ok.md",
    "NUL.txt",
    String.raw`foo\..\private.md`,
  ])
    await assert.rejects(readNote(ws, p));
  assert.equal((await buildIndex(ws)).notes, 0);
  await assert.rejects(workspace({ vault: root }), /outside/);
  await symlink(root, join(ws.vault, "Sources"));
  await assert.rejects(capture(ws, textSource("Unsafe", "this should not escape")), /link/);
});

test("Capture retains exact original bytes, validates metadata and handles moved notes and later versions", async (t) => {
  const { ws } = await fixture(t);
  const url = "https://example.org/original?utm_source=demo#ref";
  const input = textSource("인용: #1\n---", "원문 {{preserved}}  \r\n<evidence> & 메모 \n", url);
  const first = await capture(ws, input, {
    reflection: "내 의견",
    fields: { priority: 3, axes: ["책", "평가"] },
  });
  assert.ok(first.created);
  assert.deepEqual(await readFile(join(ws.vault, first.snapshot)), input.raw);
  const note = await readNote(ws, first.path);
  assert.equal(note.meta.sha256, hash(input.raw));
  assert.equal(note.meta.priority, 3);
  assert.equal(note.source, url);
  assert.equal(note.title, "인용: #1 ---");
  assert.deepEqual(note.meta.axes, ["책", "평가"]);
  assert.match(note.lines.join("\n"), /원문 \{\{preserved\}\}/);
  assert.match(note.lines.join("\n"), /## My notes\n내 의견/);
  await rename(join(ws.vault, first.path), join(ws.vault, "Moved.md"));
  const retry = await capture(
    ws,
    { ...input, title: "New", url: "https://example.org/original" },
    { template: "idea" },
  );
  assert.equal(retry.created, false);
  assert.equal(retry.path, "Moved.md");
  const changed = await capture(ws, textSource("인용", "두 번째 버전", url));
  assert.equal(changed.previous, first.sha256);
  assert.notEqual(changed.path, first.path);
  const info = await provenance(ws, "Moved.md");
  assert.equal(info.history?.length, 2);
  assert.ok(info.history?.every((v) => v.valid));
  await writeFile(join(ws.vault, first.snapshot), "altered");
  assert.equal(
    (await provenance(ws, "Moved.md")).history?.some((v) => !v.valid),
    true,
  );
  await assert.rejects(capture(ws, input), /damaged/);
});

test("Parallel requests publish once and an uncommitted snapshot is recoverable", async (t) => {
  const { ws } = await fixture(t);
  const src = textSource("Original", "Same content");
  const digest = hash(src.raw);
  const folder = join(ws.vault, ".ata/sources", digest);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, `${digest}.txt`), src.raw);
  const results = await Promise.all(
    ["First", "Second", "Third", "Last"].map((title) => capture(ws, { ...src, title })),
  );
  assert.equal(results.filter((x) => x.created).length, 1);
  assert.equal(new Set(results.map((x) => x.path)).size, 1);
  const paths = [];
  for await (const path of markdownPaths(ws)) paths.push(path);
  assert.equal(paths.length, 1);
  await assert.rejects(capture(ws, textSource("Stopped", "no"), {}, AbortSignal.abort()), {
    name: "AbortError",
  });
  assert.equal((await readdir(join(ws.vault, "Sources"))).length, 1);
});

test("Template validation fails before mutation, and a custom template can rearrange the body", async (t) => {
  const { ws } = await fixture(t);
  const src = textSource("Title", "Proof");
  const initial = await configText(ws.home);
  for (const yaml of [
    initial.replace("Sources", "../out"),
    initial.replace("kind: reference", "sha256: override"),
    initial.replace("{{content}}", "{{secret}}"),
    "bad: [",
    "version: 2",
    initial.replace("{{content}}", "{{> partial}}"),
  ]) {
    assert.throws(() => parseConfig(yaml));
  }
  await assert.rejects(capture(ws, src, { template: "constructor" }));
  await assert.rejects(capture(ws, src, { fields: { title: "override" } }));
  assert.deepEqual(await readdir(ws.vault), []);
  ws.config = parseConfig(initial.replace("Ideas", "Catalog/Work").replace("## Evidence", "## 원문"));
  const result = await capture(ws, src, { template: "idea", reflection: "Comment" });
  assert.ok(result.path.startsWith("Catalog/Work/"));
  assert.match((await readNote(ws, result.path)).lines.join("\n"), /Comment\n\n## 원문\nProof/);
});

test("Explicit preferences and scoped, reversible memory never load from an untrusted vault", async (t) => {
  const { ws, root } = await fixture(t);
  await writeFile(join(ws.vault, "AGENTS.md"), "intruder");
  await writeFile(join(ws.home, "SOUL.md"), "My own voice");
  await initialize(ws);
  const initial = await instructions(ws, "ask");
  assert.match(initial, /My own voice/);
  assert.doesNotMatch(initial, /intruder/);
  const answers = interviewText(["짧고 정확하게", "", "", "product"]);
  await revise(ws, "USER.md", answers);
  assert.match(await instructions(ws, "ask"), /짧고 정확하게/);
  await revise(ws, "USER.md");
  assert.equal(await instructions(ws, "ask"), initial);
  const id = await propose(ws, "Use tables for costs");
  assert.equal((await pending(ws)).length, 1);
  assert.equal(await instructions(ws, "ask"), initial);
  await decide(ws, id, true);
  assert.match(await instructions(ws, "ask"), /tables for costs/);
  assert.doesNotMatch(await instructions(ws, "research"), /tables for costs/);
  const second = await initialize({ home: ws.home, vault: join(root, "another") });
  assert.doesNotMatch(await instructions(second, "ask"), /tables for costs/);
  await revise(ws, "MEMORY.md");
  assert.equal(await instructions(ws, "ask"), initial);
  const declined = await propose(ws, "Do not keep me");
  await decide(ws, declined, false);
  assert.deepEqual(await pending(ws), []);
  await revise(ws, "USER.md", answers);
  await writeFile(join(ws.home, "USER.md"), "manual edit");
  await assert.rejects(revise(ws, "USER.md"), /changed/);
  assert.equal(await profileText(ws, "USER.md"), "manual edit");
});

test("Token context: credential labels and grouped digits are not public counts", () => {
  for (const text of ["access_token: 482, 913", "refresh-token: 482, 913", "token: 12345678, 913"])
    assert.doesNotMatch(redact(text), /913/);
  for (const label of ["인증번호", "인증용", "로그인", "one-time", "password reset", "(OTP)", "OTP:"]) {
    for (const digits of ["482913", "482, 913", "482,913"]) {
      assert.doesNotMatch(redact(`${label} token: ${digits}`), /482|913/);
    }
  }
  assert.equal(redact("token: 482 913 222"), "token: [redacted]");
  assert.doesNotMatch(redact("token: 500 2FA token: 482913"), /482913/);
  for (const word of "access refresh auth bearer API secret password passcode PIN OTP 2FA MFA login session verification 인증 보안 비밀번호 액세스 일회용".split(
    " ",
  )) {
    const text = `Use ${word} token: 482913`;
    assert.doesNotMatch(redact(text), /482913/, word);
  }
  for (const text of [
    "OTP token: 500개",
    "REFRESH token = 1234567.",
    "token: 482 913 222",
    "token: 12\t345",
    "token: 123 4567",
    "token: 500개A",
    "token: 500은9",
    "token: 500.A",
    "token: 500…",
  ]) {
    assert.match(redact(text), /\[redacted\]/, text);
  }
});

test("Token context: sentence endings and Korean counts are ordinary prose", () => {
  for (const prose of [
    "token: 500, 3 paragraphs",
    "token: 500. 2 retries",
    "token: 500, 1000 중 뭐가 좋아?",
  ])
    assert.equal(redact(prose), prose);
  assert.doesNotMatch(redact("token: 482, 913, 222"), /482|913|222/);
  for (const text of [
    "Budget token: 500",
    "token: 500\n1. 첫 번째",
    "token: 1000개면 충분해?",
    "token: 4k",
    "(token: 500)",
    "max token: 4096",
    "token: 500",
    "token: 500.",
    "token: 500, 그리고",
    "token: 500!",
    "token: 500?",
    "token: 500개",
    "token: 500개를 사용",
    "token: 500은",
    "token: 500으로",
    "token: 500만큼",
    "token: 500개의",
  ]) {
    assert.equal(redact(text), text);
  }
});

test("Only a bare token count of at most seven digits is public", () => {
  for (const text of ["Budget token: 500 per call", "token: 0", "TOKEN=1234567"])
    assert.equal(redact(text), text);
  for (const text of [
    "access_token: 500",
    "access-token: 500",
    "refreshToken=500",
    "password: 1234",
    "token: 12345678",
    "token: abc123",
    "token: 123abc",
    "token: 1.23",
    "token: -1",
    "token: Bearer 123",
    "token: '123'",
    '{"token":500}',
    "mytoken=123",
    "x-token: 500",
    "https://example.org/?token=500",
    "secret=123",
    "authorization: 123",
    "api_key=123",
  ])
    assert.match(redact(text), /\[redacted\]/, text);
  assert.equal(redact("token: 500 password: 1234"), "token: 500 password: [redacted]");
  assert.throws(() => publicUrl("https://example.org/?token=500"));
});

test("Public inputs and terminal output reject common credential and control sequences", () => {
  for (const url of [
    "file:///etc/hosts",
    "https://user:secret@example.org",
    "https://example.org/?access_token=bad",
    "https://example.org:8080/",
  ])
    assert.throws(() => publicUrl(url));
  assert.equal(clean("\u001b[31mhello\u001b[0m\u0007"), "hello");
  assert.doesNotMatch(
    redact("api-key=testfixture Bearer sensitive-value"),
    /testfixture|sensitive-value/,
  );
});

test("An exact title does not promote a duplicate heading above the paragraph containing the terms", async (t) => {
  const { ws } = await fixture(t);
  const original = "가상 인출 연습 실험에서 일주일 뒤 평균 정답률은 84%였다.";
  const reflection = "다음에는 참가자 수도 기록하기";
  const receipt = await capture(ws, textSource("인출 연습", original), { template: "idea", reflection });
  const index = await buildIndex(ws);
  const result = index.search("인출 연습")[0];
  assert.equal(result?.text, original);
  assert.equal(result.path, receipt.path);
  assert.equal(passage(await readNote(ws, receipt.path), result.line, 1).text, original);
  const personal = index.search("참가자 수도")[0];
  assert.equal(personal?.text, reflection);
  assert.equal(personal.heading, "인출 연습");
});

test("Ordinary Markdown extensions use the same reader, index and original locations", async (t) => {
  const { ws } = await fixture(t);
  await writeFile(
    join(ws.vault, "Archive.MARKDOWN"),
    "# Earlier work\n\nThe green notebook went to Bristol.",
  );
  await writeFile(join(ws.vault, "Archive.markdown.txt"), "Bristol is here");
  await writeFile(join(ws.vault, "Private.mdx"), "Bristol");
  const index = await buildIndex(ws);
  assert.equal(index.notes, 1);
  const first = index.search("Bristol")[0];
  assert.equal(first?.path, "Archive.MARKDOWN");
  assert.equal(first?.line, 3);
  assert.equal((await readNote(ws, "Archive.MARKDOWN")).title, "Earlier work");
  await assert.rejects(readNote(ws, "Private.mdx"));
});

test("Calendar questions find the date rather than the filename or a leading question word", async (t) => {
  const { ws } = await fixture(t);
  const notes = {
    "Launch.md":
      "# Release decision · 12 June\n\nWe delayed the launch by two weeks because the screen reader skipped citations. We agreed to ship when every source could be reached from the keyboard.\n\n## Follow-up\nMina will retest the new build on Friday.",
    "Research.markdown":
      "# Accessibility review\n\nA reader wanted to open the original source without leaving the keyboard. We added numbered citations to the reading view.",
    "Schedule.md":
      "# July planning\n\nThe next launch review is scheduled for Friday morning. Ask Mina for the test results.",
  };
  for (const [file, body] of Object.entries(notes)) await writeFile(join(ws.vault, file), body);
  const index = await buildIndex(ws);
  for (const query of [
    "When is the launch review?",
    "When did we schedule the launch review?",
    "What will we review next?",
    "When do we review the launch?",
  ]) {
    const top = index.search(query)[0];
    assert.equal(top?.path, "Schedule.md", query);
    assert.match(top.text, /Friday morning/);
  }
  assert.equal(index.search("Why did we delay the launch?")[0]?.path, "Launch.md");
  assert.equal(index.search("Who will retest the build?")[0]?.line, 6);
  assert.equal(index.search("accessibility review")[0]?.path, "Research.markdown");
  assert.equal(index.search("when")[0]?.path, "Launch.md");
});

test("A source beyond the first 5,000 files stays searchable and can appear in recent notes", async (t) => {
  const { ws } = await fixture(t);
  for (let i = 0; i < 5100; i += 50) {
    await Promise.all(
      Array.from({ length: 50 }, (_, j) => writeFile(join(ws.vault, `${i + j}.md`), "A brief entry.")),
    );
  }
  const names: string[] = [];
  for await (const path of markdownPaths(ws)) names.push(path);
  assert.equal(names.length, 5100);
  const last = names.at(-1);
  assert.ok(last);
  await writeFile(join(ws.vault, last), "# 물결\n\n물수제비 기록은 일곱 번이다.");
  const { utimes } = await import("node:fs/promises");
  const stamp = new Date(Date.now() + 10_000);
  await utimes(join(ws.vault, last), stamp, stamp);
  const index = await buildIndex(ws);
  assert.equal(index.notes, 5100);
  assert.equal(index.limited, false);
  assert.equal(index.search("물수제비")[0]?.path, last);
  const { shelf } = await import("../src/terminal/library.ts");
  assert.equal((await shelf(ws, AbortSignal.timeout(20000)))[0]?.path, last);
});
