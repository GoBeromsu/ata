import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { TerminalScreen, TerminalSession } from "@earendil-works/pi-pty";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { cover, header, palette } from "../src/terminal/design.ts";
import { show } from "../src/terminal/views.ts";
import { fixture } from "./fixture.ts";
import { provider } from "./provider.ts";

type Environment = Awaited<ReturnType<typeof fixture>>;
async function launch(t: TestContext, { root, env }: Environment, args: string[], cols = 80, rows = 24) {
  const screen = new TerminalScreen({ cols, rows });
  const pty = new TerminalSession({
    command: process.execPath,
    args: [resolve("src/cli.ts"), ...args],
    cwd: root,
    cols,
    rows,
    timeoutMs: 30_000,
    env: {
      ...env,
      TMPDIR: root,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      ATA_LANG: "ko",
      LANG: "en_US.UTF-8",
      NO_COLOR: undefined,
      FORCE_COLOR: "3",
      NODE_TEST_CONTEXT: undefined,
    },
  });
  let bytes = "";
  pty.onData((chunk) => {
    bytes += chunk.toString();
    void screen.feed(chunk);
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
    send(`\x1b[200~${value}\x1b[201~`);
    await wait(75);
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
  const info = {
    count: 120,
    limited: false,
    latest: [{ title: "처음 읽는 한국어 원문編".repeat(12), path: "sample.md" }],
  };
  for (const w of [24, 36, 52, 68, 80, 100, 132, 220]) {
    for (const light of [true, false]) {
      for (const level of [0, 2, 3] as const) {
        const t = (ko: string) => ko;
        const p = palette(light, level);
        const lines = [
          ...header(w, 25, "Archive", info, "provider/model", true, p, t),
          ...cover(w, 25, info, true, p, t),
          ...show(
            {
              title: "질문",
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

test("A real PTY opens the Korean demo, follows a citation, resizes, handles the command palette and restores the terminal", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, ["demo"]);
  const welcome = await term.see(/최근 노트/);
  assert.match(welcome, /█████/);
  assert.match(welcome, /Tab 예시/);
  term.send("\t");
  await wait(100);
  term.send("\r");
  await term.see(/06 - 실험\.md:8/);
  await term.enter("1");
  await term.see(/다음 질문/);
  await term.screen.resize(49, 20);
  assert.ok(term.pty.resize(49, 20).ok);
  await term.see(/정답률/);
  term.send("\x1b");
  await term.see(/\[1\]/);
  term.send("\x1b");
  await term.see(/최근 노트/);
  term.send("/");
  await term.see(/Tab 완성/);
  term.send("\x1b");
  await wait(180);
  term.send("\x1b");
  await wait(180);
  await term.enter("인출 연습");
  await term.see(/05 - 회상\.md:8/);
  await term.close();
  assert.ok(!(await readdir(f.root)).some((name) => name.startsWith("ata-demo-")));
});

test("Interview only changes explicit preferences after reviewing them in the terminal", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(/첫 노트/);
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
  await term.see(/Recent notes/);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  await term.enter("retrieval");
  await Promise.race([started.promise, term.pty.waitExit()]);
  term.send("\x1b");
  await term.see(/Cancelled/);
  f.behavior.mode = "answer";
  await term.enter("/resume");
  await term.see(/Retrieved evidence/);
  await term.see(/cache 32 read/);
  await term.close();
});
