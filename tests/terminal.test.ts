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
      ATA_LANG: undefined,
      LANG: "en_US.UTF-8",
      NO_COLOR: undefined,
      FORCE_COLOR: "3",
      NODE_TEST_CONTEXT: undefined,
    },
  });
  let bytes = "";
  // A PTY can split one Hangul character across multiple reads.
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
  const term = await launch(t, f, ["--lang", "ko"]);
  const welcome = await term.see(/Ataraxia[\s\S]*무엇을 찾을까요/);
  assert.match(welcome, /Ataraxia/);
  assert.doesNotMatch(welcome, /최근 노트|\/capture|Fieldnotes|DEMO|\.md/);
  const row = (frame: string) => frame.split("\n").findIndex((l) => l.trimStart().startsWith("›"));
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
  await term.see(/1 ↵.*Ctrl\+O/);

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
  assert.match(slash, /› \/search[\s\S]*\/research[\s\S]*\/aside/);
  assert.equal(
    slash.split("\n").findIndex((l) => l.includes("›  /")),
    row(narrow),
  );
  term.send("as");
  await term.see(/› \/aside[\s\S]*› {2}\/as\s/);
  term.send("\t");
  await term.see(/› {2}\/aside\s/);
  term.send("\x1b");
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
  await term.see(/Retrieved evidence[\s\S]*1 ↵/);
  f.behavior.answer = "Second answer [1]";
  await term.enter("spaced intervals");
  await term.see(/Second answer[\s\S]*1 ↵/);
  assert.deepEqual(f.authorized, [true, true]);
  assert.ok(!term.bytes().includes(f.secret));
  await term.close();
});

test("Verification opens with evidence. An uncited model answer leaves the source usable without retrying", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"]);
  await term.see(/무엇을 찾을까요/);
  await term.enter("/verify retrieval");
  const verified = await term.see(/Retrieved evidence[\s\S]*PRIVATE_PASSAGE[\s\S]*1 ↵/);
  assert.doesNotMatch(verified, /Evidence\.md/);
  f.behavior.answer = "UNSUPPORTED_CLAIM [39]";
  await term.enter("spaced intervals");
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
  const home = await term.see(/Ataraxia[\s\S]*Ask a question[\s\S]*Reading Room/);
  assert.doesNotMatch(home, /demo|Tab 예시|\.md|기억 실험/i);
  term.send("/");
  await term.see(/\/search +Search notes[\s\S]*\/aside[\s\S]*Tab complete/);
  term.send("\x1b");
  await term.see(/Ask a question/);
  await term.enter("인출 연습 후 정답률은 얼마였지?");
  const answer = await term.see(/Source excerpt[\s\S]*87%[\s\S]*1 ↵/);
  assert.doesNotMatch(answer, /84%|demo|\.md|sha256/i);
  await term.enter("1");
  await term.see(/테스트\.md:3/);
  await term.close();
  assert.deepEqual(await readdir(root, { recursive: true }), before);
  assert.ok(!(await readdir(env.ATA_HOME)).includes("config.yaml"));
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
  await term.see(/Ask a question[\s\S]*new notes/);
  await term.close();
  assert.deepEqual(await readdir(join(f.root, "new notes")), []);
});

test("ata . opens the current folder for one session without inheriting a different folder's model", async (t) => {
  const f = await provider(t);
  const config = join(f.ws.home, "config.yaml");
  const saved = `${await readFile(config, "utf8")}\nmodel: fixture/fixture\n`;
  await writeFile(config, saved);
  const root = join(f.root, "Other");
  await mkdir(join(root, ".obsidian"), { recursive: true });
  await writeFile(join(root, ".obsidian", "private.md"), "DO_NOT_READ hidden note");
  await writeFile(join(root, "Reading.md"), "# Other notes\n\nReview the first chapter.");
  const term = await launch(t, { ...f, root }, ["."], 49, 20);
  await term.see(/Ataraxia[\s\S]*Ask a question[\s\S]*Other/);
  await term.enter("Review");
  await term.see(/Source excerpt[\s\S]*first chapter/);
  await term.close();
  assert.equal(f.requests.length, 0);
  assert.equal(await readFile(config, "utf8"), saved);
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
  await last.see(/› {2}\/ask \/note Hidden/);
  assert.equal(f.requests.length, 0);
  last.send("\x1b");
  await last.see(/Ask a question/);
  await last.close();

  const picker = await launch(t, f, ["--resume", ...options], 52, 22);
  const view = await picker.see(/Recent tasks[\s\S]*› \[1\][\s\S]*Enter edit/);
  assert.doesNotMatch(view, /completed|tokens/);
  picker.send("\x1b[B");
  await picker.see(/› \[2\] {2}retrieval first/);
  picker.send("\x0f");
  await picker.see(/completed/);
  picker.send("\r");
  await picker.see(/Ataraxia[\s\S]*› {2}retrieval first/);
  assert.equal(f.requests.length, 0);
  picker.send("\r");
  await picker.see(/Retrieved evidence/);
  assert.equal(f.requests.length, 1);
  await picker.close();
  const id = await launch(t, f, ["-r", first.job.id.slice(0, 18), ...options]);
  await id.see(/Ataraxia[\s\S]*› {2}retrieval first/);
  await id.close();
  assert.equal(f.requests.length, 1);
  assert.equal((await history(f.ws)).length, 3);
  assert.deepEqual(await readdir(f.ws.vault), before);
});

test("An empty task picker and a missing ID stay in the current folder", async (t) => {
  const f = await fixture(t);
  const picker = await launch(t, f, ["-r"]);
  await picker.see(/No tasks yet/);
  picker.send("\x1b");
  await picker.see(/Ataraxia/);
  await picker.close();
  const unknown = await launch(t, f, ["--resume=absent"]);
  await unknown.see(/No matching task in this folder/);
  await unknown.close();
});
