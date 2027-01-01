import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { TerminalScreen, TerminalSession } from "@earendil-works/pi-pty";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { resolveSourceSelection } from "@earendil-works/pi-tui/dist/selection-source.js";
import type { Chat } from "../src/chat.ts";
import { cover, hud, palette } from "../src/terminal/design.ts";
import { highlights } from "../src/terminal/find.ts";
import { answerTexts, codeBlocks, conversation, help, show } from "../src/terminal/views.ts";
import { draftClock, readingTime } from "./draft-clock.ts";
import { fixture } from "./fixture.ts";
import { provider } from "./provider.ts";

type Environment = Awaited<ReturnType<typeof fixture>>;
async function launch(
  t: TestContext,
  { root, env, clock }: Environment & { clock?: Awaited<ReturnType<typeof draftClock>> },
  args: string[],
  cols = 80,
  rows = 24,
) {
  const screen = new TerminalScreen({ cols, rows });
  const pty = new TerminalSession({
    command: process.execPath,
    args: [...(clock?.node ?? readingTime), resolve("src/cli.ts"), ...args],
    cwd: root,
    cols,
    rows,
    timeoutMs: 30_000,
    env: {
      ...env,
      TMPDIR: root,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      ATA_LANG: undefined,
      LANG: "en_US.UTF-8",
      NO_COLOR: undefined,
      FORCE_COLOR: "3",
      NODE_TEST_CONTEXT: undefined,
    },
  });
  let bytes = "";
  const decoder = new TextDecoder();
  pty.onData((chunk) => {
    const part = decoder.decode(chunk, { stream: true });
    bytes += part;
    void screen.feed(part);
  });
  pty.start();
  t.after(async () => {
    if (!pty.exited) await pty.terminate();
    screen.dispose();
  });
  assert.equal(pty.backend, "native");
  async function see(pattern: RegExp) {
    const deadline = Date.now() + 9500;
    let display = "";
    while (Date.now() < deadline) {
      await screen.flush();
      display = screen.snapshot().visibleGrid.join("\n");
      if (pattern.test(display)) return display;
      if (pty.exited) break;
      await wait(25);
    }
    assert.fail(`Screen did not match ${pattern}\n${display}`);
  }
  const send = (value: string) => assert.ok(pty.write(value).ok);
  const enter = async (value: string) => {
    // Before the composer starts raw mode the tty translates CR to LF (Ctrl+J).
    if (!bytes.includes("\x1b[?1049h")) await see(/│ › /);
    const masked = screen.snapshot().visibleGrid.some((line) => line.includes("Hidden input"));
    send(`\x1b[200~${value}\x1b[201~`);
    await see(
      masked ? /› \*+/ : new RegExp(`│ › ${value.slice(0, 8).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );
    send("\r");
  };
  return {
    see,
    send,
    enter,
    pty,
    screen,
    bytes: () => bytes,
    async close() {
      send("\x04");
      const exit = await pty.waitExit();
      assert.equal(exit.exitCode, 0);
      assert.ok(bytes.includes("\x1b[?1049l"));
    },
  };
}

test("CJK, narrow terminals, color modes and long references keep bounded rows", () => {
  for (const w of [24, 36, 52, 68, 80, 100, 132, 220]) {
    for (const light of [true, false]) {
      for (const level of [0, 2, 3] as const) {
        const t = (ko: string) => ko;
        const p = palette(light, level);
        const lines = [
          ...cover(w, 25, p),
          ...cover(w, 15, p),
          ...show(
            {
              title: "질문",
              expanded: true,
              items: [
                {
                  title: "Note",
                  text: "한국어 ".repeat(200),
                  path: `${"가".repeat(200)}.md`,
                  line: 2,
                  end: 5,
                  digest: "sample",
                },
              ],
            },
            w,
            p,
            t,
          ),
        ];
        assert.ok(lines.every((line) => visibleWidth(line) <= w));
        if (level === 0)
          assert.ok(
            lines.every((line) => stripTerminalSequences(line) === line.replaceAll("\x1b[0m", "")),
          );
      }
    }
  }
});

test("Korean suffixes after percentages render with no Markdown markers or hidden separators", () => {
  const text = show(
    { title: "검사", text: "**84%**였어요. **열한 명**이요." },
    65,
    palette(false, 3),
    (k) => k,
  )
    .map((s) => stripTerminalSequences(s))
    .join("\n");
  assert.match(text, /84%였어요\. 열한 명이요\./);
  assert.doesNotMatch(text, /\*\*|\ufeff/);
});

test("HUD keeps actions whole from narrow splits to full width", () => {
  const p = palette(false, 3);
  const detail = ["/open 1 source   ^O details", "/open 1   ^O", "/open 1"];
  for (const model of ["local/qwen3-4b", "example/long-reasoning-model-name-20261220"]) {
    for (let w = 22; w <= 112; w++) {
      for (const activity of [undefined, ["·  Searching notes   Esc", "·  Esc", "Esc"]]) {
        const text = hud(w, p, {
          model,
          folder: "Notes",
          thinking: "medium",
          percent: 89.3,
          detail,
          activity,
        });
        assert.ok(visibleWidth(text) <= w);
        const plain = stripTerminalSequences(text);
        assert.ok(
          (activity ?? detail).some((label) => plain.endsWith(label)),
          plain,
        );
      }
    }
  }
});

test("Narrow paragraphs keep a citation with the preceding words", () => {
  for (let width = 38; width <= 64; width++) {
    const lines = show(
      { title: "회상", text: "인출 연습 집단의 일주일 뒤 정답률은 84%였습니다. [1]" },
      width,
      palette(false, 0),
      (k) => k,
    );
    assert.ok(
      lines.some((line) => stripTerminalSequences(line).includes("84%였습니다. [1]")),
      String(width),
    );
  }
});

test("Conversation picker finds answer text and renames without changing the question", async (t) => {
  const f = await provider(t);
  const { converse, sessions, restoreChat } = await import("../src/chat.ts");
  f.behavior.answer = "orchidmarker";
  const signal = AbortSignal.timeout(20000);
  const seed = await converse(f.ws, { turns: [] }, "original question", { signal });
  assert.ok(seed.sessionId);
  const term = await launch(t, f, [...chatFlags, "-r"], 50);
  await term.see(/Resume session[\s\S]*original question/);
  term.send("orchidmarker");
  await term.see(/orchidmarker[\s\S]*original question/);
  term.send("\x12");
  await term.see(/Rename conversation/);
  term.send("\x05\x15새 이름\r");
  await term.see(/Resume session[\s\S]*새 이름/);
  term.send("\x1b");
  await term.see(/Type your message/);
  await term.close();
  assert.deepEqual(
    (await sessions(f.ws, signal)).map((row) => row.name),
    ["새 이름"],
  );
  assert.equal((await restoreChat(f.ws, seed.sessionId, signal)).turns[0]?.query, "original question");
  assert.equal(f.requests.length, 1);
});
async function homeSnapshot(root: string) {
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    files.set(
      path,
      entry.isSymbolicLink()
        ? `link:${await readlink(path)}`
        : entry.isDirectory()
          ? "directory"
          : (await readFile(path)).toString("base64"),
    );
  }
  return files;
}

test("Delete conversation keeps by default and removes only the selected file", async (t) => {
  const f = await provider(t);
  const { converse, sessions } = await import("../src/chat.ts");
  f.behavior.answer = "local reply";
  const signal = AbortSignal.timeout(20000);
  await converse(f.ws, { turns: [] }, "survivor", { signal });
  await converse(f.ws, { turns: [] }, "discard me", { signal });
  const selected = (await sessions(f.ws, signal)).find((row) => row.name === "discard me");
  assert.ok(selected);
  const term = await launch(t, f, [...chatFlags, "-r"]);
  await term.see(/Resume session/);
  term.send("discard");
  await term.see(/discard\s+[\s\S]*→ discard me/);
  const before = await homeSnapshot(f.root);
  term.send("\x1b[3~");
  await term.see(/Delete "discard me"\?[\s\S]*→ Keep/);
  term.send("\r\r\r");
  await term.see(/Resume session[\s\S]*discard me/);
  assert.deepEqual(await homeSnapshot(f.root), before);
  term.send("discard");
  await term.see(/discard\s+[\s\S]*→ discard me/);
  term.send("\x1b[3~");
  await term.see(/Delete "discard me"\?[\s\S]*→ Keep/);
  term.send("\x1b[B");
  await term.see(/→ Delete/);
  term.send("\r");
  assert.doesNotMatch(await term.see(/Resume session[\s\S]*survivor/), /discard me/);
  before.delete(selected.path);
  assert.deepEqual(await homeSnapshot(f.root), before);
  term.send("\x1b");
  await term.see(/Type your message/);
  await term.close();
});
test("Language follows the Korean locale and persists an English selection", async (t) => {
  const f = await fixture(t);
  const env = { ...f.env, LC_ALL: "ko_KR.UTF-8" };
  const term = await launch(t, { ...f, env }, []);
  await term.see(/메시지를 입력하세요/);
  await term.enter("/language en");
  await term.see(/Type your message/);
  await term.close();
  const next = await launch(t, { ...f, env }, [], 120);
  await next.see(/Type your message/);
  await next.enter("/settings");
  const screen = await next.see(
    new RegExp(`Automatic updates[\\s\\S]*Profile: ${f.ws.home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  );
  for (const text of [
    "Model",
    "Reasoning",
    "Language",
    "Theme",
    "Account",
    "Version",
    `Profile: ${f.ws.home}`,
  ])
    assert.ok(screen.includes(text), text);
  next.send("\x1b");
  await next.see(/Type your message/);
  await next.close();
});
test("Delete conversation refuses a second terminal, then detaches the open conversation", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "sample answer";
  const { converse, sessions } = await import("../src/chat.ts");
  const signal = AbortSignal.timeout(20000);
  await converse(f.ws, { turns: [] }, "selected title", { signal });
  const selected = (await sessions(f.ws, signal))[0];
  assert.ok(selected);
  const a = await launch(t, f, [...chatFlags, "-c"]);
  await a.see(/sample answer[\s\S]*Type your message/);
  const b = await launch(t, f, [...chatFlags, "-c"]);
  await b.see(/sample answer[\s\S]*Type your message/);
  const remove = async () => {
    await a.enter("/delete");
    await a.see(/Delete "selected title"\?[\s\S]*→ Keep/);
    a.send("\x1b[B");
    await a.see(/→ Delete/);
    a.send("\r");
  };
  const before = await homeSnapshot(f.root);
  await remove();
  await a.see(/open in another terminal/);
  assert.deepEqual(await homeSnapshot(f.root), before);
  await b.close();
  const alone = await homeSnapshot(f.root);
  await remove();
  await a.see(/Conversation deleted/);
  alone.delete(selected.path);
  for (const path of alone.keys()) if (path.startsWith(`${selected.path}.open-`)) alone.delete(path);
  assert.deepEqual(await homeSnapshot(f.root), alone);
  await a.close();
  assert.equal(f.requests.length, 1);
});
test("Language rejects unknown choices, respects one-run overrides and reports a read-only profile", async (t) => {
  const f = await fixture(t);
  const config = join(f.ws.home, "config.yaml");
  const original = await readFile(config);
  const term = await launch(t, f, ["--lang", "ko-KR"]);
  await term.see(/메시지를 입력하세요/);
  await term.enter("/language invalid");
  await term.see(/지원 언어/);
  await chmod(f.ws.home, 0o500);
  f.cleanup.defer(() => chmod(f.ws.home, 0o700));
  await term.enter("/language en");
  await term.see(/Language applies to this session only/);
  await term.close();
  assert.deepEqual(await readFile(config), original);
  assert.equal((await readdir(f.ws.home)).includes("appearance.json"), false);
});
test("Shell receives a continuation hint without the editor or an email in the title", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "sample answer";
  const term = await launch(t, f, chatFlags);
  await term.see(/Type your message/);
  await term.enter("sensitive@example.test other＠example.test hello");
  await term.see(/sample answer/);
  await term.close();
  const bytes = term.bytes();
  const titles = bytes
    .split("\x1b]2;")
    .slice(1)
    .map((value) => value.split("\x07")[0]);
  assert.match(titles.join("\n"), /ata - .*hello/);
  assert.doesNotMatch(titles.join("\n"), /[@＠]/);
  assert.ok(bytes.includes("\x1b[23;2t"));
  const shell = bytes.slice(bytes.lastIndexOf("\x1b[?1049l"));
  const [saved] = await (await import("../src/chat.ts")).sessions(f.ws, AbortSignal.timeout(5000));
  assert.ok(saved);
  assert.ok(shell.includes(`ata -r ${saved.id} --home ${f.ws.home} --vault ${f.ws.vault} --no-project`));
  assert.doesNotMatch(shell, /│ ›|sample answer|@|╭|╰|Type your message|New line:|─{4}/);
});
for (const risk of ["directory link", "saved draft"] as const)
  test(`Deletion checks a ${risk} that appears during confirmation`, async (t) => {
    const f = await provider(t);
    f.behavior.answer = "unchanged";
    const { converse } = await import("../src/chat.ts");
    const seed = await converse(f.ws, { turns: [] }, "candidate", {
      signal: AbortSignal.timeout(10000),
    });
    assert.ok(seed.sessionId);
    const term = await launch(t, f, [...chatFlags, "-r"]);
    await term.see(/→ candidate/);
    term.send("\x1b[3~");
    await term.see(/Delete "candidate"\?[\s\S]*Drafts and waiting messages[\s\S]*→ Keep/);
    if (risk === "directory link") {
      const original = join(f.ws.state, "conversations");
      const outside = join(f.root, "outside");
      await rename(original, outside);
      await symlink(outside, original, "dir");
    } else {
      const { saveDraft } = await import("../src/terminal/drafts.ts");
      assert.ok(
        await saveDraft(f.ws, seed.sessionId, { text: "private question", queued: ["queued question"] }),
      );
    }
    const before = await homeSnapshot(f.root);
    term.send("\x1b[B");
    await term.see(/→ Delete/);
    term.send("\r");
    if (risk === "directory link") await term.see(/Unsafe conversation path/);
    else {
      await term.see(/Conversation deleted/);
      const files = [...before.keys()].filter(
        (path) =>
          path.endsWith(`_${seed.sessionId}.jsonl`) ||
          (path.includes("/composer/") && path.endsWith(".json")),
      );
      assert.equal(files.length, 2);
      for (const file of files) before.delete(file);
    }
    assert.deepEqual(await homeSnapshot(f.root), before);
    await term.close();
  });
for (const kind of ["quoted", "control"])
  test(`Recovery list: shell arguments ${kind}`, async (t) => {
    const f = await provider(t);
    const name = kind === "quoted" ? "it's $HOME $(printf surprise) 한글" : "line\nbreak";
    const folder = join(f.root, name);
    await mkdir(folder);
    const term = await launch(t, f, [...chatFlags, "-C", folder]);
    f.behavior.answer = "saved reply";
    await term.enter("not a shell argument");
    await term.see(/saved reply[\s\S]*Type your message/);
    await term.close();
    const shell = term.bytes().split("\x1b[?1049l").at(-1) ?? "";
    if (kind === "control") {
      assert.doesNotMatch(shell, /ata -r|line|break/);
      return;
    }
    const command = shell.match(/ata -r [^\r\n]+/)?.[0];
    assert.ok(command);
    const { execFileSync } = await import("node:child_process");
    const result = execFileSync("/bin/sh", ["-c", `ata(){ printf '%s\\0' "$@"; }; ${command}`], {
      env: f.env,
      cwd: f.root,
      encoding: "utf8",
    });
    assert.deepEqual(result.split("\0").slice(2), [
      "--home",
      f.ws.home,
      "--vault",
      folder,
      "--no-project",
      "",
    ]);
  });
test("Recovery list: Ctrl+D during initial load cancels only the picker", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatFlags);
  await term.see(/Type your message/);
  term.send("\x12\x04");
  term.send("still here");
  await term.see(/│ › still here/);
  await term.close();
});
test("Recovery list: a new typed draft survives deleting the current chat", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatFlags);
  f.behavior.answer = "reply-31";
  await term.enter("title-31");
  await term.see(/reply-31[\s\S]*Type your message/);
  term.send("fresh words");
  await term.see(/│ › fresh words/);
  term.send("\x12");
  await term.see(/→ title-31/);
  const expected = await homeSnapshot(f.root);
  term.send("\x1b[3~");
  await term.see(/→ Keep/);
  term.send("\x1b[B");
  await term.see(/→ Delete/);
  term.send("\r");
  await term.see(/Conversation deleted[\s\S]*│ › fresh words/);
  const removed = [...expected.keys()].filter(
    (p) => p.includes("/conversations/") && /\.jsonl(?:\.open-\d+)?$/.test(p),
  );
  assert.equal(removed.length, 2);
  for (const p of removed) expected.delete(p);
  assert.deepEqual(await homeSnapshot(f.root), expected);
  await term.close();
});
test("Recovery list: new and changed conversations match the current filter", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  const c: import("../src/chat.ts").Chat = { turns: [] };
  const signal = AbortSignal.timeout(12000);
  await converse(f.ws, c, "first chat", { signal });
  const term = await launch(t, f, [...chatFlags, "-r"]);
  await term.see(/→ first chat/);
  term.send("live-marker");
  await term.see(/No matches/);
  f.behavior.answer = "live-marker";
  await converse(f.ws, c, "later", { signal });
  await term.see(/→ first chat/);
  await converse(f.ws, { turns: [] }, "second chat", { signal });
  await term.see(/second chat[\s\S]*→ first chat/);
  term.send("\r");
  await term.see(/first chat[\s\S]*later[\s\S]*live-marker[\s\S]*Type your message/);
  await term.close();
});
for (const flag of ["-c", "-r"])
  test(`Recovery list: ${flag} warns once and continues after torn tail`, async (t) => {
    const f = await provider(t);
    const { converse } = await import("../src/chat.ts");
    const c: import("../src/chat.ts").Chat = { turns: [] };
    f.behavior.answer = "original reply";
    await converse(f.ws, c, "older question", { signal: AbortSignal.timeout(10000) });
    assert.ok(c.id && c.file);
    const torn = `${await readFile(c.file, "utf8")}{"type":"message","id":"abc`;
    await writeFile(c.file, torn);
    const term = await launch(t, f, [...chatFlags, flag, ...(flag === "-r" ? [c.id] : [])]);
    const screen = await term.see(
      /original reply[\s\S]*unreadable|No matching conversation|No conversations/,
    );
    assert.equal(screen.match(/unreadable/g)?.length, 1);
    f.behavior.answer = "second reply";
    await term.enter("continue here");
    assert.doesNotMatch(await term.see(/second reply[\s\S]*Type your message/), /unreadable/);
    await term.close();
    assert.ok((await readFile(c.file, "utf8")).startsWith(`${torn}\n`));
  });
test("Recovery list: Korean save explains a missing source", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"], 120);
  await term.enter("Find retrieval");
  await term.see(/Retrieved evidence[\s\S]*메시지를 입력/);
  await unlink(join(f.ws.vault, "Evidence.md"));
  await term.enter("/save");
  const text = await term.see(/Original source unavailable|원문을 찾을 수 없습니다/);
  assert.match(text, /원문을 찾을 수 없습니다/);
  await term.close();
});
test("Manage: linked profile works for sending and listing", async (t) => {
  const f = await provider(t);
  const link = join(f.root, "linkhome");
  await symlink(f.ws.home, link, "dir");
  f.behavior.answer = "linked answer";
  const term = await launch(t, { ...f, env: { ...f.env, ATA_HOME: link } }, chatFlags);
  await term.enter("new q via link");
  const text = await term.see(/linked answer|Unsafe conversation path/);
  assert.match(text, /linked answer/);
  await term.see(/linked answer[\s\S]*Type your message/);
  term.send("\x12");
  await term.see(/→ new q via link/);
  term.send("\x1b");
  await term.see(/Type your message/);
  await term.close();
});
for (const busy of [true, false])
  test(`Manage: read an existing chat ${busy ? "while locked" : "in a read-only folder"}`, async (t) => {
    const f = await provider(t);
    f.behavior.answer = "readable reply";
    const { converse, sessions } = await import("../src/chat.ts");
    const signal = AbortSignal.timeout(12000);
    await converse(f.ws, { turns: [] }, "view only", { signal });
    const [row] = await sessions(f.ws, signal);
    assert.ok(row);
    const dir = join(f.ws.state, "conversations");
    if (busy) await mkdir(`${row.path}.run.lock`);
    else {
      await chmod(dir, 0o500);
      f.cleanup.defer(() => chmod(dir, 0o700));
    }
    const term = await launch(t, f, [...chatFlags, "-c"]);
    const screen = await term.see(/readable reply|Permission denied|item is busy/);
    assert.match(screen, /readable reply/);
    await term.close();
  });
test("Manage: shell names the older chat and never recommends a nonexistent one", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  f.behavior.answer = "old reply";
  const signal = AbortSignal.timeout(12000);
  const older = await converse(f.ws, { turns: [] }, "older chat", { signal });
  assert.ok(older.sessionId);
  await converse(f.ws, { turns: [] }, "newest chat", { signal });
  const term = await launch(t, f, [...chatFlags, "-r", older.sessionId]);
  await term.see(/old reply/);
  await term.close();
  assert.ok(term.bytes().includes(`-r ${older.sessionId}`));
  const empty = await launch(t, f, chatFlags);
  await empty.see(/Type your message/);
  await empty.close();
  assert.doesNotMatch(
    empty.bytes().slice(empty.bytes().lastIndexOf("\x1b[?1049l")),
    /Continue:|ata -[cr]/,
  );
});
for (const mode of ["forbidden", "unsupported", "length"])
  test(`Manage: Korean failure ${mode}`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = mode;
    const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"], 120);
    await term.enter("합성 질문");
    const screen = await term.see(
      /No complete response|answer was truncated|서비스 상태|다른 모델|답변이 잘렸/,
    );
    assert.doesNotMatch(screen, /No complete response|answer was truncated/);
    await term.close();
  });
test("Manage: restored queue is covered by deletion and not carried to the next chat", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  const { saveDraft } = await import("../src/terminal/drafts.ts");
  const c: import("../src/chat.ts").Chat = { turns: [] };
  await converse(f.ws, c, "queued chat", { signal: AbortSignal.timeout(10000) });
  assert.ok(c.file && c.id);
  assert.ok(await saveDraft(f.ws, c.id, { text: "", queued: ["waiting-77"] }));
  const term = await launch(t, f, [...chatFlags, "-c"]);
  await term.see(/waiting-77/);
  const expected = await homeSnapshot(f.root);
  await term.enter("/delete");
  const prompt = await term.see(/Clear the queue first|→ Keep/);
  assert.match(prompt, /waiting messages/);
  term.send("\x1b[B");
  await term.see(/→ Delete/);
  term.send("\r");
  assert.doesNotMatch(await term.see(/Conversation deleted/), /waiting-77/);
  expected.delete(c.file);
  for (const p of expected.keys()) if (p.startsWith(`${c.file}.open-`)) expected.delete(p);
  assert.deepEqual(await homeSnapshot(f.root), expected);
  await term.close();
  assert.equal(f.requests.length, 1);
});
test("Manage: Ctrl+D closes each picker layer without quitting, filter ignores decoration", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  await converse(f.ws, { turns: [] }, "candidate", { signal: AbortSignal.timeout(10000) });
  const term = await launch(t, f, [...chatFlags, "-r"]);
  await term.see(/→ candidate/);
  const before = await homeSnapshot(f.root);
  term.send("turn");
  await term.see(/No matches/);
  term.send("\x15");
  await term.see(/→ candidate/);
  term.send("\x1b[3~");
  await term.see(/→ Keep/);
  term.send("\x04");
  await term.see(/Resume session/);
  term.send("\x12");
  await term.see(/Rename conversation/);
  term.send("\x04");
  await term.see(/Resume session/);
  term.send("\x04");
  await term.see(/Type your message/);
  term.send("\x04".repeat(12));
  term.send("retained");
  await term.see(/│ › retained/);
  assert.deepEqual(await homeSnapshot(f.root), before);
  await term.close();
});
test("Manage: theme reopens in light and draft carries explicit send instruction", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.ws.home, "appearance.json"), JSON.stringify({ theme: "light" }));
  const first = await launch(t, f, []);
  await first.see(/Type your message/);
  first.send("saved words");
  await first.see(/│ › saved words/);
  await first.close();
  const term = await launch(t, f, []);
  await term.see(/Press Enter to send[\s\S]*│ › saved words/);
  assert.ok(term.bytes().includes("38;2;163;33;66m╭"));
  assert.ok(term.bytes().includes("48;2;242;227;230m"));
  await term.close();
});
test("Manage: project, -C and renamed conversation reopen with the displayed command", async (t) => {
  const f = await provider(t);
  const { createProject } = await import("../src/commands.ts");
  await mkdir(join(f.ws.vault, "Work"));
  await createProject(f.ws, "alpha", ["Work"]);
  const term = await launch(t, f, [...chatFlags, "-C", f.ws.vault, "--project", "alpha"]);
  f.behavior.answer = "scoped response";
  await term.enter("scoped question");
  await term.see(/scoped response[\s\S]*Type your message/);
  await term.enter("/rename scoped-title");
  await term.see(/Renamed: scoped-title/);
  await term.close();
  const cmd = term
    .bytes()
    .split("\x1b[?1049l")
    .at(-1)
    ?.match(/ata -r [^\r\n]+/)?.[0];
  assert.ok(cmd);
  assert.ok(cmd.endsWith(`--vault ${f.ws.vault} --project alpha`));
  const next = await launch(t, f, cmd.split(" ").slice(1));
  await next.see(/scoped response/);
  assert.ok(next.bytes().includes("ata - scoped-title"));
  await next.close();
  assert.equal(f.requests.length, 1);
});
test("Manage: title first, progress and a pending content query meet without another key", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  const { randomUUID } = await import("node:crypto");
  const signal = AbortSignal.timeout(10000);
  f.behavior.answer = "uniqueneedle";
  const chat: import("../src/chat.ts").Chat = { turns: [] };
  await converse(f.ws, chat, "earliest", { signal });
  assert.ok(chat.file && chat.id);
  const data = await readFile(chat.file, "utf8");
  for (let i = 0; i < 300; i++) {
    const id = randomUUID();
    await writeFile(
      join(f.ws.state, "conversations", `2026-12-31T12-00-00-000Z_${id}.jsonl`),
      data
        .replaceAll(chat.id, id)
        .replaceAll("earliest", `recent ${i}`)
        .replaceAll("uniqueneedle", "other answer"),
      { mode: 0o600 },
    );
  }
  const term = await launch(t, f, chatFlags);
  await term.see(/Type your message/);
  term.send("\x12uniqueneedle");
  await term.see(/uniqueneedle[\s\S]*Loading messages/);
  await term.see(/uniqueneedle[\s\S]*→ earliest/);
  term.send("\r");
  await term.see(/earliest[\s\S]*uniqueneedle[\s\S]*Type your message/);
  await term.close();
});
test("Closing review: Korean result notes below /ask", async (t) => {
  const f = await provider(t);
  await writeFile(join(f.ws.vault, "Oversized.md"), "x".repeat(2 * 1024 * 1024 + 1));
  const term = await launch(t, f, ["--lang", "ko", "--model", "fixture/fixture"], 120, 35);
  await term.see(/메시지를 입력/);
  await term.enter("/ask retrieval");
  const screen = await term.see(/Retrieved evidence[\s\S]*(?:oversized notes skipped|건너뛰었습니다)/);
  assert.match(screen, /읽을 수 없거나 너무 큰 노트 1개를 건너뛰었습니다/);
  assert.doesNotMatch(screen, /oversized notes skipped/);
  await term.close();
});
test("Closing review: -c skips an empty latest transcript without removing it", async (t) => {
  const f = await provider(t);
  const { converse, sessions } = await import("../src/chat.ts");
  const signal = AbortSignal.timeout(10000);
  const c: import("../src/chat.ts").Chat = { turns: [] };
  f.behavior.answer = "real answer";
  await converse(f.ws, { turns: [] }, "real chat", { signal });
  await converse(f.ws, c, "empty chat", { signal });
  assert.ok(c.file);
  await writeFile(c.file, "");
  assert.equal((await sessions(f.ws, signal))[0]?.damage, "empty");
  const term = await launch(t, f, [...chatFlags, "-c"]);
  const screen = await term.see(/real answer|Empty file/);
  assert.match(screen, /real answer/);
  await term.close();
  assert.equal(await readFile(c.file, "utf8"), "");
});
test("Closing review: damaged references allow deletion by ID without revealing the hidden title", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  const c: import("../src/chat.ts").Chat = { turns: [] };
  await converse(f.ws, c, "hidden question", { signal: AbortSignal.timeout(10000) });
  assert.ok(c.id && c.file);
  const raw = await readFile(c.file, "utf8");
  assert.match(raw, /ata-references/);
  await writeFile(c.file, raw.replace(/^.*ata-references.*$/m, "{broken"));
  const term = await launch(t, f, [...chatFlags, "-r"], 120);
  const list = await term.see(/→ .*…/);
  assert.doesNotMatch(list, /hidden question/);
  const expected = await homeSnapshot(f.root);
  term.send("\x1b[3~");
  const prompt = await term.see(/Cannot verify the title|→ Keep/);
  assert.ok(prompt.includes(c.id));
  assert.doesNotMatch(prompt, /hidden question/);
  assert.deepEqual(await homeSnapshot(f.root), expected);
  term.send("\x1b[B");
  await term.see(/→ Delete/);
  term.send("\r");
  await term.see(/Conversation deleted/);
  expected.delete(c.file);
  assert.deepEqual(await homeSnapshot(f.root), expected);
  await term.close();
});
const chatFlags = ["--model", "fixture/fixture", "--lang", "en"];
test("Long transcript highlights every normalized match across soft and hard wraps", () => {
  const rows = ["  한글 Nee", "  dle and", "  한글", "  needle"];
  const result = highlights(rows, "한글 NEEDLE".normalize("NFD"));
  assert.deepEqual(
    result.matches.map((hit) => hit.map((s) => s.row)),
    [
      [2, 3],
      [0, 1],
    ],
  );
  assert.deepEqual(result.rows.map(stripTerminalSequences), rows);
  for (const line of result.rows) assert.ok(line.includes("\x1b[7m"));
});
test("Long transcript: Home, three wheel notches, Korean search and a real search cursor", async (t) => {
  const f = await provider(t);
  const { converse } = await import("../src/chat.ts");
  const { SessionManager } = await import("@code-yeongyu/senpi");
  f.behavior.answer = "answer";
  const seed = await converse(f.ws, { turns: [] }, "TURN-1", { signal: AbortSignal.timeout(10000) });
  assert.ok(seed.sessionId);
  const { restoreChat } = await import("../src/chat.ts");
  const chat = await restoreChat(f.ws, seed.sessionId, AbortSignal.timeout(5000));
  assert.ok(chat.file);
  const sm = SessionManager.open(chat.file, join(f.ws.state, "conversations"));
  for (let i = 2; i <= 200; i++) {
    const content = `TURN-${i} ${i === 30 || i === 90 ? "한글 Needle" : i === 200 ? "\nline".repeat(119) : ""}`;
    const id = sm.appendMessage({ role: "user", content, timestamp: seed.at + i });
    sm.appendCustomEntry("ata-references", {
      turnId: id,
      sources: [],
      origin: seed.origin,
      binding: seed.binding,
    });
    sm.appendMessage(seed.reply);
  }
  const term = await launch(t, f, [...chatFlags, "-c"], 50, 25);
  await term.see(/\+117 lines/);
  assert.ok(term.bytes().includes("\x1b[?1006h"));
  term.send("\x1b[H");
  const top = await term.see(/TURN-1\s/);
  term.send("\x1b[<65;4;5M".repeat(3));
  const moved = await term.see(/TURN-6\s/);
  // The scrollbar thumb moves independently of the text.
  assert.equal(moved.split("\n")[0]?.slice(0, -1).trim(), top.split("\n")[9]?.slice(0, -1).trim());
  await term.enter("/find TURN-30");
  await term.see(/TURN-30[\s\S]*1 of 1/);
  term.send("\x1b");
  await term.see(/\+117 lines/);
  term.send("\x06");
  await term.see(/Find:/);
  term.send(`\x1b[200~${"한글".normalize("NFD")} needle\x1b[201~`);
  await term.see(/TURN-90[\s\S]*1 of 2/);
  const { cursor, visibleGrid } = term.screen.snapshot();
  assert.match(visibleGrid[cursor.y] ?? "", /Find:/);
  assert.ok(term.bytes().lastIndexOf("\x1b[?25h") > term.bytes().lastIndexOf("\x1b[?25l"));
  term.send("\r");
  await term.see(/TURN-30[\s\S]*2 of 2/);
  term.send("\x1b[A");
  await term.see(/TURN-90[\s\S]*1 of 2/);
  term.send("\x1b");
  await term.see(/\+117 lines/);
  await term.close();
  assert.ok(term.bytes().lastIndexOf("\x1b[?1006l") > term.bytes().lastIndexOf("\x1b[?1006h"));
  assert.equal(f.requests.length, 1);
});
test("Queue policy: a note edit during the current answer does not strand the next question", async (t) => {
  const gate = Promise.withResolvers<void>();
  const options: { replyGate?: Promise<void> } = {};
  const f = await provider(t, options);
  f.behavior.mode = "search";
  const term = await launch(t, f, chatFlags, 120, 35);
  await term.enter("Find retrieval");
  await term.see(/Retrieved evidence[\s\S]*Type your message/);
  options.replyGate = gate.promise;
  f.behavior.answer = "Stale output";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = () => {
    if (f.requests.length === 3) started.resolve();
    else f.behavior.answer = "Independent answer";
  };
  try {
    await term.enter("Current question");
    await requestStarted(started.promise, "Current question");
    await term.enter("Following question");
    await term.see(/↳ 1 +Following question/);
    await writeFile(join(f.ws.vault, "Evidence.md"), "New version");
  } finally {
    gate.resolve();
  }
  await term.see(/Following question[\s\S]*Independent answer/);
  const edited = await term.see(/Retrieved evidence[\s\S]*Stale output/);
  assert.doesNotMatch(edited, /earlier version/);
  assert.match(JSON.stringify(f.requests.at(-1)), /Retrieved evidence.*Stale output/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE/);
  assert.equal(f.requests.length, 4);
  await term.close();
});

test("Queue policy: the singular paused hint describes continuing in order", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "partial";
  f.behavior.pieces = ["Start here"];
  const term = await launch(t, f, chatFlags, 120);
  await term.enter("First");
  await term.see(/Start here/);
  await term.enter("Second");
  await term.see(/↳ 1 +Second/);
  f.behavior.cut();
  await term.see(/1 message waiting\. Enter sends the next/);
  assert.equal(f.requests.length, 1);
  await term.close();
});

test("Failed row: undoing an edit retries the restored question in place", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "limited";
  f.behavior.retryAfter = "600";
  const term = await launch(t, f, chatFlags, 120);
  await term.enter("Gamma question");
  await term.see(/600s[\s\S]*│ › Gamma question/);
  f.behavior.mode = "answer";
  f.behavior.answer = "Recovered";
  term.send("x\x7f\r");
  const grid = await term.see(/Recovered[\s\S]*Type your message/);
  assert.equal(grid.split("Gamma question").length, 2);
  await term.close();
});

test("Failed row: a rule change during a reply restores the original turn", async (t) => {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const f = await provider(t, { replyGate: gate.promise });
  const { createProject } = await import("../src/commands.ts");
  const { exclude } = await import("../src/project.ts");
  await mkdir(join(f.ws.vault, "Work"));
  await createProject(f.ws, "alpha", ["Work"]);
  f.behavior.onStart = started.resolve;
  f.behavior.answer = "First";
  const term = await launch(t, f, [...chatFlags, "--project", "alpha"], 120);
  await term.enter("Check permissions");
  try {
    await Promise.race([started.promise, term.pty.waitExit().then(() => assert.fail("No request"))]);
    await exclude(f.ws, "alpha", { path: "Work/Private.md" });
  } finally {
    gate.resolve();
  }
  await term.see(/Note access changed[\s\S]*│ › Check permissions/);
  assert.equal(f.requests.length, 1);
  f.behavior.answer = "Recovered";
  term.send("\r");
  const grid = await term.see(/Recovered[\s\S]*Type your message/);
  assert.equal(grid.split("Check permissions").length, 2);
  await term.close();
});

test("Chat: unknown numbers remain plain text after reopening", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Unsupported [7]";
  const term = await launch(t, f, chatFlags, 120);
  await term.enter("Cite");
  await term.see(/Unsupported \[7\][\s\S]*Type your message/);
  await term.close();
  const next = await launch(t, f, ["-c"], 120);
  const grid = await next.see(/Cite[\s\S]*Type your message/);
  assert.match(grid, /Unsupported \[7\]/);
  assert.doesNotMatch(grid, /Rejected|\/open 7/);
  assert.doesNotMatch(grid, /Interrupted/);
  await next.close();
});

test("Failed row: stopping during a reply acknowledges visible text", () => {
  const row = {
    query: "Find",
    at: 1,
    id: "turn",
    attempt: 1,
    cancelled: true,
    fragment: "Let me look.",
  };
  const grid = conversation(
    { turns: [], unanswered: [row] },
    "",
    "",
    false,
    120,
    palette(false, 0),
    (_, en) => en,
  ).join("\n");
  assert.match(grid, /Let me look[\s\S]*Stopped/);
  assert.doesNotMatch(grid, /Nothing could be shown/);
});

test("Queue policy: retyping the same failed draft creates a new question", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "limited";
  f.behavior.retryAfter = "600";
  const term = await launch(t, f, chatFlags, 120);
  await term.enter("Same words");
  await term.see(/600s[\s\S]*│ › Same words/);
  term.send("\x15");
  await term.see(/Type your message/);
  f.behavior.mode = "answer";
  f.behavior.answer = "New reply";
  await term.enter("Same words");
  await term.see(/Same words[\s\S]*No reply[\s\S]*Same words[\s\S]*New reply/);
  assert.equal(f.requests.length, 2);
  await term.close();
});
test("Queue policy: draft retry after reopen answers its original row and drains the queue", async (t) => {
  const gate = Promise.withResolvers<void>();
  const f = await provider(t, { replyGate: gate.promise });
  f.behavior.mode = "limited";
  f.behavior.retryAfter = "600";
  const term = await launch(t, f, chatFlags, 120, 35);
  await term.enter("Beta question");
  await term.see(/Queue a message/);
  try {
    await term.enter("Next prompt");
    await term.see(/↳ 1 +Next prompt/);
  } finally {
    gate.resolve();
  }
  await term.see(/600s[\s\S]*│ › Beta question/);
  await term.close();
  const next = await launch(t, { ...f, clock: await draftClock(f.root) }, ["-c"], 120, 35);
  await next.see(/│ › Beta question/);
  f.behavior.mode = "answer";
  f.behavior.answer = "Recovered";
  next.send("\r");
  const grid = await next.see(/Recovered[\s\S]*Next prompt[\s\S]*Recovered[\s\S]*Type your message/);
  assert.equal(grid.split("Beta question").length, 2);
  assert.equal(f.requests.length, 3);
  await next.close();
});

test("Queue policy: a long wait gives local time and date across midnight", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "limited";
  f.behavior.retryAfter = "90000";
  const term = await launch(t, f, chatFlags, 120);
  await term.enter("Wait until tomorrow");
  await term.see(/90000s[\s\S]*\d{4}-\d\d-\d\d \d\d:\d\d[\s\S]*│ › Wait until tomorrow/);
  await term.close();
});

test("Queue policy: Ctrl+N after an edit keeps the old answer and still sends", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  const term = await launch(t, f, chatFlags, 120, 35);
  await term.enter("Find retrieval");
  await term.see(/Retrieved evidence[\s\S]*Type your message/);
  f.behavior.mode = "stall";
  await term.enter("Slow");
  await term.see(/Waiting for fixture/);
  await term.enter("Send now");
  await term.see(/↳ 1 +Send now/);
  await writeFile(join(f.ws.vault, "Evidence.md"), "Updated");
  f.behavior.mode = "answer";
  f.behavior.answer = "Fresh result";
  term.send("\x0e");
  await term.see(/Fresh result[\s\S]*Type your message/);
  assert.match(JSON.stringify(f.requests.at(-1)), /Send now/);
  assert.match(JSON.stringify(f.requests.at(-1)), /Find retrieval.*Retrieved evidence/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE_PASSAGE/);
  await term.close();
});

test("Queue policy: changing live rules before steering keeps all waiting text", async (t) => {
  const f = await provider(t);
  const { createProject } = await import("../src/commands.ts");
  const { exclude } = await import("../src/project.ts");
  await mkdir(join(f.ws.vault, "Work"));
  await createProject(f.ws, "alpha", ["Work"]);
  const term = await launch(t, f, [...chatFlags, "--project", "alpha"], 120);
  f.behavior.mode = "stall";
  await term.enter("In flight");
  await term.see(/Waiting for fixture/);
  await term.enter("Keep this");
  await term.see(/↳ 1 +Keep this/);
  await exclude(f.ws, "alpha", { path: "Work/Private.md" });
  f.behavior.mode = "answer";
  f.behavior.answer = "Unexpected send";
  term.send("\x0e");
  await term.see(/Permissions changed[\s\S]*│ › Keep this/);
  assert.equal(f.requests.length, 1);
  await term.close();
});

test("Queue policy: edited notes leave speech intact in a new queue after reopen", async (t) => {
  const options: { replyGate?: Promise<void> } = {};
  const f = await provider(t, options);
  f.behavior.mode = "search";
  const term = await launch(t, f, chatFlags, 120);
  await term.enter("Find retrieval");
  await term.see(/Retrieved evidence[\s\S]*Type your message/);
  await term.close();
  await writeFile(join(f.ws.vault, "Evidence.md"), "Edited");
  const next = await launch(t, f, ["-c"], 120);
  await next.see(/Type your message/);
  const gate = Promise.withResolvers<void>();
  options.replyGate = gate.promise;
  f.behavior.answer = "Clean reply";
  try {
    await next.enter("Start again");
    await next.see(/Waiting for fixture/);
    await next.enter("Next question");
    await next.see(/↳ 1 +Next question/);
  } finally {
    gate.resolve();
  }
  await next.see(/Clean reply[\s\S]*Next question[\s\S]*Clean reply/);
  assert.equal(f.requests.length, 4);
  for (const packet of f.requests.slice(2)) {
    assert.match(JSON.stringify(packet), /Find retrieval.*Retrieved evidence/);
    assert.doesNotMatch(JSON.stringify(packet), /PRIVATE_PASSAGE/);
  }
  await next.close();
});

test("Queue policy: twenty wait and the next stays editable", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "stall";
  const term = await launch(t, f, chatFlags);
  await term.enter("First");
  await term.see(/Waiting for fixture/);
  for (let n = 1; n <= 21; n++) await term.enter(`item ${n}`);
  await term.see(/Queue full \(20 messages\)[\s\S]*↳ \+18 more[\s\S]*│ › item 21/);
  assert.equal(f.requests.length, 1);
  await term.close();
});

test("Queue policy: searched answers stream and keep their visible text on stop", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "search";
  f.behavior.onStart = () => {
    if (f.requests.length === 2) f.behavior.mode = "partial";
  };
  f.behavior.pieces = ["Unchecked note result [1]\n"];
  const term = await launch(t, f, chatFlags, 120);
  await term.enter("Find retrieval");
  await term.see(/Unchecked note result \[1\]/);
  term.send("\x1b");
  await term.see(/Unchecked note result[\s\S]*Stopped/);
  assert.doesNotMatch(term.bytes(), /PRIVATE_PASSAGE|Checking sources/);
  await term.close();
});

test("Queue policy: a concurrent terminal lock returns the question to the editor", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Ready";
  const term = await launch(t, f, chatFlags);
  await term.enter("Start");
  await term.see(/Ready[\s\S]*Type your message/);
  const second = await launch(t, f, ["-c"]);
  await second.see(/Ready[\s\S]*Type your message/);
  f.behavior.mode = "stall";
  await term.enter("Hold");
  await term.see(/Waiting for fixture/);
  await second.enter("Other question");
  await second.see(/busy[\s\S]*│ › Other question/);
  assert.equal(f.requests.length, 2);
  await second.close();
  await term.close();
});

test("Reply flow: Esc retains visible partial text in order and marks it stopped for the model", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "partial";
  f.behavior.pieces = ["First paragraph\n\n", "Next paragraph\n\n", "Last paragraph\n"];
  const term = await launch(t, f, ["--model", "fixture/fixture"], 120, 36);
  await term.enter("First question");
  await term.see(/Last paragraph/);
  term.send("\x1b");
  await term.see(/First paragraph[\s\S]*Stopped/);
  f.behavior.mode = "answer";
  f.behavior.answer = "Later answer";
  await term.enter("Later question");
  const order =
    /First question[\s\S]*Last paragraph[\s\S]*Stopped[\s\S]*Later question[\s\S]*Later answer/;
  await term.see(order);
  assert.equal(f.requests.length, 2);
  const sent = JSON.stringify(f.requests[1]);
  assert.match(
    sent,
    /First question.*First paragraph.*Next paragraph.*Last paragraph.*stopped.*Later question/i,
  );
  assert.equal(sent.match(/First question/g)?.length, 1);
  await term.close();
  const next = await launch(t, f, ["-c"], 120, 36);
  assert.doesNotMatch(await next.see(order), /\/resume turn /);
  await next.close();
});

test("Reply flow: Esc returns all three waiting messages before the draft without sending", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  const term = await launch(t, f, ["--model", "fixture/fixture"]);
  await term.enter("First question");
  await term.see(/Queue a message/);
  await requestStarted(started.promise, "Esc with three waiting messages");
  for (const text of ["one", "two", "three"]) await term.enter(text);
  await term.see(/↳ 1 +one[\s\S]*↳ 2 +two[\s\S]*↳ 3 +three[\s\S]*Queue a message/);
  term.send("draft");
  await term.see(/› draft/);
  term.send("\x1b");
  await term.see(/│ › one +│[\s\S]*│ +two +│[\s\S]*│ +three +│[\s\S]*│ +draft +│/);
  await term.close();
  assert.equal(f.requests.length, 1);
});

test("Reply flow: five queued prompts send once in edited order", async (t) => {
  const gate = Promise.withResolvers<void>();
  const f = await provider(t, { replyGate: gate.promise });
  f.behavior.answer = "Delivered";
  const term = await launch(t, f, ["--model", "fixture/fixture"], 120, 44);
  await term.enter("Initial");
  await term.see(/Queue a message/);
  try {
    for (const word of ["alpha", "beta", "remove", "gamma", "delta", "edit"]) await term.enter(word);
    await term.see(/↳ \+4 more/);
    term.send("\x1b[A");
    await term.see(/│ › edit/);
    term.send("ed\r");
    await term.see(/↳ \+4 more/);
    term.send("\x1b[1;3B");
    await term.see(/› 1 +alpha/);
    term.send("\x1b[1;5B");
    await term.see(/↳ 1 +beta[\s\S]*› 2 +alpha/);
    term.send("\x1b[B\x1b[3~");
    await term.see(/↳ \+3 more/);
  } finally {
    gate.resolve();
  }
  await term.see(/(?:Delivered[\s\S]*){6}Type your message/);
  assert.deepEqual(
    f.requests.map((r) => {
      const content = r.messages.at(-1)?.content;
      return Array.isArray(content) ? content.at(-1)?.text : content;
    }),
    ["Initial", "beta", "alpha", "gamma", "delta", "edited"],
  );
  await term.close();
});

for (const route of ["steer", "restart", "failure"])
  test(`Reply flow: ${route} sends the next message only by the indicated key`, async (t) => {
    const f = await provider(t);
    f.behavior.mode = "partial";
    f.behavior.pieces = ["Before interruption.\n"];
    let term = await launch(t, f, ["--model", "fixture/fixture"]);
    await term.enter("Start");
    await term.see(/Before interruption/);
    await term.enter("Next message");
    await term.see(/↳ 1 +Next message/);
    f.behavior.mode = "answer";
    f.behavior.answer = "Next answer";
    if (route === "restart") {
      await term.close();
      term = await launch(t, f, ["-c"]);
    }
    if (route === "failure") f.behavior.cut();
    if (route !== "steer") await term.see(/↳ 1 +Next message[\s\S]*Enter sends the next/);
    assert.equal(f.requests.length, 1);
    term.send(route === "steer" ? "\x0e" : "\r");
    await term.see(/Before interruption[\s\S]*(Stopped|Interrupted)[\s\S]*Next answer/);
    assert.equal(f.requests.length, 2);
    const sent = JSON.stringify(f.requests.at(-1));
    if (route === "restart")
      assert.match(sent, /Start.*Before interruption.*stopped by user.*Next message/);
    else assert.doesNotMatch(sent, /Before interruption/);
    await term.close();
  });

test("Reply flow: Enter advances one countdown and sends once", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "retry";
  f.behavior.answer = "Recovered";
  const term = await launch(t, f, ["--model", "fixture/fixture"]);
  await term.enter("Temporary");
  await term.see(/1 of 3/);
  term.send("\r");
  await term.see(/Recovered[\s\S]*Type your message/);
  assert.equal(f.requests.length, 2);
  await term.close();
});

test("PTY restores a rejected model draft without suggesting a same-model retry", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "unsupported";
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "en"], 120, 28);
  await term.see(/Type your message/);
  await term.enter("Model probe");
  const shown = await term.see(/unavailable for this account[\s\S]*› Model probe/);
  assert.doesNotMatch(shown, /\/resume turn/);
  assert.equal(f.requests.length, 1);
  await term.close();
});

test("PTY buffers split bracketed paste frames without sending until Enter", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Paste received";
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "en"]);
  await term.see(/Type your message/);

  const text = "한글 질문\n두 번째 줄";
  term.send("\x1b[20");
  term.send("0~");
  term.send("한글 질문\n");
  term.send("두 번째 줄");
  await wait(75);
  assert.equal(f.requests.length, 0);
  term.send("\x1b[20");
  term.send("1~");
  await wait(75);
  assert.equal(f.requests.length, 0);

  term.send("\r");
  await term.see(/Paste received/);
  assert.equal(f.requests.length, 1);
  const parts = f.requests[0]?.messages.findLast((message) => message.role === "user")?.content;
  assert.ok(Array.isArray(parts));
  assert.deepEqual(parts.at(-1), { type: "text", text });

  term.send("\x1b[200~");
  term.send("닫히지 않은 붙여넣기\n");
  await wait(1100);
  assert.equal(f.requests.length, 1);
  term.send("\x1b[201~");
  term.send("\r");
  await wait(75);
  assert.equal(f.requests.length, 1);

  term.send("\x1b[200~");
  for (let i = 0; i < 256; i++) {
    term.send("x".repeat(4096));
    await wait(2);
  }
  term.send("x");
  term.send("\x1b[201~");
  term.send("\r");
  await wait(75);
  assert.equal(f.requests.length, 1);
  term.send("still responsive");
  await term.see(/still responsive/);
  await term.close();
});

test("A real PTY opens Korean notes, follows a citation, resizes, handles the command palette and restores the terminal", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.ws.vault, "06 - 실험.md"),
    "# 일주일 뒤에도 기억에 남는 것\n\n인출 연습 후 일주일 뒤 평균 정답률은 84%였다.\n\n## 다음 질문\n다른 집단과 비교한다.",
  );
  await writeFile(
    join(f.ws.vault, "05 - 회상.md"),
    "# 다시 읽기보다 먼저 떠올리기\n\n다시 읽기를 시작하기 전에 책을 덮는다.",
  );
  const term = await launch(t, f, ["--local", "--lang", "ko"]);
  const welcome = await term.see(/Ataraxia[\s\S]*무엇을 찾을까요/);
  assert.match(welcome, /Ataraxia/);
  assert.doesNotMatch(welcome, /최근 노트|\/capture|Fieldnotes|DEMO|\.md/);
  const row = (frame: string) => frame.split("\n").findIndex((l) => l.trimStart().startsWith("│ ›"));
  const anchor = row(welcome);
  assert.ok(anchor > 15);
  await term.enter("일주일 뒤 정답률은?");
  const found = await term.see(/84%[\s\S]*1 ↵/);
  assert.doesNotMatch(found, /\.md|sha256|cache|Ataraxia/);
  assert.equal(row(found), anchor);
  term.send("\x0f");
  const expanded = await term.see(/06 - 실험\.md:3[\s\S]*sha256/);
  assert.match(expanded, /sha256/);
  term.send("\x0f");
  await term.see(/1 ↵.*\^O/);

  await term.enter("1");
  const source = await term.see(/다음 질문/);
  assert.equal(source.split("일주일 뒤에도 기억에 남는 것").length, 2);
  await term.screen.resize(49, 20);
  assert.ok(term.pty.resize(49, 20).ok);
  await term.see(/정답률/);
  term.send("\x1b");
  await term.see(/\[1\]/);
  term.send("\x1b");
  const narrow = await term.see(/Ataraxia[\s\S]*무엇을 찾을까요/);
  term.send("/");
  const slash = await term.see(/Tab 완성/);
  assert.match(slash, /\/ask[\s\S]*\/search[\s\S]*\/research/);
  assert.equal(
    slash.split("\n").findIndex((l) => l.includes("│ › /")),
    row(narrow),
  );
  term.send("asi");
  await term.see(/› \/aside[\s\S]*│ › \/asi\s/);
  term.send("\t");
  await term.see(/│ › \/aside\s/);
  term.send("\x03");
  await term.see(/무엇을 찾을까요/);
  await term.enter("다시 읽기");
  await term.see(/다시 읽기보다/);
  await term.enter("/details");
  await term.see(/05 - 회상\.md:3/);
  await term.enter("/note 임시 기록 | 읽은 뒤 다시 떠올리기");
  await term.see(/원문을 보관했습니다/);
  await term.close();
  assert.equal((await readdir(join(f.ws.vault, "Sources"))).length, 1);
});

test("Interview only changes explicit preferences after reviewing them in the terminal", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, ["--lang", "ko"]);
  await term.see(/메시지를 입력하세요/);
  const path = join(f.ws.home, "USER.md");
  const before = await readFile(path, "utf8");
  await term.enter("/interview");
  await term.see(/답변의 길이/);
  await term.enter("간결하고 정확하게");
  await term.see(/어떤 자료/);
  term.send("\r");
  await term.see(/근거가 부족/);
  term.send("\r");
  await term.see(/지식을 다시/);
  term.send("\r");
  await term.see(/USER.md에 추가/);
  assert.equal(await readFile(path, "utf8"), before);
  await term.enter("네");
  await term.see(/저장했습니다/);
  assert.match(await readFile(path, "utf8"), /간결하고 정확하게/);
  await term.close();
});

test("Esc cancels a live model request and /resume completes with usage visible", async (t) => {
  const f = await provider(t);
  const path = join(f.ws.home, "config.yaml");
  await writeFile(path, `${await readFile(path, "utf8")}\nmodel: fixture/fixture\n`);
  const term = await launch(t, f, ["--lang", "en"], 105, 30);
  await term.see(/Type your message/);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  await term.enter("/ask retrieval");
  await Promise.race([started.promise, term.pty.waitExit()]);
  term.send("\x1b");
  await term.see(/Cancelled/);
  f.behavior.mode = "answer";
  await term.enter("/resume");
  const result = await term.see(/Retrieved evidence[\s\S]*1 ↵/);
  assert.doesNotMatch(result, /cache 32 read|\.md/);
  term.send("\x0f");
  await term.see(/cache 32 read/);
  await term.close();
});

test("Aside stays separate from vault search, research, history, model prompts and capture", async (t) => {
  const f = await provider(t);
  const config = join(f.ws.home, "config.yaml");
  await writeFile(config, `${await readFile(config, "utf8")}\nmodel: fixture/fixture\n`);
  const bin = join(f.root, ".local/bin");
  await mkdir(bin, { recursive: true });
  const log = join(f.root, "cli-log");
  await writeFile(
    join(bin, "aside"),
    `#!${process.execPath}
const args=process.argv.slice(2);
require("node:fs").appendFileSync(process.env.HOME+"/cli-log",JSON.stringify(args)+"\\n");
if(args[0]==="--version")console.log("2.26.0");
else {console.error("PRIVATE_DIAGNOSTIC"); console.log(JSON.stringify({outcome:"completed",session:{id:"ses_42"},answer:"PRIVATE_BROWSER_RESULT"}));}
`,
    { mode: 0o700 },
  );
  const term = await launch(t, f, ["--lang", "en"]);
  await term.see(/Type your message/);
  await term.enter("/recent");
  await term.see(/Recent notes/);
  await term.enter("/search retrieval");
  await term.see(/PRIVATE_PASSAGE/);
  await term.enter("/research http://127.0.0.1/");
  await term.see(/public|network|address/i);
  await assert.rejects(readFile(log), { code: "ENOENT" });
  await term.enter("/aside");
  await term.see(/CLI {2}2\.26\.0/);
  await term.enter("/aside 이 페이지 요약");
  const response = await term.see(/PRIVATE_BROWSER_RESULT/);
  assert.doesNotMatch(response, /PRIVATE_DIAGNOSTIC|ses_42/);
  term.send("\x0f");
  await term.see(/--session ses_42/);
  await term.enter("/capture");
  await term.see(/Open \/research URL first/);
  await term.enter("/ask retrieval");
  await term.see(/Retrieved evidence/);
  await term.enter("/history");
  const history = await term.see(/Recent conversations/);
  assert.doesNotMatch(history, /PRIVATE_BROWSER_RESULT|이 페이지|ses_42/);
  assert.equal(f.requests.length, 1);
  assert.doesNotMatch(JSON.stringify(f.requests), /PRIVATE_BROWSER_RESULT|이 페이지|ses_42/);
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ["--version"]);
  assert.equal(calls[1].at(-1), "이 페이지 요약");
  await term.close();
});

for (const same of [true, false])
  test(`401 recovery: ${same ? "one explicit retry" : "different key answers in the same session"}`, async (t) => {
    const f = await provider(t);
    const config = join(f.ws.home, "config.yaml");
    const saved = await readFile(config, "utf8");
    const clock = await draftClock(f.root);
    const term = await launch(t, { ...f, clock }, ["--model", "fixture/fixture", "--lang", "en"]);
    await term.see(/Type your message/);
    f.behavior.mode = "expired";
    await term.enter("합성 질문 A");
    await term.see(/401[\s\S]*Sign in to fixture[\s\S]*Not now/);
    await clock.at(500);
    term.send("\r");
    await term.see(/Hidden input/);
    await clock.at(1000);
    term.send(`${same ? f.secret : "different-synthetic-key"}\r`);
    await term.see(/Press Enter to send[\s\S]*│ › 합성 질문 A/);
    assert.equal(await readFile(config, "utf8"), saved);
    assert.equal(f.requests.length, 1);
    f.behavior.mode = "answer";
    f.behavior.answer = "합성 답변 A";
    term.send("\r");
    await term.see(/합성 답변 A[\s\S]*Type your message/);
    assert.ok(!term.bytes().includes(f.secret));
    await term.close();
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.authorized, [true, same]);
    const { sessions, restoreChat } = await import("../src/chat.ts");
    const savedChats = await sessions(f.ws, AbortSignal.timeout(5000));
    assert.equal(savedChats.length, 1);
    const [session] = savedChats;
    assert.ok(session);
    const chat = await restoreChat(f.ws, session.id, AbortSignal.timeout(5000));
    assert.deepEqual(chat.unanswered, []);
    assert.deepEqual(
      chat.turns.map((turn) => turn.query),
      ["합성 질문 A"],
    );
    const data = await readFile(session.path, "utf8");
    const roles = data
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .flatMap((e) => (e.type === "message" ? [e.message.role] : []));
    assert.deepEqual(roles, same ? ["user", "assistant"] : ["user", "user", "assistant"]);
  });

test("A remembered model without credentials offers sign-in; cancelling masked input keeps the draft", async (t) => {
  const f = await provider(t);
  await unlink(join(f.env.SENPI_CODING_AGENT_DIR, "auth.json"));
  const config = join(f.ws.home, "config.yaml");
  await writeFile(config, `${await readFile(config, "utf8")}\nmodel: fixture/fixture\n`);
  const term = await launch(t, f, []);
  await term.see(/Type your message/);
  term.send("Missing key\r");
  const panel = await term.see(/Sign in to fixture[\s\S]*Not now/);
  assert.doesNotMatch(panel, /ata login|Filter/);
  term.send("\r");
  await term.see(/Hidden input/);
  term.send("\x1b");
  await term.see(/│ › Missing key/);
  assert.equal(f.requests.length, 0);
  await term.close();
  const print = await launch(t, f, ["-p", "Missing key"]);
  assert.notEqual((await print.pty.waitExit()).exitCode, 0);
  assert.match(print.bytes(), /login/);
  assert.doesNotMatch(print.bytes(), /Not now|Hidden input/);
  assert.equal(f.requests.length, 0);
});

test("A replaced models.json key resolves a refusal without signing in", async (t) => {
  const f = await provider(t);
  const dir = f.env.SENPI_CODING_AGENT_DIR;
  await writeFile(join(dir, "auth.json"), "{}");
  const path = join(dir, "models.json");
  const models = JSON.parse(await readFile(path, "utf8"));
  models.providers.fixture.apiKey = "expired-key";
  await writeFile(path, JSON.stringify(models));
  const term = await launch(t, f, ["--model", "fixture/fixture"]);
  await term.see(/Type your message/);
  f.behavior.mode = "expired";
  term.send("Key question\r");
  await term.see(/Not now/);
  term.send("\x1b");
  await term.see(/│ › Key question/);
  models.providers.fixture.apiKey = f.secret;
  await writeFile(path, JSON.stringify(models));
  f.behavior.mode = "answer";
  f.behavior.answer = "Key accepted";
  term.send("\r");
  await term.see(/Key accepted/);
  assert.deepEqual(f.authorized, [false, true]);
  await term.close();
});

test("One masked login in a PTY authenticates two later turns in a fresh terminal", async (t) => {
  const f = await provider(t);
  await unlink(join(f.env.SENPI_CODING_AGENT_DIR, "auth.json"));
  const config = join(f.ws.home, "config.yaml");
  await writeFile(config, `${await readFile(config, "utf8")}\nmodel: fixture/fixture\n`);
  const login = await launch(t, f, ["login", "fixture", "--api-key"]);
  await login.see(/API key/i);
  login.send(f.secret);
  await wait(100);
  login.send("\r");
  const result = await login.pty.waitExit();
  assert.ok(!login.bytes().includes(f.secret));
  assert.equal(result.exitCode, 0);
  assert.match(login.bytes(), /Key saved for fixture[^\n]*model list retrieved[^\n]*fixture\/fixture/);
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "en"]);
  await term.see(/Type your message/);
  await term.enter("/ask retrieval");
  await term.see(/Retrieved evidence[\s\S]*1 ↵/);
  f.behavior.answer = "Second answer [1]";
  await term.enter("/ask spaced intervals");
  await term.see(/Second answer[\s\S]*1 ↵/);
  assert.deepEqual(f.authorized, [true, true]);
  assert.ok(!term.bytes().includes(f.secret));
  await term.close();
});

test("Verification opens with evidence. An uncited model answer leaves the source usable without retrying", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"]);
  await term.see(/메시지를 입력하세요/);
  await term.enter("/verify retrieval");
  const verified = await term.see(/Retrieved evidence[\s\S]*PRIVATE_PASSAGE[\s\S]*1 ↵/);
  assert.doesNotMatch(verified, /Evidence\.md/);
  f.behavior.answer = "UNSUPPORTED_CLAIM [39]";
  await term.enter("/ask spaced intervals");
  const safe = await term.see(/PRIVATE_PASSAGE[\s\S]*인용 번호[\s\S]*1 ↵/);
  assert.doesNotMatch(safe, /UNSUPPORTED_CLAIM|Retrieved evidence/);
  await term.enter("1");
  await term.see(/Evidence\.md:3[\s\S]*Nearby paragraph/);
  assert.equal(f.requests.length, 2);
  await term.close();
});

test("Bare launch opens ordinary Markdown with English controls and a Korean question, without setup", async (t) => {
  const f = await fixture(t);
  const root = join(f.root, "Reading Room");
  await mkdir(join(root, "기억"), { recursive: true });
  await writeFile(join(root, "기억", "테스트.md"), "# 기억 실험\n\n인출 연습 후 정답률은 87%였다.");
  const before = await readdir(root, { recursive: true });
  const env = { ...f.env, ATA_HOME: join(f.root, "blank") };
  const term = await launch(t, { ...f, env, root }, [], 92, 28);
  const home = await term.see(/Ataraxia[\s\S]*Reading Room[\s\S]*Type your message/);
  assert.doesNotMatch(home, /demo|Tab 예시|\.md|기억 실험/i);
  term.send("/");
  await term.see(/\/login +Sign in[\s\S]*\/model[\s\S]*Tab complete/);
  term.send("\x1b");
  await term.see(/^(?![\s\S]*Tab complete)[\s\S]*│ › \//);
  term.send("\x03");
  await term.see(/Type your message/);
  await term.enter("안녕");
  const welcome = await term.see(/안녕하세요[\s\S]*\/login/);
  assert.doesNotMatch(welcome, /테스트|87%|results|skipped/);
  await term.enter("/search 인출 연습 후 정답률은 얼마였지?");
  const answer = await term.see(/1 notes[\s\S]*87%[\s\S]*1 ↵/);
  assert.doesNotMatch(answer, /84%|demo|\.md|sha256/i);
  await term.enter("1");
  await term.see(/테스트\.md:3/);
  await term.close();
  assert.deepEqual(await readdir(root, { recursive: true }), before);
  await assert.rejects(readFile(join(env.ATA_HOME, "config.yaml")), { code: "ENOENT" });
});

test("The home directory opens a quiet start screen and never an implicit vault or demo", async (t) => {
  const f = await fixture(t);
  const env = { ...f.env, ATA_HOME: join(f.root, "first-run") };
  const term = await launch(t, { ...f, env }, [], 80, 24);
  const first = await term.see(/Ataraxia[\s\S]*\/init/);
  assert.doesNotMatch(first, /demo|84%|score/i);
  await term.enter("My private question");
  await term.see(/Choose a folder/);
  assert.ok(!(await readdir(f.root)).includes("first-run"));
  await term.enter("/init ./new notes");
  await term.see(/new notes[\s\S]*│ › My private question/);
  term.send("\x03");
  await term.see(/new notes[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(await readdir(join(f.root, "new notes")), []);
});

test("ata . opens the current folder for one session with the remembered model and saves nothing", async (t) => {
  const f = await provider(t);
  const config = join(f.ws.home, "config.yaml");
  const saved = `${await readFile(config, "utf8")}\nmodel: fixture/fixture\n`;
  await writeFile(config, saved);
  const root = join(f.root, "Other");
  await mkdir(join(root, ".obsidian"), { recursive: true });
  await writeFile(join(root, ".obsidian", "private.md"), "DO_NOT_READ hidden note about Review");
  await writeFile(join(root, "Reading.md"), "# Other notes\n\nReview the first chapter.");
  const term = await launch(t, { ...f, root }, ["."], 49, 20);
  await term.see(/Ataraxia[\s\S]*Other[\s\S]*Type your message/);
  assert.equal(f.requests.length, 0);
  await term.enter("/ask Review");
  await term.see(/Retrieved evidence/);
  await term.close();
  assert.equal(f.requests.length, 1);
  assert.match(JSON.stringify(f.requests), /first chapter/);
  assert.doesNotMatch(JSON.stringify(f.requests), /DO_NOT_READ|PRIVATE_PASSAGE/);
  assert.equal(await readFile(config, "utf8"), saved);
});

test("The model chosen with Enter is ready in another folder after a restart, and /init keeps it off once off", async (t) => {
  const f = await provider(t);
  const env = { ...f.env, ATA_HOME: join(f.root, "blank") };
  const [first, second] = [join(f.root, "First"), join(f.root, "Second")];
  await mkdir(first);
  await mkdir(second);
  const chooser = await launch(t, { ...f, env, root: first }, []);
  await chooser.see(/No model/);
  chooser.send("\x0c");
  await chooser.see(/Choose a model[\s\S]*fixture/);
  chooser.send("\r");
  await chooser.see(/◢ fixture/);
  await chooser.close();
  const config = await readFile(join(env.ATA_HOME, "config.yaml"), "utf8");
  assert.match(config, /^model: fixture\/fixture$/m);
  assert.doesNotMatch(config, /^vault:/m);
  const term = await launch(t, { ...f, env, root: second }, []);
  await term.see(/◢ fixture +\/ +Second[\s\S]*Type your message/);
  assert.equal(f.requests.length, 0);
  f.behavior.answer = "Hello again";
  await term.enter("Hi");
  await term.see(/Hello again[\s\S]*Type your message/);
  assert.equal(f.requests.length, 1);
  await term.enter("/model off");
  await term.see(/Model off for this session/);
  await term.enter("/init ../Third");
  await term.see(/◢ No model +\/ +Third/);
  await term.close();
});

test("A retired saved model reopens the picker after sign-in, and keeping the chat saves nothing", async (t) => {
  const f = await provider(t);
  const models = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
  const { providers } = JSON.parse(await readFile(models, "utf8"));
  const other = { ...providers.fixture, apiKey: "synthetic", models: [{ id: "second" }] };
  await writeFile(models, JSON.stringify({ providers: { ...providers, other } }));
  const config = join(f.ws.home, "config.yaml");
  const saved = `${await readFile(config, "utf8")}\nmodel: fixture/retired\n`;
  await writeFile(config, saved);
  const term = await launch(t, f, [], 90, 26);
  await term.see(/◢ retired/);
  await term.enter("/login fixture --api-key");
  await term.see(/→ Keep using this account/);
  term.send("\x1b[B");
  await term.see(/→ Add another account/);
  term.send("\r");
  await term.see(/Hidden input/);
  await term.enter(f.secret);
  await term.see(/Choose a model/);
  term.send("\x1b");
  await term.see(/◢ retired[\s\S]*Type your message/);
  assert.equal(await readFile(config, "utf8"), saved);
  await term.enter("/model fixture/fixture");
  await term.see(/◢ fixture/);
  const chosen = await readFile(config, "utf8");
  assert.match(chosen, /^model: fixture\/fixture$/m);
  f.behavior.answer = "Kept reply";
  await term.enter("Hi");
  await term.see(/Kept reply[\s\S]*Type your message/);
  await term.enter("/model other/second");
  await term.see(/Switch provider in a new chat/);
  term.send("\r");
  await term.see(/Kept reply[\s\S]*◢ fixture/);
  await term.close();
  assert.equal(await readFile(config, "utf8"), chosen);
  assert.equal(f.requests.length, 1);
});

test("A model that cannot be saved still applies to this session and says why", async (t) => {
  const f = await provider(t);
  const config = join(f.ws.home, "config.yaml");
  const before = await readFile(config, "utf8");
  await chmod(f.ws.home, 0o500);
  f.cleanup.defer(() => chmod(f.ws.home, 0o700));
  const term = await launch(t, f, []);
  await term.see(/No model/);
  await term.enter("/model fixture/fixture");
  await term.see(/this session only[\s\S]*Permission denied[\s\S]*◢ fixture/);
  await term.close();
  assert.equal(await readFile(config, "utf8"), before);
});

test("Continue, picker and ID reopen editable questions with no automatic model calls or slash actions", async (t) => {
  const f = await provider(t);
  const { runTask, history } = await import("../src/tasks.ts");
  const before = await readdir(f.ws.vault);
  const local = { ...f.ws, config: { ...f.ws.config, model: undefined } };
  const first = await runTask(local, "ask", "retrieval first", { signal: AbortSignal.timeout(9000) });
  await runTask(local, "ask", "/note Hidden | retrieval from a literal question", {
    signal: AbortSignal.timeout(9000),
  });
  const options = ["--model", "fixture/fixture"];
  const last = await launch(t, f, ["-c", ...options]);
  await last.see(/› \/ask \/note Hidden/);
  assert.equal(f.requests.length, 0);
  last.send("\x03");
  await last.see(/Type your message/);
  await last.close();

  const picker = await launch(t, f, ["--resume", ...options], 52, 22);
  const view = await picker.see(/Recent conversations[\s\S]*› \[1\][\s\S]*Enter edit/);
  assert.doesNotMatch(view, /completed|tokens/);
  picker.send("\x1b[B");
  await picker.see(/› \[2\] {2}retrieval first/);
  picker.send("\x0f");
  await picker.see(/completed/);
  picker.send("\r");
  await picker.see(/Ataraxia[\s\S]*› \/ask retrieval first/);
  assert.equal(f.requests.length, 0);
  picker.send("\r");
  await picker.see(/Retrieved evidence/);
  assert.equal(f.requests.length, 1);
  await picker.close();
  const id = await launch(t, f, ["-r", first.job.id.slice(0, 18), ...options]);
  await id.see(/Ataraxia[\s\S]*› \/ask retrieval first/);
  await id.close();
  assert.equal(f.requests.length, 1);
  assert.equal((await history(f.ws)).length, 3);
  assert.deepEqual(await readdir(f.ws.vault), before);
});

test("An empty task picker and a missing ID stay in the current folder", async (t) => {
  const f = await fixture(t);
  const picker = await launch(t, f, ["-r"]);
  await picker.see(/No conversations yet/);
  picker.send("\x1b");
  await picker.see(/Ataraxia/);
  await picker.close();
  const unknown = await launch(t, f, ["--resume=absent"]);
  await unknown.see(/No matching conversation in this folder/);
  await unknown.close();
});

test("Slash login, model selection, chat, citations and reopening the same session in another process", async (t) => {
  const f = await provider(t);
  const unlinked = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  await unlink(unlinked);
  const before = await readdir(f.ws.vault);
  const term = await launch(t, f, [], 77, 28);
  await term.see(/Type your message/);
  await term.enter("안녕");
  const setup = await term.see(/\/login[\s\S]*\/model/);
  assert.doesNotMatch(setup, /PRIVATE_PASSAGE|Learning|results|\.md/);
  assert.equal(f.requests.length, 0);
  await term.enter("/login");
  await term.see(/Sign in[\s\S]*ChatGPT/);
  term.send("fixture");
  await term.see(/fixture[\s\S]*API key/);
  term.send("\r");
  await term.see(/Hidden input/);
  await term.enter(f.secret);
  await term.see(/Choose a model[\s\S]*fixture/);
  term.send("\x13");
  await term.see(/Default folder and model saved[\s\S]*│ › 안녕/);
  assert.ok(!term.bytes().includes(f.secret));
  assert.equal(f.requests.length, 0);
  f.behavior.answer = "만나서 반가워요.";
  term.send("\r");
  const hello = await term.see(/만나서 반가워요[\s\S]*Type your message/);
  assert.doesNotMatch(hello, /PRIVATE_PASSAGE|\.md|search_notes|results/);
  term.send("\x0c");
  await term.see(/Choose a model[\s\S]*fixture/);
  term.send("nothingmatches");
  await term.see(/No matches/);
  term.send("\x1b");
  await term.see(/Type your message/);
  term.send("\x1b[Z");
  await term.see(/no adjustable reasoning/);
  f.behavior.mode = "search-read";
  f.behavior.answer = "**Retrieval** uses spaced intervals [1].";
  await term.enter("내 노트에서 retrieval 찾아줘.");
  const grounded = await term.see(/uses spaced intervals[\s\S]*Learning[\s\S]*\/open 1/);
  assert.doesNotMatch(grounded, /Evidence\.md|PRIVATE_PASSAGE|search_notes|read_passage|cache /);
  term.send("\x0f");
  await term.see(/Evidence\.md:3[\s\S]*cache 96 read/);
  term.send("\x0f");
  await term.enter("/read 1");
  await term.see(/Nearby paragraph/);
  term.send("\x1b");
  await term.see(/만나서 반가워요/);
  assert.equal(f.requests.length, 4);
  await term.enter("/new");
  const fresh = await term.see(/Ataraxia[\s\S]*Type your message/);
  assert.doesNotMatch(fresh, /Learning|만나서/);
  term.send("\x12안녕\r");
  await term.see(/Resume session[\s\S]*› 안녕[\s\S]*안녕/);
  term.send("\r");
  await term.see(/uses spaced intervals/);
  assert.equal(f.requests.length, 4);
  await term.close();
  const next = await launch(t, f, ["-c"], 52, 22);
  const previous = await next.see(/uses spaced intervals[\s\S]*Type your message/);
  assert.doesNotMatch(previous, /PRIVATE_PASSAGE|Evidence\.md/);
  assert.match(previous, /\/open 1.*\^O/);
  assert.doesNotMatch(previous, /detai…/);
  await next.screen.resize(44, 22);
  assert.ok(next.pty.resize(44, 22).ok);
  const narrow = await next.see(/\/open 1 +\^O *\n/);
  assert.doesNotMatch(narrow, /source +\^O/);
  f.behavior.answer = "첫 인사는 안녕이었어요.";
  await next.enter("내가 처음에 한 말은?");
  await next.see(/첫 인사는 안녕이었어요/);
  assert.equal(f.requests.length, 5);
  const request = JSON.stringify(f.requests.at(-1));
  assert.match(request, /만나서 반가워요/);
  assert.doesNotMatch(request, /PRIVATE_PASSAGE|Nearby paragraph/);
  assert.ok(f.authorized.every(Boolean));
  assert.ok(!next.bytes().includes(f.secret));
  await next.close();
  assert.deepEqual(await readdir(f.ws.vault), before);
});

test("A live main turn can be sidelined, resumed and cancelled without leaking /btw into the transcript", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, ["--model", "fixture/fixture"], 91, 27);
  await term.see(/Type your message/);
  f.behavior.answer = "Known answer";
  await term.enter("Question one");
  await term.see(/Known answer[\s\S]*Type your message/);
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  f.behavior.mode = "stall";
  await term.enter("Question two");
  await Promise.race([started.promise, term.pty.waitExit()]);
  await term.see(/Waiting for fixture/);
  f.behavior.mode = "answer";
  f.behavior.answer = "Side reply";
  await term.enter("/btw Side question");
  const answer = await term.see(/Side reply[\s\S]*main working/);
  assert.doesNotMatch(answer, /Question two/);
  assert.match(JSON.stringify(f.requests[2]), /Known answer/);
  assert.doesNotMatch(JSON.stringify(f.requests[2]), /Question two/);
  assert.equal(f.requests[2]?.tools?.length ?? 0, 0);
  f.behavior.answer = "Second aside";
  await term.enter("Side followup");
  await term.see(/Second aside[\s\S]*Ask on the side/);
  assert.match(JSON.stringify(f.requests[3]), /Side reply/);
  term.send("\x1b");
  const back = await term.see(/Question two[\s\S]*Waiting for fixture/);
  assert.doesNotMatch(back, /Side |Second aside/);
  term.send("\x1b");
  await term.see(/Stopped/);
  f.behavior.answer = "Retry worked";
  await term.enter("/resume");
  await term.see(/Retry worked[\s\S]*Type your message/);
  assert.equal(f.requests.length, 5);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /Side |Second aside/);
  term.send("\x14");
  await term.see(/Second aside[\s\S]*Ask on the side/);
  term.send("\x1b");
  await term.see(/Retry worked[\s\S]*Type your message/);
  f.behavior.answer = "Another aside";
  await term.enter("/btw What changed?");
  await term.see(/Another aside[\s\S]*Ask on the side/);
  assert.match(JSON.stringify(f.requests.at(-1)), /Retry worked/);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /Side reply|Second aside/);
  term.send("\x1b");
  await term.see(/Retry worked[\s\S]*Type your message/);
  await term.enter("/resume");
  await term.see(/Resume session[\s\S]*Question one/);
  term.send("\x1b");
  await term.see(/Type your message/);
  await term.close();
  const { sessions } = await import("../src/chat.ts");
  const rows = await sessions(f.ws, AbortSignal.timeout(5000));
  assert.equal(rows.length, 1);
  assert.ok(rows[0]);
  assert.doesNotMatch(await readFile(rows[0].path, "utf8"), /Side |Second aside/);
  const restart = await launch(t, f, ["-r", rows[0].id.slice(0, 16)]);
  await restart.see(/Known answer[\s\S]*Retry worked[\s\S]*fixture/);
  assert.equal(f.requests.length, 6);
  await restart.close();
});

test("Switching conversations preserves separate editors with shared prompt history", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, ["--model", "fixture/fixture"], 76, 24);
  await term.see(/Type your message/);
  f.behavior.answer = "Main ready";
  await term.enter("Main history");
  await term.see(/Main ready[\s\S]*Type your/);
  term.send("Draft for the main conversation");
  await term.see(/Draft for the main/);
  term.send("\x0c");
  await term.see(/Choose a model/);
  term.send("\x1b");
  await term.see(/Draft for the main/);
  term.send("\x14");
  const side = await term.see(/Ask on the side/);
  assert.doesNotMatch(side, /Draft for the main|Main history/);
  term.send("\x1b[A");
  await term.see(/│ › Main history/);
  term.send("\x1b[B");
  await term.see(/Ask on the side/);
  term.send("Side draft");
  const typed = await term.see(/Side draft/);
  assert.doesNotMatch(typed, /Main history/);
  term.send("\x14");
  const main = await term.see(/Draft for the main/);
  assert.doesNotMatch(main, /Side draft/);
  term.send("\x14");
  await term.see(/Side draft/);
  term.send("\x14");
  await term.see(/Draft for the main/);
  assert.equal(f.requests.length, 1);
  await term.close();
});

test("Model picker changes the next request and lets Senpi choose the available reasoning levels", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  config.providers.fixture.models.push({
    id: "reasoner",
    reasoning: true,
    contextWindow: 64000,
    maxTokens: 2048,
    compat: { supportsReasoningEffort: true },
  });
  await writeFile(file, JSON.stringify(config));
  const term = await launch(t, f, ["--model", "fixture/fixture"], 76, 24);
  await term.see(/Type your message/);
  term.send("\x0c");
  await term.see(/Choose a model[\s\S]*fixture[\s\S]*reasoner/);
  term.send("\x1b[B");
  await term.see(/→ reasoner/);
  term.send("\r");
  await term.see(/◢ reasoner[^\n]*\n[^\n]*╭[\s\S]*Type your message/);
  term.send("\x1b[Z");
  await term.see(/Reasoning effort[\s\S]*medium/);
  term.send("medium");
  await term.see(/→ medium/);
  term.send("\r");
  // The default is already medium on screen, so wait for the choice itself.
  const deadline = Date.now() + 9500;
  while (!/^effort: medium$/m.test(await readFile(join(f.ws.home, "config.yaml"), "utf8"))) {
    assert.ok(Date.now() < deadline, "The effort was not saved");
    await wait(25);
  }
  await term.see(/◢ reasoner +· +medium/);
  assert.equal(f.requests.length, 0);
  f.behavior.answer = "Reasoned answer";
  await term.enter("Question");
  await term.see(/Reasoned answer[\s\S]*Type your/);
  assert.equal(f.requests[0]?.model, "reasoner");
  assert.equal(Reflect.get(f.requests[0] ?? {}, "reasoning_effort"), "medium");
  await term.enter("/model fixture/fixture");
  await term.see(/◢ fixture/);
  f.behavior.answer = "Normal reply";
  await term.enter("A follow-up");
  await term.see(/Normal reply[\s\S]*Type your/);
  assert.equal(f.requests[1]?.model, "fixture");
  assert.match(JSON.stringify(f.requests[1]), /Reasoned answer/);
  assert.doesNotMatch(await readFile(join(f.ws.home, "config.yaml"), "utf8"), /reasoner/);
  await term.close();
});

// Two reasoning models on one provider. "limited" accepts neither high nor Senpi's usual medium.
async function reasoning(t: TestContext, model = "reasoner") {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
  const { providers } = JSON.parse(await readFile(file, "utf8"));
  const base = {
    reasoning: true,
    contextWindow: 64000,
    maxTokens: 2048,
    compat: { supportsReasoningEffort: true },
  };
  providers.fixture.models.push(
    { ...base, id: "reasoner" },
    { ...base, id: "limited", thinkingLevelMap: { medium: null, high: null } },
    { ...base, id: "eager", defaultThinkingLevel: "high" },
  );
  await writeFile(file, JSON.stringify({ providers }));
  const config = join(f.ws.home, "config.yaml");
  await writeFile(config, `# my note\n${await readFile(config, "utf8")}\nmodel: fixture/${model}\n`);
  f.behavior.answer = "Plain reply";
  const sent = () => f.requests.map((request) => [request.model, request.reasoning_effort]);
  return { ...f, config, sent };
}
type Terminal = Awaited<ReturnType<typeof launch>>;
async function chooseEffort(term: Terminal, level: string) {
  term.send("\x1b[Z");
  await term.see(/Reasoning effort/);
  term.send(level);
  await term.see(new RegExp(`→ ${level}`));
  term.send("\r");
}

test("The chosen effort is saved, shown before the first message and sent from another folder after a restart", async (t) => {
  const f = await reasoning(t);
  const second = join(f.root, "Second");
  await mkdir(second);
  const chooser = await launch(t, f, []);
  await chooser.see(/◢ reasoner +· +medium/);
  await chooseEffort(chooser, "high");
  await chooser.see(/◢ reasoner +· +high/);
  await chooser.close();
  const saved = await readFile(f.config, "utf8");
  assert.match(saved, /^# my note$[\s\S]*^model: fixture\/reasoner$[\s\S]*^effort: high$/m);
  const term = await launch(t, { ...f, root: second }, ["."]);
  await term.see(/◢ reasoner +· +high +\/ +Second[\s\S]*Type your message/);
  assert.equal(f.requests.length, 0);
  f.behavior.answer = "First reply";
  await term.enter("One");
  await term.see(/First reply[\s\S]*Type your message/);
  await term.enter("/model fixture/limited");
  await term.see(/◢ limited +· +low/);
  f.behavior.answer = "Second reply";
  await term.enter("Two");
  await term.see(/Second reply[\s\S]*◢ limited +· +low[\s\S]*Type your message/);
  await term.enter("/model fixture/reasoner");
  await term.see(/◢ reasoner +· +high/);
  f.behavior.answer = "Third reply";
  await term.enter("Three");
  await term.see(/Third reply[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(f.sent(), [
    ["reasoner", "high"],
    ["limited", "low"],
    ["reasoner", "high"],
  ]);
  assert.equal(await readFile(f.config, "utf8"), saved);
});

test("A model's own default effort is shown and sent, and never saved as a choice", async (t) => {
  const f = await reasoning(t, "eager");
  const before = await readFile(f.config, "utf8");
  const term = await launch(t, f, []);
  await term.see(/◢ eager +· +high/);
  await term.enter("One");
  await term.see(/◢ eager +· +high +· +\d[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(f.sent(), [["eager", "high"]]);
  assert.equal(await readFile(f.config, "utf8"), before);
});

test("An effort chosen under --model lasts for the session, also in a new chat, and is not saved", async (t) => {
  const f = await reasoning(t, "limited");
  const before = await readFile(f.config, "utf8");
  const term = await launch(t, f, ["--model", "fixture/reasoner"]);
  await term.see(/◢ reasoner +· +medium/);
  await chooseEffort(term, "low");
  await term.see(/◢ reasoner +· +low[\s\S]*Type your message/);
  await term.enter("/new");
  await term.see(/◢ reasoner +· +low[\s\S]*Type your message/);
  assert.equal(await readFile(f.config, "utf8"), before);
  await term.enter("/init Third");
  await term.see(/◢ reasoner +· +low +\/ +Third/);
  await term.enter("One");
  await term.see(/One[\s\S]*◢ reasoner +· +low +· +\d[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(f.sent(), [["reasoner", "low"]]);
  assert.doesNotMatch(await readFile(f.config, "utf8"), /^effort:/m);
});

test("A reopened chat keeps the effort of its last turn, and a new chat returns to the saved one", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, []);
  await term.see(/◢ reasoner +· +medium/);
  await term.enter("/thinking low");
  await term.see(/◢ reasoner +· +low/);
  f.behavior.answer = "Earlier reply";
  await term.enter("One");
  await term.see(/Earlier reply[\s\S]*Type your message/);
  await term.enter("/new");
  await term.see(/Ataraxia[\s\S]*Type your message/);
  await term.enter("/thinking high");
  await term.see(/◢ reasoner +· +high/);
  await term.close();
  const next = await launch(t, f, ["-c"]);
  await next.see(/Earlier reply[\s\S]*◢ reasoner +· +low/);
  await next.enter("Two");
  await next.see(/Two[\s\S]*Earlier reply[\s\S]*Type your message/);
  await next.enter("/new");
  await next.see(/◢ reasoner +· +high/);
  await next.enter("Three");
  await next.see(/Three[\s\S]*Earlier reply[\s\S]*Type your message/);
  await next.close();
  assert.deepEqual(
    f.sent().map(([, effort]) => effort),
    ["low", "low", "high"],
  );
});

test("An effort that cannot be saved still applies to this session and says why", async (t) => {
  const f = await reasoning(t);
  const before = await readFile(f.config, "utf8");
  await chmod(f.ws.home, 0o500);
  f.cleanup.defer(() => chmod(f.ws.home, 0o700));
  const term = await launch(t, f, []);
  await term.see(/◢ reasoner/);
  await term.enter("/thinking high");
  await term.see(
    /Effort applies to this session only[\s\S]*Permission denied[\s\S]*◢ reasoner +· +high/,
  );
  await term.close();
  assert.equal(await readFile(f.config, "utf8"), before);
});

// A server delay above the automatic limit leaves a pending question immediately.
async function fail(f: Awaited<ReturnType<typeof reasoning>>, term: Terminal, question: string) {
  f.behavior.mode = "unavailable";
  f.behavior.retryAfter = "600";
  await term.enter(question);
  const shown = await term.see(new RegExp(`Try again in 600s[\\s\\S]*│ › ${question}`));
  assert.doesNotMatch(shown, /\/resume turn /);
  term.send("\x03");
  await term.see(/Type your message/);
  const { sessions, restoreChat } = await import("../src/chat.ts");
  const s = AbortSignal.timeout(5000);
  const [saved] = await sessions(f.ws, s);
  assert.ok(saved);
  const id = (await restoreChat(f.ws, saved.id, s)).unanswered?.findLast(
    (p) => p.query === question,
  )?.id;
  assert.ok(id);
  f.behavior.mode = "answer";
  f.behavior.retryAfter = "";
  f.requests.length = 0;
  return id;
}
const shows = (level: string) => new RegExp(`◢ reasoner +· +${level}[\\s\\S]*Type your message`);

test("A level chosen after a refused question is shown and sent when Enter repeats it", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, []);
  await term.enter("/thinking high");
  await term.see(shows("high"));
  f.behavior.mode = "expired";
  await term.enter("One");
  await term.see(/401[\s\S]*Sign in to fixture/);
  term.send("\r");
  await term.see(/Hidden input/);
  await term.enter(f.secret);
  await term.see(/Press Enter to send[\s\S]*◢ reasoner +· +high[\s\S]*│ › One/);
  f.behavior.mode = "answer";
  await chooseEffort(term, "low");
  await term.see(/◢ reasoner +· +low[\s\S]*│ › One/);
  term.send("\r");
  await term.see(/Plain reply[\s\S]*◢ reasoner +· +low[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(f.sent(), [
    ["reasoner", "high"],
    ["reasoner", "low"],
  ]);
});

for (const [name, args] of [
  ["saved", []],
  ["under --model", ["--model", "fixture/reasoner"]],
] as const)
  test(`A level chosen after a failure is used by /resume, by turn ID and after a restart (${name})`, async (t) => {
    const f = await reasoning(t, args.length ? "limited" : "reasoner");
    const term = await launch(t, f, [...args]);
    await term.enter("/thinking high");
    await term.see(shows("high"));
    await fail(f, term, "One");
    const second = await fail(f, term, "Two");
    await fail(f, term, "Three");
    await term.enter("/thinking low");
    await term.see(shows("low"));
    await term.enter("/resume");
    await term.see(/Plain reply[\s\S]*◢ reasoner +· +low[\s\S]*Type your message/);
    await term.enter(`/resume turn ${second}`);
    await term.see(/Plain reply[\s\S]*Plain reply[\s\S]*◢ reasoner +· +low[\s\S]*Type your message/);
    await term.close();
    const next = await launch(t, f, ["-c"]);
    await next.see(/Plain reply[\s\S]*◢ reasoner +· +low[\s\S]*Type your message/);
    await next.enter("/resume");
    await next.see(/Plain reply[\s\S]*Plain reply[\s\S]*Plain reply[\s\S]*Type your message/);
    await next.close();
    assert.deepEqual(f.sent(), Array(3).fill(["reasoner", "low"]));
  });

test("Without a new choice a pending question shows and keeps its own level across a restart", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, []);
  await term.enter("/thinking low");
  await term.see(shows("low"));
  await term.enter("Zero");
  await term.see(/Plain reply[\s\S]*Type your message/);
  await term.enter("/thinking high");
  await term.see(shows("high"));
  await fail(f, term, "One");
  await fail(f, term, "Two");
  await term.close();
  // Another chat changes the saved level meanwhile.
  await writeFile(f.config, (await readFile(f.config, "utf8")).replace("effort: high", "effort: low"));
  const next = await launch(t, f, ["-c"]);
  await next.see(shows("high"));
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  f.behavior.mode = "stall";
  await next.enter("/resume");
  await requestStarted(started.promise, "/resume");
  await next.see(/Waiting for fixture[\s\S]*Queue a message/);
  assert.match(await next.see(/Queue a message/), /◢ reasoner +· +high/);
  next.send("\x1b");
  await next.see(/Stopped[\s\S]*◢ reasoner +· +high[\s\S]*Type your message/);
  f.behavior.mode = "answer";
  await next.enter("New question");
  await next.see(/Plain reply[\s\S]*Plain reply[\s\S]*◢ reasoner +· +high[\s\S]*Type your message/);
  await next.close();
  assert.deepEqual(f.sent(), Array(2).fill(["reasoner", "high"]));
});

test("The level of a failed first question under --model is shown and sent after a restart", async (t) => {
  const f = await reasoning(t, "limited");
  const term = await launch(t, f, ["--model", "fixture/reasoner"]);
  await term.enter("/thinking low");
  await term.see(shows("low"));
  await fail(f, term, "One");
  await term.close();
  const next = await launch(t, f, ["-c"]);
  await next.see(shows("low"));
  await next.enter("/resume");
  await next.see(/Plain reply[\s\S]*◢ reasoner +· +low[\s\S]*Type your message/);
  await next.close();
  assert.deepEqual(f.sent(), [["reasoner", "low"]]);
});

test("/ask, /compose and /verify send the shown level, and a saved draft records it", async (t) => {
  const f = await reasoning(t);
  f.behavior.answer = "Uses intervals [1]";
  const term = await launch(t, f, [], 80, 40);
  await term.enter("/thinking high");
  await term.see(shows("high"));
  await term.enter("/ask retrieval");
  await term.see(/Uses intervals[\s\S]*◢ reasoner +· +high/);
  await term.enter("/home");
  await term.see(/Ataraxia[\s\S]*Type your message/);
  await term.enter("/verify retrieval");
  await term.see(/Uses intervals[\s\S]*◢ reasoner +· +high/);
  await term.enter("/compose retrieval");
  await term.see(/Uses intervals[\s\S]*\/save to preview/);
  await term.enter("/save");
  await term.see(/effort high/);
  term.send("\x1b");
  await term.see(/Not saved/);
  await term.enter("/model fixture/limited");
  await term.see(/◢ limited +· +low[\s\S]*Type your message/);
  await term.enter("/ask retrieval");
  await term.see(/Uses intervals[\s\S]*◢ limited +· +low/);
  await term.close();
  assert.deepEqual(f.sent(), [
    ["reasoner", "high"],
    ["reasoner", "high"],
    ["reasoner", "high"],
    ["limited", "low"],
  ]);
});

test("Handoff effort: keep typing during save but send only on a fresh Enter at the new level", async (t) => {
  const f = await reasoning(t);
  const { exclusive } = await import("../src/safety.ts");
  const term = await launch(t, f, []);
  await term.see(shows("medium"));
  // The picker is still loading when its first keys arrive.
  term.send("\x1b[Z");
  term.send("high");
  await term.see(/→ high/);
  await exclusive(f.config, async () => {
    term.send("\r\x1b[200~One\x1b[201~");
    await term.see(/^(?![\s\S]*Reasoning effort)/);
    term.send("\r");
    assert.equal(f.requests.length, 0);
  });
  await term.see(/◢ reasoner +· +high[\s\S]*│ › One +│/);
  assert.equal(f.requests.length, 0);
  term.send("\r\x1b[200~next draft\x1b[201~");
  await term.see(/Plain reply[\s\S]*◢ reasoner +· +high[\s\S]*│ › next draft/);
  term.send("\x03");
  await term.close();
  assert.deepEqual(f.sent(), [["reasoner", "high"]]);
  assert.match(await readFile(f.config, "utf8"), /^effort: high$/m);
});

const on = (model: string, level: string) =>
  new RegExp(`◢ ${model} +· +${level}[\\s\\S]*Type your message`);
// The start screen can show the same level while the chat is still opening and typing is ignored.
const reopened = (model: string, level: string) =>
  new RegExp(`› One[\\s\\S]*${on(model, level).source}`);
async function effort(term: Terminal, model: string, level: string) {
  await term.enter(`/thinking ${level}`);
  await term.see(on(model, level));
}
async function use(term: Terminal, model: string, shown: string) {
  await term.enter(`/model fixture/${model}`);
  await term.see(on(model, shown));
}
async function requestStarted(started: Promise<void>, action: string) {
  const deadline = AbortSignal.timeout(9500);
  const timeout = Promise.withResolvers<never>();
  const fail = () =>
    timeout.reject(new assert.AssertionError({ message: `${action}: model request did not start` }));
  deadline.addEventListener("abort", fail, { once: true });
  try {
    await Promise.race([started, timeout.promise]);
  } finally {
    deadline.removeEventListener("abort", fail);
  }
}

// Sends again without answering yet, and returns the screen while the question is being answered.
async function answering(f: Awaited<ReturnType<typeof reasoning>>, term: Terminal, send: () => unknown) {
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  f.behavior.mode = "stall";
  await send();
  await requestStarted(started.promise, "answering");
  const shown = await term.see(/Waiting for fixture[\s\S]*Queue a message/);
  f.behavior.onStart = () => {};
  f.behavior.mode = "answer";
  return shown;
}

test("The latest effort applies to questions that failed on either model, fitted to each", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, [], 80, 40);
  await effort(term, "reasoner", "high");
  await fail(f, term, "One");
  await use(term, "limited", "low");
  await effort(term, "limited", "low");
  const second = await fail(f, term, "Two");
  const third = await fail(f, term, "Three");
  await use(term, "reasoner", "low");
  await effort(term, "reasoner", "minimal");
  await use(term, "limited", "minimal");
  await term.enter(`/resume turn ${second}`);
  await term.see(/Plain reply[\s\S]*◢ limited +· +minimal[\s\S]*Type your message/);
  // limited has no high: the choice is fitted and never refused.
  await use(term, "reasoner", "minimal");
  await effort(term, "reasoner", "high");
  await use(term, "limited", "low");
  await term.enter(`/resume turn ${third}`);
  await term.see(/Plain reply[\s\S]*Plain reply[\s\S]*◢ limited +· +low[\s\S]*Type your message/);
  await use(term, "reasoner", "high");
  await term.enter("/resume");
  await term.see(/(?:Plain reply[\s\S]*){3}◢ reasoner +· +high[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(f.sent(), [
    ["limited", "minimal"],
    ["limited", "low"],
    ["reasoner", "high"],
  ]);
});

test("A refused question typed again after sign-in uses an effort chosen on another model", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, [], 80, 40);
  await effort(term, "reasoner", "high");
  await fail(f, term, "One");
  await use(term, "limited", "low");
  await effort(term, "limited", "low");
  f.behavior.mode = "expired";
  await term.enter("Two");
  await term.see(/401[\s\S]*Not now/);
  term.send("\x1b[B");
  await term.see(/→ Not now/);
  term.send("\r");
  await term.see(/│ › Two/);
  term.send("\x03");
  await term.see(/Type your message/);
  await use(term, "reasoner", "low");
  await effort(term, "reasoner", "minimal");
  await use(term, "limited", "minimal");
  await term.enter("Two");
  await term.see(/Sign in to fixture/);
  term.send("\r");
  await term.see(/Hidden input/);
  await term.enter(f.secret);
  await term.see(/Press Enter to send[\s\S]*◢ limited +· +minimal[\s\S]*│ › Two/);
  f.behavior.mode = "answer";
  f.requests.length = 0;
  term.send("\r");
  await term.see(/Plain reply[\s\S]*◢ limited +· +minimal[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(f.sent(), [["limited", "minimal"]]);
});

test("Without a later choice, questions that failed on two models keep their own effort after a restart", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, [], 80, 40);
  await effort(term, "reasoner", "high");
  await fail(f, term, "One");
  await use(term, "limited", "low");
  const second = await fail(f, term, "Two");
  await term.close();
  await writeFile(
    f.config,
    (await readFile(f.config, "utf8")).replace("effort: high", "effort: minimal"),
  );
  const next = await launch(t, f, ["-c"], 80, 40);
  await next.see(reopened("limited", "low"));
  const shown = await answering(f, next, () => next.enter(`/resume turn ${second}`));
  assert.match(shown, /◢ limited +· +low/);
  next.send("\x1b");
  await next.see(/Stopped[\s\S]*◢ limited +· +low/);
  await use(next, "reasoner", "high");
  await next.enter("/resume");
  await next.see(/Plain reply[\s\S]*Type your message/);
  await next.close();
  assert.deepEqual(f.sent(), [
    ["limited", "low"],
    ["reasoner", "high"],
  ]);
});

test("An effort chosen on another model is used for the failed question and for new ones", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, []);
  await effort(term, "reasoner", "high");
  await fail(f, term, "One");
  await use(term, "limited", "low");
  await effort(term, "limited", "low");
  await use(term, "reasoner", "low");
  await term.enter("New question");
  await term.see(/Plain reply[\s\S]*◢ reasoner +· +low[\s\S]*Type your message/);
  await term.close();
  const next = await launch(t, f, ["-c"]);
  await next.see(reopened("reasoner", "low"));
  await next.enter("/resume");
  await next.see(/Plain reply[\s\S]*Plain reply[\s\S]*◢ reasoner +· +low[\s\S]*Type your message/);
  await next.close();
  assert.deepEqual(f.sent(), Array(2).fill(["reasoner", "low"]));
});

test("Of two questions with different efforts, the screen shows the one typed or being answered", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, []);
  await effort(term, "reasoner", "high");
  await fail(f, term, "One");
  const second = await fail(f, term, "Two");
  await term.close();
  // A chat file from an earlier version: a later choice reached only one question.
  const { sessions } = await import("../src/chat.ts");
  const [saved] = await sessions(f.ws, AbortSignal.timeout(5000));
  assert.ok(saved);
  const lines = (await readFile(saved.path, "utf8")).split("\n").map((line) => {
    const entry = line ? JSON.parse(line) : {};
    if (entry.customType !== "ata-attempt" || !entry.data.id.startsWith(second)) return line;
    return JSON.stringify({ ...entry, data: { ...entry.data, thinking: "low" } });
  });
  await writeFile(saved.path, lines.join("\n"));
  const next = await launch(t, f, ["-c"]);
  await next.see(reopened("reasoner", "high"));
  next.send("Two");
  await next.see(/◢ reasoner +· +low[\s\S]*│ › Two/);
  next.send("\x03");
  await next.see(on("reasoner", "high"));
  const shown = await answering(f, next, () => next.enter(`/resume turn ${second}`));
  assert.match(shown, /◢ reasoner +· +low/);
  next.send("\x1b");
  await next.see(/Stopped[\s\S]*◢ reasoner +· +high[\s\S]*Type your message/);
  await next.enter("Two");
  await next.see(/Plain reply[\s\S]*◢ reasoner +· +high[\s\S]*Type your message/);
  await next.close();
  assert.deepEqual(f.sent(), Array(2).fill(["reasoner", "low"]));
});

test("A question rejected with its model returns to the chosen effort on a model that supports it", async (t) => {
  const f = await reasoning(t, "limited");
  await writeFile(f.config, `${await readFile(f.config, "utf8")}effort: high\n`);
  const term = await launch(t, f, []);
  await term.see(on("limited", "low"));
  f.behavior.mode = "unsupported";
  await term.enter("One");
  await term.see(/unavailable for this\s+account[\s\S]*│ › One/);
  f.behavior.mode = "answer";
  term.send("\x0c");
  await term.see(/Choose a model/);
  term.send("reasoner");
  await term.see(/→ reasoner/);
  term.send("\r");
  await term.see(/◢ reasoner +· +high[\s\S]*│ › One/);
  term.send("\r");
  await term.see(/Plain reply[\s\S]*Type your message/);
  await term.close();
  assert.deepEqual(f.sent(), [
    ["limited", "low"],
    ["reasoner", "high"],
  ]);
});

test("A question rejected with its model is shown as next, with its own effort, on another model", async (t) => {
  const f = await reasoning(t, "limited");
  await writeFile(f.config, `${await readFile(f.config, "utf8")}effort: high\n`);
  const term = await launch(t, f, []);
  await term.see(on("limited", "low"));
  f.behavior.mode = "unsupported";
  await term.enter("One");
  await term.see(/unavailable for this\s+account[\s\S]*│ › One/);
  term.send("\x03");
  await term.see(/Type your message/);
  await term.close();
  await writeFile(
    f.config,
    (await readFile(f.config, "utf8")).replace("effort: high", "effort: minimal"),
  );
  f.behavior.mode = "answer";
  f.requests.length = 0;
  const next = await launch(t, f, ["-c"]);
  await next.see(reopened("limited", "low"));
  await use(next, "reasoner", "high");
  await next.enter("/resume");
  await next.see(/Plain reply[\s\S]*Type your message/);
  await next.close();
  assert.deepEqual(f.sent(), [["reasoner", "high"]]);
});

test("When another terminal changed the chat, the effort is saved and only the open question keeps its own", async (t) => {
  const f = await reasoning(t);
  const term = await launch(t, f, []);
  await effort(term, "reasoner", "high");
  await fail(f, term, "One");
  const other = await launch(t, f, ["-c"]);
  await other.see(reopened("reasoner", "high"));
  await other.enter("/resume");
  await other.see(/Plain reply[\s\S]*Type your message/);
  await other.close();
  await term.enter("/thinking low");
  const shown = await term.see(/Effort saved\. Unanswered questions keep theirs/);
  assert.match(shown, /changed in\s+another terminal[\s\S]*◢ reasoner +· +high/);
  assert.doesNotMatch(shown, /this session only/);
  await term.close();
  assert.match(await readFile(f.config, "utf8"), /^effort: low$/m);
});

// Answers as the terminal receives them: code, links and wrapping.
const english = (_: string, en: string) => en;
const korean = (ko: string) => ko;
type Look = { light?: boolean; level?: 0 | 2 | 3; links?: boolean };
const drawn = (text: string, width = 80, look: Look = {}) =>
  show({ title: "T", text }, width, palette(!!look.light, look.level ?? 3, !!look.links), english);
const grid = (rows: string[]) => rows.map((row) => stripTerminalSequences(row).trimEnd());
const fence = "\x60\x60\x60";

test("Code block: a labelled frame replaces the fence and keeps every indentation", () => {
  const code = 'def greet(name):\n    if name:\n\treturn f"hi {name}"\n\n        deep = "한국어"';
  for (const width of [50, 80, 120])
    for (const light of [false, true])
      for (const level of [0, 3] as const) {
        const rows = grid(
          drawn(`Before\n\n${fence}python title="x"\n${code}\n${fence}\n\nAfter`, width, {
            light,
            level,
          }),
        );
        const top = rows.findIndex((row) => row.trim() === "╭─ python");
        assert.ok(top > 0, rows.join("\n"));
        const left = (rows[top] ?? "").indexOf("╭");
        assert.deepEqual(
          rows.slice(top + 1, top + 7).map((row) => row.slice(left)),
          [...code.split("\n").map((line) => `│ ${line.replace("\t", "   ")}`.trimEnd()), "╰─"],
        );
        assert.ok(rows.every((row) => !row.includes("\x60")));
      }
  const bare = grid(drawn(`${fence}\n  two spaces\n${fence}`));
  assert.ok(bare.some((row) => row.trim() === "╭─"));
  assert.ok(bare.some((row) => row.endsWith("│   two spaces")));
  const twice = grid(drawn(`${fence}sh\nls\n${fence}\n\n${fence}sh\nls\n${fence}`));
  assert.equal(twice.filter((row) => row.trim() === "╭─ sh").length, 2);
  assert.equal(twice.filter((row) => row.trim() === "│ ls").length, 2);
  assert.equal(twice.filter((row) => row.trim() === "╰─").length, 2);
});

test("Code block: syntax colors follow the theme, and plain text stays plain", () => {
  const line = "const answer = 'yes'; // why";
  const row = (lang: string, look: Look = {}) =>
    drawn(`${fence}${lang}\n${line}\n${fence}`, 80, look).find((text) => text.includes("const")) ?? "";
  const colors = (text: string) =>
    new Set(
      text
        .split("\x1b[")
        .slice(1)
        .map((part) => part.slice(0, part.indexOf("m")))
        .filter((code) => code.startsWith("38;")),
    );
  const dark = row("ts");
  const light = row("ts", { light: true });
  // The frame, a keyword, a string and a comment each have their own color.
  assert.ok(colors(dark).size >= 4, JSON.stringify(dark));
  assert.ok(!dark.includes(line));
  assert.notDeepEqual([...colors(dark)], [...colors(light)]);
  assert.ok(dark.includes("\x1b[48;") && light.includes("\x1b[48;"));
  for (const lang of ["nolang", ""]) assert.ok(row(lang).includes(line), JSON.stringify(row(lang)));
  // An unknown language is not washed in a color of its own: it looks like a block without a language.
  assert.deepEqual([...colors(row("nolang"))], [...colors(row(""))]);
  const none = row("ts", { level: 0 });
  assert.equal(none.replaceAll("\x1b[0m", ""), stripTerminalSequences(none));
  assert.ok(none.includes(`│ ${line}`));
});

test("Code block: a long line wraps inside the frame under its own indentation", () => {
  const call = `        result = compute(${Array.from({ length: 14 }, (_, i) => `argument_${i}`).join(", ")})`;
  const note = `    # ${"한국어 주석은 폭이 두 칸입니다 ".repeat(8)}끝`;
  for (const width of [50, 80, 120]) {
    const raw = drawn(`${fence}python\nif ok:\n${call}\n${note}\n    done()\n${fence}`, width);
    assert.ok(raw.every((row) => visibleWidth(row) <= width));
    const rows = grid(raw);
    const left = (rows.find((row) => row.includes("╭─")) ?? "").indexOf("╭");
    let at = rows.findIndex((row) => row.slice(left) === "│ if ok:") + 1;
    for (const [line, indent] of [
      [call, 8],
      [note, 4],
    ] as const) {
      const parts = [(rows[at] ?? "").slice(left + 2)];
      assert.ok((rows[at] ?? "").slice(left).startsWith(`│ ${" ".repeat(indent)}`), rows[at]);
      for (at++; (rows[at] ?? "").slice(left).startsWith("┆ "); at++) {
        const rest = (rows[at] ?? "").slice(left + 2);
        assert.match(rest, new RegExp(`^ {${indent}}\\S`), rest);
        parts.push(rest);
      }
      assert.ok(parts.length > 1, String(width));
      assert.equal(parts.join("").replace(/\s/g, ""), line.replace(/\s/g, ""));
    }
    assert.equal((rows[at] ?? "").slice(left), "│     done()");
    assert.equal((rows[at + 1] ?? "").slice(left), "╰─");
  }
});

test("Code block: every moment of a streaming answer shows a whole frame and never a fence", () => {
  const full = `Run this:\n\n${fence}sh\nnpm install\n  npm test\n${fence}\n\nThen:\n\n~~~\nexit\n~~~\n\nDone.`;
  for (let end = 1; end <= full.length; end++) {
    const rows = grid(
      conversation({ turns: [] }, "Question", full.slice(0, end), false, 60, palette(false, 3), english),
    ).map((row) => row.trim());
    const state = `${end}: ${JSON.stringify(full.slice(0, end))}\n${rows.join("\n")}`;
    assert.ok(
      rows.every((row) => !/[\x60~]/.test(row)),
      state,
    );
    const tops = rows.filter((row) => row.startsWith("╭─"));
    assert.equal(tops.length, rows.filter((row) => row === "╰─").length, state);
    assert.ok(
      tops.every((row) => row === "╭─ sh" || row === "╭─"),
      state,
    );
    if (end > full.indexOf("npm install") + 11) assert.ok(rows.includes("│ npm install"), state);
  }
});

test("Code block: a folded answer never draws its fold notice as code", () => {
  const rest = Array.from({ length: 14 }, (_, i) => `line ${i}`).join("\n");
  for (const [text, expected] of [
    [`Intro\n\n${fence}python\n${rest}\n${fence}`, ["Intro", "", "… +15 lines (Ctrl+O to expand)"]],
    [
      `${fence}python\nfirst = 1\n  second = 2\n${rest}\n${fence}`,
      ["╭─ python", "│ first = 1", "│   second = 2", "╰─", "", "… +15 lines (Ctrl+O to expand)"],
    ],
    [`> ${fence}sh\n> ls\n> ${rest.replaceAll("\n", "\n> ")}\n> ${fence}`, null],
  ] as const) {
    const turn = { query: "Q", at: 1, sources: [], reply: { content: [{ type: "text", text }] } };
    const chat = { turns: [turn] } as unknown as Chat;
    const rows = grid(conversation(chat, "", "", false, 80, palette(false, 3), english)).map((row) =>
      row.trim(),
    );
    const notice = rows.findIndex((row) => row.startsWith("… +"));
    assert.ok(notice > 0, rows.join("\n"));
    assert.equal(
      rows.filter((row) => row.includes("╭─")).length,
      rows.filter((row) => row.includes("╰─")).length,
    );
    assert.ok(
      rows.slice(0, notice).some((row) => row.includes("╰─")) || !rows.some((row) => row.includes("╭─")),
    );
    if (expected) assert.deepEqual(rows.slice(notice - expected.length + 1, notice + 1), expected);
    const open = grid(conversation(chat, "", "", true, 80, palette(false, 3), english)).map((row) =>
      row.trim(),
    );
    assert.ok(open.some((row) => row.endsWith("line 13")));
  }
});

// Places a code block can stand in: what leads its first line and every line after it.
const nests: [string, string, string][] = [
  ["bullet", "- ", "  "],
  ["numbered", "1. ", "   "],
  ["task", "- [x] do\n\n  ", "  "],
  ["nested", "- a\n  - b\n    - ", "      "],
  ["quote", "> ", "> "],
  ["list in a quote", "> 1. ", ">    "],
  ["quote in a list", "- > ", "  > "],
];
const answered = (text: string) =>
  ({
    turns: [{ query: "Q", at: 1, sources: [], reply: { content: [{ type: "text", text }] } }],
  }) as unknown as Chat;

test("Code block: a long line stays in its frame inside lists and quotes, and drags as written", () => {
  const code = `if ready:\n    total = add(${Array.from({ length: 16 }, (_, i) => `value_${i}`).join(", ")})\n    done()`;
  for (const [name, first, next] of nests)
    for (const width of [50, 80, 120]) {
      const inner = code.replaceAll("\n", `\n${next}`);
      const text = `Top\n\n${first}${fence}python\n${next}${inner}\n${next}${fence}\n\nEnd`;
      const raw = conversation(answered(text), "", "", true, width, palette(false, 3), english);
      const rows = grid(raw);
      const state = `${name} ${width}\n${rows.join("\n")}`;
      assert.ok(
        raw.every((row) => visibleWidth(row) <= width),
        state,
      );
      const top = rows.findIndex((row) => row.includes("╭─ python"));
      const bottom = rows.findIndex((row) => row.includes("╰─"));
      const left = (rows[top] ?? "").indexOf("╭");
      const body = rows.slice(top + 1, bottom).map((row) => row.slice(left));
      assert.ok(body.length > 3 || width === 120, state);
      assert.ok(
        body.every((row) => /^[│┆] /.test(row)),
        state,
      );
      const whole = body.map((row) =>
        row.startsWith("┆") ? row.slice(2).trimStart() : `\n${row.slice(2)}`,
      );
      assert.equal(whole.join("").replace(/\s/g, ""), code.replace(/\s/g, ""), state);
      // The background covers the code in every place.
      assert.ok(
        raw.slice(top, bottom + 1).every((row) => row.includes("\x1b[48;")),
        state,
      );
      // A drag over the code copies the answer's own text, one row or all of them.
      const rowsOf = (from: number, to: number) =>
        Array.from({ length: to - from }, (_, i) => ({
          row: from + i,
          start: i ? 0 : left + 2,
          end: (rows[from + i] ?? "").length,
        }));
      assert.deepEqual(resolveSourceSelection(raw, rowsOf(top + 1, bottom)), { text: inner }, state);
      for (let row = top + 1; row < bottom; row++) {
        const picked = resolveSourceSelection(raw, rowsOf(row, row + 1));
        assert.ok(picked && "text" in picked, state);
        assert.equal(picked.text.trim(), (rows[row] ?? "").slice(left + 2).trim(), state);
      }
    }
});

test("/copy code offers the code of every frame on screen, in the same order", () => {
  const texts: [string, string[]][] = [
    [`1. ${fence}bash\n   npm install\n   ${fence}\n2. Then run it.`, ["npm install"]],
    [`- ${fence}\n  a\n\n  \tb\n  ${fence}`, ["a\n\n\tb"]],
    [`> ${fence}make\n> all:\n> \tcc x.c\n>     four\n> ${fence}`, ["all:\n\tcc x.c\n    four"]],
    [`- a\n  ${fence}\n  left open\n\nAfter the list`, ["left open"]],
    [`> ${fence}\n> left open\n\nAfter the quote`, ["left open"]],
    [`<!--\n${fence}\nhidden\n${fence}\n-->\n\n${fence}\nshown\n${fence}`, ["shown"]],
    [`${fence}${"\x60"}md\n${fence}sh\nls\n${fence}\n${fence}${"\x60"}`, [`${fence}sh\nls\n${fence}`]],
    [`~~~\n${fence}\n~~~\n\ntext\n\n${fence}sh\n  a  \n\n\tb\n`, [fence, "  a  \n\n\tb"]],
    ["Indented:\n\n    one\n    \ttwo\n\nEnd", ["one\n\ttwo"]],
    [`${fence}\n${fence}`, [""]],
    ["No code, only \x60inline\x60.", []],
  ];
  for (const [text, expected] of texts) {
    assert.deepEqual(codeBlocks(text), expected, text);
    const rows = grid(drawn(text));
    const shown: string[] = [];
    let left = -1;
    for (const row of rows) {
      if (left < 0 && /^[\s│\d.-]*╭─/.test(row)) {
        left = row.indexOf("╭");
        shown.push("");
      } else if (left >= 0 && row.slice(left).startsWith("╰─")) left = -1;
      else if (left >= 0) shown.push(`${shown.pop() ?? ""}${row.slice(left + 2)}\n`);
    }
    assert.deepEqual(
      shown.map((code) => code.trimEnd()),
      expected.map((code) => code.replaceAll("\t", "   ").replace(/ +$/gm, "").trimEnd()),
      rows.join("\n"),
    );
  }
  // What arrived of a stopped answer counts too, in the order of the questions.
  const chat = {
    turns: [{ query: "A", at: 1, sources: [], reply: { content: [{ type: "text", text: "first" }] } }],
    unanswered: [
      { id: "s", query: "B", at: 2, stopped: true, cancelled: true, fragment: `${fence}\nhalf` },
      { id: "f", query: "C", at: 3, fragment: "still arriving" },
    ],
  } as unknown as Chat;
  assert.deepEqual(answerTexts(chat).flatMap(codeBlocks), ["half"]);
  assert.equal(answerTexts(chat)[0], "first");
});

test("Code block: a fence inside a list or quote is never half drawn, folded or arriving", () => {
  for (const [name, first, next] of nests) {
    const full = `Top\n\n${first}${fence}sh\n${next}npm install\n${next}${fence}\n\nEnd`;
    for (let end = 1; end <= full.length; end++) {
      const rows = grid(
        conversation(
          { turns: [] },
          "Question",
          full.slice(0, end),
          false,
          60,
          palette(false, 3),
          english,
        ),
      );
      const state = `${name} ${end}\n${rows.join("\n")}`;
      assert.ok(!rows.some((row) => row.includes("\x60")), state);
      assert.equal(
        rows.filter((row) => row.includes("╭─")).length,
        rows.filter((row) => row.includes("╰─")).length,
        state,
      );
    }
    const code = Array.from({ length: 14 }, (_, i) => `${next}line ${i}`).join("\n");
    const rows = grid(
      conversation(
        answered(`${first}${fence}sh\n${code}\n${next}${fence}`),
        "",
        "",
        false,
        80,
        palette(false, 3),
        english,
      ),
    );
    const notice = rows.findIndex((row) => row.includes("… +"));
    const bottom = rows.findIndex((row) => row.includes("╰─"));
    assert.ok(notice > bottom, rows.join("\n"));
    assert.doesNotMatch(rows[notice] ?? "", /│ … \+.*│|┆/);
  }
});

test("Wrapping: a table too wide for the screen keeps its column names before its first row arrives", () => {
  const head = "| Internationalization | Troubleshooting | Responsibilities |\n|---|---|---|";
  const rows = grid(drawn(head, 30)).join("\n");
  for (const name of ["Internationalization", "Troubleshooting", "Responsibilities"])
    assert.ok(rows.includes(name), rows);
  assert.doesNotMatch(rows, /—/);
});

test("Links: a label with another host in any form shows the real address, and a file name does not", () => {
  for (const label of [
    "bank.example",
    "//bank.example",
    "(bank.example)",
    "Sign in at bank.example now",
    "https://bank.example",
  ]) {
    const rows = drawn(`[${label}](https://evil.example/bank.example)`, 120, { links: true });
    assert.deepEqual(
      hyperlinks(rows).map((link) => link.text),
      ["https://evil.example/bank.example"],
      label,
    );
  }
  for (const [label, href] of [
    ["Node.js", "https://nodejs.org/"],
    ["next.js", "https://nextjs.org/docs"],
    ["How to write README.md files", "https://docs.example/readme"],
    ["install.sh", "https://files.example/install.sh"],
    ["Sign in at bank.example", "https://www.bank.example/login"],
  ] as const)
    assert.deepEqual(hyperlinks(drawn(`[${label}](${href})`, 120, { links: true })), [
      { url: href, text: label },
    ]);
});

// Each hyperlink a row writes: its address and the text it covers. A row never leaves one open.
function hyperlinks(rows: string[]) {
  const found: { url: string; text: string }[] = [];
  for (const row of rows) {
    const [, ...parts] = row.split("\x1b]8;");
    let open: { url: string; text: string } | undefined;
    for (const part of parts) {
      const end = part.indexOf("\x1b\\");
      assert.ok(end >= 0, JSON.stringify(row));
      const url = part.slice(part.indexOf(";") + 1, end);
      if (open) found.push(open);
      open = url ? { url, text: stripTerminalSequences(part.slice(end + 2)) } : undefined;
    }
    assert.equal(open, undefined, JSON.stringify(row));
  }
  return found;
}
// Nothing but colors and hyperlinks may reach the terminal.
function sequences(rows: string[]) {
  return rows
    .join("\n")
    .split("\x1b")
    .slice(1)
    .map((part) =>
      part.startsWith("[")
        ? part.slice(0, part.indexOf("m") + 1)
        : part.startsWith("\\")
          ? ""
          : part.slice(0, 12),
    )
    .filter((part) => part && !/^\[[\d;]*m$/.test(part) && !part.startsWith("]8;"));
}

test("Links: every wrapped row carries the whole address, and plain terminals print it", () => {
  const url = "https://example.com/docs/install/every-platform?from=ata&step=1#verify";
  const label = "the complete installation guide for every platform";
  const text = `Before you start, read [${label}](${url}) today.`;
  for (const width of [50, 80, 120]) {
    const rows = drawn(text, width, { links: true });
    assert.ok(rows.every((row) => visibleWidth(row) <= width));
    const links = hyperlinks(rows);
    assert.ok(links.length > (width === 50 ? 1 : 0), String(width));
    assert.ok(links.every((link) => link.url === url));
    assert.equal(links.map((link) => link.text.trim()).join(" "), label);
    assert.ok(!grid(rows).join("\n").includes("example.com"));
    assert.deepEqual(sequences(rows), []);
    const plain = drawn(text, width);
    assert.ok(plain.every((row) => !row.includes("\x1b]")));
    assert.ok(
      grid(plain)
        .map((row) => row.trim())
        .join("")
        .includes(`(${url})`),
    );
  }
  for (const written of ["https://example.com/a?b=c", "<https://example.com/a?b=c>"])
    assert.deepEqual(hyperlinks(drawn(`See ${written} now`, 80, { links: true })), [
      { url: "https://example.com/a?b=c", text: "https://example.com/a?b=c" },
    ]);
});

test("Links: only web addresses open, and a label naming another host shows where it really goes", () => {
  for (const href of [
    "mailto:a@example.com",
    "file:///etc/hosts",
    "javascript:alert(1)",
    "ftp://example.com/x",
    "./notes/Plan.md",
    "#top",
  ]) {
    const rows = drawn(`See [label](${href}) now.`, 80, { links: true });
    assert.ok(
      rows.every((row) => !row.includes("\x1b]")),
      href,
    );
    assert.ok(grid(rows).join("\n").includes(`label (${href})`), href);
  }
  for (const [label, href] of [
    ["https://bank.example/login", "https://evil.example/login"],
    ["bank.example", "https://evil.example/x"],
    ["www.bank.example/login", "http://bank.example.evil.example/login"],
    ["https://bank.example", "https://bank.example@evil.example/"],
  ] as const) {
    const rows = drawn(`Sign in at [${label}](${href}) please.`, 120, { links: true });
    assert.ok(grid(rows).join("\n").includes(`${label} (${href})`), href);
    // The label opens nothing. The real address is the link.
    const links = hyperlinks(rows);
    assert.deepEqual(
      links.map((link) => link.text),
      [href],
    );
    assert.equal(new URL(links[0]?.url ?? "").hostname, new URL(href).hostname);
  }
  for (const [label, href] of [
    ["bank.example", "https://www.bank.example/x"],
    ["https://bank.example", "https://bank.example/deep/path"],
    ["README.md", "https://github.com/o/r/blob/main/README.md"],
    ["the docs", "https://docs.example/x"],
    ["v1.2", "https://example.com/releases"],
  ] as const) {
    const rows = drawn(`Open [${label}](${href}) now.`, 120, { links: true });
    assert.deepEqual(hyperlinks(rows), [{ url: href, text: label }]);
    assert.ok(!grid(rows).join("\n").includes("("), label);
  }
  const twice = drawn("First [here](https://one.example/a), then [here](https://two.example/b).", 80, {
    links: true,
  });
  assert.deepEqual(hyperlinks(twice), [
    { url: "https://one.example/a", text: "here" },
    { url: "https://two.example/b", text: "here" },
  ]);
});

test("Links: a look-alike host is also shown in its plain form", () => {
  // The first letter of the address is Cyrillic.
  const rows = drawn("Go to [apple.com](https://\u0430pple.com/id) now.", 100, { links: true });
  assert.ok(grid(rows).join("\n").includes("apple.com (https://\u0430pple.com/id → xn--pple-43d.com)"));
  assert.deepEqual(
    hyperlinks(rows).map((link) => link.url),
    ["https://xn--pple-43d.com/id"],
  );
});

test("Links: control characters and passwords in an address never reach the terminal", () => {
  const unsafe = /[\p{Cc}\p{Cf}]/u;
  for (const bad of [
    "\x1b]8;;https://evil.example\x07",
    "\x07",
    "\u009d8;;x\u009c",
    "\u202e",
    "\x1b[31m",
    "\x00",
  ])
    for (const text of [
      `[a](https://example.com/${bad}x)`,
      `[a](<https://example.com/${bad}x>)`,
      `https://example.com/${bad}x`,
      `<https://example.com/${bad}x>`,
    ])
      for (const links of [true, false]) {
        const rows = drawn(text, 80, { links });
        assert.deepEqual(sequences(rows), [], JSON.stringify(text));
        assert.ok(
          grid(rows).every((row) => !unsafe.test(row)),
          JSON.stringify(text),
        );
        for (const { url } of hyperlinks(rows)) {
          assert.match(url, /^https:\/\/example\.com\/[\x21-\x7e]*$/);
        }
      }
  const secret = "hunter2secret";
  for (const scheme of ["https", "HTTPS", "http"])
    for (const address of [`${scheme}://user:${secret}@host.example/x`])
      for (const text of [`[site](${address})`, address, `<${address}>`, `[${address}](${address})`])
        for (const links of [true, false]) {
          const rows = drawn(`Open ${text} now.`, 100, { links });
          assert.ok(!rows.join("\n").includes(secret), text);
          assert.ok(!rows.join("\n").includes("user:"), text);
          for (const { url } of hyperlinks(rows))
            assert.equal(url, `${scheme.toLowerCase()}://host.example/x`);
          if (!links || !text.startsWith("[site]"))
            assert.ok(grid(rows).join("\n").includes("[redacted]@host.example/x"), text);
        }
});

test("Links: tables, lists, headings and Korean keep each address whole", () => {
  const url = "https://example.com/documentation/page";
  const label = "the long documentation page title";
  for (const text of [
    `| Name | Link |\n| --- | --- |\n| Alpha | [${label}](${url}) |`,
    `- item one\n- see [${label}](${url}) for more`,
    `## Read [${label}](${url})`,
    `> quoted [${label}](${url}) text`,
  ]) {
    const rows = drawn(text, 50, { links: true });
    assert.ok(rows.every((row) => visibleWidth(row) <= 50));
    const links = hyperlinks(rows);
    assert.ok(links.length > 0 && links.every((link) => link.url === url), text);
    assert.equal(links.map((link) => link.text.trim()).join(" "), label, text);
    assert.deepEqual(sequences(rows), []);
  }
  const address = "https://ko.wikipedia.org/wiki/한국어";
  const rows = drawn(`자세한 내용은 [한국어 위키백과의 아주 긴 문서 제목입니다](${address}) 참고.`, 40, {
    links: true,
  });
  const links = hyperlinks(rows);
  assert.ok(links.length > 1);
  assert.ok(links.every((link) => link.url === new URL(address).href));
  assert.equal(
    links.map((link) => link.text.trim()).join(" "),
    "한국어 위키백과의 아주 긴 문서 제목입니다",
  );
});

const sentence =
  "이것은 인용한 노트에 대한 답입니다. 다음 문장도 띄어쓰기에서만 줄을 바꿉니다 (괄호 포함), 쉼표 뒤에서도 같습니다 · 가운뎃점 앞에서는 바꾸지 않습니다 [1]. Mixed English words stay whole, too! 끝 . This one breaks at spaces only (also in brackets), after commas too · never before the dot or a citation [1], in 한·일 or A·B / C – D.";
// A row begins with a word, never with the mark that closes or separates the words before it.
const leading = /^(?:[.,;:!?)\]}…]|[·/–—-](?:\s|$)|\[\d+\])/;
function wholeWords(rows: string[], source: string, state: string) {
  const words = new Set(source.split(/[\s|]+/));
  for (const row of rows) {
    const content = row.trim().replace(/^(?:[-│>] )+/, "");
    assert.doesNotMatch(content, leading, state);
    for (const word of content.split(/\s+/).filter(Boolean))
      assert.ok(words.has(word), `${state}: ${word}`);
  }
}

test("Wrapping: Korean breaks only at spaces and punctuation never starts a row", () => {
  for (let width = 30; width <= 120; width += width < 60 ? 1 : 7)
    for (const body of [
      sentence,
      `- ${sentence}`,
      `> ${sentence}`,
      `**굵게** ${sentence}`,
      `1. \x60code\x60 ${sentence}`,
    ]) {
      const raw = drawn(body, width);
      assert.ok(raw.every((row) => visibleWidth(row) <= width));
      const rows = grid(raw)
        .slice(4)
        .map((row) => row.trim().replace(/^1\. /, ""));
      wholeWords(rows, `굵게 code ${sentence}`, `${width} ${body.slice(0, 6)}`);
    }
  // Only a word longer than the row is cut.
  for (const word of ["가".repeat(70), "x".repeat(140), `${"한글English".repeat(12)}😀`]) {
    const raw = drawn(`앞 ${word} 뒤`, 50);
    assert.ok(raw.every((row) => visibleWidth(row) <= 50));
    assert.equal(grid(raw).slice(4).join("").replace(/\s/g, ""), `앞${word}뒤`);
  }
});

test("Wrapping: a table that fits breaks cells at spaces, and one that cannot becomes records", () => {
  const fits =
    "| 이름 | 설명 |\n| --- | --- |\n| 첫째 항목 | 띄어쓰기에서만 줄을 바꾸는 긴 설명 문장입니다 그리고 계속 이어집니다. |\n| Second | English words wrap at spaces only, never inside. |";
  for (const width of [50, 64, 80]) {
    const raw = drawn(fits, width);
    assert.ok(raw.every((row) => visibleWidth(row) <= width));
    const rows = grid(raw).filter((row) => row.includes("│"));
    assert.ok(rows.length > 3, String(width));
    wholeWords(
      rows.flatMap((row) => row.split("│").slice(1, -1)),
      fits,
      String(width),
    );
  }
  const wide =
    "| Name | Language | Description |\n| --- | :-: | --- |\n| Alpha | English | internationalization considerations |\n| 베타 | 한국어 | 띄어쓰기에서만 줄을 **바꿉니다** |";
  for (const width of [30, 40]) {
    const raw = drawn(`Before\n\n${wide}\n\nAfter`, width);
    assert.ok(raw.every((row) => visibleWidth(row) <= width));
    const rows = grid(raw);
    const text = rows.join("\n");
    assert.doesNotMatch(text, /[┌│└|]|---|\*/);
    assert.match(
      text,
      /Name: Alpha\s+Language: English\s+Description:\s+internationalization\s+considerations/,
    );
    assert.match(
      text,
      /Name: 베타\s+Language: 한국어\s+Description:\s+띄어쓰기에서만\s+줄을\s+바꿉니다/,
    );
    wholeWords(
      rows.slice(4),
      `Before After Name: Language: Description: ${wide}`.replaceAll("*", ""),
      String(width),
    );
  }
  assert.match(grid(drawn(wide, 120)).join("\n"), /┌[\s\S]*│ Alpha[\s\S]*└/);
});

test("Wrapping: /help never starts a row with closing punctuation at any width", () => {
  for (const t of [english, korean])
    for (const width of [50, 80, 120]) {
      const raw = show(help(t), width, palette(false, 3), t);
      assert.ok(raw.every((row) => visibleWidth(row) <= width));
      for (const row of grid(raw))
        assert.doesNotMatch(row.trim().replace(/^- /, ""), leading, `${width}: ${row}`);
    }
});
