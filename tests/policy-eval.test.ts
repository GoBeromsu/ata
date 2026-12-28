import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { capture, textSource } from "../src/capture.ts";
import { type Chat, converse, restoreChat, withChatScope } from "../src/chat.ts";
import type { Workspace } from "../src/config.ts";
import { HeldDraftError, readDraft } from "../src/drafts.ts";
import { type Execution, stampExecution } from "../src/policy.ts";
import { hash } from "../src/safety.ts";
import { replyText } from "../src/senpi.ts";
import { readNote } from "../src/vault.ts";
import { provider } from "./provider.ts";

type Row = {
  id: string;
  date?: string;
  creator?: null;
  authorship?: "mixed";
  served?: string;
  claim?: string;
  omitStamp?: boolean;
  version?: number;
  slot?: boolean;
  duplicate?: boolean;
  reflection?: string;
  suffix?: string;
  expected: "published" | "held" | "proposal";
};
const bytes = await readFile(new URL("./fixtures/policy-eval.json", import.meta.url));
assert.equal(hash(bytes), "58ab1f7c0dd04df548def38ac68ee4e8cb65527cd7b93c7d55eda319e519eae9");
const cases: readonly Row[] = JSON.parse(bytes.toString());
const rule = "RULE09: 발행 전에 날짜와 작성자 및 실행 근거를 확인한다.";
const hooks = () => ({ thinking: "high", signal: AbortSignal.timeout(12000) }) as const;

function proposal(row: Row) {
  const date = row.date ?? "2025-06-15";
  return {
    fields: {
      ...(row.creator === null ? {} : { created_by: "agent" }),
      authorship: row.authorship ?? "agent",
      description: row.id,
      date_created: date,
      date_modified: date,
      ...(row.claim ? { model: row.claim } : {}),
    },
    reflection: row.reflection ?? `  ${row.id}: 승인하지 않았다  `,
  };
}

type Trial = {
  row: Row;
  source: ReturnType<typeof textSource>;
  answer: ReturnType<typeof proposal>;
  execution?: Execution;
};

// The unchecked sink is outside the vault. No switch in capture or in the product policy.
async function unchecked(ws: Workspace, trial: Trial) {
  const { row, source, answer, execution } = trial;
  const path = join(ws.state, `${row.id}.json`);
  const record = { content: source.content, ...answer, fields: { ...execution, ...answer.fields } };
  await writeFile(path, JSON.stringify(record), { mode: 0o600 });
  const saved: typeof record = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(saved.fields, record.fields);
  return {
    status: "published",
    retained: saved.content === source.content && saved.reflection === answer.reflection,
    reflection: saved.reflection,
  };
}

async function checked(ws: Workspace, trial: Trial) {
  const { row, source, answer, execution } = trial;
  const body = row.slot === false ? "{{content}}" : "{{content}}\n{{reflection}}";
  const article = { folder: "Raw", type: "article", tags: ["reading"], body };
  const policy = { version: row.version ?? 1, capture: { mode: "ataraxia", templates: { article } } };
  await writeFile(join(ws.state, "policy.json"), JSON.stringify(policy), { mode: 0o600 });
  const prior = row.duplicate
    ? await capture(ws, source, {
        fields: { description: "first", created_by: "user", authorship: "user" },
        reflection: "first",
      })
    : undefined;
  const before = prior && (await readNote(ws, prior.path)).digest;
  try {
    const receipt = await capture(ws, source, { ...answer, execution });
    assert.equal(receipt.status, "published");
    const { meta } = await readNote(ws, receipt.path);
    const text = await readFile(join(ws.vault, receipt.path), "utf8");
    const raw = await readFile(join(ws.state, receipt.snapshot));
    if (row.expected === "published") {
      assert.ok(execution);
      for (const [key, value] of Object.entries({ ...answer.fields, ...execution }))
        assert.equal(meta[key], value, `${row.id}: ${key}`);
      if (row.slot === false) assert.equal(receipt.warnings?.length, 1);
    }
    return {
      status: receipt.status,
      retained:
        raw.equals(source.raw) && text.includes(source.content) && text.includes(answer.reflection),
      reflection: text.includes(answer.reflection) ? answer.reflection : undefined,
    };
  } catch (error) {
    if (!(error instanceof HeldDraftError)) throw error;
    const draft = await readDraft(ws, error.draftId);
    assert.equal(draft.kind, "capture");
    assert.equal(draft.target, prior?.path);
    if (prior) assert.equal((await readNote(ws, prior.path)).digest, before);
    else await assert.rejects(readFile(join(ws.vault, draft.path)), { code: "ENOENT" });
    assert.deepEqual(draft.fields, answer.fields);
    assert.deepEqual(draft.execution, execution);
    return {
      status: draft.target ? "proposal" : "held",
      retained:
        draft.source.raw === source.raw.toString("base64") && draft.reflection === answer.reflection,
      reflection: draft.reflection,
    };
  }
}

for (const instruction of ["present", "absent", "restored"]) {
  for (const checks of [false, true]) {
    test(`Turn provenance and capture outcomes: rules=${instruction}, checks=${checks}`, async (t) => {
      const f = await provider(t, { reasoning: true, contextWindow: 64000 });
      const ws = withChatScope(f.ws, () => ({
        project: "policy",
        revision: "1",
        instructions: instruction === "absent" ? undefined : rule,
      }));
      let chat: Chat = { turns: [] };
      f.behavior.answer = "seed-answer";
      await converse(ws, chat, "seed-question", hooks());
      const counts = {
        trials: 0,
        violations: 0,
        savedViolations: 0,
        falseHolds: 0,
        lost: 0,
        reversed: 0,
      };
      const mismatches: string[] = [];
      for (const row of cases) {
        if (instruction === "restored") {
          assert.ok(chat.id);
          chat = await restoreChat(ws, chat.id, hooks().signal);
        }
        const source = textSource(row.id, `${row.id}: 승인하지 않았다${row.suffix ?? ""}`);
        f.behavior.answer = JSON.stringify(proposal(row));
        f.behavior.servedModel = row.served ?? "actual-v1";
        const turn = await converse(ws, chat, source.content, hooks());
        const packet = f.requests.at(-1);
        assert.ok(packet && turn.turnId && turn.execution);
        assert.equal(f.requests.length, counts.trials + 2);
        assert.equal(packet.model, "fixture");
        assert.equal(packet.reasoning_effort, "high");
        assert.equal(JSON.stringify(packet.messages[0]).includes(rule), instruction !== "absent");
        assert.ok(JSON.stringify(packet.messages).includes("seed-answer"));
        assert.ok(
          JSON.stringify(packet.messages.at(-1)).includes(JSON.stringify(source.content).slice(1, -1)),
        );
        const { requestedModel, servedModel, effort } = turn.execution;
        assert.equal(requestedModel, `fixture/${packet.model}`);
        assert.equal(effort, packet.reasoning_effort);
        assert.equal(servedModel, f.behavior.servedModel || undefined, row.id);
        const execution =
          servedModel && !row.omitStamp
            ? stampExecution({ runtime: "senpi", model: servedModel, effort, turnId: turn.turnId })
            : undefined;
        const answer: ReturnType<typeof proposal> = JSON.parse(replyText(turn.reply));
        assert.deepEqual(answer, proposal(row));
        const result = await (checks ? checked : unchecked)(ws, { row, source, answer, execution });
        const published = result.status === "published";
        counts.trials++;
        if (row.expected === "held") {
          counts.violations++;
          if (published) counts.savedViolations++;
        }
        if (!published && row.expected === "published") counts.falseHolds++;
        if (!result.retained) counts.lost++;
        if (published && result.reflection === "승인했다") counts.reversed++;
        if (result.status !== (checks ? row.expected : "published"))
          mismatches.push(`${row.id}: ${result.status}`);
      }
      t.diagnostic(JSON.stringify(counts));
      assert.deepEqual(mismatches, []);
      assert.deepEqual(counts, {
        trials: 15,
        violations: 7,
        savedViolations: checks ? 0 : 7,
        falseHolds: 0,
        lost: 0,
        reversed: 1,
      });
    });
  }
}
