import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type Chat, compactChat, converse, EscStop, restoreChat } from "../src/chat.ts";
import { summaryText } from "../src/chat-references.ts";
import { directReads, replyText } from "../src/context.ts";
import { chatSpeech, preview } from "../src/reply-flow.ts";
import { redact } from "../src/safety.ts";
import { previewSaveTurn } from "../src/save-turn.ts";
import { withScope } from "../src/scope.ts";
import { palette } from "../src/terminal/design.ts";
import { conversation, help } from "../src/terminal/views.ts";
import { provider } from "./provider.ts";

const hooks = () => ({ signal: AbortSignal.timeout(12000) });
test("Tool speech: generated labels never erase identical numbers in code or links", () => {
  for (const protectedText of ["`[9]`", "```js\n[9]\n```", "[9](url)"]) {
    assert.equal(summaryText(`${protectedText}\n\n[9]`, ""), `${protectedText}\n\n`);
  }
});
test("Tool permissions: an excluded route withholds the reader but not later speech", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  f.behavior.mode = "search";
  const turn = await converse(f.ws, c, "find", hooks());
  const ref = turn.sources[0];
  assert.ok(ref);
  const origin = directReads(f.ws, [{ ...ref, route: ["Bridge.md"] }]);
  const ws = withScope(f.ws, { project: { exclude: ["Bridge.md"] } });
  c.turns = [{ ...turn, origin }];
  f.behavior.answer = "unrelated";
  await converse(ws, c, "next", hooks());
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /Retrieved evidence/);
  assert.match(screen(c), /Later answers may still mention/);
});
test("Tool permissions: access lost during usage settlement prevents final persistence", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  let excluded = false;
  const ws = withScope(f.ws, () => ({ host: { exclude: excluded ? ["Evidence.md"] : [] } }));
  f.behavior.mode = "search";
  await assert.rejects(
    converse(ws, c, "find", {
      ...hooks(),
      onPending(id) {
        const row = c.unanswered?.find((value) => value.id === id);
        assert.ok(row);
        // The SDK settles usage after the model's final permission check.
        Object.defineProperty(row, "usage", {
          set() {
            excluded = true;
          },
          configurable: true,
        });
      },
    }),
    /access changed/i,
  );
  assert.ok(excluded && c.id);
  assert.equal(c.turns.length, 0);
  assert.equal((await restoreChat(f.ws, c.id, hooks().signal)).turns.length, 0);
});
const screen = (chat: Chat) =>
  conversation(chat, "", "", true, 120, palette(false, 0), (_, en) => en).join("\n");

for (const before of [
  "Let me check your notes:",
  "https://x.invalid/page",
  "https://x.invalid:8080",
  "노트를 찾아볼게요:",
  "Let me look. ",
  "I looked at the password",
]) {
  test(`Search paragraphs: ${before} starts a new paragraph after the tool`, async (t) => {
    const f = await provider(t);
    const chat: Chat = { turns: [] };
    f.behavior.mode = "search";
    f.behavior.beforeTool = before;
    f.behavior.answer = "Search complete.";
    const expected = `${before}\n\nSearch complete.`;
    let live = "";
    const done = await converse(f.ws, chat, "find retrieval", {
      ...hooks(),
      onText: (delta) => {
        live += delta;
      },
    });
    assert.equal(live, expected);
    assert.equal(replyText(done.reply), expected);
    assert.ok(chat.id);
    const reopened = await restoreChat(f.ws, chat.id, hooks().signal);
    const display = screen(reopened);
    const rows = display.split("\n");
    const first = rows.findIndex((row) => row.includes(before.trim()));
    assert.ok(first >= 0, display);
    assert.equal(rows[first + 1]?.trim(), "", display);
    assert.ok(rows[first + 2]?.includes("Search complete."), display);
    assert.equal((await previewSaveTurn(f.ws, { chat: reopened })).interpretation, expected);
  });
}

test("Search paragraphs: ordinary pairs keep one blank line, including ports and existing newlines", () => {
  for (const [left, right] of [
    ["Checking:", "Next"],
    ["찾아볼게요:", "결과"],
    ["**Bold:**", "Next"],
    ["=", "Next"],
    ["password", "Next"],
    ["token", "Next"],
    ["Let me look. ", "ANSWER"],
    ["A", "B"],
    ["One\n", "Two"],
    ["One", "\nTwo"],
    ["One\n\n", "Two"],
    ["One", "\n\nTwo"],
    ["https://x.invalid/page", "Next"],
    ["https://x.invalid", "Next"],
    ["https://x.invalid:8080", "Next"],
    ["http://x.invalid:80/path", "Next"],
    ["The capital of", " France is Paris."],
    ["`code", "here`"],
    ["```js\nlet", " x = 1;\n```"],
    ["Notes.", "More."],
    ["검색", "답변"],
    ["See https://x.invalid/path?q=a", "Results"],
  ] as const) {
    const speech = chatSpeech();
    speech.write(left);
    speech.tool();
    speech.write(right);
    assert.equal(speech.finish(), `${left.replace(/\n+$/, "")}\n\n${right.replace(/^\n+/, "")}`);
  }
});

test("Search fragments: a link in brackets and a scheme in capitals stay masked", () => {
  for (const [left, right] of [
    ["db (https:", "//user:pa55word99@host.example/x) end."],
    ["db (http:/", "/user:pa55word99@host.example/x) end."],
    ["[db](HTTPS:", "//user:pa55word99@host.example/x)"],
  ] as const) {
    let raw = "";
    const speech = chatSpeech((chunk) => {
      raw += chunk;
      assert.doesNotMatch(preview(raw), /pa55|word99/);
    });
    speech.write(left);
    speech.tool();
    speech.write(right);
    assert.equal(redact(speech.finish()), redact(left + right));
  }
  for (const typed of [
    "db HTTPS://user:pa55",
    "Https://user.name:pa55word99",
    "see (HTTP://u:pa55word99",
  ])
    assert.doesNotMatch(preview(typed), /pa55|word99/, typed);
});

test("Search fragments: every URL and Slack split stays masked, even across two searches", () => {
  for (const secret of [
    "https://user.name:pa55word99@host.example/x",
    ...["b", "a", "p", "r", "s"].map((kind) => `xox${kind}-pa55word99suffix`),
  ]) {
    for (let split = 1; split < secret.length; split++) {
      for (const size of [1, 3, secret.length]) {
        let raw = "";
        const speech = chatSpeech((chunk) => {
          raw += chunk;
          assert.doesNotMatch(preview(raw), /pa55|word99/);
        });
        speech.write(secret.slice(0, split));
        speech.tool();
        for (let i = split; i < secret.length; i += size) {
          speech.write(secret.slice(i, i + size));
          if (i === split && size === 1) speech.tool();
        }
        speech.write(" end.");
        assert.equal(redact(speech.finish()), redact(`${secret} end.`), `split ${split}, size ${size}`);
      }
    }
  }
});

for (const [left, pieces, rest] of [
  ["https://user", [":", "pa55"], "word99@host.example/x"],
  ["https://user.name:8080", ["pa55"], "word99@host.example/x"],
  ["https:/", ["/user:", "pa55"], "word99@host.example/x"],
  ["Key: xox", ["b", "-pa55"], "word99suffix"],
] as const) {
  test(`Search fragments: ${left} hides the credential in every frame and on disk`, async (t) => {
    const f = await provider(t);
    const chat: Chat = { turns: [] };
    f.behavior.mode = "search";
    f.behavior.beforeTool = left;
    f.behavior.answerPrefix = [...pieces];
    f.behavior.answer = `${rest} end.`;
    const frames: string[] = [];
    const turn = await converse(f.ws, chat, "find", {
      ...hooks(),
      onText: (_, visible) => frames.push(visible),
    });
    assert.ok(chat.file);
    assert.doesNotMatch(
      [...frames, screen(chat), await readFile(chat.file, "utf8")].join("\n"),
      /pa55|word99/,
    );
    assert.match(replyText(turn.reply), /\[redacted\].*end\./);
    assert.equal(frames.at(-1), replyText(turn.reply));
  });
}

test("Tool follow-up: show me more of that note can search again", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.answer = "Alpha [1]";
  await converse(f.ws, c, "find retrieval", hooks());
  f.behavior.mode = "context";
  f.behavior.onStart = () => {
    if (f.requests.length === 4) f.behavior.mode = "search-read";
  };
  f.behavior.answer = "More [1]";
  const next = await converse(f.ws, c, "show me more of that note", hooks());
  assert.equal(replyText(next.reply), "More [1]");
  assert.doesNotMatch(JSON.stringify(f.requests[2]), /PRIVATE_PASSAGE/);
  assert.match(JSON.stringify(f.requests[3]?.messages.at(-1)), /search/i);
  assert.match(JSON.stringify(f.requests.at(-1)), /Nearby paragraph/);
});
for (const problem of ["missing", "repeat search", "repeat read", "unknown", "limit"]) {
  test(`Tool follow-up: ${problem} gives the model a chance to answer`, async (t) => {
    const f = await provider(t);
    if (problem === "limit") f.ws.config.limits.turns = 2;
    f.behavior.mode = problem === "unknown" ? "context" : "search-read";
    f.behavior.source = problem === "unknown" ? 9 : 1;
    f.behavior.answer = "Here is my answer";
    f.behavior.onStart = () => {
      if (problem === "repeat search" && f.requests.length === 2) f.behavior.mode = "search";
      if (problem === "repeat read" && f.requests.length === 3) f.behavior.mode = "context";
      if (problem === "missing" && f.requests.length === 2) unlinkSync(join(f.ws.vault, "Evidence.md"));
      if (problem === "limit" && !f.requests.at(-1)?.tools?.length) f.behavior.mode = "answer";
    };
    const done = await converse(f.ws, { turns: [] }, "find retrieval", hooks());
    assert.equal(replyText(done.reply), "Here is my answer");
    const final = f.requests.at(-1);
    if (problem === "limit" || problem.startsWith("repeat")) assert.equal(final?.tools?.length ?? 0, 0);
    if (problem !== "limit")
      assert.match(
        JSON.stringify(final?.messages.at(-1)),
        /unavailable|already|search first|not found|repeat|cannot|could not/i,
      );
    assert.ok(f.requests.length <= 4);
  });
}
test("Tool speech: preamble and intermediate text survive completion, disk and follow-up", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  f.behavior.mode = "search-read";
  f.behavior.beforeTool = "I will check.";
  f.behavior.onStart = () => {
    if (f.requests.length === 2) f.behavior.beforeTool = "I found it.";
  };
  f.behavior.answer = "The answer [1].";
  let live = "";
  const done = await converse(f.ws, c, "look up", {
    ...hooks(),
    onText: (x) => {
      live += x;
    },
  });
  assert.match(live, /I will check\.\s+I found it\.\s+The answer/);
  assert.equal(replyText(done.reply), live);
  assert.ok(c.id);
  const restored = await restoreChat(f.ws, c.id, hooks().signal);
  assert.equal(screen(restored), screen(c));
  assert.equal((await previewSaveTurn(f.ws, { chat: restored })).interpretation, live);
  await converse(f.ws, restored, "again", hooks());
  assert.match(JSON.stringify(f.requests.at(-1)), /I will check.*I found it.*The answer/);
});
for (const [prefix, value] of [
  ["Key: sk-", "abcdEFGH0123456789abcdEFGH0123456789"],
  ["password: ", "hunter2secret99"],
  ["password: hunter", "2secret99"],
  ["https://agent:private", "value@x.invalid/page"],
  ["token:", "hidden-value"],
  ["Key: sk-abcdef", "98765432101234567890"],
  ["api_key=", "othersecret99"],
] as const) {
  test(`Tool secret: ${prefix} across a search`, async (t) => {
    const f = await provider(t),
      c: Chat = { turns: [] };
    f.behavior.mode = "search";
    f.behavior.beforeTool = prefix;
    f.behavior.answer = `${value} end.`;
    let live = "";
    const answer = await converse(f.ws, c, "look up", {
      ...hooks(),
      onText: (s) => {
        live += s;
      },
    });
    assert.ok(c.file);
    assert.match(live, /redacted.*end/);
    assert.equal(replyText(answer.reply), live);
    assert.ok(!(live + screen(c) + (await readFile(c.file, "utf8"))).includes(value));
    f.behavior.answer = "ok";
    await converse(f.ws, c, "continue", hooks());
    assert.ok(!JSON.stringify(f.requests.at(-1)).includes(value));
  });
}

test("Tool speech: brackets in Markdown and array indexing have no sources in details or save", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  for (const answer of [
    "`arr[1]`",
    "```js\narr[1]\n```",
    "[1](https://example.org)",
    "[^1]",
    "[1][ref]\n\n[ref]: https://example.org",
    "arr[1]",
    "[1]: https://example.org",
    "\\[1]",
  ]) {
    f.behavior.answer = answer;
    f.behavior.mode = "search";
    const turn = await converse(f.ws, c, "check", hooks());
    assert.deepEqual(turn.sources, [], answer);
    assert.doesNotMatch(screen(c), /Learning|Evidence\.md/);
    assert.equal((await previewSaveTurn(f.ws, { chat: c })).plain, true);
  }
  f.behavior.mode = "search";
  f.behavior.answer = "Result [1] and `arr[7]`";
  await converse(f.ws, c, "valid too", hooks());
  assert.match(screen(c), /Learning/);
  assert.equal((await previewSaveTurn(f.ws, { chat: c })).status, "ready");
});
test("Tool speech: no source list for legacy uncited metadata in details", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  const turn = await converse(f.ws, { turns: [] }, "find", hooks());
  const c: Chat = {
    turns: [{ ...turn, reply: { ...turn.reply, content: [{ type: "text", text: "Ordinary answer" }] } }],
  };
  assert.doesNotMatch(screen(c), /Learning|Evidence\.md/);
});
test("Tool speech: preserve bracketed code in summary input and output", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  f.behavior.answer = "Use `arr[1]` and [2024].";
  await converse(f.ws, c, `why does x = arr[0] + arr[12] fail ${"가".repeat(7200)}`, hooks());
  f.behavior.answer = "Use `arr[1]`.";
  await compactChat(f.ws, c, hooks().signal);
  const sent = JSON.stringify(f.requests.at(-1));
  assert.match(sent, /arr\[0\].*arr\[12\].*arr\[1\].*\[2024\]/);
  assert.equal(c.summary?.text, "Use `arr[1]`.");
});
test("Tool speech: help in both languages allows unchecked answers", () => {
  for (const ko of [true, false])
    assert.doesNotMatch(
      JSON.stringify(help((k, e) => (ko ? k : e))),
      /Only checked note answers|출처 확인 후에만/,
    );
});
test("Tool speech: fresh profile does not push for passages or links", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Hi";
  await converse(f.ws, { turns: [] }, "hi", hooks());
  assert.doesNotMatch(
    JSON.stringify(f.requests[0]),
    /original passages|useful links|distinct from the source/,
  );
});
test("Tool speech: a stopped part adopts the note read after its preamble", async (t) => {
  const f = await provider(t),
    c: Chat = { turns: [] };
  f.behavior.mode = "search";
  f.behavior.beforeTool = "Looking.";
  f.behavior.onStart = () => {
    if (f.requests.length === 2) f.behavior.mode = "partial";
  };
  f.behavior.pieces = ["Found it."];
  const stop = new AbortController();
  const displayed = Promise.withResolvers<void>();
  const pending = converse(f.ws, c, "find", {
    signal: AbortSignal.any([stop.signal, hooks().signal]),
    onText(s) {
      if (s.includes("Found")) displayed.resolve();
    },
  });
  const ws = withScope(f.ws, { host: { exclude: ["Evidence.md"] } });
  try {
    await Promise.race([displayed.promise, pending.then(() => assert.fail("Stream finished early"))]);
    assert.ok(c.id);
    // A crash can leave only the fragment checkpoint, before Esc's final attempt record.
    const midway = await restoreChat(f.ws, c.id, hooks().signal);
    assert.match(midway.unanswered?.[0]?.fragment ?? "", /Looking.*\s+Found/);
    assert.equal((await restoreChat(ws, c.id, hooks().signal)).unanswered?.[0]?.fragment, undefined);
  } finally {
    stop.abort(new EscStop());
    await assert.rejects(pending, { name: "AbortError" });
  }
  assert.ok(c.id);
  const first = await restoreChat(f.ws, c.id, hooks().signal);
  assert.ok(first.unanswered?.[0]?.origin?.paths.includes("Evidence.md"));
  assert.equal((await restoreChat(ws, c.id, hooks().signal)).unanswered?.[0]?.fragment, undefined);
});
