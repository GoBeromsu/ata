import assert from "node:assert/strict";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Worker } from "node:worker_threads";
import { capture } from "../src/capture.ts";
import { extractHtml, research, topicMatches, wikiResults, workResults } from "../src/research.ts";
import { fixture } from "./fixture.ts";

const url = "https://example.org/article";
const sample = `<!doctype html><html lang="ko"><head><title>기억의 간격</title></head>
<body><nav>Unrelated navigation</nav><article><h1>기억의 간격</h1>
<p>간격을 둔 인출 연습으로 학습 내용을 오래 기억할 수 있는지 살펴봤습니다.</p>
<p>One experiment compared two intervals. It was a preliminary result.</p>
<pre><code>const author = 'fixture'</code></pre>
<img src="https://example.org/tracker.gif"><script>throw new Error("bad")</script>
</article></body></html>`;
test("Defuddle emits readable text, keeps the original separate and writes only on explicit capture", async (t) => {
  const { ws } = await fixture(t);
  const result = await extractHtml({ html: sample, url }, AbortSignal.timeout(10000));
  assert.match(result.content, /인출 연습/);
  assert.doesNotMatch(result.content, /throw new Error|tracker\.gif|Unrelated navigation/);
  assert.deepEqual(await readdir(ws.vault), []);
  const src = { ...result, url, raw: Buffer.from(sample), mediaType: "text/html" as const };
  const saved = await capture(ws, src);
  assert.ok(saved.created);
  const again = await capture(ws, { ...src, raw: Buffer.from(sample.replace("Unrelated", "Changed")) });
  assert.equal(again.path, saved.path);
  assert.equal(again.created, false);
});

test("Cancelling active delegation closes the actual parsing worker", { timeout: 12000 }, async () => {
  const controller = new AbortController();
  const launched = once(process, "worker");
  const html = sample.replace(
    "</article>",
    `${"<p>Long paragraph on memory.</p>".repeat(45_000)}</article>`,
  );
  const task = extractHtml({ url, html }, controller.signal);
  const rejected = assert.rejects(task, { name: "AbortError" });
  const [worker] = (await launched) as [Worker];
  const closed = once(worker, "exit");
  await once(worker, "online");
  await delay(400);
  controller.abort();
  await rejected;
  assert.ok(closed);
  await closed;
  assert.equal(worker.threadId, -1);
});

test("Topic responses distinguish metadata from abstracts and retain source URLs", () => {
  const wiki = wikiResults(
    { pages: [{ title: "정보 검색", key: "정보_검색", excerpt: "<span>정보</span>를 찾는 기술" }] },
    "ko",
  );
  assert.equal(wiki[0]?.source?.startsWith("https://ko.wikipedia.org/wiki/"), true);
  assert.doesNotMatch(wiki[0]?.text ?? "", /span/);
  const works = workResults({
    message: {
      items: [
        { title: ["Paper"], URL: "https://doi.org/10.1/2", published: { "date-parts": [[2025]] } },
        { title: ["No"], URL: "file:///oops" },
        { title: ["Work"], URL: "https://doi.org/10.1/3", abstract: "<p>Important finding</p>" },
      ],
    },
  });
  assert.equal(works.length, 2);
  assert.equal(works[0]?.title, "Paper (2025)");
  assert.match(works[0]?.text ?? "", /Bibliographic/);
  assert.match(works[1]?.text ?? "", /Important finding/);
});

test("Research blocks non-public targets and credentials", async () => {
  for (const value of [
    "http://127.0.0.1",
    "http://[::1]/",
    "http://localhost/",
    "file:///data",
    "http://user:pass@example.org",
    "https://example.org/?token=abc",
    "password=secret",
  ]) {
    await assert.rejects(research(value, 3, AbortSignal.timeout(2500)), /blocked|HTTP|credentials/);
  }
});

test("A topic needs every search term, preserves source mix, de-duplicates and skips partial titles", () => {
  const notes = wikiResults(
    {
      pages: [
        { key: "River", title: "저수지", excerpt: "급수조에서 물을 인출한다" },
        { key: "Study", title: "기억의 인출", excerpt: "연습을 통해 기억을 강화한다" },
        { key: "Recall", title: "인출 연습", excerpt: "다시 기억하기" },
      ],
    },
    "ko",
  );
  const articles = workResults({
    message: {
      items: [
        { title: ["문장 번역 연습"], URL: "https://doi.org/10.1/a" },
        { title: ["인출 연습 연구"], URL: "https://doi.org/10.1/b" },
      ],
    },
  });
  const result = topicMatches("인출 연습", [notes, articles, notes], 3);
  assert.ok(result.partial);
  assert.deepEqual(
    result.items.map((i) => i.title),
    ["기억의 인출", "인출 연습 연구", "인출 연습"],
  );
  assert.equal(topicMatches("인출 연습", [notes, articles], 1).items.length, 1);
  assert.deepEqual(topicMatches("코끼리 관찰", [notes, articles], 5).items, []);
  assert.deepEqual(topicMatches("x", [], 5), { items: [], partial: false });
});
