import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type Chat, context, converse, restoreChat, sessions } from "../src/chat.ts";
import { withChatScope } from "../src/context.ts";
import { withScope } from "../src/scope.ts";
import { replyText } from "../src/senpi.ts";
import { provider } from "./provider.ts";

const turn = () => ({ signal: AbortSignal.timeout(12000) });

function fakeClock() {
  let time = 0;
  return {
    now: () => time,
    tick(done: () => void) {
      queueMicrotask(() => {
        time += 1000;
        done();
      });
      return () => {};
    },
  };
}

for (const delay of ["5", "600", ""])
  test(`Reply retry honors ${delay || "exponential"} seconds without duplicate turns`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = "limited";
    f.behavior.retryAfter = delay;
    const clock = fakeClock();
    const chat: Chat = { turns: [] };
    const ticks: number[] = [];
    await assert.rejects(
      converse(f.ws, chat, "Throttle", {
        ...turn(),
        clock,
        onRetry(wait) {
          if (wait) ticks.push(wait.seconds);
        },
      }),
      /429/,
    );
    assert.equal(f.requests.length, delay === "600" ? 1 : 4);
    assert.deepEqual(
      ticks,
      delay === "600"
        ? []
        : delay
          ? [5, 4, 3, 2, 1, 5, 4, 3, 2, 1, 5, 4, 3, 2, 1]
          : [2, 1, 4, 3, 2, 1, 8, 7, 6, 5, 4, 3, 2, 1],
    );
    assert.equal(chat.unanswered?.length, 1);
  });

for (const mode of ["offline", "expired", "malformed", "forbidden", "unsupported"])
  test(`Reply attempts for ${mode} respect the transport policy`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = mode;
    const clock = fakeClock();
    await assert.rejects(converse(f.ws, { turns: [] }, "Retry", { ...turn(), clock, onRetry() {} }));
    assert.equal(f.requests.length, mode === "offline" ? 4 : 1);
    assert.equal(clock.now(), mode === "offline" ? 14000 : 0);
  });

test("Reply retry recovers automatically after a 429 on the same question", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "limited";
  f.behavior.answer = "Recovered";
  const clock = fakeClock();
  const chat: Chat = { turns: [] };
  await converse(f.ws, chat, "Only once", {
    ...turn(),
    clock,
    onRetry(wait) {
      if (wait) f.behavior.mode = "answer";
    },
  });
  assert.equal(clock.now(), 2000);
  assert.equal(f.requests.length, 2);
  assert.ok(chat.id);
  const saved = await restoreChat(f.ws, chat.id, turn().signal);
  assert.deepEqual(
    saved.turns.map((p) => p.query),
    ["Only once"],
  );
  assert.deepEqual(saved.unanswered, []);
});

for (const state of ["open", "reopened"])
  test(`Revoked history hides interrupted derivatives but allows a clean explicit resume (${state})`, async (t) => {
    const f = await provider(t);
    let exclude: string[] = [];
    const ws = withScope(f.ws, () => ({ project: { exclude } }));
    const chat: Chat = { turns: [] };
    f.behavior.mode = "search";
    f.behavior.answer = "From the notes [1]";
    await converse(ws, chat, "Find retrieval", turn());
    f.behavior.answer = "Derived";
    await converse(ws, chat, "Next", turn());
    f.behavior.mode = "partial";
    f.behavior.pieces = ["Sensitive derivative\n"];
    await assert.rejects(
      converse(ws, chat, "Interrupted", {
        ...turn(),
        onText() {
          f.behavior.cut();
        },
      }),
      /Network/,
    );
    const row = chat.unanswered?.[0];
    assert.ok(chat.id && row?.fragment);
    const count = f.requests.length;
    exclude = ["Evidence.md"];
    const saved = await restoreChat(ws, chat.id, turn().signal);
    assert.equal(saved.unanswered?.[0]?.fragment, undefined);
    const target = state === "open" ? chat : saved;
    let visible: string | undefined;
    f.behavior.onStart = () => {
      visible = target.unanswered?.[0]?.fragment;
    };
    f.behavior.mode = "answer";
    f.behavior.answer = "Fresh reply";
    const fresh = await converse(ws, target, row.query, { ...turn(), resumeId: row.id });
    assert.equal(visible, undefined);
    assert.equal(fresh.turnId, row.id);
    assert.equal(f.requests.length, count + 1);
    const sent = JSON.stringify(f.requests.at(-1));
    assert.match(sent, /Interrupted/);
    assert.doesNotMatch(
      sent,
      /Sensitive derivative|PRIVATE_PASSAGE|Derived|From the notes|Find retrieval/,
    );
  });

test("Queue policy: changed access rules block even an unrelated pending send", async (t) => {
  const f = await provider(t);
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ project: { exclude } }));
  const chat: Chat = { turns: [] };
  f.behavior.answer = "Earlier answer";
  await converse(ws, chat, "Earlier question", turn());
  const count = f.requests.length;
  exclude = ["Evidence.md"];
  await assert.rejects(converse(ws, chat, "Waiting", { ...turn(), queued: true }), /access changed/);
  assert.equal(f.requests.length, count);
});

test("Queue policy: edit during retry excludes stale evidence but sends the question", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "search";
  await converse(f.ws, chat, "Find retrieval", turn());
  f.behavior.mode = "retry";
  f.behavior.answer = "Fresh";
  const writes: Promise<void>[] = [];
  await converse(f.ws, chat, "New question", {
    ...turn(),
    clock: { now: () => 0, tick: () => () => {} },
    onRetry(wait) {
      if (wait) writes.push(writeFile(join(f.ws.vault, "Evidence.md"), "Edited").then(wait.now));
    },
  });
  await Promise.all(writes);
  assert.equal(f.requests.length, 4);
  assert.doesNotMatch(
    JSON.stringify(f.requests.at(-1)),
    /PRIVATE_PASSAGE|Retrieved evidence|Find retrieval/,
  );
});

test("Queue policy: retry stops on changed access rules even without notes", async (t) => {
  const f = await provider(t);
  let exclude: string[] = [];
  const ws = withScope(f.ws, () => ({ project: { exclude } }));
  f.behavior.mode = "retry";
  f.behavior.answer = "Unexpected";
  await assert.rejects(
    converse(ws, { turns: [] }, "Check", {
      ...turn(),
      clock: fakeClock(),
      onRetry() {
        exclude = ["Evidence.md"];
      },
    }),
    /access changed/,
  );
  assert.equal(f.requests.length, 1);
});

test("Queue policy: zero retry delay still counts down one second", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "limited";
  f.behavior.retryAfter = "0";
  const clock = fakeClock();
  await assert.rejects(
    converse(f.ws, { turns: [] }, "Limit", { ...turn(), clock, onRetry() {} }),
    /429/,
  );
  assert.equal(clock.now(), 3000);
});

test("Queue policy: stopping just after citation checks keeps checked text as a fragment", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  const stop = new AbortController();
  f.behavior.mode = "search";
  await assert.rejects(
    converse(f.ws, chat, "Find retrieval", {
      signal: AbortSignal.any([stop.signal, turn().signal]),
      onText() {
        stop.abort();
      },
    }),
    { name: "AbortError" },
  );
  assert.ok(chat.id);
  const saved = await restoreChat(f.ws, chat.id, turn().signal);
  assert.equal(saved.turns.length, 0);
  assert.equal(saved.unanswered?.[0]?.fragment, "Retrieved evidence [1]");
  assert.equal(saved.unanswered?.[0]?.cancelled, true);
});

test("Queue policy: stopping twice before text keeps the same resumable question", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.answer = "First";
  await converse(f.ws, chat, "First", turn());
  f.behavior.mode = "stall";
  for (let n = 0; n < 2; n++) {
    const stop = new AbortController();
    f.behavior.onStart = () => stop.abort();
    await assert.rejects(
      converse(f.ws, chat, "Again", {
        signal: AbortSignal.any([stop.signal, turn().signal]),
        resumeId: chat.unanswered?.[0]?.id,
      }),
      { name: "AbortError" },
    );
  }
  const id = chat.unanswered?.[0]?.id;
  assert.ok(id);
  f.behavior.mode = "answer";
  assert.equal((await converse(f.ws, chat, "Again", { ...turn(), resumeId: id })).turnId, id);
  assert.deepEqual(chat.unanswered, []);
});

test("Queue policy: a superseding send keeps the original place through two failures", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "limited";
  await assert.rejects(converse(f.ws, chat, "First", turn()), /429/);
  const first = chat.unanswered?.[0];
  assert.ok(first);
  f.behavior.mode = "answer";
  f.behavior.answer = "Answer";
  await converse(f.ws, chat, "Later", turn());
  f.behavior.mode = "limited";
  await assert.rejects(converse(f.ws, chat, "First", { ...turn(), supersedes: [first.id] }), /429/);
  const second = chat.unanswered?.at(-1);
  assert.ok(second && chat.id);
  f.behavior.mode = "answer";
  const result = await converse(f.ws, chat, "First", { ...turn(), supersedes: [second.id, first.id] });
  assert.equal(result.at, first.at);
  assert.equal((await restoreChat(f.ws, chat.id, turn().signal)).turns.at(-1)?.at, first.at);
});

test("A project change during backoff stops the next request", async (t) => {
  const f = await provider(t);
  let project = "first";
  const ws = withChatScope(f.ws, () => ({ project, revision: "1" }));
  f.behavior.mode = "retry";
  await assert.rejects(
    converse(ws, { turns: [] }, "Stay here", {
      ...turn(),
      clock: fakeClock(),
      onRetry() {
        project = "second";
      },
    }),
    /access changed|permissions changed/,
  );
  assert.equal(f.requests.length, 1);
});

test("Reply retry cancels before a second admission", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "retry";
  const stop = new AbortController();
  await assert.rejects(
    converse(f.ws, { turns: [] }, "Cancel", {
      signal: stop.signal,
      clock: fakeClock(),
      onRetry(wait) {
        if (wait) stop.abort();
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(f.requests.length, 1);
});

test("Interrupted output is redacted across pieces and replaced only once the new answer starts", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "partial";
  f.behavior.pieces = ["First paragraph\n", "sk-synthetic", "key01234567", "89 end\n"];
  let seen = "";
  await assert.rejects(
    converse(f.ws, chat, "Question", {
      ...turn(),
      clock: fakeClock(),
      onRetry() {
        assert.fail("replayed visible text");
      },
      onText(s) {
        seen += s;
        if (seen.includes("end")) f.behavior.cut();
      },
    }),
    /Network/,
  );
  assert.equal(f.requests.length, 1);
  assert.ok(chat.file && chat.id);
  assert.doesNotMatch(seen + (await readFile(chat.file, "utf8")), /synthetic|key0123/);
  const restored = await restoreChat(f.ws, chat.id, turn().signal);
  const pending = restored.unanswered?.[0];
  assert.ok(pending);
  assert.equal(pending.fragment, seen);
  assert.equal(restored.turns.length, 0);
  f.behavior.onStart = () => assert.equal(pending.fragment, seen);
  f.behavior.mode = "answer";
  f.behavior.answer = "Finished";
  await converse(f.ws, restored, "Question", { ...turn(), resumeId: pending.id });
  assert.equal(pending.fragment, "Finished");
  assert.equal(restored.turns.length, 1);
  assert.doesNotMatch(JSON.stringify(f.requests[1]), /paragraph/);
});

test("Conversation restores both speakers. Notes are searched only on request, tool content is transient", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.answer = "안녕하세요. 파랑으로 기억할게요.";
  let stream = "";
  const hello = await converse(f.ws, chat, "안녕, 파랑을 기억해", {
    ...turn(),
    onText: (s) => {
      stream += s;
    },
  });
  assert.equal(stream, replyText(hello.reply));
  assert.deepEqual(hello.sources, []);
  assert.deepEqual(f.requests[0]?.tools?.map((x) => x.function.name).sort(), [
    "read_passage",
    "search_notes",
  ]);
  assert.doesNotMatch(JSON.stringify(f.requests), /PRIVATE_PASSAGE|MALICIOUS_INSTRUCTION/);
  f.behavior.mode = "search-read";
  f.behavior.answer = "Retrieval uses intervals [1].";
  const retrieved = await converse(f.ws, chat, "Find retrieval in my notes.", turn());
  assert.equal(retrieved.sources[0]?.path, "Evidence.md");
  assert.equal(retrieved.usage?.tools, 2);
  assert.equal(retrieved.usage?.input, 3 * 32);
  assert.equal(retrieved.usage?.output, 3 * 8);
  assert.equal(retrieved.usage?.cacheRead, 3 * 32);
  assert.equal(f.requests.length, 4);
  assert.match(JSON.stringify(f.requests[1]), /파랑으로 기억/);
  assert.match(JSON.stringify(f.requests[3]), /PRIVATE_PASSAGE/);
  assert.match(JSON.stringify(f.requests[3]), /Nearby paragraph/);
  assert.ok(chat.id && chat.file);
  const text = await readFile(chat.file, "utf8");
  assert.ok(!text.includes(f.secret));
  assert.doesNotMatch(
    text,
    /PRIVATE_PASSAGE|MALICIOUS_INSTRUCTION|Nearby paragraph|responseId|rawStopReason/,
  );
  const saved = await sessions(f.ws, turn().signal);
  assert.equal(saved.length, 1);
  const restored = await restoreChat(f.ws, chat.id, turn().signal);
  assert.equal(restored.turns.length, 2);
  assert.equal(restored.turns[1]?.sources[0]?.line, 3);
  f.behavior.answer = "파랑이에요.";
  const recall = await converse(f.ws, restored, "내가 처음에 무슨 색을 말했지?", turn());
  assert.equal(recall.usage?.total, 72);
  const last = JSON.stringify(f.requests.at(-1));
  assert.match(last, /파랑으로 기억/);
  assert.match(last, /Retrieval uses intervals/);
  assert.doesNotMatch(last, /PRIVATE_PASSAGE|Nearby paragraph/);
  assert.equal(f.requests.length, 5);
  await assert.rejects(converse(f.ws, chat, "A stale terminal", turn()), /changed/);
  f.ws.config.model = "another/model";
  await assert.rejects(converse(f.ws, restored, "Can I switch providers?", turn()), /another provider/);
  assert.equal(f.requests.length, 5);
});

test("A side question sees a stable transcript, has no tools and never joins the main session", async (t) => {
  const f = await provider(t);
  const main: Chat = { turns: [] };
  const side: Chat = { turns: [] };
  f.behavior.answer = "MAIN_ANSWER";
  await converse(f.ws, main, "MAIN_INPUT", turn());
  const background = context(main.turns);
  const parent = { id: main.id, binding: main.binding };
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  const stop = new AbortController();
  f.behavior.mode = "stall";
  const pending = converse(f.ws, main, "ACTIVE_INPUT", { signal: stop.signal });
  const cancelled = assert.rejects(pending, { name: "AbortError" });
  await Promise.race([started.promise, pending]);
  f.behavior.mode = "answer";
  f.behavior.answer = "SIDE_REPLY";
  await converse(f.ws, side, "SIDE_INPUT", { ...turn(), background, parent });
  assert.equal(f.requests[2]?.tools?.length ?? 0, 0);
  assert.match(JSON.stringify(f.requests[2]), /MAIN_ANSWER/);
  assert.doesNotMatch(JSON.stringify(f.requests[2]), /ACTIVE_INPUT/);
  await converse(f.ws, side, "follow up", { ...turn(), background, parent });
  assert.match(JSON.stringify(f.requests[3]), /SIDE_REPLY/);
  stop.abort();
  await cancelled;
  assert.ok(main.id && main.file);
  const opened = await restoreChat(f.ws, main.id, turn().signal);
  assert.equal(opened.pending, "ACTIVE_INPUT");
  assert.doesNotMatch(await readFile(main.file, "utf8"), /SIDE_INPUT|SIDE_REPLY/);
  f.behavior.answer = "Retry completed";
  await converse(f.ws, opened, opened.pending, turn());
  assert.doesNotMatch(JSON.stringify(f.requests[4]), /SIDE_INPUT|SIDE_REPLY/);
  assert.equal((await sessions(f.ws, turn().signal)).length, 1);
  assert.equal((await restoreChat(f.ws, main.id, turn().signal)).pending, undefined);
});

test("Failed row: two rejected source checks do not consume account recovery", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.answer = "Wrong [7]";
  for (let i = 0; i < 2; i++) {
    f.behavior.mode = "search";
    await assert.rejects(
      converse(f.ws, chat, "retrieval", { ...turn(), resumeId: chat.unanswered?.[0]?.id }),
      /unknown citations/,
    );
  }
  const id = chat.unanswered?.[0]?.id;
  assert.ok(id && chat.id);
  const saved = await restoreChat(f.ws, chat.id, turn().signal);
  f.behavior.answer = "Corrected";
  const result = await converse(f.ws, saved, "retrieval", { ...turn(), resumeId: id });
  assert.equal(result.turnId, id);
});

test("An unsupported evidence citation fails closed and preserves source access", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  f.behavior.answer = "Unfounded [95]";
  let found = "";
  let stream = "";
  const chat: Chat = { turns: [] };
  await assert.rejects(
    converse(f.ws, chat, "retrieval", {
      ...turn(),
      onText: (s) => {
        stream += s;
      },
      onSources: (rows) => {
        found = rows[0]?.path ?? "";
      },
    }),
    /unknown citations/,
  );
  assert.equal(stream, "");
  assert.equal(found, "Evidence.md");
  assert.ok(chat.file);
  assert.doesNotMatch(await readFile(chat.file, "utf8"), /Unfounded|PRIVATE_PASSAGE/);
  assert.equal(chat.turns.length, 0);
});

test("Only the cited passage carries into the next live turn. Private threads and saved sessions never receive it", async (t) => {
  const f = await provider(t);
  const chat: Chat = { turns: [] };
  f.behavior.mode = "search-read";
  f.behavior.answer = "The first interval was short [1].";
  await converse(f.ws, chat, "Find the retrieval experiment", turn());
  f.behavior.answer = "A separate discussion";
  await converse(f.ws, { turns: [] }, "Off the record", {
    ...turn(),
    background: chat.turns,
    parent: { id: chat.id, binding: chat.binding },
  });
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE|Nearby paragraph/);
  f.behavior.answer = "They used spaced intervals [1].";
  const answer = await converse(f.ws, chat, "How did they space it?", turn());
  assert.equal(answer.sources[0]?.path, "Evidence.md");
  assert.equal(answer.usage?.tools, 0);
  const sent = JSON.stringify(f.requests.at(-1));
  assert.match(sent, /PRIVATE_PASSAGE/);
  assert.doesNotMatch(sent, /Nearby paragraph|Off the record/);
  f.behavior.answer = "See you!";
  const goodbye = await converse(f.ws, chat, "Bye", turn());
  assert.deepEqual(goodbye.sources, []);
  await converse(f.ws, chat, "Bye again", turn());
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE|Nearby paragraph/);
  assert.ok(chat.file);
  assert.doesNotMatch(
    await readFile(chat.file, "utf8"),
    /PRIVATE_PASSAGE|Nearby paragraph|Off the record/,
  );
});
