import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { z } from "zod";
import { audit } from "../src/audit.ts";
import { initialize } from "../src/config.ts";
import { hash, relativeName } from "../src/safety.ts";
import { withScope } from "../src/scope.ts";
import { buildIndex, type Evidence } from "../src/vault.ts";
import { judgeSpeed, MIN_SAMPLES, median, rankedResult, summarize } from "./bench-metrics.ts";
import { baseline } from "./retrieval-baseline.ts";

const [, , flag, file] = process.argv;
assert.ok(flag === "--fixture" && file, "Provide --fixture tests/fixtures/recall-ko.json");
const bytes = await readFile(file);
if (isMainThread) console.log({ sha256: hash(bytes) });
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

function evaluate(search: (query: string) => Evidence[]) {
  const times: number[] = [];
  const results: string[] = [];
  let stable = true;
  const scores = groups.map((group) => {
    let recall = 0;
    for (const [query, paths] of Object.entries(group)) {
      const samples = [];
      for (let i = 0; i < MIN_SAMPLES; i++) {
        const start = performance.now();
        const items = search(query);
        samples.push(performance.now() - start);
        const top = items.slice(0, 10);
        const ranked = rankedResult(top);
        if (i === 0) {
          results.push(ranked);
          const found = new Set(top.map((e) => e.path));
          recall += paths.filter((p) => found.has(p)).length / paths.length;
        } else if (ranked !== results.at(-1)) {
          stable = false;
        }
      }
      times.push(median(samples));
    }
    return recall / 10;
  });
  return {
    metrics: {
      scores,
      recall: scores.reduce((a, b) => a + b, 0) / groups.length,
      medianMs: median(times),
    },
    results,
    stable,
  };
}

const count = Number(process.env.ATA_BENCH_NOTES ?? 530);
const runs = Number(process.env.ATA_BENCH_RUNS ?? MIN_SAMPLES);
assert.ok(Number.isSafeInteger(count) && count >= 530 && Number.isSafeInteger(runs) && runs > 0);
async function run() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ata-recall-")));
  try {
    const ws = await initialize({ home: join(root, "profile"), vault: join(root, "synthetic") });
    const notes = { ...fixture.notes };
    const topics = ["식사", "재고", "배송", "여행", "통신", "청소", "공사", "독서", "교육", "날씨"];
    for (let i = 0; i < count - Object.keys(fixture.notes).length; i++) {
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
      JSON.stringify({
        before: before.timing,
        after: after.timing,
        original: original.metrics,
        hybrid: hybrid.metrics,
        lexical: lexical.metrics,
        graph: graph.metrics,
      }),
    );
    assert.ok(
      hybrid.metrics.recall >=
        Math.max(0.8, original.metrics.recall, lexical.metrics.recall, graph.metrics.recall),
      "Recall threshold missed",
    );
    await mkdir(join(ws.vault, "Templates"));
    await writeFile(join(ws.vault, "Templates/note.md"), "{{content}}");
    await writeFile(
      join(ws.vault, "rules.yaml"),
      "types: {rating: Number}\ntemplates: {note: {folder: Notes, properties: {rating: {required: true}}}}",
    );
    ws.config.knowledge = { directory: "Templates", rules: "rules.yaml" };
    const lintStart = performance.now();
    const first = await audit(ws);
    const lintCold = performance.now() - lintStart;
    assert.equal(first.items.length, count);
    const repeatStart = performance.now();
    const repeat = await audit(ws);
    const lintRepeat = performance.now() - repeatStart;
    const fullStart = performance.now();
    const full = await audit({ ...ws });
    const lintFull = performance.now() - fullStart;
    assert.deepEqual(repeat, full);
    return {
      lintCold,
      lintRepeat,
      lintFull,
      cold: after.timing.coldMs,
      update: after.timing.updateMs,
      hybrid: hybrid.metrics.medianMs,
      original: original.metrics.medianMs,
      hybridResults: hybrid.results,
      consistentResults:
        original.stable && hybrid.stable && isDeepStrictEqual(original.results, hybrid.results),
      recall: hybrid.metrics.recall,
      reused: after.timing.reused,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
// Isolate each cold run from earlier JIT warmup and module-level state.
type Sample = Awaited<ReturnType<typeof run>>;
async function isolated() {
  const worker = new Worker(new URL(import.meta.url), { argv: process.argv.slice(2) });
  return new Promise<Sample>((resolve, reject) => {
    let result: Sample | undefined;
    worker.once("message", (sample) => {
      result = sample;
    });
    worker.once("error", reject);
    worker.once("exit", (code) =>
      code === 0 && result ? resolve(result) : reject(new Error(`Benchmark worker failed: ${code}`)),
    );
  });
}
function metric(name: string, values: number[]) {
  const summary = summarize(values);
  console.log("METRIC", JSON.stringify({ name, count, runs: values.length, ...summary, values }));
  return summary;
}
if (parentPort) parentPort.postMessage(await run());
else {
  const samples: Sample[] = [];
  for (let i = 0; i < runs; i++) samples.push(await isolated());
  for (const name of ["lintCold", "lintFull", "lintRepeat"] as const)
    metric(
      `${name}Ms`,
      samples.map((s) => s[name]),
    );
  metric(
    "coldMs",
    samples.map((x) => x.cold),
  );
  metric(
    "updateMs",
    samples.map((x) => x.update),
  );
  metric(
    "recall@10",
    samples.map((x) => x.recall),
  );
  metric(
    "reused",
    samples.map((x) => x.reused),
  );
  const original = metric(
    "originalMs",
    samples.map((x) => x.original),
  );
  const hybrid = metric(
    "hybridMs",
    samples.map((x) => x.hybrid),
  );
  const firstResults = samples[0]?.hybridResults;
  const sameResults = samples.every(
    (sample) => sample.consistentResults && isDeepStrictEqual(sample.hybridResults, firstResults),
  );
  console.log(
    "VERDICT",
    JSON.stringify({ name: "searchSpeed", ...judgeSpeed(original, hybrid, sameResults) }),
  );
}
