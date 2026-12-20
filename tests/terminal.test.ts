import assert from "node:assert/strict";
import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { TerminalScreen, TerminalSession } from "@earendil-works/pi-pty";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { cover, palette } from "../src/terminal/design.ts";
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

test("A real PTY opens the Korean demo, follows a citation, resizes, handles the command palette and restores the terminal", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, ["demo"]);
  const welcome = await term.see(/Tab 예시/);
  assert.match(welcome, /a t a/);
  assert.doesNotMatch(welcome, /최근 노트|\/capture|Fieldnotes|DEMO|\.md/);
  const row = (frame: string) => frame.split("\n").findIndex((l) => l.trimStart().startsWith("›"));
  const anchor = row(welcome);
  assert.ok(anchor > 15);
  term.send("\t");
  await wait(100);
  term.send("\r");
  const found = await term.see(/84%[\s\S]*번호 ↵[\s\S]*예시 · 종료 시 삭제/);
  assert.doesNotMatch(found, /\.md|sha256|cache|a t a/);
  assert.equal(row(found), anchor);
  term.send("\x0f");
  const expanded = await term.see(/06 - 실험\.md:8[\s\S]*sha256/);
  assert.match(expanded, /sha256/);
  term.send("\x0f");
  await term.see(/번호 ↵ +· +Ctrl\+O/);

  await term.enter("1");
  const source = await term.see(/다음 질문/);
  assert.equal(source.split("일주일 뒤에도 기억에 남는 것").length, 2);
  await term.screen.resize(49, 20);
  assert.ok(term.pty.resize(49, 20).ok);
  await term.see(/정답률/);
  term.send("\x1b");
  await term.see(/\[1\]/);
  term.send("\x1b");
  const narrow = await term.see(/Tab 예시/);
  term.send("/");
  const slash = await term.see(/Tab 완성/);
  assert.match(slash, /› \/search[\s\S]*\/research[\s\S]*\/aside/);
  assert.equal(
    slash.split("\n").findIndex((l) => l.includes("›  /")),
    row(narrow),
  );
  term.send("as");
  await term.see(/› \/aside[\s\S]*›  \/as\s/);
  term.send("\t");
  await term.see(/›  \/aside\s/);
  term.send("\x1b");
  await term.see(/Tab 예시/);
  await term.enter("인출 연습");
  await term.see(/다시 읽기보다/);
  await term.enter("/details");
  await term.see(/05 - 회상\.md:8/);
  await term.enter("/note 임시 기록 | 읽은 뒤 다시 떠올리기");
  await term.see(/종료하면 삭제됩니다[\s\S]*\/init/);
  await term.close();
  assert.deepEqual(await readdir(f.ws.vault), []);
  assert.ok(!(await readdir(f.root)).some((name) => name.startsWith("ata-demo-")));
});

test("Interview only changes explicit preferences after reviewing them in the terminal", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(/무엇을 찾을까요/);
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
  await term.see(/Ask a question/);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  await term.enter("retrieval");
  await Promise.race([started.promise, term.pty.waitExit()]);
  term.send("\x1b");
  await term.see(/Cancelled/);
  f.behavior.mode = "answer";
  await term.enter("/resume");
  const result = await term.see(/Retrieved evidence[\s\S]*No\. ↵/);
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
  await term.see(/Ask a question/);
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
  await term.enter("retrieval");
  await term.see(/Retrieved evidence/);
  await term.enter("/history");
  const history = await term.see(/Recent tasks/);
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

test("One masked login in a PTY authenticates two later turns in a fresh terminal", async (t) => {
  const f = await provider(t);
  await unlink(join(f.env.SENPI_CODING_AGENT_DIR, "auth.json"));
  const login = await launch(t, f, ["login", "fixture", "--api-key"]);
  await login.see(/API key/i);
  login.send(f.secret);
  await wait(100);
  login.send("\r");
  const result = await login.pty.waitExit();
  assert.ok(!login.bytes().includes(f.secret));
  assert.equal(result.exitCode, 0);
  assert.match(login.bytes(), /Signed in to fixture/);
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "en"]);
  await term.see(/Ask a question/);
  await term.enter("retrieval");
  await term.see(/Retrieved evidence[\s\S]*No\. ↵/);
  f.behavior.answer = "Second answer [1]";
  await term.enter("spaced intervals");
  await term.see(/Second answer[\s\S]*No\. ↵/);
  assert.deepEqual(f.authorized, [true, true]);
  assert.ok(!term.bytes().includes(f.secret));
  await term.close();
});

test("Verification opens with evidence. An uncited model answer leaves the source usable without retrying", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, ["--model", "fixture/fixture"]);
  await term.see(/무엇을 찾을까요/);
  await term.enter("/verify retrieval");
  const verified = await term.see(/Retrieved evidence[\s\S]*PRIVATE_PASSAGE[\s\S]*번호 ↵/);
  assert.doesNotMatch(verified, /Evidence\.md/);
  f.behavior.answer = "UNSUPPORTED_CLAIM [39]";
  await term.enter("spaced intervals");
  const safe = await term.see(/PRIVATE_PASSAGE[\s\S]*인용 번호[\s\S]*번호 ↵/);
  assert.doesNotMatch(safe, /UNSUPPORTED_CLAIM|Retrieved evidence/);
  await term.enter("1");
  await term.see(/Evidence\.md:3[\s\S]*Nearby paragraph/);
  assert.equal(f.requests.length, 2);
  await term.close();
});
