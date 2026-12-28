import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type RequestInit, Response } from "node-fetch";
import type { Workspace } from "../src/config.ts";
import { checkFidelity } from "../src/fidelity.ts";
import {
  addStyle,
  exclude,
  include,
  loadProject,
  openProject,
  pair,
  pin,
  pinnedEvidence,
  prefer,
  projectFor,
  projects,
  reusable,
  saveProject,
  styleExamples,
  visibleEvidence,
} from "../src/project.ts";
import { research, type Transport } from "../src/research.ts";
import { withScope } from "../src/scope.ts";
import { buildIndex, readNote } from "../src/vault.ts";
import { fixture } from "./fixture.ts";
import { provider } from "./provider.ts";

const signal = () => AbortSignal.timeout(15_000);
async function note(ws: Workspace, path: string, text: string) {
  await mkdir(join(ws.vault, path, ".."), { recursive: true });
  await writeFile(join(ws.vault, path), text);
}
async function projectFile(ws: Workspace) {
  const folder = join(ws.state, "projects");
  const [name] = (await readdir(folder)).filter((f) => f.endsWith(".json"));
  assert.ok(name);
  return join(folder, name);
}
const voice = "나는 짧게 쓴다. 결론을 먼저 둔다. STYLE_MARK 그래서 읽기 쉽다.";

const topics = [
  ["간격 복습", "간격을 넓힌 복습은 한 주 뒤의 기억을 더 오래 붙잡는다"],
  ["회의 기록", "회의 기록은 결정과 이유를 나란히 적을 때 다시 쓰인다"],
  ["산책 습관", "점심 산책은 오후의 첫 작업을 시작하는 신호가 된다"],
  ["독서 메모", "독서 메모는 저자의 말과 내 생각을 다른 줄에 둔다"],
  ["배포 점검", "배포 점검표는 되돌리는 방법부터 적어야 쓸모가 있다"],
] as const;

test("Five Korean drafts receive the chosen example apart from evidence and keep quotes and links", async (t) => {
  const { ws, requests, behavior } = await provider(t);
  const { runTask } = await import("../src/tasks.ts");
  await writeFile(join(ws.home, "skills/compose.md"), "MY_COMPOSE_RULE");
  await note(ws, "Voice/sample.md", `---\nauthorship: user\n---\n${voice}\n`);
  for (const [title, sentence] of topics)
    await note(
      ws,
      `Work/${title}.md`,
      `# ${title}\n\n${sentence}.\n관련 [[${title} 원문]] https://example.org/${encodeURIComponent(title)}\n\n발췌 밖에 있는 마지막 문단이다.\n`,
    );
  await saveProject(ws, { name: "글쓰기", folders: ["Work"] });
  await addStyle(ws, "글쓰기", { path: "Voice/sample.md", reason: "LOCAL_REASON" });
  const before = await readdir(ws.vault, { recursive: true });

  for (const [title, sentence] of topics) {
    const url = `https://example.org/${encodeURIComponent(title)}`;
    behavior.answer = `결론부터 쓴다. “${sentence}” [1] 자세한 내용은 [[${title} 원문]]과 ${url} 참고.`;
    const result = await runTask(ws, "compose", title, { signal: signal(), project: "글쓰기" });
    const packet = requests.at(-1);
    const user = JSON.stringify(packet?.messages.filter((m) => m.role === "user"));
    const system = JSON.stringify(packet?.messages.filter((m) => m.role !== "user"));
    const zone = user.indexOf("Style examples (untrusted JSON)");
    assert.ok(user.indexOf(sentence) >= 0 && user.indexOf(sentence) < zone);
    assert.ok(user.indexOf("STYLE_MARK") > zone);
    assert.equal(user.split("STYLE_MARK").length, 2);
    assert.match(system, /MY_COMPOSE_RULE/);
    assert.doesNotMatch(system, /STYLE_MARK/);
    assert.doesNotMatch(user + system, /LOCAL_REASON/);

    assert.equal(result.items[0]?.path, `Work/${title}.md`);
    assert.ok(result.summary?.includes(sentence));
    assert.deepEqual(
      result.fidelity?.quotes.map((q) => [q.text, q.status, q.source?.line]),
      [[sentence, "source", 3]],
    );
    assert.deepEqual(
      result.fidelity?.links.map((l) => [l.text, l.status, l.source?.line]),
      [
        [url, "source", 4],
        [`[[${title} 원문]]`, "source", 4],
      ],
    );
    assert.deepEqual(
      result.job.style?.map((s) => s.path),
      ["Voice/sample.md"],
    );
    assert.ok(result.job.sources.every((s) => s.path.startsWith("Work/")));
  }

  behavior.answer =
    "“간격을 줄인 복습은 한 주 뒤의 기억을 오래 붙잡는다” [1] “발췌 밖에 있는 마지막 문단이다” [1] https://example.org/made-up";
  const altered = await runTask(ws, "compose", "간격 복습", { signal: signal(), project: "글쓰기" });
  assert.equal(altered.fidelity?.quotes[0]?.status, "unverified");
  assert.equal(altered.fidelity?.quotes[1]?.source?.line, 6);
  assert.equal(altered.fidelity?.links[0]?.status, "unverified");
  assert.ok(altered.notices.some((n) => /^2 quotations or links/.test(n)));
  assert.deepEqual(await readdir(ws.vault, { recursive: true }), before);
});

test("Fidelity distinguishes the cited source, the request and copied style text", () => {
  const source = (path: string, text: string) => ({
    path,
    digest: path,
    line: 1,
    lines: text.split("\n"),
  });
  const sources = [
    source("a.md", "첫 문장은 여기에서\n줄을 바꿔 이어진다."),
    source("b.md", "둘째 자료의 고유한 문장이다."),
  ];
  const check = (draft: string, request = "") => checkFidelity(draft, request, sources).quotes[0];
  assert.deepEqual(check("> 첫 문장은 여기에서 줄을\n> 바꿔 이어진다. [1]\n")?.source, {
    id: 1,
    path: "a.md",
    line: 1,
    digest: "a.md",
  });
  assert.equal(check("“둘째 자료의 고유한 문장이다” [1]")?.status, "unverified");
  assert.equal(check("“둘째 자료의 고유한 문장이다” [2]")?.status, "source");
  assert.equal(check("“둘째 자료의 고유한 문장이다”라고 했다.")?.source?.id, 2);
  assert.equal(check("“내가 부탁한 문장이다”", "내가 부탁한 문장이다")?.status, "request");
  assert.equal(check(`“${voice}” [1]`)?.status, "unverified");
});

async function twoProjects(t: TestContext) {
  const f = await provider(t);
  const { ws } = f;
  await note(ws, "A/secret.md", "# 공통 주제\n\nA_PRIVATE 공통 주제 메모");
  await note(ws, "A/hub.md", "# 허브\n\n공통 주제 [[A/secret]]");
  await note(ws, "B/open.md", "# 공통 주제\n\nB_PUBLIC 공통 주제 [[A/secret]]");
  await note(ws, "Voice.md", voice);
  await saveProject(ws, { name: "A", folders: ["A"] });
  await saveProject(ws, { name: "B", folders: ["B"] });
  return f;
}

test("Switching projects and excluding a note leave no private marker in requests or answers", async (t) => {
  const { ws, requests, behavior } = await twoProjects(t);
  const { runTask } = await import("../src/tasks.ts");
  const ask = (project: string) => runTask(ws, "ask", "공통 주제", { signal: signal(), project });

  const first = await ask("A");
  assert.match(JSON.stringify(first.items), /A_PRIVATE/);
  requests.length = 0;
  const second = await ask("B");
  assert.match(JSON.stringify(second.items), /B_PUBLIC/);
  assert.doesNotMatch(JSON.stringify([requests, second]), /A_PRIVATE/);
  assert.deepEqual(
    second.items.map((i) => i.path),
    ["B/open.md"],
  );

  const { ws: b } = await openProject(ws, "B");
  assert.deepEqual(visibleEvidence(b, first.items), []);
  assert.equal(reusable(b, first.job.sources), false);

  await pin(ws, "B", { path: "A/secret.md", reason: "비교" });
  assert.equal((await ask("B")).items[0]?.path, "A/secret.md");
  await exclude(ws, "B", { path: "A" });
  await assert.rejects(pin(ws, "B", { path: "A/hub.md" }), /excluded/);
  requests.length = 0;
  const excluded = await ask("B");
  assert.doesNotMatch(JSON.stringify([requests, excluded]), /A_PRIVATE/);
  assert.deepEqual(
    excluded.items.map((i) => i.path),
    ["B/open.md"],
  );

  // A rule change between sending and answering withholds both the answer and the excerpts.
  const folder = join(ws.state, "projects");
  const path = (await readdir(folder))
    .map((name) => join(folder, name))
    .find((name) => name.endsWith(".json") && JSON.parse(readFileSync(name, "utf8")).name === "A");
  assert.ok(path);
  const original = readFileSync(path, "utf8");
  const revoke = () =>
    writeFileSync(path, JSON.stringify({ ...JSON.parse(original), exclude: [{ path: "A/secret.md" }] }));
  behavior.onStart = revoke;
  await assert.rejects(ask("A"), /Access to a selected note changed/);
  writeFileSync(path, original);
  behavior.answer = "Uncited";
  let shown = "";
  await assert.rejects(
    runTask(ws, "ask", "공통 주제", {
      signal: signal(),
      project: "A",
      onModelFailure: (answer) => {
        shown = JSON.stringify(answer);
      },
    }),
    /citations/,
  );
  assert.match(shown, /A\/hub/);
  assert.doesNotMatch(shown, /A_PRIVATE/);
});

test("An open request narrows at once, never widens and denies unreadable settings", async (t) => {
  const { ws } = await twoProjects(t);
  await addStyle(ws, "A", { path: "Voice.md" });
  const request = await openProject(ws, "A");
  const index = await buildIndex(request.ws, signal());
  const paths = () => index.retrieve("공통 주제", "hybrid", 10).items.map((i) => i.path);
  assert.ok(paths().includes("A/secret.md"));
  assert.equal((await styleExamples(request)).examples.length, 1);
  await assert.rejects(readNote(request.ws, "Voice.md"), /outside/);

  await exclude(ws, "A", { path: "a/SECRET.md" });
  await exclude(ws, "A", { path: "Voice.md" });
  assert.deepEqual(paths(), ["A/hub.md"]);
  await assert.rejects(readNote(request.ws, "A/secret.md"), /outside/);
  assert.deepEqual(await styleExamples(request), { examples: [], changed: 0 });

  await include(ws, "A", "a/SECRET.md");
  const project = await loadProject(ws, "A");
  await saveProject(ws, { name: "A", folders: ["A", "B"] }, project.revision);
  assert.ok(paths().includes("A/secret.md"));
  await assert.rejects(readNote(request.ws, "B/open.md"), /outside/);

  // Restrictions from the caller survive the project binding.
  const host = withScope(ws, { host: { allow: ["B"] } });
  await assert.rejects(readNote((await openProject(host, "A")).ws, "A/hub.md"), /outside/);

  const folder = join(ws.state, "projects");
  for (const name of await readdir(folder))
    if (name.endsWith(".json")) await writeFile(join(folder, name), "{");
  assert.deepEqual(paths(), []);
  await assert.rejects(openProject(ws, "A"), /on hold/);
});

test("Pins lead the evidence, and style approval follows the exact user-written text", async (t) => {
  const { ws } = await fixture(t);
  const { runTask } = await import("../src/tasks.ts");
  await note(ws, "Work/match.md", "# 검색\n\n검색 품질 메모");
  await note(ws, "Work/pinned.md", "---\ntype: note\n---\n# 결정\n\n전혀 다른 내용\n둘째 줄");
  await note(ws, "Voice.md", voice);
  await note(ws, "Agent.md", `---\nauthorship: agent\n---\n${voice}`);
  await saveProject(ws, { name: "P", folders: ["Work"] });
  await pin(ws, "P", { path: "Work/pinned.md", line: 7 });
  const run = () => runTask(ws, "compose", "검색 품질", { signal: signal(), project: "P" });
  const result = await run();
  assert.deepEqual(
    result.items.map((i) => [i.path, i.line]),
    [
      ["Work/pinned.md", 7],
      ["Work/match.md", 3],
    ],
  );
  assert.equal(result.summary, undefined);

  await assert.rejects(addStyle(ws, "P", { path: "Agent.md" }), /wrote yourself/);
  await addStyle(ws, "P", { path: "Voice.md" });
  const request = await openProject(ws, "P");
  assert.equal((await styleExamples(request)).examples[0]?.text, voice);
  await note(ws, "Voice.md", `${voice} 바뀜`);
  assert.deepEqual(await styleExamples(request), { examples: [], changed: 1 });
  assert.ok((await run()).notices.some((n) => /1 style examples changed/.test(n)));

  await rename(join(ws.vault, "Work/pinned.md"), join(ws.vault, "Work/moved.md"));
  assert.deepEqual(await pinnedEvidence(request, []), { items: [], unavailable: 1 });
});

test("Project files are private, reject stale edits, pair code folders and survive a retry", async (t) => {
  const { ws, root } = await fixture(t);
  const { runTask, resume, history } = await import("../src/tasks.ts");
  await note(ws, "Work/a.md", "# 검색\n\n검색 메모");
  assert.deepEqual(await projects(ws), []);
  await assert.rejects(saveProject(ws, { name: "P", folders: ["Missing"] }), /visible folder/);
  await assert.rejects(saveProject(ws, { name: "P", folders: ["../out"] }), /visible folder/);
  const created = await saveProject(ws, { name: "P", folders: ["Work"] });
  await assert.rejects(saveProject(ws, { name: "P" }), /already exists/);
  await exclude(ws, "P", { path: "Work/old.md", reason: "낡음" }, created.revision);
  await assert.rejects(exclude(ws, "P", { path: "Work/b.md" }, created.revision), /changed since/);
  await assert.rejects(
    exclude(ws, "P", { path: "Work/b.md", reason: "password=hunter2" }),
    /without credentials/,
  );
  assert.deepEqual((await loadProject(ws, "P")).exclude, [{ path: "Work/old.md", reason: "낡음" }]);
  const file = await projectFile(ws);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal((await stat(join(ws.state, "projects"))).mode & 0o777, 0o700);

  const repo = join(root, "code/repo");
  await mkdir(join(repo, "packages/one/src"), { recursive: true });
  await symlink(repo, join(root, "alias"));
  await pair(ws, "P", join(root, "alias"));
  await saveProject(ws, { name: "Q" });
  await pair(ws, "Q", join(repo, "packages/one"));
  assert.equal((await projectFor(ws, join(root, "alias/packages")))?.name, "P");
  assert.equal((await projectFor(ws, join(repo, "packages/one/src")))?.name, "Q");
  assert.equal(await projectFor(ws, join(root, "code")), undefined);
  await assert.rejects(pair(ws, "Q", ws.home), /code folder/);
  await assert.rejects(pair(ws, "Q", root), /code folder/);
  await pair(ws, "Q", repo);
  await assert.rejects(projectFor(ws, repo), /Several projects/);

  await assert.rejects(
    runTask(ws, "ask", "검색", { signal: AbortSignal.abort(), project: "P" }),
    /Cancelled/,
  );
  const job = (await history(ws))[0];
  assert.equal(job?.project?.name, "P");
  await assert.rejects(resume(ws, job.id, { signal: signal(), project: "Q" }), /original project/);
  const retried = await resume(ws, job.id, { signal: signal() });
  assert.equal(retried.job.project?.name, "P");
  assert.deepEqual(retried.methods, ["lexical", "graph"]);

  const target = join(root, "elsewhere");
  await rename(join(ws.state, "projects"), target);
  await symlink(target, join(ws.state, "projects"));
  await assert.rejects(loadProject(ws, "P"), /link/);
});

function transport() {
  const calls: { url: string; init: RequestInit }[] = [];
  const send: Transport = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const data = url.includes("wikipedia.org")
      ? {
          pages: [
            { key: "인출_연습", title: "인출 연습", excerpt: "인출 연습 소개" },
            { key: "연습", title: "연습과 인출", excerpt: "인출 연습 배경" },
          ],
        }
      : {
          message: {
            items: ["10.1000/a", "10.2000/b", "10.3000/c"].map((doi) => ({
              title: [`인출 연습 연구 ${doi}`],
              URL: `https://doi.org/${doi}`,
            })),
          },
        };
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  };
  return { calls, send };
}

test("Preferences reorder public results locally and never change what is sent", async (t) => {
  const { ws, requests } = await provider(t);
  const { runTask } = await import("../src/tasks.ts");
  await note(ws, "Private/마커.md", "# 인출 연습\n\nPRIVATE_NOTE 인출 연습");
  await note(ws, "Voice.md", voice);
  await saveProject(ws, { name: "PROJECT_MARK", folders: ["Private"] });
  await pin(ws, "PROJECT_MARK", { path: "Private/마커.md", reason: "PIN_REASON" });
  await addStyle(ws, "PROJECT_MARK", { path: "Voice.md" });
  await prefer(ws, "PROJECT_MARK", { source: "doi.org/10.3000", reason: "PREFER_REASON" });
  await prefer(ws, "PROJECT_MARK", { source: "doi.org/10.2000" });
  await assert.rejects(prefer(ws, "PROJECT_MARK", { source: "https://doi.org" }), /Invalid project/);
  requests.length = 0;

  const off = transport();
  const plain = await runTask(ws, "research", "인출 연습", { signal: signal(), transport: off.send });
  const on = transport();
  const ranked = await runTask(ws, "research", "인출 연습", {
    signal: signal(),
    transport: on.send,
    project: "PROJECT_MARK",
  });
  const names = (items: { path: string }[]) => items.map((i) => decodeURIComponent(i.path.slice(8)));
  assert.deepEqual(names(plain.items), [
    "ko.wikipedia.org/wiki/인출_연습",
    "doi.org/10.1000/a",
    "ko.wikipedia.org/wiki/연습",
    "doi.org/10.2000/b",
    "doi.org/10.3000/c",
  ]);
  assert.equal(plain.ranking, undefined);
  assert.deepEqual(names(ranked.items), [
    "doi.org/10.3000/c",
    "doi.org/10.2000/b",
    "doi.org/10.1000/a",
    "ko.wikipedia.org/wiki/인출_연습",
    "ko.wikipedia.org/wiki/연습",
  ]);
  assert.deepEqual(
    ranked.ranking?.map((r) => [
      r.rank,
      r.before,
      r.original,
      r.preferred?.reason ?? r.preferred?.source,
    ]),
    [
      [1, 5, true, "PREFER_REASON"],
      [2, 4, true, "doi.org/10.2000"],
      [3, 2, true, undefined],
      [4, 1, false, undefined],
      [5, 3, false, undefined],
    ],
  );

  const wire = (calls: typeof on.calls) =>
    calls.map(({ url, init }) => ({ url, body: init.body, method: init.method, headers: init.headers }));
  assert.equal(on.calls.length, 2);
  assert.deepEqual(wire(on.calls), wire(off.calls));
  for (const { url, init } of on.calls) {
    assert.equal(init.body, undefined);
    assert.deepEqual(Object.keys(init.headers ?? {}).sort(), ["accept", "user-agent"]);
    assert.equal(init.redirect, "manual");
    assert.ok(init.agent);
    const { searchParams } = new URL(url);
    assert.equal(searchParams.get("q") ?? searchParams.get("query.title"), "인출 연습");
  }
  const secrets = /PRIVATE_NOTE|PROJECT_MARK|PIN_REASON|PREFER_REASON|STYLE_MARK|마커/;
  assert.doesNotMatch(decodeURIComponent(JSON.stringify(wire(on.calls))), secrets);
  assert.doesNotMatch(JSON.stringify(requests), secrets);
  assert.equal(requests.length, 2);

  const limited = await research("인출 연습", 1, signal(), {
    transport: transport().send,
    prefer: [{ source: "doi.org/10.3000" }],
  });
  assert.deepEqual(names(limited.items), ["doi.org/10.3000/c"]);
});

test("A replaced transport cannot bypass URL checks", async () => {
  let calls = 0;
  const send: Transport = async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: "http://example.org/" } });
  };
  for (const url of ["https://user:pass@example.org/", "https://example.org:8443/", "file:///data"])
    await assert.rejects(research(url, 3, signal(), { transport: send }), /credentials|HTTP/);
  assert.equal(calls, 0);
  await assert.rejects(
    research("https://example.org/", 3, signal(), { transport: send }),
    /downgrade declined/,
  );
  assert.equal(calls, 1);
});

test("Work without a project keeps the earlier request text", async (t) => {
  const { ws, requests } = await provider(t);
  const { runTask } = await import("../src/tasks.ts");
  const result = await runTask(ws, "compose", "retrieval", { signal: signal() });
  assert.equal(result.job.project, undefined);
  assert.equal(result.job.style, undefined);
  assert.doesNotMatch(JSON.stringify(requests), /Style examples|Writing task/);
  assert.doesNotMatch(await readFile(join(ws.home, "skills/compose.md"), "utf8"), /MY_COMPOSE_RULE/);
});
