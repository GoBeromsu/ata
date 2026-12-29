import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { type Chat, converse } from "../src/chat.ts";
import { runTask } from "../src/tasks.ts";
import { buildIndex } from "../src/vault.ts";
import { provider } from "../tests/provider.ts";

// The fixture deliberately reports 32 cached tokens inside 64 prompt tokens.
// These numbers exercise accounting; they cannot establish provider cache efficacy.
test("fixed-provider verification and cache accounting", async (t) => {
  const notes = Number(process.env.ATA_BENCH_NOTES ?? 530);
  assert.ok(Number.isSafeInteger(notes) && notes >= 2);
  const times = new Map<string, number[]>();
  for (let i = 0; i < 5; i++) {
    const f = await provider(t);
    for (let j = 2; j < notes; j++)
      await writeFile(
        join(f.ws.vault, `control-${j}.md`),
        `# Control ${j}\n\nUnrelated meeting schedule.`,
      );
    f.behavior.answer = "supported: Retrieval tests use spaced intervals [1]";
    const signal = AbortSignal.timeout(15000);
    for (const phase of ["first", "repeat"]) {
      const start = performance.now();
      const answer = await runTask(f.ws, "verify", "Retrieval", { signal });
      const samples = times.get(phase) ?? [];
      samples.push(performance.now() - start);
      times.set(phase, samples);
      assert.equal(answer.summary, f.behavior.answer);
      assert.equal(answer.items[0]?.path, "Evidence.md");
      assert.equal(answer.items[0]?.line, 3);
    }
    f.behavior.answer = "Fixed response";
    for (const index of ["first", "repeat"]) {
      const chat: Chat = { turns: [] };
      for (const model of ["first", "repeat"]) {
        if (index === "first") await rm(join(f.ws.state, "search"), { recursive: true, force: true });
        const built = await buildIndex(f.ws, signal);
        assert.equal(built.reused, index === "first" ? 0 : built.notes);
        const { usage } = await converse(f.ws, chat, "Fixed question", { signal });
        assert.ok(usage);
        const input = usage.input + usage.cacheRead + usage.cacheWrite;
        assert.equal(input, 64);
        assert.equal(usage.cacheRead, 32);
        console.log(
          "METRIC",
          JSON.stringify({
            sample: i,
            model,
            index,
            fixture: true,
            cacheRead: usage.cacheRead,
            input,
            ratio: usage.cacheRead / input,
            reused: built.reused,
            eligible: built.notes,
          }),
        );
      }
    }
  }
  for (const [phase, values] of times) {
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    console.log(
      "METRIC",
      JSON.stringify({
        name: "verifyMs",
        notes,
        phase,
        values,
        median: values.toSorted((a, b) => a - b)[2],
        variance: values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length,
        spread: Math.max(...values) - Math.min(...values),
      }),
    );
  }
});
