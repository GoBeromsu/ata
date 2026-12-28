import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { initialize } from "../src/config.ts";
import { hash, relativeName } from "../src/safety.ts";
import { withScope } from "../src/scope.ts";
import { buildIndex, type Evidence } from "../src/vault.ts";
import { baseline } from "./retrieval-baseline.ts";

const [, , flag, file] = process.argv;
assert.ok(flag === "--fixture" && file, "Provide --fixture tests/fixtures/recall-ko.json");
const bytes = await readFile(file);
console.log({ sha256: hash(bytes) });
const answers = z.record(z.string(), z.array(z.string()).min(1));
const fixture = z
  .strictObject({
    notes: z.record(z.string().refine(relativeName), z.string()),
    keyword: answers,
    indirect: answers,
    linked: answers,
  })
  .parse(JSON.parse(bytes.toString("utf8")));
const groups = [fixture.keyword, fixture.indirect, fixture.linked];
for (const group of groups) {
  assert.equal(Object.keys(group).length, 10);
  for (const paths of Object.values(group)) {
    assert.equal(new Set(paths).size, paths.length);
    for (const path of paths) assert.ok(Object.hasOwn(fixture.notes, path));
  }
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    ((sorted[Math.floor((values.length - 1) / 2)] ?? 0) + (sorted[Math.floor(values.length / 2)] ?? 0)) /
    2
  );
}

function evaluate(search: (query: string) => Evidence[]) {
  const times: number[] = [];
  const scores = groups.map((group) => {
    let recall = 0;
    for (const [query, paths] of Object.entries(group)) {
      const samples = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        const items = search(query);
        samples.push(performance.now() - start);
        const found = new Set(items.slice(0, 10).map((e) => e.path));
        if (i === 0) recall += paths.filter((p) => found.has(p)).length / paths.length;
      }
      times.push(median(samples));
    }
    return recall / 10;
  });
  return { scores, recall: scores.reduce((a, b) => a + b, 0) / groups.length, medianMs: median(times) };
}

const root = await realpath(await mkdtemp(join(tmpdir(), "ata-recall-")));
try {
  const ws = await initialize({ home: join(root, "profile"), vault: join(root, "synthetic") });
  const notes = { ...fixture.notes };
  const topics = ["식사", "재고", "배송", "여행", "통신", "청소", "공사", "독서", "교육", "날씨"];
  for (let i = 0; i < 500; i++) {
    notes[`daily-${i}.md`] =
      `# ${topics[i % topics.length]} 일지 ${i}\n\n주간 회의 기록 ${i}번\n\n담당자 확인 후 다음 주 계획을 공유한다.`;
  }
  for (const [name, body] of Object.entries(notes)) await writeFile(join(ws.vault, name), body);
  const scoped = withScope(ws, { host: { allow: Object.keys(notes) } });
  const changed = join(ws.vault, "daily-0.md");
  const measure = async <T extends Awaited<ReturnType<typeof baseline>>>(
    build: (workspace: typeof ws) => Promise<T>,
    workspace: typeof ws,
  ) => {
    await writeFile(changed, notes["daily-0.md"] ?? "");
    const start = performance.now();
    const cold = await build(workspace);
    const coldMs = performance.now() - start;
    assert.equal(cold.notes, Object.keys(notes).length);
    assert.equal(cold.limited, false);
    await writeFile(changed, "수정본 확인");
    const update = performance.now();
    const index = await build(workspace);
    const updateMs = performance.now() - update;
    assert.equal(index.notes, cold.notes);
    assert.equal(index.search("수정본")[0]?.path, "daily-0.md");
    return { index, timing: { coldMs, updateMs, notes: index.notes, reused: index.reused } };
  };
  const before = await measure(baseline, ws);
  const after = await measure(buildIndex, scoped);
  const original = evaluate((query) => before.index.search(query, 10));
  const hybrid = evaluate((query) => after.index.retrieve(query, "hybrid", 10).items);
  const lexical = evaluate((query) => after.index.search(query, 10));
  const graph = evaluate((query) => after.index.retrieve(query, "graph", 10).items);
  console.log(
    JSON.stringify({ before: before.timing, after: after.timing, original, hybrid, lexical, graph }),
  );
  assert.ok(
    hybrid.recall >= Math.max(0.8, original.recall, lexical.recall, graph.recall),
    "Recall threshold missed",
  );
  assert.ok(hybrid.medianMs < original.medianMs, "Prepared search speed threshold missed");
} finally {
  await rm(root, { recursive: true, force: true });
}
