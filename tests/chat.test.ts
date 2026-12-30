import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { type Chat, context, converse, restoreChat, sessions } from "../src/chat.ts";
import { replyText } from "../src/senpi.ts";
import { provider } from "./provider.ts";

const turn = () => ({ signal: AbortSignal.timeout(12000) });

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
