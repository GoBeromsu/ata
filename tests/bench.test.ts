import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeSpeed, rankedResult, summarize } from "../scripts/bench-metrics.ts";

const baseline = summarize([102, 98, 100, 100, 100]);
const constant = (value: number) => summarize(Array<number>(5).fill(value));

test("measurement summarizes the median, population variance, and spread", () => {
  assert.deepEqual(baseline, { median: 100, variance: 1.6, spread: 4 });
  assert.equal(summarize([12, 8, 6, 10, 4, 2])?.median, 7);
});

test("fewer than five or invalid samples leave the comparison inconclusive", () => {
  assert.equal(summarize([1, 2, 3, 4]), null);
  assert.equal(summarize([1, 2, 3, 4, Infinity]), null);
  assert.deepEqual(judgeSpeed(baseline, summarize([1, 2, 3, 4]), true), {
    status: "inconclusive",
    reason: "insufficient-measurement",
  });
});

test("an improvement or regression equal to baseline spread is inconclusive", () => {
  for (const candidate of [96, 104]) {
    assert.deepEqual(judgeSpeed(baseline, constant(candidate), true), {
      status: "inconclusive",
      reason: "within-baseline-noise",
      difference: 100 - candidate,
      noise: 4,
    });
  }
});

test("baseline noise greater than 10 percent precludes a speed verdict", () => {
  assert.deepEqual(judgeSpeed(summarize([94, 100, 100, 100, 106]), constant(50), true), {
    status: "inconclusive",
    reason: "baseline-noise",
    difference: 50,
    noise: 12,
  });
  assert.equal(judgeSpeed(summarize([95, 100, 100, 100, 105]), constant(50), true).status, "improved");
});

test("a rank or citation-location mismatch precludes a speed verdict", () => {
  const results = [
    { path: "a.md", line: 2, end: 4 },
    { path: "b.md", line: 1, end: 2 },
  ];
  for (const changed of [
    results.toReversed(),
    results.map((item) => ({ ...item, line: item.line + 1 })),
    results.map((item) => ({ ...item, end: item.end + 1 })),
  ]) {
    assert.deepEqual(
      judgeSpeed(baseline, constant(50), rankedResult(results) === rankedResult(changed)),
      {
        status: "inconclusive",
        reason: "result-mismatch",
      },
    );
  }
});

test("equivalent results support improvement and regression beyond baseline spread", () => {
  const first = rankedResult([{ path: "a.md", line: 2, end: 4 }]);
  const other = rankedResult([{ path: "a.md", line: 2, end: 4 }]);
  assert.deepEqual(judgeSpeed(baseline, constant(95), first === other), {
    status: "improved",
    difference: 5,
    noise: 4,
  });
  assert.deepEqual(judgeSpeed(baseline, constant(105), first === other), {
    status: "regressed",
    difference: -5,
    noise: 4,
  });
});
