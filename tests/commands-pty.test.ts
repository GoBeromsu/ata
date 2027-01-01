import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { watch } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import { TerminalScreen, TerminalSession } from "@earendil-works/pi-pty";
import { visibleWidth } from "@earendil-works/pi-tui";
import { normalizeQuestion, restoreChat, sessions } from "../src/chat.ts";
import { createProject, editProject, loadProject } from "../src/commands.ts";
import type { Workspace } from "../src/config.ts";
import { palette } from "../src/terminal/design.ts";
import { commands, heldPage, help, type Page, show } from "../src/terminal/views.ts";
import { readNote } from "../src/vault.ts";
import { draftClock, readingTime } from "./draft-clock.ts";
import { fixture } from "./fixture.ts";
import { provider } from "./provider.ts";

type Environment = { root: string; env: Record<string, string | undefined> };
type Launch = { cols?: number; rows?: number; cwd?: string; node?: string[]; shell?: boolean };
const LIMIT = 10_000;
// No wait is open-ended: it settles on the observed state or fails with what was last seen.
async function bounded<T>(wait: Promise<T>, describe: () => string) {
  const limit = AbortSignal.timeout(LIMIT);
  const late = Promise.withResolvers<never>();
  const fail = () => late.reject(new assert.AssertionError({ message: describe() }));
  limit.addEventListener("abort", fail, { once: true });
  try {
    return await Promise.race([wait, late.promise]);
  } finally {
    limit.removeEventListener("abort", fail);
  }
}
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// The composer row once it holds the start of the pasted text.
const typed = (value: string) =>
  new RegExp(
    `│ › ${escaped(
      Array.from(value.split("\n")[0] ?? "")
        .slice(0, 6)
        .join(""),
    )}`,
  );
// A sentence on screen, wherever a narrow terminal wrapped it.
const said = (sentence: string) => new RegExp(escaped(sentence).replaceAll(" ", "\\s+"));

// Every wait is on the screen itself: a pattern is checked whenever the terminal has drawn output.
async function launch(t: TestContext, { root, env }: Environment, args: string[], options: Launch = {}) {
  const { cols = 80, rows = 30, cwd = root, node = [] } = options;
  const screen = new TerminalScreen({ cols, rows });
  const pty = new TerminalSession({
    command: options.shell ? "/bin/bash" : process.execPath,
    args: options.shell
      ? ["--noprofile", "--norc", "-i"]
      : [
          ...(node.some((x) => x.endsWith("draft-clock.mjs")) ? [] : readingTime),
          ...node,
          resolve("src/cli.ts"),
          ...args,
        ],
    cwd,
    cols,
    rows,
    timeoutMs: 60_000,
    env: {
      ...env,
      PS1: "shell-ready> ",
      TMPDIR: root,
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      ATA_LANG: undefined,
      LANG: "en_US.UTF-8",
      NO_COLOR: undefined,
      FORCE_COLOR: "3",
      NODE_TEST_CONTEXT: undefined,
      ATA_REDUCED_MOTION: "1",
    },
  });
  let bytes = "";
  let display = "";
  let drawn = Promise.resolve();
  const waiting = new Set<() => void>();
  const notify = () => {
    for (const check of [...waiting]) check();
  };
  const decoder = new TextDecoder();
  pty.onData((chunk) => {
    const part = decoder.decode(chunk, { stream: true });
    bytes += part;
    drawn = drawn
      .then(() => screen.feed(part))
      .then(() => {
        display = screen.snapshot().visibleGrid.join("\n");
        notify();
      });
  });
  pty.onExit(() => void drawn.then(notify));
  pty.start();
  t.after(async () => {
    if (!pty.exited) await pty.terminate();
    screen.dispose();
  });
  assert.equal(pty.backend, "native");
  function see(pattern: RegExp, at?: { x: number; row: string }) {
    const { promise, resolve: found, reject } = Promise.withResolvers<string>();
    const check = () => {
      const { cursor, visibleGrid } = screen.snapshot();
      if (
        pattern.test(display) &&
        (!at ||
          (cursor.x === at.x &&
            visibleGrid[cursor.y]?.includes(at.row) &&
            bytes.lastIndexOf("\x1b[?25h") > bytes.lastIndexOf("\x1b[?25l")))
      )
        found(display);
      else if (pty.exited) reject(new Error(`The terminal exited before ${pattern}\n${display}`));
    };
    waiting.add(check);
    check();
    return bounded(
      promise,
      () =>
        `Screen did not match ${pattern} ${JSON.stringify(at)}; cursor ${JSON.stringify(screen.snapshot().cursor)}\n${display}`,
    ).finally(() => waiting.delete(check));
  }
  const send = (value: string) => assert.ok(pty.write(value).ok);
  return {
    see,
    send,
    async resize(width: number) {
      await screen.resize(width, rows);
      assert.ok(pty.resize(width, rows).ok);
    },
    signal(name: NodeJS.Signals) {
      assert.ok(pty.pid);
      process.kill(pty.pid, name);
    },
    bytes: () => bytes,
    // Paste, wait until the composer shows the text, then press Enter.
    async enter(value: string) {
      send(`\x1b[200~${value}\x1b[201~`);
      await see(typed(value));
      send("\r");
    },
    // Cancel is the first choice of every confirmation. Move to the named one, then Enter.
    async accept(label: string) {
      send("\x1b[B");
      await see(new RegExp(`→ ${label}`));
      send("\r");
    },
    async close() {
      send("\x04");
      const exit = await pty.waitExit();
      assert.equal(exit.exitCode, 0);
      assert.ok(bytes.includes("\x1b[?1049l"));
    },
    async exitCode() {
      return (await bounded(pty.waitExit(), () => `The terminal kept running\n${display}`)).exitCode;
    },
  };
}

// Resolves once read() finds the state it looks for, checked on every change in the folder.
function fileState<T>(folder: string, read: () => Promise<T | undefined>) {
  const { promise, resolve: found } = Promise.withResolvers<T>();
  let reading = Promise.resolve();
  const check = () => {
    reading = reading.then(async () => {
      const value = await read().catch(() => undefined);
      if (value !== undefined) found(value);
    });
  };
  const watcher = watch(folder, check);
  check();
  return bounded(promise, () => `No expected change in ${folder}`).finally(() => watcher.close());
}

async function notes(ws: Workspace, rows: Record<string, string>) {
  for (const [path, text] of Object.entries(rows)) {
    await mkdir(dirname(join(ws.vault, path)), { recursive: true });
    await writeFile(join(ws.vault, path), text);
  }
}
const text = (ws: Workspace, path: string) => readFile(join(ws.vault, path), "utf8");
const tree = async (folder: string) => (await readdir(folder, { recursive: true })).sort();
const present = (path: string) =>
  readFile(path).then(
    () => true,
    () => false,
  );

const ready = /메시지를 입력하세요/;
// The page is on screen and the command has finished: the composer is empty again.
const done = (pattern: RegExp, prompt = ready) =>
  new RegExp(`${pattern.source}[\\s\\S]*${prompt.source}`);
const asking = /→ 취소[\s\S]*Enter 확인/;

const chatArgs = ["--model", "fixture/fixture"];
const empty = /Type your message/;
const up = "\x1b[A";
const draftText = /│ › Harbor draft/;

const kittyEnter = "\x1b[13;1:1u";
const heldEnter = "\x1b[13;1:2u";
const releasedEnter = "\x1b[13;1:3u";

test("Visibility: a direct project switch protects supplied text even with a typed suffix", async (t) => {
  const f = await provider(t);
  await mkdir(join(f.ws.vault, "Work"));
  await createProject(f.ws, "alpha", ["Work"]);
  const seed = await launch(t, f, [...chatArgs, "--project", "alpha"]);
  await seed.see(empty);
  seed.send("Private");
  await seed.see(/│ › Private/);
  await seed.close();
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  await term.enter("/project alpha");
  await term.see(/│ › Private/);
  await clock.at(60);
  term.send("hello\r");
  await term.see(/Pause for 0\.5 s[\s\S]*│ › Privatehello/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

for (const continuing of [false, true])
  test(`Visibility: startup keeps input during ${continuing ? "-c" : "a fresh start"}`, async (t) => {
    const f = await provider(t);
    if (continuing) {
      const seed = await launch(t, f, chatArgs);
      await seed.see(empty);
      f.behavior.answer = "Ready for next";
      await seed.enter("First");
      await seed.see(/Ready for next[\s\S]*Type your message/);
      seed.send("Private");
      await seed.see(/│ › Private/);
      await seed.close();
    }
    const preload = join(f.root, "hold-start.mjs");
    await writeFile(
      preload,
      `
    import {ModelRuntime} from ${JSON.stringify(import.meta.resolve("@code-yeongyu/senpi"))};
    import {writeFileSync,watch,existsSync} from "node:fs";
    const create=ModelRuntime.create;
    ModelRuntime.create=async function(...args){
      if(${continuing} && !process.stdin.isRaw)return create.apply(this,args);
      ModelRuntime.create=create;
      const input=new Promise(resolve=>{
        const gate=watch(".",()=>{if(existsSync("release-store")){gate.close();resolve()}});
      });
      writeFileSync("store-started","");
      await input;
      return create.apply(this,args);
    }`,
    );
    const clock = await draftClock(f.root);
    const term = await launch(t, f, continuing ? [...chatArgs, "-c"] : chatArgs, {
      node: [...clock.node, "--import", preload],
    });
    await fileState(f.root, async () =>
      (await present(join(f.root, "store-started"))) ? true : undefined,
    );
    await clock.at(1500);
    term.send("A\x1b[200~한글\x1b[201~B");
    await writeFile(join(f.root, "release-store"), "");
    await term.see(continuing ? /│ › PrivateA한글B/ : /│ › A한글B/);
    if (continuing) {
      term.send("\r");
      await term.see(/Pause for 0\.5 s[\s\S]*│ › PrivateA한글B/);
    }
    await term.close();
    assert.equal(f.requests.length, Number(continuing));
  });

test("Visibility: restored waiting messages cannot be sent by an early Enter on an empty editor", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "First answer";
  const seed = await launch(t, f, chatArgs);
  await seed.see(empty);
  await seed.enter("first");
  await seed.see(/First answer[\s\S]*Type your message/);
  await seed.close();
  const [row] = await sessions(f.ws, AbortSignal.timeout(LIMIT));
  assert.ok(row);
  const { saveDraft } = await import("../src/terminal/drafts.ts");
  assert.ok(await saveDraft(f.ws, row.id, { text: "", queued: ["Waiting text"] }));
  const clock = await draftClock(f.root);
  const term = await launch(t, f, [...chatArgs, "-c"], clock);
  await term.see(/↳ 1 +Waiting text/);
  await clock.at(60);
  term.send("\r");
  await term.see(/Pause for 0\.5 s[\s\S]*↳ 1 +Waiting text/);
  await term.close();
  assert.equal(f.requests.length, 1);
});

test("Visibility: an early Shift+Tab during model save opens the effort picker", async (t) => {
  const f = await provider(t, { reasoning: true });
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  term.send("\x0c");
  await term.see(/Choose a model/);
  await clock.at(500);
  term.send("\r\x1b[Z");
  await term.see(/Reasoning effort/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Visibility: a nested sign-out confirmation has its own first frame", async (t) => {
  const f = await provider(t);
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  await term.enter("/accounts");
  await term.see(/Add an account/);
  await clock.at(900);
  term.send("\x1b[3~");
  await term.see(/Sign out Account 1[\s\S]*→ Keep/);
  term.send("\x1b[B");
  await term.see(/→ Sign out/);
  await clock.at(1000);
  term.send("\r");
  await term.see(/Pause for 0\.5 s[\s\S]*→ Sign out/);
  term.send("\x1b");
  await term.see(empty);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Deliberate: held Enter restarts the quiet period and exactly 500 ms sends once", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Accepted once";
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  term.send("Private\x03\x10");
  await term.see(/→ Private/);
  await clock.at(500);
  term.send("\r");
  await term.see(/Press Enter to send[\s\S]*│ › Private +│/);
  for (const [ms, key, x] of [
    [499, "\r", 6],
    [900, heldEnter, 13],
    [1399, "\r", 6],
  ] as const) {
    await clock.at(ms + 500);
    term.send(key + (x === 6 ? "\x1b[H" : "\x1b[F"));
    await term.see(/Press Enter to send[\s\S]*│ › Private +│/, { row: "Private", x });
    assert.equal(f.requests.length, 0);
  }
  await clock.at(2399);
  term.send("\r");
  await term.see(/Accepted once[\s\S]*Type your message/);
  await term.close();
  assert.equal(f.requests.length, 1);
});

test("Deliberate: edits retain protection; ordinary typing, Up and an unchanged model draft send immediately", async (t) => {
  const f = await provider(t);
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  term.send("Private\x03\x10");
  await term.see(/→ Private/);
  await clock.at(500);
  term.send("\r");
  await term.see(/│ › Private +│/);
  for (const [index, key] of ["!\r", "Normal\r", `${up}\r`, "Draft"].entries()) {
    f.behavior.answer = `Accepted ${index}`;
    term.send(key);
    if (index === 0) {
      await term.see(/Pause for 0\.5 s[\s\S]*│ › Private! +│/);
      assert.equal(f.requests.length, 0);
      await clock.at(1000);
      term.send("\r");
    }
    if (key === "Draft") {
      await term.see(/│ › Draft/);
      term.send("\x0c");
      await term.see(/Choose a model/);
      await clock.at(1500);
      term.send("\r");
      await term.see(/^(?![\s\S]*Esc)[\s\S]*│ › Draft +│/);
      term.send("\r");
    }
    await term.see(new RegExp(`Accepted ${index}[\\s\\S]*Type your message`));
    assert.equal(f.requests.length, index + 1);
  }
  await term.close();
});

for (const flag of ["-c", "-r"]) {
  test(`Deliberate: ${flag} protects a restored draft through edits`, async (t) => {
    const f = await provider(t);
    const seed = await launch(t, f, chatArgs);
    await seed.see(empty);
    f.behavior.answer = "Seeded";
    await seed.enter("First message");
    await seed.see(/Seeded[\s\S]*Type your message/);
    seed.send("Private");
    await seed.see(/│ › Private/);
    await seed.close();
    const clock = await draftClock(f.root);
    const term = await launch(t, f, [...chatArgs, flag], clock);
    if (flag === "-r") {
      await term.see(/Resume session/);
      await clock.at(500);
      term.send("\r");
    }
    await term.see(/│ › Private/);
    const start = flag === "-c" ? 0 : 500;
    await clock.at(start + 200);
    term.send("\r\x1b[H");
    await term.see(/Press Enter to send[\s\S]*│ › Private/, { x: 6, row: "Private" });
    assert.equal(f.requests.length, 1);
    f.behavior.answer = "Edited";
    term.send("\x1b[F\x7f\r");
    await term.see(/│ › Privat +│/);
    assert.equal(f.requests.length, 1);
    await clock.at(start + 700);
    term.send("\r");
    await term.see(/Edited[\s\S]*Type your message/);
    await term.close();
    assert.equal(f.requests.length, 2);
  });
}

test("Deliberate: room switch cannot send the other draft in the same frame", async (t) => {
  const f = await provider(t);
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  term.send("Main draft\x14");
  await term.see(/Ask on the side/);
  term.send("\x14\r");
  await term.see(/│ › Main draft +│/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Deliberate: queue Up blocks same-frame Enter but accepts the first visible Enter", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "stall";
  const term = await launch(t, f, chatArgs, await draftClock(f.root));
  await term.see(empty);
  await term.enter("Working");
  await term.see(/Waiting for fixture/);
  await term.enter("Waiting");
  await term.see(/↳ 1 +Waiting/);
  term.send(`${up}\r`);
  await term.see(/│ › Waiting +│/);
  term.send("\r");
  await term.see(/↳ 1 +Waiting[\s\S]*Queue a message/);
  await term.close();
  assert.equal(f.requests.length, 1);
});

test("Deliberate: /history double Enter only opens the old question", async (t) => {
  const f = await provider(t);
  const { runTask } = await import("../src/tasks.ts");
  await runTask({ ...f.ws, config: { ...f.ws.config, model: undefined } }, "ask", "retrieval first", {
    signal: AbortSignal.timeout(9000),
  });
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  await term.enter("/history");
  await term.see(/Recent conversations[\s\S]*Enter edit/);
  await clock.at(60);
  term.send("\r");
  await term.see(/Recent conversations[\s\S]*Pause for 0\.5 s\. Press Enter again/);
  await clock.at(560);
  term.send("\r\r");
  await term.see(/│ › \/ask retrieval first +│/);
  term.send("\r\x1b[H");
  await term.see(/Pause for 0\.5 s\. Press Enter to send[\s\S]*│ › \/ask retrieval first/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Deliberate: editing keys during model save keep their order without submitting", async (t) => {
  const f = await provider(t);
  const { exclusive } = await import("../src/safety.ts");
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  term.send("\x0c");
  await term.see(/Choose a model/);
  await clock.at(500);
  await exclusive(join(f.ws.home, "config.yaml"), async () => {
    term.send("\rteh\x7f\x7fhe\x1b[13;2unext\x1b[13;3u한글\x1b\rend\x1b[106;5ufinal\nlegacy\r");
    await term.see(/^(?![\s\S]*Choose a model)[\s\S]*Press Enter again when ready[\s\S]*│ › /);
  });
  await term.see(
    /│ › the +│[\s\S]*│ +next +│[\s\S]*│ +한글 +│[\s\S]*│ +end +│[\s\S]*│ +final +│[\s\S]*│ +legacy +│/,
  );
  await term.close();
  assert.equal(f.requests.length, 0);
});

for (const route of ["A", "B"]) {
  test(`Handoff ${route}: a conversation picker cannot send an unseen saved draft`, async (t) => {
    const f = await provider(t);
    f.behavior.answer = "Alpha answer";
    const seed = await launch(t, f, chatArgs);
    await seed.see(empty);
    await seed.enter("alpha question one");
    await seed.see(/Alpha answer[\s\S]*Type your message/);
    seed.send("UNSENT private draft text");
    await seed.see(/│ › UNSENT private draft text/);
    await seed.close();
    assert.equal(f.requests.length, 1);
    f.requests.length = 0;
    f.behavior.answer = "Unintended send";
    const slow = route === "B";
    const preload = join(f.root, "pause-store.mjs");
    if (slow)
      await writeFile(
        preload,
        `
      import { ModelRuntime } from ${JSON.stringify(import.meta.resolve("@code-yeongyu/senpi"))};
      import { existsSync,writeFileSync } from "node:fs";
      const create=ModelRuntime.create;
      ModelRuntime.create=async function(...args){
        if(existsSync("hold") && !existsSync("waiting")){
          const input=new Promise(resolve=>process.stdin.once("data",resolve));
          writeFileSync("waiting","");
          await input;
        }
        return create.apply(this,args);
      }`,
      );
    const term = await launch(
      t,
      f,
      slow ? [...chatArgs, "-r"] : chatArgs,
      slow ? { node: ["--import", preload] } : {},
    );
    if (!slow) {
      await term.see(empty);
      term.send("\x12");
    }
    await term.see(/Resume session[\s\S]*alpha question one/);
    if (slow) {
      await writeFile(join(f.root, "hold"), "");
      term.send("\r");
      await fileState(f.root, async () => ((await present(join(f.root, "waiting"))) ? true : undefined));
      assert.ok(!term.bytes().includes("UNSENT"));
      term.send("hello\r");
    } else term.send("\r\r");
    const draft = slow ? /│ › UNSENT private draft texthello +│/ : /│ › UNSENT private draft text +│/;
    const shown = await term.see(new RegExp(`Unintended send|${draft.source}`));
    assert.equal(f.requests.length, 0);
    assert.match(shown, draft);
    await term.close();
    assert.equal(f.requests.length, 0);
  });
}

for (const [route, key, title] of [
  ["C", "\x10", /Earlier prompts/],
  ["D", "\x0c", /Choose a model/],
] as const) {
  test(`Handoff ${route}: double Enter cannot send the recalled or live text`, async (t) => {
    const f = await provider(t);
    f.behavior.answer = "Unintended send";
    const term = await launch(t, f, chatArgs);
    await term.see(empty);
    term.send(`Half typed${route === "C" ? "\x03" : ""}${key}`);
    await term.see(title);
    term.send("\r\r");
    const shown = await term.see(/Unintended send|^(?![\s\S]*Esc)[\s\S]*│ › Half typed +│/);
    assert.equal(f.requests.length, 0);
    assert.match(shown, /│ › Half typed +│/);
    await term.close();
    assert.equal(f.requests.length, 0);
  });
}

test("Handoff Kitty: preserve letters only and ignore held Enter after paint", async (t) => {
  const f = await provider(t);
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  term.send("\x1b[?7uDraft\x0c");
  await term.see(/Choose a model/);
  await clock.at(500);
  term.send(`${kittyEnter}a${kittyEnter}b\nc${heldEnter}d${releasedEnter}e`);
  await term.see(/│ › Draftabcde +│/);
  term.send(`${heldEnter}${releasedEnter}f`);
  await term.see(/│ › Draftabcdef +│/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Handoff burst: keep letters after a choice without replaying submission or editing keys", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  term.send("Draft\x0c");
  await term.see(/Choose a model/);
  term.send("\rabc\x15def\r");
  await term.see(/│ › Draftabcdef +│/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Handoff queue: a second Enter does not enqueue text opened for editing", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  await term.enter("Working");
  await bounded(started.promise, () => "queue request did not start");
  await term.see(/Queue a message/);
  await term.enter("Waiting");
  await term.see(/↳ 1 +Waiting/);
  term.send("\x1b[1;3B");
  await term.see(/› 1 +Waiting/);
  await clock.at(500);
  term.send("\r\r");
  await term.see(/│ › Waiting +│/);
  term.send("\r\x1b[H");
  await term.see(/Pause for 0\.5 s\. Press Enter to send[\s\S]*│ › Waiting/);
  term.send("Edited \r");
  await term.see(/│ › Edited Waiting +│/);
  await clock.at(1000);
  term.send("\r");
  await term.see(/↳ 1 +Edited Waiting/);
  term.send("\x1b[1;3B");
  await term.see(/› 1 +Edited Waiting/);
  await clock.at(1500);
  term.send("\r\x1b[F!\r");
  await term.see(/│ › Edited Waiting! +│/);
  await clock.at(2000);
  term.send("\r");
  await term.see(/↳ 1 +Edited Waiting!/);
  await term.close();
  assert.equal(f.requests.length, 1);
});

test("Handoff project: double Enter cannot send the new project's draft", async (t) => {
  const f = await provider(t);
  await mkdir(join(f.ws.vault, "Work"));
  await createProject(f.ws, "alpha", ["Work"]);
  const first = await launch(t, f, [...chatArgs, "--project", "alpha"]);
  await first.see(empty);
  first.send("Private project draft");
  await first.see(/│ › Private project draft/);
  await first.close();
  const clock = await draftClock(f.root);
  const term = await launch(t, f, chatArgs, clock);
  await term.see(empty);
  await term.enter("/project");
  await term.see(/Choose a project/);
  term.send("alpha");
  await term.see(/→ alpha/);
  await clock.at(500);
  term.send("\r\r");
  await term.see(/│ › Private project draft +│/);
  term.send("\r\x1b[H");
  await term.see(/Pause for 0\.5 s\. Press Enter to send[\s\S]*│ › Private project draft/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

for (const [protocol, key] of [
  ["legacy", "\x1b\r"],
  ["Kitty", "\x1b[13;3u"],
] as const) {
  test(`Handoff Option+Enter ${protocol} splits lines in both rooms and during a reply`, async (t) => {
    const f = await provider(t);
    const term = await launch(t, f, chatArgs);
    await term.see(empty);
    if (protocol === "Kitty") term.send("\x1b[?7u");
    term.send(`abc def${"\x1b[D".repeat(4)}${key}`);
    await term.see(/│ › abc +│[\s\S]*│ {4}def +│/);
    term.send(`한글${key}둘`);
    await term.see(/│ › abc +│[\s\S]*│ +한글 +│[\s\S]*│ +둘 def/);
    term.send("\x03\x14");
    await term.see(/Ask on the side/);
    term.send(`side${key}line`);
    await term.see(/│ › side +│[\s\S]*│ +line/);
    term.send("\x03\x14");
    await term.see(empty);
    assert.equal(f.requests.length, 0);
    f.behavior.mode = "stall";
    const started = Promise.withResolvers<void>();
    f.behavior.onStart = started.resolve;
    await term.enter("Working");
    await bounded(started.promise, () => "newline request did not start");
    await term.see(/Queue a message/);
    term.send(`next${key}line`);
    await term.see(/│ › next +│[\s\S]*│ +line/);
    await term.close();
    assert.equal(f.requests.length, 1);
  });
}

test("Handoff quit: another key cancels the hint in the first frame with text", async (t) => {
  const term = await launch(t, await fixture(t), []);
  await term.see(empty);
  term.send("\x03");
  await term.see(/again to quit/);
  term.send("X");
  assert.doesNotMatch(await term.see(/│ › X/), /again to quit/);
  await term.close();
});

test("Handoff LF does not choose in a picker", async (t) => {
  const term = await launch(t, await provider(t), chatArgs);
  await term.see(empty);
  term.send("\x0c");
  await term.see(/Choose a model/);
  term.send("\n\x1b[200~fixture\x1b[201~");
  await term.see(/Choose a model[\s\S]*› fixture[\s\S]*→ fixture/);
  await term.close();
});

test("Handoff replacement leaves the old command in history", async (t) => {
  const term = await launch(t, await fixture(t), []);
  await term.see(empty);
  term.send("/modle\r");
  await term.see(/Did you mean/);
  term.send("new");
  await term.see(/│ › new +│/);
  term.send(`\x01${up}`);
  await term.see(/│ › \/modle +│/);
  await term.close();
});

test("Handoff repeat Ctrl+C cannot quit and CSI P opens help", async (t) => {
  const term = await launch(t, await fixture(t), []);
  await term.see(empty);
  term.send("\x1b[?7u\x1b[99;5:1u");
  await term.see(/again to quit/);
  term.send("\x1b[99;5:2u\x1b[P");
  await term.see(/Commands/);
  term.send("Draft");
  await term.see(/│ › Draft +│/);
  term.send("\x1b[99;5:2uX");
  await term.see(/│ › DraftX +│/);
  await term.close();
});

test("Handoff login: masked typeahead stays private, subsequent model choice keeps letters", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, []);
  await term.see(empty);
  await term.enter("/login fixture --api-key");
  await term.see(/→ Keep using this account/);
  await term.accept("Add another account");
  await term.see(/Hidden input/);
  term.send(`\x1b[200~${f.secret}\x1b[201~`);
  await term.see(/› \*+/);
  term.send("\r\x1b[200~private-tail\x1b[201~");
  await term.see(/Choose a model/);
  assert.ok(!term.bytes().includes("private-tail"));
  term.send("\rhello\r");
  await term.see(/│ › hello +│/);
  await term.close();
  assert.ok(!term.bytes().includes(f.secret));
  assert.equal(f.requests.length, 0);
});

test("Handoff unframed login macro never displays the key", async (t) => {
  const term = await launch(t, await provider(t), chatArgs);
  await term.see(empty);
  term.send("/login\rfixture\rsynthetic-private\r");
  await term.see(/masked prompt/);
  await term.close();
  assert.ok(!term.bytes().includes("synthetic-private"));
});

for (const cols of [50, 120]) {
  test(`Typing: visible cursor in English, Hangul and wrapped rows at ${cols}`, async (t) => {
    const f = await provider(t);
    const term = await launch(t, f, chatArgs, { cols });
    const x = cols === 50 ? 5 : 9;
    await term.see(empty);
    term.send(`hello world${"\x1b[D".repeat(5)}`);
    await term.see(/hello world/, { x: x + 6, row: "world" });
    term.send("\x03한글 문장\x1b[D");
    await term.see(/한글 문장/, { x: x + 7, row: "문장" });
    term.send("\x05\n둘째 줄\x1b[D");
    await term.see(/한글 문장[\s\S]*둘째 줄/, { x: x + 5, row: "둘째" });
    term.send(`\x03${"가".repeat(56)}나다\x1b[D`);
    const wrapped = (width: number) =>
      term.see(/나다/, { x: width === 50 ? 5 + 34 : 9 + 12, row: "나다" });
    await wrapped(cols);
    const next = cols === 50 ? 120 : 50;
    await term.resize(next);
    await wrapped(next);
    await term.close();
    assert.equal(f.requests.length, 0);
  });
}

test("Typing: empty Ctrl+C warns, intervening input disarms and second press exits", async (t) => {
  const term = await launch(t, await fixture(t), []);
  await term.see(empty);
  term.send("\x03");
  await term.see(/Press Ctrl\+C again to quit/);
  await term.see(/^(?![\s\S]*again to quit)[\s\S]*Type your message/);
  term.send("\x03");
  await term.see(/Press Ctrl\+C again to quit/);
  term.send("text");
  await term.see(/^(?![\s\S]*again to quit)[\s\S]*│ › text/);
  term.send("\x03\x03");
  await term.see(/Press Ctrl\+C again to quit/);
  term.send("\x03");
  assert.equal(await term.exitCode(), 0);
});

test("Typing: picker filters same-write keys without confirming an unseen choice", async (t) => {
  const f = await provider(t);
  const preload = join(f.root, "slow-models.mjs");
  await writeFile(
    preload,
    `
    import { watch,existsSync } from "node:fs";
    import { ModelRuntime } from ${JSON.stringify(import.meta.resolve("@code-yeongyu/senpi"))};
    const available = ModelRuntime.prototype.getAvailable;
    ModelRuntime.prototype.getAvailable = async function(...args) {
      await new Promise(resolve=>{
        const release=()=>{if(existsSync("release")){watcher.close();resolve()}};
        const watcher=watch(".",release);
        release();
      });
      return available.apply(this,args);
    };`,
  );
  const term = await launch(t, f, chatArgs, { node: ["--import", preload] });
  await term.see(empty);
  term.send("\x0cthink\r");
  await term.see(/Loading models/);
  term.send("\x7fK");
  await writeFile(join(f.root, "release"), "");
  await term.see(/› thinK[\s\S]*No matches/);
  term.send("\x7fk");
  await term.see(/› think[\s\S]*No matches/);
  term.send("\x15\r");
  await term.see(/› Filter[\s\S]*→ fixture/);
  term.send("\x1b");
  await term.see(empty);
  term.send("\x0cfix\rture");
  await term.see(/Choose a model[\s\S]*› fixture[\s\S]*→ fixture/);
  term.send("\x1b");
  await term.see(empty);
  term.send("/login\rfixture\r");
  await term.see(/Sign in[\s\S]*› fixture[\s\S]*API key/);
  term.send("\r");
  await term.see(/→ Keep using this account/);
  await term.accept("Add another account");
  await term.see(/Hidden input/);
  term.send("masked\x1b[D");
  await term.see(/› \*{6}/, { x: 9, row: "******" });
  term.send("\x1b");
  await term.see(empty);
  term.send("\x0cabc\x1b[27uAfter");
  await term.see(/│ › After +│/);
  term.send("\x03\x1b[200~/login\rfixture\r\x1b[201~");
  await term.see(/│ › \/login +│[\s\S]*│ +fixture +│/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Typing: Ctrl+J splits, Home and End edit the line and Ctrl+K only kills", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  term.send("First\n둘째\x1b[HA\x1b[FB");
  await term.see(/│ › First +│[\s\S]*│ +A둘째B +│/);
  term.send("\x01\x0b");
  await term.see(/^(?![\s\S]*A둘째B)[\s\S]*│ › First +│/);
  term.send("\x19");
  await term.see(/A둘째B/);
  term.send("\x03\x0bNext");
  await term.see(/│ › Next +│/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Typing: Ctrl+Home and Ctrl+End scroll over a draft, plain keys scroll when empty", async (t) => {
  const term = await launch(t, await fixture(t), []);
  await term.see(empty);
  await term.enter("/help");
  await term.see(/Commands/);
  term.send("Draft\x1b[1;5F");
  await term.see(/\/drafts recover[\s\S]*│ › Draft/);
  term.send("\x1b[1;5H");
  await term.see(/Commands[\s\S]*│ › Draft/);
  term.send("\x03\x1b[F");
  await term.see(/\/drafts recover[\s\S]*Type your message/);
  term.send("\x1b[H");
  await term.see(/Commands/);
  await term.close();
});

test("Typing: Ctrl+Z without job control leaves the editor usable", async (t) => {
  const term = await launch(t, await fixture(t), []);
  await term.see(empty);
  term.send("Draft\x1a");
  await term.see(/│ › Draft/);
  term.send(" restored");
  await term.see(/│ › Draft restored/);
  await term.close();
});

test("Typing: commands keep typos editable, replace on typing, reject ambiguity and announce prefixes", async (t) => {
  const term = await launch(t, await fixture(t), []);
  await term.see(empty);
  term.send("/modle\r");
  await term.see(/Unknown command \/modle\. Did you mean \/model\?[\s\S]*│ › \/modle/);
  term.send("\x7f");
  await term.see(/│ › \/modl +│/);
  term.send("e\r");
  await term.see(/Did you mean/);
  term.send("/h");
  await term.see(/Tab complete[\s\S]*│ › \/h +│/);
  term.send("\r");
  await term.see(/Ambiguous[\s\S]*│ › \/h +│/);
  term.send("/hist\r");
  await term.see(/\/hist → \/history/);
  await term.see(/Recent conversations[\s\S]*Type your message/);
  await term.enter("/version");
  await term.see(/Version: ata \d+\.\d+\.\d+/);
  await term.close();
});

test("Typing: suspend restores shell and fg resumes a live reply with its draft", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  const term = await launch(t, f, chatArgs, { shell: true });
  await term.see(/shell-ready>/);
  term.send(`"${process.execPath}" "${resolve("src/cli.ts")}" ${chatArgs.join(" ")}\r`);
  await term.see(empty);
  await term.enter("In flight");
  await bounded(started.promise, () => "reply did not start");
  term.send("/new\r");
  await term.see(/Wait for the reply[\s\S]*│ › Queue a message/);
  term.send(up);
  await term.see(/│ › \/new/);
  term.send("\x15");
  await term.see(/│ › Queue a message/);
  term.send("Draft\x1b[D");
  await term.see(/│ › Draft/, { x: 10, row: "Draft" });
  term.send("\x1a");
  await term.see(/Stopped[\s\S]*shell-ready>/i);
  assert.ok(term.bytes().includes("\x1b[?1049l"));
  term.send("fg\r");
  await term.see(/Waiting for fixture[\s\S]*│ › Draft/);
  term.send("\x03");
  await term.see(/Stopped[\s\S]*│ › Draft/);
  term.send("\x04");
  await term.see(/shell-ready>/);
  term.send("exit\r");
  assert.equal(await term.exitCode(), 0);
  assert.equal(f.requests.length, 1);
});

const sensitiveText = "Budget token: abc123XYZ per call";
const sensitiveEditor = /│ › Budget token: abc123XYZ per call +│/;

for (const live of [true, false])
  test(`Prompt follow-up: queued refusal with ${live ? "live" : "empty"} editor`, async (t) => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const f = await provider(t, { replyGate: gate.promise });
    f.behavior.answer = "First answer";
    f.behavior.onStart = started.resolve;
    const term = await launch(t, f, chatArgs);
    try {
      await term.see(empty);
      await term.enter("Slow one");
      await bounded(started.promise, () => "First request missing");
      await term.enter(sensitiveText);
      await term.see(/↳ 1 +Budget/);
      if (live) {
        term.send("Live typing");
        await term.see(/│ › Live typing/);
      }
    } finally {
      gate.resolve();
    }
    const rejected = await term.see(/First answer[\s\S]*sensitive/);
    if (live) {
      assert.match(rejected, /│ › Live typing/);
      assert.match(rejected, /↑|Up/);
      term.send(" goes on");
      await term.see(/│ › Live typing goes on/);
      term.send(`\x01${up}`);
    }
    await term.see(sensitiveEditor);
    term.signal("SIGTERM");
    assert.equal(await term.exitCode(), 0);
    assert.equal(f.requests.length, 1);
  });

for (const command of ["/quit", "/exit"])
  for (const tab of [true, false])
    test(`Prompt follow-up: ${command} with ${tab ? "Tab" : "spaces"} exits on second confirmation`, async (t) => {
      const f = await fixture(t);
      const term = await launch(t, f, []);
      await term.see(empty);
      term.send(`${sensitiveText}\x03`);
      await term.see(empty);
      for (let i = 0; i < 2; i++) {
        if (tab) {
          term.send(command === "/exit" ? "/exi" : "/qu");
          await term.see(new RegExp(`› ${command} +Exit`));
          term.send("\t");
          await term.see(new RegExp(`│ › ${command} +│`));
          term.send("\r");
        } else await term.enter(`${command}  `);
        if (!i) await term.see(/sensitive[\s\S]*Type your message/);
      }
      assert.equal(await term.exitCode(), 0);
    });

test("Prompt follow-up: remember restores the refused command and identifies mixed case bearer", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(empty);
  await term.enter("/remember please use bEaReR example123");
  await term.see(/Bearer \[redacted\][\s\S]*│ › \/remember please use bEaReR example123/);
  term.send("\x15");
  await term.see(empty);
  term.send(up);
  await term.see(/│ › \/remember please use bEaReR example123/);
  term.signal("SIGHUP");
  assert.equal(await term.exitCode(), 0);
  assert.ok(!(await tree(f.ws.state)).includes("pending"));
});

test("Prompt follow-up: bearer rejection points to the credential regardless of case", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  // The previous notice stays visible while typing. Match this submission's own hint.
  for (const [prefix, key] of [
    ["please use", "bearer"],
    ["please try", "BEARER"],
  ]) {
    await term.enter(`${prefix} ${key} demoValue`);
    await term.see(
      new RegExp(`near ${prefix} Bearer \\[redacted\\][\\s\\S]*│ › ${prefix} ${key} demoValue`),
    );
    term.send("\x15");
    await term.see(empty);
  }
  term.signal("SIGTERM");
  assert.equal(await term.exitCode(), 0);
  assert.equal(f.requests.length, 0);
});

for (const direction of ["up", "down"])
  test(`Prompt follow-up: wrapped ${direction} stays inside the recalled prompt`, async (t) => {
    const f = await fixture(t);
    const term = await launch(t, f, [], { cols: 50 });
    await term.see(empty);
    term.send(`Older\x03${"a".repeat(140)}`);
    await term.see(/a{30}[\s\S]*a{30}[\s\S]*a{30}[\s\S]*a{10}/);
    term.send("\x03");
    await term.see(empty);
    term.send(up);
    await term.see(/│ › a{30}/);
    term.send(direction === "up" ? `${up}X` : "\x01\x1b[BX");
    await term.see(/│ › a{30}[\s\S]*X[\s\S]*a{10}/);
    await term.close();
  });

test("Prompt follow-up: history changes from the middle of the first and last wrapped rows", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, [], { cols: 50 });
  await term.see(empty);
  term.send(`Older\x03${"a".repeat(140)}\x03Live`);
  await term.see(/│ › Live/);
  term.send(`\x01${up}`);
  await term.see(/│ › a{30}/);
  term.send(up.repeat(4));
  await term.see(/│ › Older/);
  term.send("\x1b[B");
  await term.see(/│ › a{30}/);
  term.send("\x1b[D\x1b[B");
  await term.see(/│ › Live/);
  await term.close();
});

for (const recover of [true, false])
  test(`Prompt follow-up: history ${recover ? "retries" : "reports failure"} at exit`, async (t) => {
    const f = await fixture(t);
    const hook = join(f.root, "fail-write.mjs");
    await writeFile(
      hook,
      `import fs from "node:fs";
    const rename=fs.rename;
    let attempts=0;
    fs.rename=(from,to,done)=>{
      if(to.endsWith(".v1.jsonl")){
        fs.writeFileSync("attempts",String(++attempts));
        if(attempts===1||${!recover})return done(Object.assign(new Error("fixture"),{code:"ENOSPC"}));
      }
      return rename(from,to,done);
    };`,
    );
    const term = await launch(t, f, [], { node: ["--import", hook] });
    await term.see(empty);
    term.send("Unsaved line\x03");
    const attempts = () => readFile(join(f.root, "attempts"), "utf8");
    await fileState(f.root, async () => (await attempts()) === "1" || undefined);
    await term.close();
    const after = term.bytes().split("\x1b[?1049l").at(-1) ?? "";
    if (recover) {
      assert.doesNotMatch(after, /not saved/i);
      const next = await launch(t, f, []);
      await next.see(empty);
      next.send(up);
      await next.see(/│ › Unsaved line/);
      await next.close();
    } else assert.match(after, /history.*not saved/i);
    assert.equal(await attempts(), "2");
  });

for (const route of ["Enter", "/btw", "Ctrl+C", "Esc twice", "queue", "side", "picker", "edit"]) {
  test(`Session prompts: ${route} keeps sensitive text in memory only`, async (t) => {
    const f = await provider(t);
    const ko = route === "/btw";
    const term = await launch(t, f, [...chatArgs, "--lang", ko ? "ko" : "en"]);
    await term.see(ko ? ready : empty);
    if (route === "Enter" || ko) {
      await term.enter(ko ? `/btw ${sensitiveText}` : sensitiveText);
      await term.see(ko ? /민감[\s\S]*token: \[redacted\]/ : /sensitive[\s\S]*token: \[redacted\]/);
      await term.see(sensitiveEditor);
      term.send("\x15");
      await term.see(ko ? /별도 질문/ : empty);
    } else if (route === "queue") {
      f.behavior.mode = "stall";
      const started = Promise.withResolvers<void>();
      f.behavior.onStart = started.resolve;
      await term.enter("Running");
      await bounded(started.promise, () => "Missing request");
      await term.enter(sensitiveText);
      await term.see(/↳ 1 +Budget/);
      term.send("Live draft\x1b");
      await term.see(/Stopped[\s\S]*│ › Budget token: abc123XYZ per call[\s\S]*Live draft/);
      term.send("\x01\x1b[A\x1b[A");
    } else if (route === "side") {
      term.send("\x14");
      await term.see(/Ask on the side/);
      term.send(`${sensitiveText}\x14`);
      await term.see(empty);
      await term.enter("/new");
      await term.see(empty);
    } else if (route === "picker" || route === "edit") {
      term.send(`Earlier\x03${sensitiveText}`);
      await term.see(sensitiveEditor);
      if (route === "picker") {
        term.send("\x10");
        await term.see(/→ Earlier/);
        term.send("\r");
      } else term.send(`\x01${up}`);
      await term.see(/│ › Earlier/);
      if (route === "edit") term.send("X");
      term.send("\x01");
    } else {
      term.send(sensitiveText);
      await term.see(sensitiveEditor);
      if (route === "Ctrl+C") term.send("\x03");
      else {
        term.send("\x1b");
        await term.see(/Press Esc again/);
        term.send("\x1b");
      }
      await term.see(empty);
    }
    term.send(up);
    await term.see(sensitiveEditor);
    term.send("\x15\x10Budget");
    const list = await term.see(/→ Budget token: \[redacted\]/);
    assert.doesNotMatch(list, /abc123XYZ/);
    term.send("\r");
    await term.see(sensitiveEditor);
    term.send("\x04");
    await term.see(/Ctrl\+D/);
    await term.close();
    assert.equal(f.requests.length, route === "queue" ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(f.requests), /abc123XYZ/);
    for (const path of await tree(f.ws.state)) {
      const file = join(f.ws.state, path);
      if ((await stat(file)).isFile())
        assert.equal((await readFile(file)).includes("abc123XYZ"), false, path);
    }
  });
}

test("Session prompts: token count reaches the model and survives restart", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Budget accepted";
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("Budget token: 500 per call");
  await term.see(/Budget accepted[\s\S]*Type your message/);
  await term.close();
  assert.match(JSON.stringify(f.requests), /Budget token: 500 per call/);
  const next = await launch(t, f, chatArgs);
  await next.see(empty);
  next.send(up);
  await next.see(/│ › Budget token: 500 per call/);
  await next.close();
  assert.equal(f.requests.length, 1);
});

test("Session prompts: private entries stay in their project until the session ends", async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.ws.vault, "Work"));
  await createProject(f.ws, "alpha", ["Work"]);
  const term = await launch(t, f, []);
  await term.see(empty);
  await term.enter(`/ask ${sensitiveText}`);
  await term.see(/sensitive[\s\S]*│ › \/ask Budget token: abc123XYZ/);
  term.send("\x15");
  await term.see(empty);
  await term.enter("/project alpha");
  await term.see(/alpha · vault/);
  term.send("\x10");
  await term.see(/No matches/);
  term.send("\x1b");
  await term.see(empty);
  await term.enter("/project off");
  await term.see(/No project/);
  term.send("\x10Budget");
  await term.see(/→ \/ask Budget token: \[redacted\]/);
  term.send("\r");
  await term.see(/│ › \/ask Budget token: abc123XYZ/);
  term.signal("SIGHUP");
  assert.equal(await term.exitCode(), 0);
  const next = await launch(t, f, []);
  await next.see(empty);
  next.send("\x10Budget");
  await next.see(/No matches/);
  await next.close();
});

test("Session prompts: changed text after a warning needs a fresh confirmation", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(empty);
  term.send("password=one\x04");
  await term.see(/sensitive[\s\S]*password=one/);
  term.send("two");
  await term.see(/^(?![\s\S]*sensitive)[\s\S]*password=onetwo/);
  term.send("\x04");
  await term.see(/sensitive[\s\S]*password=onetwo/);
  await term.close();
});

test("Session prompts: a second /quit leaves after a sensitive draft was cleared", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(empty);
  term.send(`${sensitiveText}\x03`);
  await term.see(empty);
  await term.enter("/quit");
  await term.see(/sensitive[\s\S]*Ctrl\+D/);
  await term.enter("/quit");
  assert.equal(await term.exitCode(), 0);
});

test("Session prompts: arrows move between lines before leaving a recalled entry", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(empty);
  term.send("Older\x03\x1b[200~First\nMiddle\nLast\x1b[201~");
  await term.see(/First[\s\S]*Last/);
  term.send("\x03");
  await term.see(empty);
  term.send(`${up}${up}\x01X`);
  await term.see(/First[\s\S]*XMiddle[\s\S]*Last/);
  term.send("\x03");
  await term.see(empty);
  term.send(`${up}${up}${up}\x1b[B\x01Y`);
  await term.see(/First[\s\S]*YXMiddle[\s\S]*Last/);
  await term.close();
});

for (const damage of ["oversize", "permissions", "crash copies"]) {
  test(`Session prompts: ${damage} does not leave stale history`, async (t) => {
    const f = await fixture(t);
    const seed = await launch(t, f, []);
    await seed.see(empty);
    seed.send("Seed\x03\x04");
    assert.equal(await seed.exitCode(), 0);
    const dir = join(f.ws.state, "prompts");
    const [name] = await readdir(dir);
    assert.ok(name);
    const path = join(dir, name);
    if (damage === "crash copies") {
      for (const suffix of [".1234", ".4294967295", ".locknote"])
        await writeFile(path + suffix, "old", { mode: 0o600 });
      const other = join(dir, "other.v1.jsonl.1234");
      await writeFile(other, "other", { mode: 0o600 });
      const term = await launch(t, f, []);
      await term.see(empty);
      await term.enter("/prompts clear");
      await term.see(/→ Cancel/);
      await term.accept("Clear");
      await term.see(/cleared/);
      await term.close();
      assert.deepEqual((await readdir(dir)).sort(), [`${name}.locknote`, "other.v1.jsonl.1234"].sort());
      return;
    }
    if (damage === "oversize") await writeFile(path, "x".repeat(8388609));
    else await chmod(path, 0o644);
    const before = await readFile(path);
    const term = await launch(t, f, []);
    const start = await term.see(empty);
    assert.ok(start.replace(/\s/g, "").includes(name));
    const [aside] = await readdir(dir);
    assert.ok(aside && aside !== name);
    assert.ok(start.replace(/\s/g, "").includes(aside));
    assert.equal(before.equals(await readFile(join(dir, aside))), true);
    term.send("Replacement\x03\x04");
    assert.equal(await term.exitCode(), 0);
    const again = await launch(t, f, []);
    assert.ok(!(await again.see(empty)).replace(/\s/g, "").includes(name));
    again.send(up);
    await again.see(/│ › Replacement/);
    await again.close();
  });
}

test("Prompts: NFD and invisible separators survive a crashed draft reader", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  const value = "Meeting\u200b notes 한글 초안".normalize("NFD");
  term.send(`\x1b[200~${value}\x1b[201~`);
  await term.see(/│ › Meeting/);
  await term.close();
  const folder = join(f.ws.state, "composer");
  const [name] = await readdir(folder);
  assert.ok(name);
  assert.equal(JSON.parse(await readFile(join(folder, name), "utf8")).text, value);
  await rename(join(folder, name), join(folder, `.reading-${name}`));
  const next = await launch(t, f, chatArgs);
  await next.see(/│ › Meeting/);
  assert.deepEqual(await readdir(folder), []);
  await next.close();
  assert.equal(f.requests.length, 0);
});

test("Prompts: filter after restart, recall without sending, keep live text and confirm deletion", async (t) => {
  const f = await provider(t);
  const first = await launch(t, f, chatArgs);
  await first.see(empty);
  first.send("Harbor draft\x03");
  await first.see(empty);
  first.send("Mountain\x03\x04");
  assert.equal(await first.exitCode(), 0);
  const next = await launch(t, f, chatArgs);
  await next.see(empty);
  next.send("Live text\x10");
  await next.see(/Mountain[\s\S]*Harbor draft/);
  next.send("harb");
  await next.see(/^(?![\s\S]*Mountain)[\s\S]*Harbor draft/);
  next.send("\r");
  await next.see(draftText);
  next.send(`\x01${up}`);
  await next.see(/│ › Live text/);
  next.send("\x1b[B");
  await next.see(draftText);
  next.send("\x03");
  await next.see(empty);
  await next.enter("/prompts clear");
  await next.see(/→ Cancel/);
  next.send("\r");
  await next.see(empty);
  await next.enter("/prompts");
  await next.see(/Mountain/);
  next.send("\x1b");
  await next.see(empty);
  await next.enter("/prompts clear");
  await next.see(/→ Cancel/);
  await next.accept("Clear");
  await next.see(/cleared/);
  await next.close();
  const last = await launch(t, f, chatArgs);
  await last.see(empty);
  last.send(`${up}Check`);
  await last.see(/│ › Check +│/);
  await last.close();
  assert.equal(f.requests.length, 0);
});

test("Prompts: no model keeps /btw and both the asked and typed questions", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(empty);
  await term.enter("/btw Lost");
  await term.see(/Choose a model[\s\S]*│ › \/btw Lost/);
  term.send("\x03");
  await term.see(empty);
  await term.enter("First question");
  await term.see(/Sign in with/);
  term.send("Harbor draft");
  await term.see(draftText);
  await term.close();
  const next = await launch(t, f, []);
  await next.see(draftText);
  next.send(`\x01${up}`);
  await next.see(/│ › First question/);
  await next.close();
});

test("Prompts: side paths stay editable and simultaneous exits preserve both histories", async (t) => {
  const f = await provider(t);
  const start = () => launch(t, f, chatArgs);
  const [a, b] = await Promise.all([start(), start()]);
  await Promise.all([a.see(empty), b.see(empty)]);
  a.send("\x14");
  await a.see(/Ask on the side/);
  await a.enter("/tmp/example");
  await a.see(/Press Esc[\s\S]*│ › \/tmp\/example/);
  b.send("Harbor draft");
  await b.see(draftText);
  b.send("\x03");
  await b.see(empty);
  await Promise.all([a.close(), b.close()]);
  const next = await start();
  await next.see(empty);
  next.send("\x10");
  const list = await next.see(/Filter/);
  assert.match(list, /Harbor draft/);
  assert.match(list, /\/tmp\/example/);
  await next.close();
  assert.equal(f.requests.length, 0);
});

test("Prompts: returning to a project restores its own cleared entries only", async (t) => {
  const f = await provider(t);
  await mkdir(join(f.ws.vault, "Work"));
  await createProject(f.ws, "alpha", ["Work"]);
  const first = await launch(t, f, chatArgs);
  await first.see(empty);
  first.send("Root only\x03\x04");
  assert.equal(await first.exitCode(), 0);
  const next = await launch(t, f, chatArgs);
  await next.see(empty);
  await next.enter("/project alpha");
  await next.see(/alpha · vault/);
  next.send(`${up}Alpha only`);
  await next.see(/│ › Alpha only +│/);
  next.send("\x03\x04");
  assert.equal(await next.exitCode(), 0);
  const last = await launch(t, f, chatArgs);
  await last.see(empty);
  last.send(up);
  await last.see(/│ › Root only/);
  await last.close();
  assert.equal(f.requests.length, 0);
});

test("Prompts: a cleared slash command cannot displace a draft at /quit", async (t) => {
  const f = await fixture(t);
  const term = await launch(t, f, []);
  await term.see(empty);
  term.send("Harbor draft\x03/ne");
  await term.see(/│ › \/ne/);
  term.send("\x03");
  await term.see(empty);
  await term.enter("/quit");
  assert.equal(await term.exitCode(), 0);
  const next = await launch(t, f, []);
  await next.see(draftText);
  await next.close();
});

test("Prompts: keep readable lines and the newest thousand after concurrent writes", async (t) => {
  const f = await fixture(t);
  const first = await launch(t, f, []);
  await first.see(empty);
  first.send("Seed\x03\x04");
  assert.equal(await first.exitCode(), 0);
  const folder = join(f.ws.state, "prompts");
  const [name] = await readdir(folder);
  assert.ok(name);
  const file = join(folder, name);
  assert.equal((await stat(folder)).mode & 0o777, 0o700);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const rows = Array.from({ length: 1000 }, (_, i) => `Question ${i}`);
  const lines = rows.map((text) => JSON.stringify(text));
  lines.splice(997, 0, "{broken", JSON.stringify({ version: 2 }));
  await writeFile(file, lines.join("\n"));
  const a = await launch(t, f, []);
  const b = await launch(t, f, []);
  await Promise.all([a.see(empty), b.see(empty)]);
  a.send("First writer\x03First writer\x03");
  await a.close();
  b.send("Second writer\x03");
  await b.close();
  assert.deepEqual(
    (await readFile(file, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line)),
    [...rows.slice(2), "First writer", "Second writer"],
  );
});

test("Prompts: nohup print mode survives hangup during a request", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Background answer";
  const term = new TerminalSession({
    command: "/usr/bin/nohup",
    args: [process.execPath, resolve("src/cli.ts"), ...chatArgs, "-p", "Only once"],
    cwd: f.root,
    cols: 80,
    rows: 24,
    timeoutMs: 20000,
    env: { ...f.env, NODE_TEST_CONTEXT: undefined },
  });
  t.after(async () => {
    if (!term.exited) await term.terminate();
  });
  f.behavior.onStart = () => {
    assert.ok(term.pid);
    process.kill(term.pid, "SIGHUP");
  };
  term.start();
  assert.equal((await term.waitExit()).exitCode, 0);
  assert.match(await readFile(join(f.root, "nohup.out"), "utf8"), /Background answer/);
  assert.equal(f.requests.length, 1);
});

test("Composer: NFC after removing invisible separators", () => {
  assert.equal(normalizeQuestion("ᄀ\u200bᅡ"), "가");
});

test("Composer: Esc closes completion, expires after 800ms and clears once into history", async (t) => {
  const f = await provider(t);
  const clock = join(f.root, "clock.mjs");
  await writeFile(
    clock,
    `import {existsSync} from "node:fs";
    const start = Date.now(); Date.now = () => start + (existsSync("advance") ? 801 : 0);`,
  );
  const term = await launch(t, f, chatArgs, { node: ["--import", clock] });
  await term.see(empty);
  term.send("/");
  await term.see(/Tab complete/);
  term.send("\x1b");
  await term.see(/^(?![\s\S]*Tab complete)[\s\S]*│ › \//);
  term.send("\x03");
  await term.see(empty);
  term.send("Harbor draft");
  await term.see(draftText);
  term.send("\x1b");
  await term.see(/Press Esc again to clear[\s\S]*│ › Harbor draft/);
  await writeFile(join(f.root, "advance"), "");
  term.send("\x1b[27u\x1b[116;5u");
  await term.see(/Ask on the side/);
  term.send("\x14");
  await term.see(draftText);
  term.send("\x1b");
  await term.see(/Press Esc again to clear/);
  term.send("\x1b");
  await term.see(empty);
  term.send(up);
  await term.see(draftText);
  term.send("\x03");
  await term.see(empty);
  term.send(up);
  await term.see(draftText);
  term.send(up);
  await term.see(/│ › \//);
  term.send("\x03");
  await term.see(empty);
  term.send("\x03");
  await term.see(/Press Ctrl\+C again to quit/);
  term.send("\x03");
  assert.equal(await term.exitCode(), 0);
  assert.equal(f.requests.length, 0);
});

for (const key of ["\x1f", "\x1b[45;5u", "\x1b[95;5u", "\x1b[45;6u"])
  test(`Composer: Ctrl+K deletes the suffix and undo restores it (${JSON.stringify(key)})`, async (t) => {
    const f = await provider(t);
    const term = await launch(t, f, chatArgs);
    await term.see(empty);
    term.send("Harbor draft");
    await term.see(draftText);
    term.send("\x1b[D\x0b");
    await term.see(/│ › Harbor draf +│/);
    term.send(key);
    await term.see(draftText);
    await term.close();
    assert.equal(f.requests.length, 0);
  });

for (const command of ["/new", "/init Second", "/project alpha"]) {
  test(`Composer: ${command} carries cleared input`, async (t) => {
    const f = await provider(t);
    if (command.startsWith("/project")) {
      await mkdir(join(f.ws.vault, "Work"));
      await createProject(f.ws, "alpha", ["Work"]);
    }
    const term = await launch(t, f, chatArgs);
    await term.see(empty);
    term.send("Harbor draft");
    await term.see(draftText);
    term.send("\x03");
    await term.see(empty);
    await term.enter(command);
    const shown = await term.see(draftText);
    if (command.startsWith("/init")) assert.match(shown, /Second/);
    if (command.startsWith("/project")) assert.match(shown, /alpha · vault/);
    await term.close();
    assert.equal(f.requests.length, 0);
  });
}

test("Composer: provider switch carries main input and moves side text to history", async (t) => {
  const f = await provider(t);
  const path = join(f.env.SENPI_CODING_AGENT_DIR, "models.json");
  const { providers } = JSON.parse(await readFile(path, "utf8"));
  const other = { ...providers.fixture, apiKey: "synthetic", models: [{ id: "second" }] };
  await writeFile(path, JSON.stringify({ providers: { ...providers, other } }));
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  f.behavior.answer = "Harbor ready";
  await term.enter("Earlier");
  await term.see(/Harbor ready[\s\S]*Type your message/);
  assert.equal(f.requests.length, 1);
  term.send("Harbor draft\x14");
  await term.see(/Ask on the side/);
  term.send("Only side");
  await term.see(/│ › Only side/);
  term.send("\x14");
  await term.see(draftText);
  term.send("\x0c");
  await term.see(/Choose a model/);
  term.send("second");
  await term.see(/→ second/);
  term.send("\r");
  await term.see(/Switch provider/);
  await term.accept("Start a new chat");
  await term.see(/◢ second[\s\S]*│ › Harbor draft/);
  term.send(`\x01${up}`);
  await term.see(/│ › Only side/);
  await term.close();
  assert.equal(f.requests.length, 1);
});

test("Composer: same-provider model change closes the side draft into main history", async (t) => {
  const f = await provider(t, { alternate: true });
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  term.send("\x14");
  await term.see(/Ask on the side/);
  term.send("Only side");
  await term.see(/│ › Only side/);
  term.send("\x14");
  await term.see(empty);
  await term.enter("/model fixture/alternate");
  await term.see(/◢ alternate[\s\S]*Type your message/);
  term.send(up);
  await term.see(/│ › Only side/);
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Composer: reopening a session without a saved draft carries the live editor", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "Earlier reply";
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("Earlier turn");
  await term.see(/Earlier reply[\s\S]*Type your message/);
  await term.enter("/new");
  await term.see(/Ataraxia[\s\S]*Type your message/);
  term.send("Harbor draft");
  await term.see(draftText);
  term.send("\x12");
  await term.see(/Resume session/);
  term.send("\r");
  await term.see(/Earlier reply[\s\S]*│ › Harbor draft/);
  await term.close();
  assert.equal(f.requests.length, 1);
});

for (const action of ["Ctrl+D", "/quit", "SIGTERM", "SIGHUP"] as const)
  test(`Composer: ${action} restores one private folder draft without sending`, async (t) => {
    const f = await provider(t);
    const before = await tree(f.ws.vault);
    const term = await launch(t, f, chatArgs);
    await term.see(empty);
    term.send("Harbor draft");
    await term.see(draftText);
    if (action === "/quit") {
      term.send("\x03");
      await term.see(empty);
      await term.enter(action);
    } else if (action === "Ctrl+D") term.send("\x04");
    else term.signal(action);
    assert.equal(await term.exitCode(), 0);
    const folder = join(f.ws.state, "composer");
    const files = await readdir(folder);
    assert.equal(files.length, 1);
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
    assert.equal((await stat(join(folder, files.join()))).mode & 0o777, 0o600);
    assert.deepEqual(await tree(f.ws.vault), before);
    const next = await launch(t, f, chatArgs);
    await next.see(draftText);
    assert.deepEqual(await readdir(folder), []);
    await next.close();
    assert.equal(f.requests.length, 0);
  });

test("Composer: two terminals restore separate drafts; side text stays private", async (t) => {
  const f = await provider(t);
  const start = () => launch(t, f, chatArgs);
  const a = await start(),
    b = await start();
  await Promise.all([a.see(empty), b.see(empty)]);
  a.send("First draft");
  b.send("Second draft");
  await Promise.all([a.see(/First draft/), b.see(/Second draft/)]);
  b.send("\x14");
  await b.see(/Ask on the side/);
  b.send("Private side");
  await b.see(/Private side/);
  await Promise.all([a.close(), b.close()]);
  const folder = join(f.ws.state, "composer");
  const files = await readdir(folder);
  assert.equal(files.length, 2);
  for (const name of files)
    assert.doesNotMatch(await readFile(join(folder, name), "utf8"), /Private side/);
  const [c, d] = await Promise.all([start(), start()]);
  const restored = await Promise.all(
    [c, d].map(
      async (term) => (await term.see(/│ › (First|Second) draft/)).match(/│ › (\w+) draft/)?.[1],
    ),
  );
  assert.deepEqual(restored.sort(), ["First", "Second"]);
  await Promise.all([c.close(), d.close()]);
  assert.equal(f.requests.length, 0);
});

test("Composer: failed saves warn without leaking a credential or blocking exit", async (t) => {
  const f = await provider(t);
  const folder = join(f.ws.state, "composer");
  await mkdir(folder, { mode: 0o700 });
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  term.send("password=synthetic");
  await term.see(/password=synthetic/);
  term.send("\x04");
  await term.see(/sensitive[\s\S]*Ctrl\+D[\s\S]*password=synthetic/);
  await term.close();
  assert.match(term.bytes().split("\x1b[?1049l").at(-1) ?? "", /not saved/);
  assert.deepEqual(await readdir(folder), []);
  const other = await launch(t, f, chatArgs);
  await other.see(empty);
  await chmod(folder, 0o500);
  f.cleanup.defer(() => chmod(folder, 0o700));
  other.send("Harbor draft");
  await other.see(draftText);
  await other.close();
  assert.match(other.bytes(), /not saved/);
  assert.deepEqual(await readdir(folder), []);
  assert.equal(f.requests.length, 0);
});

test("Composer: broken draft does not block startup or overwrite another file", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  term.send("Harbor draft");
  await term.see(draftText);
  await term.close();
  const folder = join(f.ws.state, "composer");
  const [name] = await readdir(folder);
  assert.ok(name);
  await writeFile(join(folder, name), "{broken");
  const next = await launch(t, f, chatArgs);
  const warning = await next.see(/restore[\s\S]*Type your message/);
  assert.ok(warning.replace(/\s/g, "").includes(name));
  await next.close();
  const [moved] = await readdir(folder);
  assert.ok(moved && moved !== name);
  assert.equal(await readFile(join(folder, moved), "utf8"), "{broken");
  const again = await launch(t, f, chatArgs);
  assert.doesNotMatch(await again.see(empty), /restore/);
  await again.close();
  assert.equal(f.requests.length, 0);
});

test("Composer: reopen restores editor ahead of queue and carried text, never into transcript", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("Running");
  await bounded(started.promise, () => "request did not start");
  await term.enter("Queued only");
  await term.see(/↳ 1 +Queued only/);
  term.send("Harbor draft");
  await term.see(draftText);
  await term.close();
  const [session] = await sessions(f.ws, AbortSignal.timeout(LIMIT));
  assert.ok(session);
  assert.doesNotMatch(await readFile(session.path, "utf8"), /Queued only|Harbor draft/);
  const next = await launch(t, f, chatArgs);
  await next.see(empty);
  next.send("Carried only");
  await next.see(/│ › Carried only/);
  next.send("\x12");
  await next.see(/Resume session/);
  next.send("\r");
  await next.see(draftText);
  next.send(`\x01${up}`);
  await next.see(/│ › Carried only/);
  next.send(up);
  await next.see(/│ › Queued only/);
  next.send("\x1b[B\x1b[B");
  await next.see(draftText);
  await next.close();
  const again = await launch(t, f, [...chatArgs, "-c"]);
  await again.see(draftText);
  again.send(`\x01${up}`);
  await again.see(/│ › Carried only/);
  again.send(up);
  await again.see(/│ › Queued only/);
  await again.close();
  assert.equal(f.requests.length, 1);
});

test("Composer: Esc stops a reply without clearing the editor", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("In flight");
  await bounded(started.promise, () => "request did not start");
  await term.enter("Queued before Esc");
  await term.see(/↳ 1 +Queued before Esc/);
  term.send("Harbor draft");
  await term.see(draftText);
  term.send("\x1b");
  await term.see(/Stopped[\s\S]*│ › Queued before Esc[\s\S]*Harbor draft/);
  await term.close();
  const again = await launch(t, f, [...chatArgs, "-c"]);
  await again.see(/│ › Queued before Esc[\s\S]*Harbor draft/);
  await again.close();
  assert.equal(f.requests.length, 1);
});

test("Composer: masked sign-in never enters a saved draft or history", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("/login fixture --api-key");
  await term.see(/→ Keep using this account/);
  await term.accept("Add another account");
  await term.see(/Hidden input/);
  term.send("masked-synthetic\x1b");
  await term.see(empty);
  term.send(`${up}Harbor draft`);
  await term.see(/│ › Harbor draft +│/);
  await term.close();
  const folder = join(f.ws.state, "composer");
  const [file] = await readdir(folder);
  assert.ok(file);
  assert.doesNotMatch(await readFile(join(folder, file), "utf8"), /masked-synthetic/);
  assert.equal(f.requests.length, 0);
});

test("Composer: refused question wins over saved draft and carried input", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "expired";
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("Refused question");
  await term.see(/Not now/);
  await term.accept("Not now");
  await term.see(/│ › Refused question/);
  term.send("\x03");
  await term.see(empty);
  term.send("Harbor draft");
  await term.see(draftText);
  await term.close();
  const next = await launch(t, f, chatArgs);
  await next.see(empty);
  next.send("Carried only");
  await next.see(/│ › Carried only/);
  next.send("\x12");
  await next.see(/Resume session/);
  next.send("\r");
  await next.see(/│ › Refused question/);
  next.send(`\x01${up}`);
  await next.see(/│ › Carried only/);
  next.send(up);
  await next.see(draftText);
  next.send("\x1b[B\x1b[B");
  await next.see(/│ › Refused question/);
  await next.close();
  const again = await launch(t, f, [...chatArgs, "-c"]);
  await again.see(/│ › Refused question/);
  again.send(`\x01${up}${up}`);
  await again.see(draftText);
  await again.close();
  assert.equal(f.requests.length, 1);
});

test("/init keeps --model in this session without saving it", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "en"]);
  await term.see(/Type your message/);
  await term.enter("/init Second");
  await term.see(/◢ fixture +\/ +Second/);
  await term.close();
  assert.doesNotMatch(await readFile(join(f.ws.home, "config.yaml"), "utf8"), /^model:/m);
});

// Senpi tries its native module, then a system command. The module is blocked and the commands are
// replaced, so no test reaches the real clipboard.
async function clipboard(f: Awaited<ReturnType<typeof provider>>, works = true) {
  const bin = join(f.root, "clipboard-bin");
  const file = join(f.root, "clipboard.txt");
  await mkdir(bin);
  for (const name of ["pbcopy", "xclip", "xsel"])
    await writeFile(join(bin, name), works ? `#!/bin/sh\ncat > '${file}'\n` : "#!/bin/sh\nexit 1\n", {
      mode: 0o700,
    });
  const block = join(f.root, "no-native-clipboard.mjs");
  await writeFile(
    block,
    `const load = process.dlopen;
    process.dlopen = (module, path, ...rest) => {
      if (/-platform(-x11)?\\.node$/.test(path)) throw new Error("Blocked in tests");
      return load.call(process, module, path, ...rest);
    };`,
  );
  const env: Environment["env"] = { ...f.env, PATH: `${bin}:${f.env.PATH}`, DISPLAY: ":stub" };
  return { env, node: ["--import", block], read: () => readFile(file, "utf8") };
}

for (const mode of ["whole", "after", "wrapped"]) {
  test(`Bold Korean selection: ${mode} respects original positions`, async (t) => {
    const f = await provider(t);
    const { env, node, read } = await clipboard(f);
    const term = await launch(t, { root: f.root, env }, chatArgs, {
      node,
      cols: mode === "wrapped" ? 50 : 120,
    });
    const source = `가시작 **개념(Concept)**은 ${mode === "wrapped" ? "아주 길게 이어지는 문장이라 다음 줄에도 표시됩니다. " : ""}나다라마바사 끝표시`;
    f.behavior.answer = source;
    await term.see(empty);
    await term.enter("Korean");
    const grid = (await term.see(/끝표시[\s\S]*Type your message/)).split("\n");
    const point = (word: string, last: boolean) => {
      const y = grid.findIndex((line) => line.includes(word));
      assert.ok(y >= 0);
      const line = grid[y] ?? "";
      return `${visibleWidth(line.slice(0, line.indexOf(word))) + (last ? visibleWidth(word) : 1)};${y + 1}`;
    };
    const start = point(mode === "after" ? "나다라마바사" : "가시작", false);
    const end = point(mode === "after" ? "나다라마바사" : "끝표시", true);
    term.send(`\x1b[<0;${start}M\x1b[<32;${end}M\x1b[<0;${end}m`);
    await term.see(/Copied|Original source/);
    assert.equal(await read(), mode === "after" ? "나다라마바사" : source);
    await term.close();
  });
}

test("Long review: a plain drag copies only the selection through the stubbed clipboard", async (t) => {
  const f = await provider(t);
  const { env, node, read } = await clipboard(f);
  const term = await launch(t, { root: f.root, env }, chatArgs, { node });
  f.behavior.answer = "SELECTME here";
  await term.see(empty);
  await term.enter("drag");
  const grid = (await term.see(/SELECTME here[\s\S]*Type your message/)).split("\n");
  const row = grid.findIndex((l) => l.includes("SELECTME"));
  const x = (grid[row] ?? "").indexOf("SELECTME") + 1;
  term.send(`\x1b[<0;${x};${row + 1}M\x1b[<32;${x + 7};${row + 1}M\x1b[<0;${x + 7};${row + 1}m`);
  await term.see(/Copied/);
  assert.equal(await read(), "SELECTME");
  await term.see(/Copied 8 characters/);
  await term.close();
});

for (const kind of ["code", "paragraph", "korean", "clicks", "failure"]) {
  test(`Source selection: ${kind} uses only the intended source interval`, async (t) => {
    const f = await provider(t);
    const { env, node, read } = await clipboard(f, kind !== "failure");
    const term = await launch(t, { root: f.root, env }, chatArgs, { node, cols: 50, rows: 28 });
    const paragraph =
      kind === "korean"
        ? "Alpha, 오늘은 문장이 길어서 다음 줄로 넘어가도 원래대로 복사한다. END"
        : "Alpha, then beta. The next few words will wrap over several lines without a hard break. END";
    const code = "const first = 1;\n  const indented = 2;";
    f.behavior.answer = kind === "korean" ? paragraph : `${paragraph}\n\n\`\`\`ts\n${code}\n\`\`\``;
    await term.see(empty);
    await term.enter("Example");
    const grid = (
      await term.see(
        kind === "korean" ? /END[\s\S]*Type your message/ : /indented = 2;[\s\S]*Type your message/,
      )
    ).split("\n");
    const point = (str: string, last = false) => {
      const y = grid.findIndex((l) => l.includes(str));
      assert.notEqual(y, -1);
      const row = grid[y] ?? "";
      return { x: visibleWidth(row.slice(0, row.indexOf(str))) + (last ? str.length : 1), y: y + 1 };
    };
    const a = point(kind === "code" ? "const first" : "Alpha");
    const b = kind === "code" ? point("indented = 2;", true) : point("END", true);
    const start = `\x1b[<0;${a.x};${a.y}M`;
    if (kind === "clicks") {
      const end = `\x1b[<0;${a.x};${a.y}m`;
      term.send(`${(start + end).repeat(2)}${start}\x1b[<32;${a.x};${a.y}M${end}`);
      term.send(`${start}\x1b[<32;${a.x + 1};${a.y}M\x1b[<0;${a.x + 1};${a.y}m`);
      await term.enter("after clicks");
      await term.see(/after clicks[\s\S]*indented = 2;[\s\S]*Type your message/);
      await term.close();
      assert.equal(await present(join(f.root, "clipboard.txt")), false);
      return;
    }
    term.send(`${start}\x1b[<32;${b.x};${b.y}M\x1b[<0;${b.x};${b.y}m`);
    if (kind === "failure") {
      await term.see(/Copy failed/);
      assert.doesNotMatch(term.bytes(), /Copied/);
    } else {
      await term.see(/Copied/);
      assert.equal(await read(), kind === "code" ? code : paragraph);
    }
    await term.close();
  });
}

test("Long review: /summary opens the saved text and /compact keeps a recent answer", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  f.behavior.answer = "short";
  await term.enter("short question");
  await term.see(/short[\s\S]*Type your message/);
  await term.enter("/compact");
  await term.see(/Nothing to summarize/);
  assert.equal(f.requests.length, 1);
  f.behavior.answer = `${"가".repeat(6600)}end of long answer`;
  await term.enter("older");
  await term.see(/end of long answer[\s\S]*Type your message/);
  f.behavior.answer = "KEEP_RECENT";
  await term.enter("recent");
  await term.see(/KEEP_RECENT[\s\S]*Type your message/);
  f.behavior.answer = "SAVED_MEMORY";
  await term.enter("/compact");
  await term.see(/turns summarized/);
  await term.enter("/summary");
  await term.see(/Earlier messages summarized[\s\S]*SAVED_MEMORY/);
  assert.equal(f.requests.length, 4);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /KEEP_RECENT/);
  await term.close();
});

test("Long review: New output appears above a draft while scrolled away and typing follows", async (t) => {
  const opts: { replyGate?: Promise<void> } = {};
  const f = await provider(t, opts);
  const term = await launch(t, f, chatArgs, { rows: 18 });
  await term.see(empty);
  f.behavior.answer = `${"text ".repeat(460)}THE_END`;
  await term.enter("first");
  await term.see(/THE_END[\s\S]*Type your message/);
  const gate = Promise.withResolvers<void>();
  opts.replyGate = gate.promise;
  f.behavior.answer = "NEW_TEXT";
  try {
    await term.enter("next");
    await term.see(/Waiting for fixture/);
    term.send("\x1b[H");
    await term.see(/› first/);
  } finally {
    gate.resolve();
  }
  await term.see(/New output/);
  term.send("z");
  assert.doesNotMatch(await term.see(/NEW_TEXT[\s\S]*› z/), /New output/);
  await term.close();
});

test("Long review: details and resizing retain the visible turn and find respects hard breaks", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs, { cols: 120, rows: 19 });
  await term.see(empty);
  f.behavior.answer = "see the\nnext line";
  await term.enter("Beginning");
  await term.see(/next line[\s\S]*Type your message/);
  f.behavior.answer = Array.from({ length: 120 }, (_, i) => `pasted ${i}`).join("\n");
  await term.enter("Folded here");
  await term.see(/\+117 lines[\s\S]*Type your message/);
  for (let i = 1; i <= 6; i++) {
    f.behavior.answer = `Answer ${i} ${"phrase ".repeat(35)}done ${i}`;
    await term.enter(`prompt ${i}`);
    await term.see(new RegExp(`done ${i}[\\s\\S]*Type your message`));
  }
  term.send("\x1b[H");
  await term.see(/Beginning[\s\S]*Folded here/);
  term.send("\x1b[<65;5;3M\x1b[<65;5;3M");
  await term.see(/^.*Folded here/m);
  term.send("\x0f");
  await term.see(/pasted 5/);
  term.send("\x0f");
  await term.see(/\+117 lines/);
  await term.resize(50);
  await term.see(/Folded here[\s\S]*\+117 lines/);
  await term.enter("/find thenext");
  await term.see(/0 of 0/);
  term.send("\x1b");
  await term.see(/done 6[\s\S]*Type your message/);
  await term.close();
});

test("Long review: incoming matches leave the current result and number in place", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs, { rows: 18 });
  await term.see(empty);
  for (let i = 1; i <= 4; i++) {
    f.behavior.answer = `needle ${i}`;
    await term.enter(`prompt ${i}`);
    await term.see(new RegExp(`needle ${i}[\\s\\S]*Type your message`));
  }
  f.behavior.mode = "partial";
  f.behavior.pieces = ["still writing "];
  await term.enter("next");
  await term.see(/still writing/);
  term.send("\x06");
  await term.see(/Find:/);
  term.send("needle");
  await term.see(/1 of 4/);
  term.send("\r");
  const before = await term.see(/needle 3[\s\S]*2 of 4/);
  f.behavior.stream("needle 5 ");
  const after = await term.see(/2 of 5/);
  assert.equal(after.indexOf("needle 3"), before.indexOf("needle 3"));
  term.send("\r");
  await term.see(/needle 2[\s\S]*3 of 5/);
  term.send("\x1b");
  await term.see(/needle 5[\s\S]*Queue a message/);
  await term.close();
});

test("/copy puts the exact Markdown of the last completed answer on the clipboard, in the main and side chat", async (t) => {
  const f = await provider(t);
  const board = await clipboard(f);
  const { env, node } = board;
  const term = await launch(t, { root: f.root, env }, chatArgs, { node, cols: 50 });
  await term.see(empty);
  await term.enter("/copy");
  await term.see(/Nothing to copy yet/);
  assert.equal(await present(join(f.root, "clipboard.txt")), false);
  const first = `## 결과\n\n- **굵게** and \x60code\x60 ${"long line ".repeat(12)}end\n\n\x60\x60\x60ts\nconst a = 1;\n\x60\x60\x60`;
  f.behavior.answer = first;
  await term.enter("Main question");
  await term.see(/const a = 1;[\s\S]*Type your message/);
  await term.enter("/copy");
  await term.see(/Copied the last answer/);
  assert.equal(await board.read(), first);

  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  f.behavior.mode = "stall";
  await term.enter("Stalled question");
  await started.promise;
  f.behavior.mode = "answer";
  f.behavior.answer = "*Side* answer";
  await term.enter("/btw Side question");
  await term.see(/Side answer[\s\S]*Ask on the side/);
  await term.enter("/copy");
  await term.see(/Copied the last answer/);
  assert.equal(await board.read(), "*Side* answer");
  term.send("\x1b");
  await term.see(/Queue a message/);
  await term.enter("/copy");
  await term.see(/Copied the last answer[\s\S]*Queue a message/);
  assert.equal(await board.read(), first);
  term.send("\x1b");
  await term.see(/Stopped[\s\S]*Type your message/);
  term.send(up);
  await term.see(/│ › Side question/);
  term.send(up);
  await term.see(/│ › Stalled/);
  term.send("\x03");
  await term.see(empty);
  assert.equal(f.requests.length, 3);
  await term.close();
  const [saved] = await sessions(f.ws, AbortSignal.timeout(5000));
  assert.ok(saved);
  assert.doesNotMatch(await readFile(saved.path, "utf8"), /\/copy/);
});

test("/copy leaves out citation footers, also in a reopened chat", async (t) => {
  const f = await provider(t);
  const board = await clipboard(f);
  const { env, node } = board;
  f.behavior.mode = "search-read";
  f.behavior.answer = "**Retrieval** uses intervals [1].";
  const term = await launch(t, { root: f.root, env }, chatArgs, { node });
  await term.see(empty);
  await term.enter("Find retrieval");
  await term.see(/uses intervals[\s\S]*Learning[\s\S]*Type your message/);
  await term.close();
  const next = await launch(t, { root: f.root, env }, ["-c", "--lang", "ko"], { node });
  await next.see(/uses intervals[\s\S]*Learning/);
  await next.enter("/copy");
  await next.see(/마지막 답변을 복사했습니다/);
  await next.close();
  assert.equal(await board.read(), f.behavior.answer);
  assert.equal(f.requests.length, 3);
});

for (const [name, works, extra, expected] of [
  ["reports a clipboard failure", false, {}, /Copy failed[\s\S]*Clipboard unavailable/],
  [
    "does not claim success over SSH, where the terminal may ignore it",
    true,
    { SSH_TTY: "/dev/stub" },
    /Asked your terminal to copy[\s\S]*Paste to check/,
  ],
] as const)
  test(`/copy ${name}`, async (t) => {
    const f = await provider(t);
    const { env, node } = await clipboard(f, works);
    f.behavior.answer = "Harbor ready";
    const term = await launch(t, { root: f.root, env: { ...env, ...extra } }, chatArgs, { node });
    await term.see(empty);
    await term.enter("Question");
    await term.see(/Harbor ready[\s\S]*Type your message/);
    await term.enter("/copy");
    assert.doesNotMatch(await term.see(expected), /Copied/);
    await term.close();
    assert.equal(f.requests.length, 1);
  });

test("/copy takes the result on screen, and the chat answer once the result is closed", async (t) => {
  const f = await provider(t);
  const board = await clipboard(f);
  const { env, node } = board;
  const term = await launch(t, { root: f.root, env }, chatArgs, { node });
  await term.see(empty);
  f.behavior.answer = "Chat **answer**";
  await term.enter("Question");
  await term.see(/Chat answer[\s\S]*Type your message/);
  for (const command of ["/ask", "/compose"]) {
    f.behavior.answer = `Result of **${command}** [1]`;
    await term.enter(`${command} retrieval`);
    await term.see(new RegExp(`Result of ${command}[\\s\\S]*Learning`));
    await term.enter("/copy");
    await term.see(/Copied the last answer/);
    assert.equal(await board.read(), f.behavior.answer);
  }
  f.behavior.mode = "expired";
  await term.enter("/ask retrieval");
  await term.see(/401|sign in/i);
  await term.enter("/copy");
  await term.see(/Nothing to copy yet/);
  await term.enter("/home");
  await term.see(/Chat answer[\s\S]*Type your message/);
  await term.enter("/copy");
  await term.see(/Copied the last answer/);
  assert.equal(await board.read(), "Chat **answer**");
  await term.enter("/help");
  await term.see(/Commands/);
  await term.enter("/copy");
  await term.see(/Copied the last chat answer/);
  assert.equal(await board.read(), "Chat **answer**");
  await term.close();
});

test("/copy between clearing text and /new still carries the cleared text over", async (t) => {
  const f = await provider(t);
  const { env, node } = await clipboard(f);
  const term = await launch(t, { root: f.root, env }, chatArgs, { node });
  await term.see(empty);
  term.send("Harbor draft");
  await term.see(draftText);
  term.send("\x03");
  await term.see(empty);
  await term.enter("/copy");
  await term.see(/Nothing to copy yet/);
  await term.enter("/new");
  await term.see(draftText);
  term.send("\x03");
  await term.close();
});

test("/copy over SSH says so when an answer is too long for the terminal", async (t) => {
  const f = await provider(t);
  const board = await clipboard(f);
  const { env, node } = board;
  f.behavior.answer = "long words ".repeat(7000).trim();
  const ssh = { ...env, SSH_TTY: "/dev/stub" };
  const term = await launch(t, { root: f.root, env: ssh }, chatArgs, { node });
  await term.see(empty);
  await term.enter("Question");
  await term.see(/long words[\s\S]*Type your message/);
  await term.enter("/copy");
  assert.doesNotMatch(await term.see(/Too long for your terminal/), /Asked/);
  assert.equal(await board.read(), f.behavior.answer);
  await term.close();
});

const harbor = {
  "Work/Plan.md": "# Harbor plan\n\nSee [[Work/Detail]].",
  "Work/Detail.md": "# Quiet detail\n\nLINKED_MARK",
  "Work/Hidden.md": "# Harbor hidden\n\nHIDDEN_MARK",
  "Home/Diary.md": "# Harbor diary\n\n항구에서 직접 쓴 문장입니다. DIARY_MARK",
};

test("Help names every command in both languages, and new pages stay within narrow widths", () => {
  for (const t of [(ko: string) => ko, (_: string, en: string) => en]) {
    const page = help(t);
    for (const { name } of commands(t)) assert.ok(page.text?.includes(`\x60/${name}`), name);
  }
  const korean = (ko: string) => ko;
  const literal: Page = {
    title: "저장 미리보기",
    warning: "확인되지 않은 인용이 있어 저장할 수 없습니다. ".repeat(4),
    blocks: [
      { label: "사용자 발화", lines: [`${"한국어 문장 ".repeat(40)}\n    들여쓴 줄\n\t탭 줄`] },
      { label: "삭제", mark: "-", lines: ["가".repeat(200)] },
      { label: "빈 구역", lines: [] },
    ],
    rows: [{ label: `Work/${"긴이름".repeat(40)}.md`, detail: "ata 밖에서 바뀜  ·  정상" }],
    select: ["/read Work/x.md"],
  };
  const pages = [
    help(korean),
    heldPage({ error: "Draft held", status: "held", draftId: "0".repeat(36) }, korean),
    heldPage(
      { error: "Publication interrupted", status: "partial", operationId: "1".repeat(36) },
      korean,
    ),
    literal,
  ];
  for (const w of [24, 36, 44, 52, 80, 132])
    for (const level of [0, 3] as const)
      for (const page of pages)
        for (const line of show(page, w, palette(false, level), korean))
          assert.ok(visibleWidth(line) <= w, `${w}: ${line}`);
  const shown = show(literal, 44, palette(false, 0), korean).join("\n");
  assert.match(shown, /│ {5}들여쓴 줄/);
  assert.match(shown, /\[1\] {2}Work\//);
  assert.doesNotMatch(shown, /…/);
});

for (const cols of [44, 80])
  test(`Project choice, pins, exclusions and a style example limit search and read at ${cols} columns`, async (t) => {
    const f = await fixture(t);
    await notes(f.ws, harbor);
    const inputs: string[] = [];
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { input } = JSON.parse(raw) as { input: string[] };
      inputs.push(...input);
      const data = input.map((value, index) => ({
        index,
        embedding: /LINKED_MARK|submarine/.test(value) ? [1, 0] : [0, 1],
      }));
      res.end(JSON.stringify({ data }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const embedding = {
      version: 1,
      endpoint: `http://127.0.0.1:${address.port}/v1/embeddings`,
      model: "local",
      dimensions: 2,
    };
    const term = await launch(t, f, ["--lang", "ko"], { cols });
    await term.see(ready);
    await term.enter("/project");
    await term.see(done(/아직 프로젝트가 없습니다/));
    await term.enter("/pin Work/Plan.md");
    await term.see(said("먼저 /project 로 프로젝트를 고르세요"));
    await term.enter("/project create alpha | Work");
    await term.see(done(/프로젝트를 만들었습니다[\s\S]*폴더\s+│ Work/));
    await term.enter("/project");
    await term.see(/프로젝트 선택[\s\S]*→ 프로젝트 없음[\s\S]*alpha/);
    await term.accept("alpha");
    await term.see(done(/프로젝트 alpha · 새 대화를 시작합니다[\s\S]*alpha · vault/));

    await term.enter("/search harbor");
    const whole = await term.see(done(/3 결과 {2}· {2}키워드 \+ 링크/));
    assert.match(whole, /Quiet detail/);
    assert.match(whole, /Harbor plan/);
    assert.doesNotMatch(whole, /Harbor diary/);
    const hidden = /\[(\d)\]\s+Harbor hidden/.exec(whole)?.[1];
    assert.ok(hidden);
    await term.enter(`/exclude ${hidden}`);
    await term.see(done(/제외\s+│ Work\/Hidden\.md/));
    await term.enter("/search harbor");
    assert.doesNotMatch(await term.see(done(/2 결과/)), /Harbor hidden|Harbor diary/);
    await term.enter("/search --mode lexical harbor");
    const lexical = await term.see(done(/1 결과 {2}· {2}키워드\s*\n/));
    assert.match(lexical, /Harbor plan/);
    assert.doesNotMatch(lexical, /Quiet detail|링크/);
    await term.enter("/search --mode graph harbor");
    const graph = await term.see(done(/1 결과[\s\S]*Quiet detail/));
    assert.doesNotMatch(graph, /Harbor plan/);
    await term.enter("/search --mode semantic submarine");
    await term.see(/embedding\.json/);
    assert.equal(inputs.length, 0);
    await writeFile(join(f.ws.state, "embedding.json"), JSON.stringify(embedding), { mode: 0o600 });
    await term.enter("/search --mode semantic submarine");
    await term.see(done(/· {2}의미[\s\S]*\[1\]\s+Quiet detail/));
    assert.ok(inputs.some((value) => value.includes("LINKED_MARK")));
    assert.doesNotMatch(inputs.join("\n"), /HIDDEN_MARK|DIARY_MARK/);
    const sent = inputs.length;
    await term.enter("/search --mode hybrid harbor");
    await term.see(done(/2 결과 {2}· {2}키워드 \+ 링크/));
    assert.equal(inputs.length, sent);
    await term.enter("/search --mode magic harbor");
    await term.see(said("검색 방식은 lexical, semantic, graph, hybrid"));

    await term.enter("/read Home/Diary.md");
    await term.see(said("허용 범위 밖입니다"));
    await term.enter("/pin Home/Diary.md --line 3");
    await term.see(done(/고정한 근거\s+│ Home\/Diary\.md:3/));
    await term.enter("/read Home/Diary.md");
    await term.see(done(/항구에서 직접 쓴 문장입니다/));
    await term.enter("/search --mode lexical DIARY_MARK");
    await term.see(done(/\[1\]\s+Harbor diary/));
    await term.enter("/style 1");
    await term.see(done(/문체 예문\s+│ Home\/Diary\.md:3/));
    await term.enter("/style");
    await term.see(done(/문체 예문\s+alpha\s+· {4}Home\/Diary\.md:3/));
    const saved = await loadProject(f.ws, "alpha");
    assert.deepEqual(saved.exclude, [{ path: "Work/Hidden.md" }]);
    assert.deepEqual(saved.pin, [{ path: "Home/Diary.md", line: 3 }]);
    assert.deepEqual(
      saved.style.map(({ path, line, end }) => ({ path, line, end })),
      [{ path: "Home/Diary.md", line: 3, end: 3 }],
    );

    await term.enter("/project off");
    assert.doesNotMatch(await term.see(done(/프로젝트 없음 · 새 대화를 시작합니다/)), /alpha · vault/);
    await term.enter("/search harbor");
    await term.see(done(/4 결과/));
    await term.close();
    assert.deepEqual(await tree(f.ws.vault), [...Object.keys(harbor), "Home", "Work"].sort());
  });

test("Switching projects opens a new chat, and an earlier chat reopens only in its own project", async (t) => {
  const f = await provider(t);
  await notes(f.ws, {
    "Work/Plan.md": "# Harbor plan\n\nWORK_MARK",
    "Home/Diary.md": "# Harbor diary\n\nHOME_MARK",
  });
  await createProject(f.ws, "alpha", ["Work"]);
  await createProject(f.ws, "beta", ["Home"]);
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"]);
  await term.see(ready);
  await term.enter("/project alpha");
  await term.see(done(/프로젝트 alpha · 새 대화를 시작합니다/));
  f.behavior.answer = "알파 답변";
  await term.enter("알파 질문");
  await term.see(done(/알파 답변/));
  const alpha = (await sessions(f.ws, AbortSignal.timeout(5000)))[0];
  assert.ok(alpha);
  await term.enter("/project beta");
  const fresh = await term.see(done(/프로젝트 beta · 새 대화를 시작합니다[\s\S]*beta · vault/));
  assert.doesNotMatch(fresh, /알파/);
  await term.enter("/search harbor");
  assert.doesNotMatch(await term.see(done(/1 결과[\s\S]*Harbor diary/)), /Harbor plan/);
  await term.enter("/home");
  await term.see(/Ataraxia/);
  f.behavior.answer = "베타 답변";
  await term.enter("베타 질문");
  await term.see(done(/베타 답변/));
  assert.equal(f.requests.length, 2);
  assert.doesNotMatch(JSON.stringify(f.requests[1]), /알파/);

  term.send("\x12");
  assert.doesNotMatch(await term.see(/대화 이어가기[\s\S]*베타 질문/), /알파/);
  term.send("알파");
  await term.see(/일치하는 항목이 없습니다/);
  term.send("\x1b");
  await term.see(done(/베타 답변/));
  await term.enter(`/sessions ${alpha.id}`);
  assert.match(await term.see(done(said("다른 프로젝트의 대화입니다"))), /베타 답변/);
  await term.enter("/project alpha");
  await term.see(done(/프로젝트 alpha · 새 대화를 시작합니다/));
  term.send("\x12");
  await term.see(/대화 이어가기[\s\S]*알파 질문/);
  term.send("알파");
  await term.see(/→ 알파 질문/);
  term.send("\r");
  assert.doesNotMatch(await term.see(done(/알파 답변/)), /베타/);
  assert.equal(f.requests.length, 2);
  await term.close();
});

test("A paired code folder selects its project at launch, and --no-project ignores it", async (t) => {
  const f = await fixture(t);
  await notes(f.ws, harbor);
  await createProject(f.ws, "alpha", ["Work"]);
  const code = join(f.root, "code");
  await mkdir(code);
  await editProject(f.ws, "alpha", { action: "pair", folder: code });
  const paired = await launch(t, f, ["--lang", "ko"], { cols: 44, cwd: code });
  await paired.see(/이 폴더와 연결된 프로젝트 alpha[\s\S]*alpha · vault/);
  await paired.enter("/search harbor");
  assert.doesNotMatch(await paired.see(done(/3 결과/)), /Harbor diary/);
  await paired.close();
  const plain = await launch(t, f, ["--no-project", "--lang", "ko"], { cols: 44, cwd: code });
  assert.doesNotMatch(await plain.see(ready), /alpha/);
  await plain.enter("/search harbor");
  await plain.see(done(/4 결과/));
  await plain.close();
});

// Preload for the child process: the project file is removed while the terminal module loads,
// which is after cli.ts has checked that the project opens.
const vanishing = (file: string) => `
import { rmSync } from "node:fs";
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, next) {
    if (url.endsWith("/src/terminal/app.ts")) rmSync(${JSON.stringify(file)});
    return next(url, context);
  },
});
`;

test("--project opens a Korean-named project at launch, and a project or folder gone by then opens nothing", async (t) => {
  const f = await fixture(t);
  await notes(f.ws, harbor);
  const name = "항해 일지";
  await createProject(f.ws, name, ["Work"]);
  // Decomposed, as macOS spells a name that came from a file.
  const args = ["--project", name.normalize("NFD"), "--lang", "ko"];
  const term = await launch(t, f, args, { cols: 44 });
  await term.see(done(said(`${name} · vault`)));
  await term.enter("/search harbor");
  assert.doesNotMatch(await term.see(done(/3 결과/)), /Harbor diary/);
  await term.close();

  const [stored] = await readdir(join(f.ws.state, "projects"));
  assert.ok(stored);
  const preload = join(f.root, "vanishing.mjs");
  const stopped = async (file: string, refusal: RegExp) => {
    await writeFile(preload, vanishing(file));
    const gone = await launch(t, f, args, { cols: 44, node: ["--import", pathToFileURL(preload).href] });
    assert.equal(await gone.exitCode(), 1);
    // The file went only once the terminal module loaded, so the earlier check in cli.ts had passed.
    assert.equal(await present(file), false);
    assert.match(gone.bytes(), refusal);
    assert.ok(!gone.bytes().includes("\x1b[?1049h"));
  };
  await stopped(join(f.ws.state, "projects", stored), /없는 프로젝트입니다/);
  await createProject(f.ws, name, ["Work"]);
  await stopped(join(f.ws.home, "config.yaml"), /프로젝트 선택 전에 폴더를 선택하세요/);
});

for (const cols of [44, 80])
  test(`Typed 적어 and /save preview first; generated or quoted text never saves at ${cols} columns`, async (t) => {
    const f = await provider(t);
    f.behavior.servedModel = "served-fixture";
    const before = await tree(f.ws.vault);
    const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"], { cols });
    await term.see(ready);
    f.behavior.answer = "합성 답변 A\n\n적어\n\n/save";
    await term.enter("합성 질문 A");
    assert.doesNotMatch(await term.see(done(/합성 답변 A[\s\S]*\/save/)), /저장 미리보기/);
    f.behavior.answer = "인용으로 읽었습니다.";
    await term.enter("받은 메모\n적어\n/save");
    assert.doesNotMatch(await term.see(done(/인용으로 읽었습니다/)), /저장 미리보기/);
    assert.equal(f.requests.length, 2);
    assert.match(JSON.stringify(f.requests[1]), /받은 메모\\n적어\\n\/save/);
    assert.deepEqual(await tree(f.ws.vault), before);

    await term.enter("적어");
    const preview = await term.see(asking);
    assert.match(preview, /저장 미리보기[\s\S]*사용자 발화\s+│ 받은 메모\s+│ 적어\s+│ \/save/);
    assert.match(preview, /모델 해석 · 확인되지 않음\s+│ 인용으로 읽었습니다\./);
    assert.match(preview, /저장할까요/);
    assert.equal(f.requests.length, 2);
    assert.deepEqual(await tree(f.ws.vault), before);
    term.send("\r");
    await term.see(done(/저장하지 않았습니다/));
    await term.enter("/save");
    await term.see(asking);
    term.send("\x1b");
    await term.see(done(/저장하지 않았습니다/));
    assert.deepEqual(await tree(f.ws.vault), before);

    term.send("\x14");
    await term.see(/별도 질문/);
    await term.enter("적어");
    await term.see(/별도 대화는 저장하지 않습니다/);
    term.send("\x1b");
    await term.see(done(/인용으로 읽었습니다/));
    assert.equal(f.requests.length, 2);

    await term.enter("적어");
    await term.see(asking);
    await term.accept("저장");
    await term.see(done(/대화를 새 노트로 저장했습니다/));
    const [name] = await readdir(join(f.ws.vault, "Sources"));
    assert.ok(name);
    const path = `Sources/${name}`;
    const note = await readNote(f.ws, path);
    assert.equal(note.meta.model, "served-fixture");
    assert.equal(note.meta.authorship, "mixed");
    assert.equal(note.meta.protected, true);
    const stored = await text(f.ws, path);
    assert.ok(stored.includes("받은 메모\n적어\n/save"));
    assert.ok(stored.includes("인용으로 읽었습니다."));
    const kept = await tree(f.ws.vault);

    await term.enter(`/edit ${path} --allow-body | 바꾼 본문`);
    await term.see(said("보호된 문장이 바뀝니다"));
    assert.equal(await text(f.ws, path), stored);
    await term.enter("/save");
    await term.see(said("저장할 완료 답변이 화면에 없습니다"));
    await term.enter("/home");
    await term.see(done(/인용으로 읽었습니다/));
    await term.enter("/save");
    await term.see(asking);
    await term.accept("저장");
    const again = await term.see(done(/보류했습니다\. 노트는 바뀌지 않았습니다/));
    assert.doesNotMatch(again, /저장했습니다|보관했습니다/);
    assert.deepEqual(await tree(f.ws.vault), kept);

    await term.enter("/home");
    await term.see(done(/인용으로 읽었습니다/));
    term.send("\x0f");
    const expanded = await term.see(/\/save [0-9a-f]{6,}[\s\S]*\/save [0-9a-f]{6,}/);
    const [first] = [...expanded.matchAll(/\/save ([0-9a-f]{6,})/g)].map((match) => match[1]);
    term.send("\x0f");
    await term.enter(`/save ${first}`);
    assert.match(await term.see(asking), /사용자 발화\s+│ 합성 질문 A/);
    term.send("\r");
    await term.see(done(/저장하지 않았습니다/));
    await term.enter("/save 00000000");
    await term.see(said("완료된 턴의 ID를 그대로 입력하세요"));

    const started = Promise.withResolvers<void>();
    f.behavior.onStart = started.resolve;
    f.behavior.mode = "stall";
    await term.enter("기다리는 질문");
    await bounded(started.promise, () => "The provider received no request");
    await term.enter("적어");
    await term.see(/응답을 기다리거나 Esc 로 중단하세요[\s\S]*│ › 다음 메시지 입력/);
    term.send(up);
    await term.see(/│ › 적어/);
    term.send("\x1b");
    await term.see(/중단했습니다/);
    assert.equal(f.requests.length, 3);
    assert.doesNotMatch(JSON.stringify(f.requests[2]?.messages.at(-1)), /적어/);
    assert.deepEqual(await tree(f.ws.vault), kept);
    await term.close();
  });

test("A /compose result saves with its verified quotation, and an unverified one cannot be confirmed", async (t) => {
  const f = await provider(t);
  f.behavior.servedModel = "served-compose";
  const quote = "Retrieval tests use spaced intervals.";
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"]);
  await term.see(ready);
  f.behavior.answer = `“${quote}” [1] 모델의 해석입니다.`;
  await term.enter("/compose retrieval");
  await term.see(/모델의 해석입니다[\s\S]*\/save 로 저장 미리보기/);
  await term.enter("/save");
  const preview = await term.see(asking);
  assert.match(
    preview,
    /확인한 출처 인용\s+│ \[1\] Evidence\.md:3\s+│ sha256 [0-9a-f]{16}…\s+│ Retrieval tests use spaced/,
  );
  assert.match(preview, /모델 해석 · 확인되지 않음/);
  await term.accept("저장");
  await term.see(done(/대화를 새 노트로 저장했습니다/));
  const [name] = await readdir(join(f.ws.vault, "Sources"));
  assert.equal((await readNote(f.ws, `Sources/${name}`)).meta.model, "served-compose");
  const kept = await tree(f.ws.vault);

  f.behavior.answer = "“지어낸 인용” [1]";
  await term.enter("/compose retrieval");
  await term.see(/지어낸 인용[\s\S]*\/save 로 저장 미리보기/);
  await term.enter("/save");
  const refused = await term.see(
    done(/저장 미리보기\s+확인되지 않은 인용·링크나 모델 정보가 있어\s+저장할 수 없습니다/),
  );
  assert.doesNotMatch(refused, /저장할까요|→ 취소/);
  await term.enter("/help");
  await term.see(done(/명령어/));
  await term.enter("/save");
  await term.see(said("저장할 완료 답변이 화면에 없습니다"));
  assert.deepEqual(await tree(f.ws.vault), kept);
  await term.close();
});

test("The save preview names the served model, equal to the requested one or not, and cannot be confirmed without one", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, ["--model", "fixture/fixture", "--lang", "ko"]);
  await term.see(ready);
  f.behavior.answer = "같은 모델의 답변";
  await term.enter("합성 질문 A");
  await term.see(done(/같은 모델의 답변/));
  await term.enter("/save");
  assert.match(await term.see(asking), /모델 fixture\s+·\s+추론 강도/);
  await term.accept("저장");
  await term.see(done(/대화를 새 노트로 저장했습니다/));
  const [name] = await readdir(join(f.ws.vault, "Sources"));
  assert.equal((await readNote(f.ws, `Sources/${name}`)).meta.model, "fixture");
  const kept = await tree(f.ws.vault);

  f.behavior.servedModel = "other";
  f.behavior.answer = "다른 모델의 답변";
  await term.enter("/home");
  await term.see(done(/같은 모델의 답변/));
  await term.enter("합성 질문 B");
  await term.see(done(/다른 모델의 답변/));
  await term.enter("/save");
  const differs = await term.see(asking);
  assert.match(differs, /모델 other\s+·\s+추론 강도/);
  assert.doesNotMatch(differs, /모델 fixture/);
  term.send("\r");
  await term.see(done(/저장하지 않았습니다/));

  Reflect.deleteProperty(f.behavior, "servedModel");
  f.behavior.answer = "모델을 밝히지 않은 답변";
  await term.enter("합성 질문 C");
  await term.see(done(/모델을 밝히지 않은 답변/));
  await term.enter("/save");
  const refused = await term.see(done(/저장할 수 없습니다[\s\S]*모델 확인 불가/));
  assert.doesNotMatch(refused, /저장할까요|→ 취소|모델 (fixture|other)/);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(await tree(f.ws.vault), kept);
  await term.close();
});

for (const cols of [44, 80])
  test(`Edit, versions and restore write only a confirmed, current preview at ${cols} columns`, async (t) => {
    const f = await fixture(t);
    const before = "---\nstatus: open\n---\n본문 첫 줄\r\n";
    const after = before.replace("open", "done");
    await notes(f.ws, { "Work/Note.md": before, "Work/Plain.md": "plain", "Home/Diary.md": "일기" });
    await createProject(f.ws, "alpha", ["Work"]);
    const next = join(f.root, "next.md");
    await writeFile(next, after);
    const edit = `/edit Work/Note.md --file ${next}`;
    const term = await launch(t, f, ["--lang", "ko"], { cols });
    await term.see(ready);

    await term.enter(edit);
    const preview = await term.see(asking);
    assert.match(preview, /수정 미리보기[\s\S]*- status: open[\s\S]*\+ status: done[\s\S]*적용할까요/);
    term.send("\r");
    await term.see(done(/취소했습니다\. 노트는 그대로입니다/));
    assert.equal(await text(f.ws, "Work/Note.md"), before);
    await term.enter("/versions");
    await term.see(done(/기록한 변경이 없습니다/));

    await term.enter(edit);
    await term.see(asking);
    const elsewhere = before.replace("open", "elsewhere");
    await writeFile(join(f.ws.vault, "Work/Note.md"), elsewhere);
    await term.accept("적용");
    await term.see(done(said("미리보기 뒤에 노트가 바뀌어 적용하지 않았습니다")));
    assert.equal(await text(f.ws, "Work/Note.md"), elsewhere);
    await writeFile(join(f.ws.vault, "Work/Note.md"), before);

    await term.enter(edit);
    await term.see(asking);
    await term.accept("적용");
    await term.see(done(/노트를 수정했습니다/));
    assert.equal(await text(f.ws, "Work/Note.md"), after);
    await term.enter("/versions");
    await term.see(done(/\[1\]\s+Work\/Note\.md[\s\S]*수정 {2}· {2}적용됨/));
    await term.enter("1");
    const undo = await term.see(asking);
    assert.match(undo, /되돌리기 미리보기[\s\S]*- status: done[\s\S]*\+ status: open[\s\S]*되돌릴까요/);
    await term.accept("되돌리기");
    await term.see(done(/이전 내용으로 되돌렸습니다/));
    assert.equal(await text(f.ws, "Work/Note.md"), before);
    await term.enter("/versions");
    await term.see(done(/\[2\]\s+Work\/Note\.md/));
    await term.enter("/restore 2");
    await term.see(done(said("그 뒤에 수정된 노트라 되돌리지 않았습니다")));
    assert.equal(await text(f.ws, "Work/Note.md"), before);

    await term.enter("/edit Work/Plain.md | plain and more");
    await term.see(said("본문 변경을 허용하지 않았거나"));
    assert.equal(await text(f.ws, "Work/Plain.md"), "plain");
    await term.enter("/edit Work/Plain.md --allow-body |  두 칸 들여쓴 본문  ");
    await term.see(asking);
    await term.accept("적용");
    await term.see(done(/노트를 수정했습니다/));
    assert.equal(await text(f.ws, "Work/Plain.md"), " 두 칸 들여쓴 본문  ");

    await term.enter("/note 지울 기록 |  지울 원문  ");
    const kept = await term.see(done(/원문을 보관했습니다/));
    assert.doesNotMatch(kept, /보류/);
    const [name] = await readdir(join(f.ws.vault, "Sources"));
    const created = `Sources/${name}`;
    assert.ok((await text(f.ws, created)).includes("## Source\n 지울 원문  \n"));
    await term.enter(`/versions ${created}`);
    await term.see(done(/\[1\][\s\S]*생성 {2}· {2}적용됨/));
    await term.enter("/restore 1");
    assert.match(await term.see(asking), /삭제 미리보기[\s\S]*이 노트 파일을 삭제합니다/);
    await term.accept("되돌리기");
    await term.see(/삭제할까요\?[\s\S]*→ 취소[\s\S]*Enter 확인/);
    term.send("\r");
    await term.see(done(/취소했습니다\. 노트는 그대로입니다/));
    assert.ok(await present(join(f.ws.vault, created)));
    await term.enter("/restore 1");
    await term.see(asking);
    await term.accept("되돌리기");
    await term.see(/삭제할까요\?[\s\S]*→ 취소[\s\S]*Enter 확인/);
    await term.accept("삭제");
    await term.see(done(/노트를 삭제했습니다/));
    assert.equal(await present(join(f.ws.vault, created)), false);

    await term.enter("/project alpha");
    await term.see(done(/프로젝트 alpha · 새 대화를 시작합니다/));
    await term.enter("/edit Home/Diary.md --allow-body | 바꾼 일기");
    await term.see(said("이 프로젝트에서 허용하지 않은 경로입니다"));
    assert.equal(await text(f.ws, "Home/Diary.md"), "일기");
    await term.enter("/note 범위 밖 기록 | 원문");
    assert.doesNotMatch(
      await term.see(said("이 프로젝트에서 허용하지 않은 경로입니다")),
      /보관했습니다/,
    );
    assert.deepEqual(await readdir(join(f.ws.vault, "Sources")), []);
    await term.close();
  });

test("A held draft survives a restart, is never shown as saved, and its outside edit is reported", async (t) => {
  const f = await fixture(t);
  const template = { folder: "Raw", type: "article", tags: ["reading"], requireStatus: true };
  await writeFile(
    join(f.ws.state, "policy.json"),
    JSON.stringify({ version: 1, capture: { mode: "ataraxia", templates: { article: template } } }),
    { mode: 0o600 },
  );
  const first = await launch(t, f, ["--lang", "ko"], { cols: 44 });
  await first.see(ready);
  await first.enter("/note 합성 제목 |  원문 본문  ");
  const held = await first.see(
    done(/보류했습니다\. 노트는 바뀌지 않았습니다[\s\S]*\/drafts show [0-9a-f]{8}/),
  );
  assert.doesNotMatch(held, /보관했습니다|저장했습니다|발행했습니다/);
  assert.deepEqual(await readdir(f.ws.vault), []);
  await first.close();

  const term = await launch(t, f, ["--lang", "ko"], { cols: 44 });
  await term.see(ready);
  await term.enter("/drafts");
  await term.see(done(/보류한 초안[\s\S]*\[1\]\s+합성 제목\s+보관 대기/));
  await term.enter("1");
  await term.see(done(/합성 제목[\s\S]*원문\s+│ {2}원문 본문/));
  const facts = { created_by: "user", authorship: "user", description: "합성 설명", status: "new" };
  const recover = `/drafts recover 1 --fields ${JSON.stringify(facts)}`;
  await term.enter(recover);
  assert.match(await term.see(asking), /속성\s+│ created_by: user[\s\S]*│ status: new[\s\S]*발행할까요/);
  term.send("\r");
  await term.see(done(/발행하지 않았습니다/));
  assert.deepEqual(await readdir(f.ws.vault), []);
  await term.enter("/drafts");
  await term.see(done(/\[1\]\s+합성 제목/));
  await term.enter(recover);
  await term.see(asking);
  await term.accept("발행");
  await term.see(done(/초안을 노트로 발행했습니다/));
  const [name] = await readdir(join(f.ws.vault, "Raw"));
  const path = `Raw/${name}`;
  const published = await text(f.ws, path);
  assert.match(published, /status: new/);
  assert.ok(published.endsWith("\n\n 원문 본문  \n"));
  await term.enter("/drafts");
  await term.see(done(/보류한 초안이 없습니다/));

  const baseline = join(f.ws.state, "note-audit.json");
  await fileState(f.ws.state, async () =>
    Object.hasOwn(JSON.parse(await readFile(baseline, "utf8")), path) ? true : undefined,
  );
  await writeFile(join(f.ws.vault, path), `${published}\n밖에서 덧붙인 줄\n`);
  await term.see(/ata 밖에서 바뀐 노트 1개 · \/audit/);
  await term.enter("/audit");
  const report = await term.see(done(/변경 점검[\s\S]*\[1\]\s+Raw\/[\s\S]*ata 밖에서 바뀜/));
  assert.doesNotMatch(report, /밖에서 바뀐 노트 1개/);
  assert.equal(await text(f.ws, path), `${published}\n밖에서 덧붙인 줄\n`);
  await term.close();
});

test("Without a capture policy nothing watches the folder, and /audit reports an outside edit in English", async (t) => {
  const f = await fixture(t);
  await notes(f.ws, { "Work/A.md": "a" });
  const prompt = /Type your message/;
  const term = await launch(t, f, ["--lang", "en"]);
  await term.see(prompt);
  await term.enter("/help");
  await term.see(done(/Commands[\s\S]*more below[\s\S]*Ctrl\+L/, prompt));
  term.send("\x1b[6~");
  const guide = await term.see(done(/Conversation/, prompt));
  assert.match(guide, /Enter \/save or just 적어 to keep an answer/);
  assert.equal(await present(join(f.ws.state, "note-audit.json")), false);
  await term.enter("/audit");
  await term.see(
    done(/Change audit\s+1 checked · 0 excluded · 0 incomplete\s+No outside edits found/, prompt),
  );
  await writeFile(join(f.ws.vault, "Work/A.md"), "a2");
  await term.enter("/versions");
  assert.doesNotMatch(await term.see(done(/No changes recorded/, prompt)), /changed outside ata/);
  await term.enter("/audit");
  await term.see(done(/\[1\]\s+Work\/A\.md\s+changed outside ata {2}· {2}ok/, prompt));
  assert.equal(await text(f.ws, "Work/A.md"), "a2");
  await term.enter("1");
  await term.see(done(/Work\/A\.md:1[\s\S]*a2/, prompt));
  await term.close();
});

test("Git commits a note only after the push risk is accepted for named paths", async (t) => {
  const f = await fixture(t);
  await notes(f.ws, { "Work/Note.md": "first\n" });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: f.ws.vault, env: f.env, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-q");
  git("config", "user.name", "Synthetic");
  git("config", "user.email", "synthetic@example.invalid");
  git("add", ".");
  git("commit", "-qm", "base");
  git("remote", "add", "backup", "https://example.invalid/repo.git");
  const term = await launch(t, f, ["--lang", "ko"]);
  await term.see(ready);
  await term.enter("/edit Work/Note.md --allow-body --git Work | second\n");
  const warning = await term.see(
    /푸시하지 않습니다[\s\S]*backup[\s\S]*다른 도구가\s+나중에 푸시할 수 있습니다/,
  );
  assert.doesNotMatch(warning, /example\.invalid|적용할까요/);
  await term.enter("/edit Work/Note.md --allow-body --git-push-risk | second\n");
  await term.see(said("--git 뒤에 허용할 볼트 경로를 적으세요"));
  assert.equal(await text(f.ws, "Work/Note.md"), "first\n");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  await term.enter("/edit Work/Note.md --allow-body --git Work --git-push-risk | second\n");
  await term.see(asking);
  await term.accept("적용");
  const applied = await term.see(done(/노트를 수정했습니다[\s\S]*Git [0-9a-f]{12}/));
  assert.equal(await text(f.ws, "Work/Note.md"), "second\n");
  assert.ok(applied.includes(`Git ${git("rev-parse", "HEAD").slice(0, 12)}`));
  assert.equal(git("show", "--name-only", "--format=", "HEAD"), "Work/Note.md");
  await term.close();
});

test("Git on capture and /save requires deliberate options, never words in a note", async (t) => {
  const f = await provider(t);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      cwd: f.ws.vault,
      env: f.env,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  git("init", "-q");
  git("config", "user.name", "Synthetic");
  git("config", "user.email", "synthetic@example.invalid");
  git("add", ".");
  git("commit", "-qm", "base");
  const captured = JSON.parse(
    execFileSync(
      process.execPath,
      [
        resolve("src/cli.ts"),
        "--json",
        "capture",
        "Manual",
        "--text",
        "Evidence only",
        "--git",
        "Sources",
        "--git-push-risk",
      ],
      { cwd: f.root, env: f.env, encoding: "utf8" },
    ),
  );
  assert.equal(git("show", "--name-only", "--format=", "HEAD"), captured.path);
  const term = await launch(t, f, ["--lang", "ko", "--model", "fixture/fixture"]);
  await term.see(ready);
  await term.enter("/note Text | --git Sources --git-push-risk");
  await term.see(done(/Sources/));
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  f.behavior.answer = "합성 답변 A";
  await term.enter("합성 질문 A");
  await term.see(done(/합성 답변 A/));
  await term.enter("/save --git Sources --git-push-risk");
  await term.see(asking);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  await term.accept("저장");
  await term.see(done(/대화를 새 노트로 저장했습니다/));
  assert.equal(git("rev-list", "--count", "HEAD"), "3");
  assert.match(git("show", "--name-only", "--format=", "HEAD"), /^Sources\/Conversation [^\n]+\.md$/);
  await term.close();
});

test("A long preview scrolls with PgDn while the confirmation stays open", async (t) => {
  const f = await fixture(t);
  const lines = (word: string) => Array.from({ length: 30 }, (_, i) => `${word} ${i + 1}`).join("\n");
  await notes(f.ws, { "Long.md": lines("이전") });
  const next = join(f.root, "long.md");
  await writeFile(next, lines("새로"));
  const term = await launch(t, f, ["--lang", "ko"], { cols: 44, rows: 24 });
  await term.see(ready);
  await term.enter(`/edit Long.md --allow-body --file ${next}`);
  const top = await term.see(asking);
  assert.match(top, /수정 미리보기/);
  assert.doesNotMatch(top, /\+ 새로 30/);
  for (let press = 0; press < 8; press++) term.send("\x1b[6~");
  const bottom = await term.see(/\+ 새로 30[\s\S]*→ 취소/);
  assert.doesNotMatch(bottom, /수정 미리보기/);
  term.send("\r");
  await term.see(done(/취소했습니다\. 노트는 그대로입니다/));
  assert.equal(await text(f.ws, "Long.md"), lines("이전"));
  await term.close();
});

// Preload for the child process: no browser can launch, and the child exits unless that holds.
// The loopback fixture controls the callback; without it the manual link stays open.
const withoutBrowser = (senpi: string, server?: { origin: string; model: string }) => `
import { existsSync, appendFileSync } from "node:fs";
const server = ${JSON.stringify(server)};
const open = () => {
  if (!server) return Promise.reject(new Error("Synthetic browser failure"));
  appendFileSync("opened", "1");
  return Promise.resolve({ stdout: "", stderr: "" });
};
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";
import { ModelRuntime } from ${JSON.stringify(senpi)};

const original = childProcess.execFile;
const run = promisify(original);
const opener = (file) => /(^|\\/)(xdg-)?open$/.test(file);
const blocked = (file, ...rest) => {
  if (opener(file)) throw new Error("Browser launches are blocked in tests");
  return Reflect.apply(original, childProcess, [file, ...rest]);
};
Object.defineProperty(blocked, promisify.custom, {
  value: (file, args, options) =>
    opener(file) ? open() : run(file, args, options),
});
childProcess.execFile = blocked;
syncBuiltinESMExports();
if ((await import("node:child_process")).execFile !== blocked) process.exit(97);

const create = ModelRuntime.create.bind(ModelRuntime);
let loads=0;
ModelRuntime.create = async (config) => {
  if(server && ++loads===2 && existsSync("delay-account")){
    const delay=Number((await import("node:fs")).readFileSync("delay-account","utf8"));
    await (await import("node:timers/promises")).setTimeout(delay,undefined,{signal:config.signal});
    appendFileSync("account-read","done");
  }
  if(server && existsSync("slow-start"))
    await (await import("node:timers/promises")).setTimeout(1300,undefined,{signal:config.signal});
  const runtime = await create(config);
  if (server && runtime.authStorage) {
    const reload = runtime.authStorage.reload.bind(runtime.authStorage);
    runtime.authStorage.reload = () => existsSync("busy") ? "busy" : reload();
  }
  await runtime.registerProvider("fixture-oauth", {
    name: "Fixture OAuth",
    baseUrl: server?.model ?? "http://127.0.0.1:9/v1",
    api: "openai-completions",
    authHeader: true,
    models: [
      {
        id: "fixture",
        name: "Fixture",
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: false,
        contextWindow: 32000,
        maxTokens: 1024,
      },
    ],
    oauth: {
      name: "Fixture OAuth",
      login({ onAuth, signal }) {
        onAuth({ url: "https://login.fixture.invalid/authorize?state=synthetic" });
        if (server) return fetch(server.origin + "/callback", { signal }).then(r => r.json());
        return new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
      async refreshToken(_, signal) {
        const r = await fetch(server.origin + "/token", { signal });
        if (r.status === 401) throw new Error("invalid_grant 401");
        return r.json();
      },
      getApiKey: ({ access }) => access,
    },
  });
  return runtime;
};
`;

async function recovery(t: TestContext, anonymous = false) {
  const f = await provider(t);
  f.behavior.answer = "Harbor ready";
  const auth = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const grant = (name: string, hidden: boolean) => {
    const access = crypto.randomUUID();
    f.tokens.set(access, name);
    return {
      access,
      refresh: crypto.randomUUID(),
      expires: Date.UTC(2100, 0),
      subject: hidden ? undefined : name,
    };
  };
  const store = async (pin = "first", expired = false) => {
    const accounts = ["first", "second"].map((name) => ({
      ...grant(name, anonymous),
      name,
      source: "login",
      ...(expired ? { expires: 1 } : {}),
    }));
    const entry = { ...accounts[0], type: "oauth", accounts, pinned: pin, loginId: "shared" };
    await writeFile(auth, JSON.stringify({ "fixture-oauth": entry }));
  };
  await store("first", true);
  const callbacks: import("node:http").ServerResponse[] = [];
  const events = new Set<() => void>();
  const refresh = Promise.withResolvers<import("node:http").ServerResponse>();
  let hold = false;
  let refreshes = 0;
  const server = createServer((req, res) => {
    if (req.url === "/callback") {
      callbacks.push(res);
      for (const event of events) event();
      return;
    }
    refreshes++;
    if (hold) return refresh.resolve(res);
    res.writeHead(401).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  f.cleanup.defer(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const preload = join(f.root, "recovery.mjs");
  await writeFile(
    preload,
    withoutBrowser(import.meta.resolve("@code-yeongyu/senpi"), { origin, model: f.baseUrl }),
  );
  const node = ["--import", pathToFileURL(preload).href];
  const start = (args: string[] = [], clock?: Awaited<ReturnType<typeof draftClock>>) =>
    launch(t, f, ["--model", "fixture-oauth/fixture", "--lang", "en", ...args], {
      node: [...node, ...(clock?.node ?? [])],
      cols: 100,
    });
  const opened = join(f.root, "opened");
  async function callback(n = 1) {
    const waiter = Promise.withResolvers<void>();
    const check = () => {
      if (callbacks[n - 1]) waiter.resolve();
    };
    events.add(check);
    check();
    await bounded(waiter.promise, () => "No callback").finally(() => events.delete(check));
    await fileState(f.root, async () => (await readFile(opened, "utf8")).length === n || undefined);
    const response = callbacks[n - 1];
    assert.ok(response);
    return (name = "second", hidden = anonymous) => response.end(JSON.stringify(grant(name, hidden)));
  }
  function pauseRefresh() {
    hold = true;
    return bounded(refresh.promise, () => "Refresh never started");
  }
  return { ...f, store, start, callback, opened, refreshes: () => refreshes, pauseRefresh };
}

const signChoice = /→ Sign in to Fixture OAuth[\s\S]*Not now/;
for (const change of ["replacement", "signed out"]) {
  test(`Account owner: ${change} cannot inherit a choice`, async (t) => {
    const f = await recovery(t);
    await f.store();
    const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
    const data = JSON.parse(await readFile(file, "utf8"));
    const term = await f.start();
    await term.see(empty);
    await term.enter("/accounts");
    await term.see(/✓ Account 1/);
    term.send("\x1b[B");
    await term.see(/→ Account 2/);
    term.send("\x12");
    await term.see(/Account name/);
    term.send("Studio\r");
    await term.see(/Studio/);
    await term.accept("2. Studio");
    await term.see(/Now using 2. Studio/);
    await term.close();
    const profile = join(f.ws.home, "accounts.json");
    const meta = JSON.parse(await readFile(profile, "utf8"));
    for (const label of Object.values<{ name?: string; seen: string }>(meta.labels))
      if (label.name) label.seen = "2001-02-03";
    await writeFile(profile, JSON.stringify(meta));
    const second = data["fixture-oauth"].accounts[1];
    if (change === "replacement") {
      second.subject = "stranger";
      second.access = crypto.randomUUID();
      f.tokens.set(second.access, "stranger");
    } else {
      second.signedOut = true;
      delete second.access;
      delete second.refresh;
    }
    await writeFile(file, JSON.stringify(data));
    const next = await f.start();
    const first = await next.see(empty);
    await next.enter("Private request");
    const grid = await next.see(/Harbor ready|Add an account/);
    assert.deepEqual(f.accounts, []);
    assert.doesNotMatch(first + grid, /Studio|2001-02-03/);
    assert.match(grid, /Add an account/);
    assert.ok(!(await readFile(profile, "utf8")).includes("Studio"));
    next.send("\x1b");
    await next.see(typed("Private request"));
    await next.close();
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            "--import",
            pathToFileURL(join(f.root, "recovery.mjs")).href,
            resolve("src/cli.ts"),
            "--model",
            "fixture-oauth/fixture",
            "-p",
            "P two",
          ],
          { env: f.env, cwd: f.root, stdio: "pipe", timeout: 18000 },
        ),
      (e: Error & { status: number; stderr: Buffer }) =>
        e.status === 1 && /open ata.*\/accounts/i.test(e.stderr.toString()),
    );
  });
}
for (const lang of ["ko", "en"])
  for (const cols of [50, 120]) {
    test(`Account destination display ${lang} ${cols}`, async (t) => {
      const f = await recovery(t);
      await f.store();
      const node = ["--import", pathToFileURL(join(f.root, "recovery.mjs")).href];
      const term = await launch(t, f, ["--model", "fixture-oauth/fixture", "--lang", lang], {
        node,
        cols,
      });
      const ko = lang === "ko";
      const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
      const stored = JSON.parse(await readFile(file, "utf8"));
      const account = stored["fixture-oauth"];
      const addresses = ["one", "two"].map((local) => `${local}@example.invalid`);
      function checkWidth(screen: string) {
        assert.ok(screen.split("\n").every((line) => visibleWidth(line) <= cols));
      }
      const idle = ko ? /메시지를 입력하세요/ : empty;
      await term.see(idle);
      await term.enter("/accounts");
      const list = ko ? /계정 추가/ : /Add an account/;
      const fallback = await term.see(list);
      assert.match(fallback, /\d{4}-\d\d-\d\d/);
      assert.match(fallback, /Esc/);
      checkWidth(fallback);
      term.send("\x1b");
      await term.see(idle);
      for (const [i, email] of addresses.entries()) {
        const claims = {
          "https://api.openai.com/profile": { email },
          "https://api.openai.com/auth": { chatgpt_plan_type: i ? "plus" : "pro" },
        };
        account.accounts[i].access =
          `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fake`;
      }
      account.access = account.accounts[0].access;
      await writeFile(file, JSON.stringify(stored));
      await term.enter("/accounts");
      const withPlan = await term.see(list);
      assert.ok(
        addresses.every((email) => withPlan.includes(email)) &&
          withPlan.includes("plus") &&
          withPlan.includes("pro"),
      );
      checkWidth(withPlan);
      term.send("\x1b");
      await term.see(idle);
      account.pinned = "second";
      await writeFile(file, JSON.stringify(stored));
      await term.enter(ko ? "개인 질문" : "Private question");
      const changed = await term.see(
        ko ? /계정이 변경되었습니다[\s\S]*Enter/ : /Account changed[\s\S]*Enter/,
      );
      assert.ok(changed.includes("2. ") && changed.includes(ko ? "개인 질문" : "Private question"));
      checkWidth(changed);
      assert.equal(f.requests.length, 0);
      await term.close();
    });
  }
for (const lang of ["ko", "en"])
  for (const cols of [50, 120]) {
    test(`Account owner screens ${lang} ${cols}`, async (t) => {
      const f = await recovery(t);
      await f.store("second");
      const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
      const data = JSON.parse(await readFile(file, "utf8"));
      const entry = data["fixture-oauth"];
      const email = `shared${crypto.randomUUID().slice(0, 6)}@example.invalid`;
      for (const slot of entry.accounts) {
        const claims = {
          "https://api.openai.com/profile": { email },
          "https://api.openai.com/auth": { chatgpt_plan_type: slot.name === "first" ? "plus" : "pro" },
        };
        slot.access = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fake`;
        f.tokens.set(slot.access, slot.name);
      }
      entry.access = entry.accounts[0].access;
      await writeFile(file, JSON.stringify(data));
      const node = ["--import", pathToFileURL(join(f.root, "recovery.mjs")).href];
      const busy = join(f.root, "busy");
      await writeFile(busy, "");
      const term = await launch(t, f, ["--model", "fixture-oauth/fixture", "--lang", lang], {
        node,
        cols,
      });
      const ko = lang === "ko";
      const idle = ko ? /메시지를 입력하세요/ : empty;
      await term.see(idle);
      await unlink(busy);
      await term.enter("Review");
      const held = await term.see(/Enter[\s\S]*│ › Review|Harbor ready/);
      assert.equal(f.requests.length, 0);
      assert.ok(held.includes(ko ? "이 계정을 사용합니다" : "This account will be used"));
      assert.ok(held.includes("2. pro · shared"));
      term.send("\r");
      await term.see(ko ? /Harbor ready[\s\S]*메시지를 입력하세요/ : answered);
      assert.deepEqual(f.accounts, ["second"]);
      await term.enter("/accounts");
      const list = await term.see(ko ? /계정 추가/ : /Add an account/);
      assert.ok(list.split(email).length === 3 && list.includes("1. plus") && list.includes("✓ 2. pro"));
      term.send("\x1b");
      const status = await term.see(
        ko ? /메시지를 입력하세요[\s\S]*줄바꿈/ : /Type your message[\s\S]*New line/,
      );
      assert.ok(status.includes("2. pro · shared"));
      await term.enter("/login fixture-oaht");
      const typo = await term.see(
        ko
          ? /알 수 없는 서비스[\s\S]*◢ fixture.*2\. pro[\s\S]*←/
          : /Unknown provider[\s\S]*◢ fixture.*2\. pro[\s\S]*←/,
      );
      assert.ok(typo.includes("fixture-oauth") && typo.includes("│ › /login fixture-oaht"));
      term.send("\x15");
      await term.see(idle);
      entry.accounts.shift();
      Object.assign(entry, entry.accounts[0]);
      await writeFile(file, JSON.stringify(data));
      await term.enter("/accounts");
      const remaining = await term.see(ko ? /계정 추가/ : /Add an account/);
      assert.ok(remaining.includes("✓ 2. pro"));
      term.send("\x1b");
      await term.see(idle);
      await term.close();
    });
  }
for (const state of ["one", "several", "none", "changed", "returning", "escape"]) {
  test(`Account start: ${state}`, async (t) => {
    const f = await recovery(t);
    await f.store();
    const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
    const data = JSON.parse(await readFile(file, "utf8"));
    if (state === "changed" || state === "returning") {
      const previous = await f.start();
      await previous.see(/Account 1[\s\S]*Type your message/);
      await previous.enter("Earlier");
      await previous.see(answered);
      await previous.close();
      assert.deepEqual(f.accounts, ["first"]);
      f.accounts.length = 0;
      if (state === "changed") data["fixture-oauth"].pinned = "second";
    }
    if (state === "one" || state === "escape") data["fixture-oauth"].accounts.pop();
    await writeFile(file, JSON.stringify(state === "none" ? {} : data));
    const delay = 1500;
    await writeFile(join(f.root, "delay-account"), String(delay));
    const term = await f.start();
    const initial = await term.see(empty);
    const visible = /Account [12]/.test(initial);
    let beforeSend = false;
    f.behavior.onStart = () => {
      beforeSend = term.bytes().includes(state === "changed" ? "Account 2" : "Account 1");
    };
    await term.enter("Review");
    const outcome =
      /Harbor ready|This account will be used|Account changed|Sign in to Fixture|Add an account/;
    if (state === "escape") {
      await term.see(/Checking the account.*Esc/);
      term.send("\x1b");
      await term.see(typed("Review"));
      await term.close();
      assert.deepEqual(f.accounts, []);
      return;
    }
    const grid = await term.see(outcome);
    assert.equal(await readFile(join(f.root, "account-read"), "utf8"), "done");
    const held = !visible && (state === "changed" || state === "several");
    if (state === "none") {
      assert.match(grid, /Sign in to Fixture/);
      assert.deepEqual(f.accounts, []);
      term.send("\x1b");
      await term.see(typed("Review"));
    } else {
      if (held) {
        assert.deepEqual(f.accounts, []);
        assert.match(grid, state === "changed" ? /Account changed/ : /This account will be used/);
        await term.see(typed("Review"));
        term.send("\r");
      } else assert.match(grid, /Harbor ready/);
      await term.see(answered);
      assert.deepEqual(f.accounts, [state === "changed" ? "second" : "first"]);
      assert.ok(beforeSend);
    }
    if (!visible && (state !== "none" || delay > 1000))
      assert.match(term.bytes(), /Checking the account/);
    await term.close();
  });
}
test("Account owner: slow startup still accepts a provider name", async (t) => {
  const f = await recovery(t);
  await f.store();
  const slow = join(f.root, "slow-start");
  await writeFile(slow, "");
  const term = await f.start();
  await term.see(empty);
  await unlink(slow);
  await term.enter("/login fixture-oauth");
  const prompt = await term.see(/Keep using|Unknown provider|masked prompt/);
  assert.match(prompt, /Keep using this account/);
  term.send("\r");
  await term.see(empty);
  assert.equal(f.requests.length, 0);
  await term.close();
});
test("Account owner: short words, sentences and long near matches remain editable", async (t) => {
  const f = await recovery(t);
  await f.store();
  const term = await f.start();
  await term.see(empty);
  for (const input of ["claude", "page does not open", "chatgpt-subscriptino"]) {
    await term.enter(`/login ${input}`);
    const grid = await term.see(/Unknown provider[\s\S]*│ › \/login/);
    assert.ok(grid.includes(`/login ${input}`));
    if (input === "chatgpt-subscriptino") assert.match(grid, /chatgpt-subscription/);
    term.send("\x15");
    await term.see(empty);
  }
  // At the 16-character boundary the intended provider is still incomplete.
  term.send("/login chathpt-subscrip");
  const partial = await term.see(/chathpt-subscrip|masked prompt/);
  assert.match(partial, /chathpt-subscrip/);
  term.send("tion\r");
  await term.see(/Unknown provider.*chatgpt-subscription[\s\S]*chathpt-subscription/);
  await term.close();
  assert.equal(f.requests.length, 0);
});
test("Account owner: another program renews an anonymous login", async (t) => {
  const f = await recovery(t, true);
  await f.store();
  const term = await f.start();
  await term.see(empty);
  await f.store();
  await term.enter("Renewed");
  await term.see(/Harbor ready|Account changed/);
  assert.deepEqual(f.accounts, ["first"]);
  await term.close();
});
test("Account owner: stopped resume held at another pin replaces its row", async (t) => {
  const f = await recovery(t);
  await f.store();
  const term = await f.start();
  await term.see(empty);
  f.behavior.mode = "stall";
  const started = Promise.withResolvers<void>();
  f.behavior.onStart = started.resolve;
  await term.enter("Unique question");
  await bounded(started.promise, () => "First request missing");
  term.send("\x1b");
  await term.see(/Stopped/);
  await f.store("second");
  f.behavior.mode = "answer";
  await term.enter("/resume");
  await term.see(/Account changed[\s\S]*│ › Unique question/);
  assert.deepEqual(f.accounts, ["first"]);
  term.send("\r");
  const done = await term.see(answered);
  assert.equal(done.split("Unique question").length, 2);
  assert.doesNotMatch(done, /Stopped/);
  assert.deepEqual(f.accounts, ["first", "second"]);
  await term.close();
});
for (const route of ["second terminal", "pin", "removed", "signed in elsewhere", "ask"]) {
  test(`Account review: ${route} cannot silently redirect the first message`, async (t) => {
    const f = await recovery(t);
    await f.store();
    const path = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
    const stored = JSON.parse(await readFile(path, "utf8"));
    const account = stored["fixture-oauth"];
    if (route === "signed in elsewhere") {
      account.accounts.pop();
      await writeFile(path, JSON.stringify(stored));
    }
    const term = await f.start();
    await term.see(/Account 1[\s\S]*Type your message/);
    if (route === "second terminal" || route === "removed") {
      const other = route === "removed" ? term : await f.start();
      await other.see(empty);
      await other.enter("/accounts");
      await other.see(/✓ Account 1/);
      await other.accept("Account 2");
      await other.see(/Now using Account 2/);
      if (other !== term) await other.close();
      else {
        account.accounts.pop();
        await writeFile(path, JSON.stringify(stored));
      }
    } else if (route === "signed in elsewhere") {
      await term.enter("/logout");
      await term.see(/→ Keep/);
      await term.accept("Sign out");
      await term.see(/No model/);
      assert.equal(JSON.stringify(JSON.parse(await readFile(path, "utf8"))), "{}");
      await f.store("second");
    } else {
      account.pinned = "second";
      await writeFile(path, JSON.stringify(stored));
    }
    const question = route === "ask" ? "/ask retrieval" : "Private draft";
    if (route === "ask") f.behavior.answer = "Harbor ready [1]";
    await term.enter(question);
    const grid = await term.see(/Harbor ready|Account changed|Add an account/);
    assert.equal(f.requests.length, 0);
    if (route === "removed") {
      assert.match(grid, /Account 1[\s\S]*Add an account/);
      term.send("\r");
      await term.see(/Now using Account 1/);
    } else {
      assert.match(grid, /Account changed[\s\S]*Enter[\s\S]*◢ fixture.*Account 2/);
      assert.doesNotMatch(grid, /No model/);
    }
    await term.see(typed(question));
    term.send("\r");
    await term.see(answered);
    assert.deepEqual(f.accounts, [route === "removed" ? "first" : "second"]);
    await term.close();
  });
}

for (const queued of [false, true]) {
  test(`Account review: a changed pin stops ${queued ? "the queue" : "a countdown"} before sending`, async (t) => {
    const f = await recovery(t);
    await f.store();
    const term = await f.start();
    await term.see(empty);
    f.behavior.mode = "retry";
    f.behavior.retryAfter = "15";
    await term.enter("Initial attempt");
    await term.see(/1 of 3/);
    if (queued) {
      await term.enter("Waiting message");
      await term.see(/↳ 1 +Waiting message/);
    }
    await f.store("second");
    term.send(queued ? "\x0e" : "\r");
    const question = queued ? "Waiting message" : "Initial attempt";
    const grid = await term.see(/Account changed|Keep this chat|Harbor ready/);
    assert.deepEqual(f.accounts, ["first"]);
    assert.match(grid, /Account changed[\s\S]*Enter[\s\S]*Account 2/);
    await term.see(typed(question));
    await term.close();
  });
}

test("Account review: manual summary refuses a changed destination and updates the display", async (t) => {
  const f = await recovery(t);
  await f.store();
  const term = await f.start();
  await term.see(empty);
  await term.enter("First");
  await term.see(answered);
  await f.store("second");
  await term.enter("/compact");
  const grid = await term.see(/account changed|Account changed/);
  assert.match(grid, /Account 2[\s\S]*│ › \/compact/);
  assert.match(grid, /\/accounts/);
  assert.deepEqual(f.accounts, ["first"]);
  await term.close();
});

test("Account review: a refused refresh, not the token lifetime, marks a row", async (t) => {
  const f = await recovery(t);
  const term = await f.start();
  await term.see(empty);
  await term.enter("/accounts");
  assert.doesNotMatch(await term.see(/Add an account/), /Expired|Sign in again/);
  term.send("\x1b");
  await term.see(empty);
  await term.enter("Renew");
  await term.see(signChoice);
  await term.accept("Not now");
  await term.see(typed("Renew"));
  term.send("\x15");
  await term.see(empty);
  await term.enter("/accounts");
  const list = await term.see(/Add an account/);
  assert.match(list, /Account 1.*Sign in again/);
  assert.doesNotMatch(list, /Account 2.*Sign in again/);
  term.send("\x1b");
  await term.see(empty);
  const renewed = f.pauseRefresh();
  await term.enter("Retry renewal");
  const access = crypto.randomUUID();
  f.tokens.set(access, "first");
  (await renewed).end(
    JSON.stringify({
      subject: "first",
      access,
      refresh: crypto.randomUUID(),
      expires: Date.UTC(2100, 0),
    }),
  );
  await term.see(answered);
  await term.enter("/accounts");
  assert.doesNotMatch(await term.see(/Add an account/), /Sign in again/);
  await term.close();
});

test("Account review: interactive claims, remembered name and private first-seen date", async (t) => {
  const f = await recovery(t);
  await f.store();
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  const email = `u${crypto.randomUUID().slice(0, 6)}@example.invalid`;
  const claims = {
    "https://api.openai.com/profile": { email },
    "https://api.openai.com/auth": { chatgpt_plan_type: "pro" },
  };
  const first = data["fixture-oauth"].accounts[0];
  first.access = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fake`;
  f.tokens.set(first.access, "first");
  data["fixture-oauth"].access = first.access;
  await writeFile(file, JSON.stringify(data));
  const term = await f.start();
  await term.see(empty);
  await term.enter("/accounts");
  const grid = await term.see(/Add an account/);
  assert.ok(grid.includes(email) && /pro/i.test(grid) && /Account 2.*\d{4}-\d\d-\d\d/.test(grid));
  term.send("\x12");
  await term.see(/Account name/);
  term.send("Studio\r");
  await term.see(/Studio/);
  term.send("\x1b");
  await term.see(empty);
  await term.enter("Private question");
  await term.see(answered);
  await term.close();
  const next = await f.start();
  assert.ok((await next.see(empty)).includes("Studio"));
  const profile = join(f.ws.home, "accounts.json");
  assert.equal((await stat(profile)).mode & 0o777, 0o600);
  const json = execFileSync(
    process.execPath,
    [resolve("src/cli.ts"), "account", "fixture-oauth", "--json"],
    { env: f.env, cwd: f.root, encoding: "utf8" },
  );
  assert.ok(!json.includes(email) && !json.includes("Studio"));
  assert.ok(!JSON.stringify(f.requests).includes(email));
  for (const entry of await readdir(f.root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) assert.ok(!(await readFile(join(entry.parentPath, entry.name))).includes(email));
  }
  await next.enter("/logout");
  await next.see(/→ Keep/);
  await next.accept("Sign out");
  await next.see(/Signed out/);
  assert.ok(!(await readFile(profile, "utf8")).includes("Studio"));
  const remaining = data["fixture-oauth"];
  remaining.accounts.shift();
  delete remaining.pinned;
  const survivor = remaining.accounts[0];
  for (const field of ["access", "refresh", "expires", "subject"]) remaining[field] = survivor[field];
  assert.ok(
    (await import("node:util")).isDeepStrictEqual(JSON.parse(await readFile(file, "utf8")), data),
  );
  await next.close();
});

for (const form of ["typed filter", "filter", "same write", "bare", "inline", "flag", "split", "side"]) {
  test(`Account review: private login input ${form}`, async (t) => {
    const f = await provider(t);
    const term = await launch(t, f, chatArgs);
    await term.see(empty);
    const secret = `sk-${crypto.randomUUID()}`;
    const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
    if (form === "filter" || form === "typed filter") {
      await term.enter("/login");
      await term.see(/Sign in[\s\S]*Filter/);
      if (form === "typed filter") {
        term.send(secret.slice(0, 7));
        await term.see(/Discarded|sk-.{4}/);
        term.send(secret.slice(7));
        assert.ok(!term.bytes().includes(secret.slice(0, 6)));
      } else term.send(paste(secret));
    } else if (form === "same write") term.send(`/login\r${paste(secret)}`);
    else {
      if (form === "side") {
        term.send("\x14");
        await term.see(/Ask on the side/);
      }
      if (form === "split") {
        term.send("/login fixture ");
        await term.see(/│ › \/login fixture/);
        term.send(secret.slice(0, 8));
        term.send(secret.slice(8));
      } else
        term.send(
          paste(
            `/login ${form === "bare" ? "" : form === "flag" ? "fixture --api-key=" : "fixture "}${secret}`,
          ),
        );
    }
    await term.see(/masked prompt|sk-.{8}/);
    assert.ok(!term.bytes().includes(secret.slice(0, 10)));
    await term.close();
    for (const entry of await readdir(f.root, { recursive: true, withFileTypes: true })) {
      if (entry.isFile())
        assert.ok(!(await readFile(join(entry.parentPath, entry.name))).includes(secret));
    }
  });
}

test("Account review: Keep explains discarded paste without changing the account", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const before = await readFile(file);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("/login fixture");
  await term.see(/Keep using this account/);
  const value = crypto.randomUUID();
  term.send(`\x1b[200~${value}\x1b[201~`);
  await term.see(/Discarded.*masked prompt.*Esc/);
  term.send("\r");
  await term.see(empty);
  await term.close();
  assert.ok(!term.bytes().includes(value));
  assert.ok(before.equals(await readFile(file)));
});
test("Account review: shell logout with unknown provider fails", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const before = await readFile(file);
  const term = await launch(t, f, ["logout", "nosuch"]);
  assert.equal(await term.exitCode(), 1);
  assert.match(term.bytes(), /Unknown provider/);
  assert.ok(before.equals(await readFile(file)));
});
for (const route of ["/login fixture --api-key", "/accounts", "shell"]) {
  test(`Account repair: ${route}`, async (t) => {
    const f = await provider(t);
    const path = join(f.ws.home, "accounts.json");
    const broken = "{oops";
    await writeFile(path, broken);
    const shell = route === "shell";
    const term = await launch(t, f, shell ? ["login", "fixture", "--api-key"] : chatArgs);
    if (!shell) {
      await term.see(empty);
      await term.enter(route);
    }
    const result = await term.see(/Keep using|Add an account|accounts.json is invalid/);
    assert.match(result, /accounts.json.*set aside/i);
    assert.match(result, route === "/accounts" ? /Add an account/ : /Keep using/);
    const backups = (await readdir(f.ws.home)).filter((name) =>
      name.startsWith("accounts.json.broken-"),
    );
    assert.equal(backups.length, 1);
    assert.equal(await readFile(join(f.ws.home, backups.join("")), "utf8"), broken);
    assert.equal(JSON.parse(await readFile(path, "utf8")).version, 1);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    if (shell) {
      term.send("\r");
      assert.equal(await term.exitCode(), 0);
    } else {
      term.send("\x1b");
      const dismissed = await term.see(/Type your message[\s\S]*New line/);
      assert.doesNotMatch(dismissed, /set aside/i);
      await term.enter("/accounts");
      assert.doesNotMatch(await term.see(/Add an account/), /set aside/i);
      term.send("\x1b");
      await term.see(empty);
      await term.close();
    }
    assert.equal(f.requests.length, 0);
  });
}
test("Account repair: denied selection reports the permission failure without lock retries", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("/accounts");
  await term.see(/Add an account/);
  await chmod(f.ws.home, 0o500);
  f.cleanup.defer(() => chmod(f.ws.home, 0o700));
  const start = performance.now();
  term.send("\r");
  await term.see(/Permission denied/);
  assert.ok(performance.now() - start < 2000);
  await chmod(f.ws.home, 0o700);
  await term.close();
  assert.equal(f.requests.length, 0);
});
test("Account repair: a sentence with a public URL remains editable", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  const text = "/login page at https://example.invalid/help";
  term.send(`\x1b[200~${text}\x1b[201~`);
  const grid = await term.see(/masked prompt|example.invalid\/help/);
  assert.ok(grid.includes(text));
  term.send("\x15");
  await term.see(empty);
  await term.close();
});
test("Account repair: short key after provider never reaches screen or draft", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  const secret = crypto.randomUUID().slice(0, 7);
  term.send(`/login fixture ${secret}`);
  await term.see(new RegExp(`masked prompt|${secret}`));
  await term.close();
  assert.ok(!term.bytes().includes(secret));
  for (const entry of await readdir(f.root, { recursive: true, withFileTypes: true })) {
    if (entry.isFile())
      assert.ok(!(await readFile(join(entry.parentPath, entry.name))).includes(secret));
  }
});
test("Account repair: a sibling key added outside ata preserves the choice and name", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  const entry = data.fixture;
  entry.accounts = [
    { name: "default", key: f.secret },
    { name: "second", key: crypto.randomUUID() },
  ];
  entry.pinned = "second";
  await writeFile(file, JSON.stringify(data));
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("/accounts");
  await term.see(/Add an account/);
  term.send("\x12");
  await term.see(/Account name/);
  term.send("Primary\r");
  await term.see(/Primary/);
  term.send("\r");
  await term.see(/Now using 1. Primary/);
  entry.accounts.push({ name: "third", key: crypto.randomUUID() });
  entry.loginId = crypto.randomUUID();
  await writeFile(file, JSON.stringify(data));
  f.behavior.answer = "Correct key";
  await term.enter("Which one");
  const final = await term.see(/Correct key[\s\S]*Type your message|Add an account|Account changed/);
  assert.deepEqual(f.authorized, [true]);
  assert.match(final, /1\. Primary/);
  await term.close();
  const next = await launch(t, f, chatArgs);
  assert.match(await next.see(empty), /1\. Primary/);
  await next.close();
});
test("Account repair: adding a key keeps the previous name after restart", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("/accounts");
  await term.see(/Add an account/);
  term.send("\x12");
  await term.see(/Account name/);
  term.send("Original\r");
  await term.see(/Original/);
  term.send("\x1b");
  await term.see(empty);
  await term.enter("/login fixture --api-key");
  await term.see(/Keep using/);
  await term.accept("Add another account");
  await term.see(/Hidden input/);
  f.behavior.checkStatus = 503;
  term.send(`${crypto.randomUUID()}\r`);
  await term.see(/Key saved \(not checked\)[\s\S]*Type your message/);
  await term.close();
  const next = await launch(t, f, chatArgs);
  await next.see(empty);
  await next.enter("/accounts");
  const accounts = await next.see(/Add an account/);
  assert.match(accounts, /1\. Original[\s\S]*✓ Account 2/);
  next.send("\x1b");
  await next.see(empty);
  await next.close();
  assert.equal(f.requests.length, 0);
});
test("Account review: shell login defaults to keeping the stored account", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const before = await readFile(file);
  const term = await launch(t, f, ["login", "fixture", "--api-key"]);
  const grid = await term.see(/Keep using|API key/i);
  assert.match(grid, /Keep using/);
  term.send("\r");
  assert.equal(await term.exitCode(), 0);
  assert.ok(before.equals(await readFile(file)));
});
for (const lang of ["ko", "en"])
  for (const cols of [50, 120]) {
    test(`Account screens: ${lang} ${cols} columns`, async (t) => {
      const f = await recovery(t);
      const ko = lang === "ko";
      const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
      const before = await readFile(file);
      const node = ["--import", pathToFileURL(join(f.root, "recovery.mjs")).href];
      const term = await launch(t, f, ["--model", "fixture-oauth/fixture", "--lang", lang], {
        node,
        cols,
      });
      async function screen(pattern: RegExp) {
        const grid = await term.see(pattern);
        assert.ok(grid.split("\n").every((line) => visibleWidth(line) <= cols));
      }
      const idle = ko ? /메시지를 입력하세요/ : empty;
      await term.see(idle);
      await term.enter("/accounts");
      await screen(
        ko
          ? /✓ 계정 1.*\d{4}-\d\d-\d\d[\s\S]*계정 2[\s\S]*계정 추가/
          : /✓ Account 1.*\d{4}-\d\d-\d\d[\s\S]*Account 2[\s\S]*Add an account/,
      );
      assert.doesNotMatch(
        await term.see(ko ? /계정 추가/ : /Add an account/),
        /만료|Expired|다시 로그인|Sign in again/,
      );
      term.send("\x1b[3~");
      await screen(ko ? /Senpi[\s\S]*고정[\s\S]*→ 유지/ : /other\s+Senpi[\s\S]*clears[\s\S]*→ Keep/);
      term.send("\r");
      await term.see(idle);
      assert.ok(before.equals(await readFile(file)));
      await term.enter("/login fixture-oauth");
      await screen(
        ko
          ? /→ 이 계정 계속 사용[\s\S]*다른 계정 추가[\s\S]*로그아웃/
          : /→ Keep using this account[\s\S]*Add another account[\s\S]*Sign out/,
      );
      await term.accept(ko ? "다른 계정 추가" : "Add another account");
      await term.see(/Ctrl\+U/);
      term.send("\x15");
      await screen(/https:\/\/login\.fixture\.invalid\/authorize\?state=sy\s*nthetic/);
      assert.ok(
        term.bytes().includes("\x1b]8;;https://login.fixture.invalid/authorize?state=synthetic"),
      );
      term.send("\x1b");
      await term.see(idle);
      f.behavior.checkStatus = 401;
      await term.enter("/login fixture --api-key");
      await term.see(ko ? /가려진 입력/ : /Hidden input/);
      const key = crypto.randomUUID();
      term.send(`${key}\r`);
      await term.see(ko ? /거부했습니다/ : /key was rejected/);
      assert.ok(!term.bytes().includes(key));
      await screen(ko ? /거부했습니다[\s\S]*가려진 입력/ : /key was rejected[\s\S]*Hidden input/);
      term.send("\x1b");
      await term.see(idle);
      await term.close();
      assert.equal(f.requests.length, 0);
      assert.ok(before.equals(await readFile(file)));
    });
  }
test("Account logout: live changes cancel confirmation, a running reply refuses sign-out", async (t) => {
  const f = await recovery(t);
  await f.store();
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const term = await f.start();
  await term.see(empty);
  await term.enter("/accounts");
  await term.see(/✓ Account 1/);
  term.send("\x1b[3~");
  await term.see(/Sign out Account 1[\s\S]*clears the Senpi pin[\s\S]*→ Keep/);
  await f.store("second");
  const before = await readFile(file);
  await term.accept("Sign out");
  await term.see(/Accounts changed[\s\S]*✓ Account 2/);
  assert.ok(before.equals(await readFile(file)));
  term.send("\x1b");
  await term.see(empty);
  f.behavior.mode = "stall";
  await term.enter("Busy");
  await term.see(/Queue a message/);
  await term.enter("/logout");
  await term.see(/Wait for the reply/);
  assert.ok(before.equals(await readFile(file)));
  term.send("\x1b");
  await term.see(/Stopped/);
  await term.close();
});

test("Account logout: shell keeps by default and removes only the last key on confirmation", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const before = await readFile(file);
  for (const remove of [false, true]) {
    const term = await launch(t, f, ["logout", "fixture"], { cols: 120 });
    await term.see(/other Senpi[\s\S]*Keep/);
    if (remove) term.send("\x1b[B");
    term.send("\r");
    assert.equal(await term.exitCode(), 0);
    assert.ok(!term.bytes().includes(f.secret));
    if (remove) {
      assert.match(term.bytes(), /Signed out/);
      assert.equal(JSON.stringify(JSON.parse(await readFile(file, "utf8"))), "{}");
    } else assert.ok(before.equals(await readFile(file)));
  }
  assert.equal(f.requests.length, 0);
});

test("Account logout: the last key clears the model display and offers login", async (t) => {
  const f = await provider(t);
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const expected = JSON.parse(await readFile(file, "utf8"));
  delete expected.fixture;
  await term.enter("/logout");
  await term.see(/→ Keep/);
  await term.accept("Sign out");
  await term.see(/No model[\s\S]*│ › \/login/);
  assert.ok(
    (await import("node:util")).isDeepStrictEqual(JSON.parse(await readFile(file, "utf8")), expected),
  );
  await term.enter("New question");
  await term.see(/Sign in to fixture[\s\S]*Not now/);
  assert.equal(f.requests.length, 0);
  term.send("\x1b");
  await term.see(typed("New question"));
  await term.close();
});

test("Account logout: busy and unreadable stores never offer removal", async (t) => {
  const f = await recovery(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const busy = join(f.root, "busy");
  const term = await f.start();
  await term.see(empty);
  const before = await readFile(file);
  await writeFile(busy, "");
  await term.enter("/logout");
  await term.see(/store is busy/);
  assert.ok(before.equals(await readFile(file)));
  await unlink(busy);
  await writeFile(file, "{");
  await term.enter("/logout");
  await term.see(/could not be verified/);
  assert.equal(await readFile(file, "utf8"), "{");
  await term.close();
  assert.equal(f.requests.length, 0);
});

test("Account picker: unpinned pool opens in place and never submits on selection", async (t) => {
  const f = await recovery(t);
  await f.store("");
  const clock = await draftClock(f.root);
  const term = await f.start([], clock);
  await term.see(empty);
  await term.enter("Pick a destination");
  await term.see(/Account 1[\s\S]*Account 2[\s\S]*Add an account/);
  await clock.at(200);
  term.send("\r");
  await term.see(/Pause for 0\.5 s[\s\S]*Account 2[\s\S]*Add an account/);
  assert.equal(f.requests.length, 0);
  await clock.at(700);
  await term.accept("Account 2");
  await term.see(/Now using Account 2[\s\S]*│ › Pick a destination/);
  await clock.at(900);
  term.send("\r");
  await term.see(/Pause for 0\.5 s[\s\S]*│ › Pick a destination/);
  assert.equal(f.requests.length, 0);
  await clock.at(1400);
  term.send("\r");
  await term.see(answered);
  assert.deepEqual(f.accounts, ["second"]);
  await term.close();
});

test("Account picker: select without sending, protect history, cancel and confirm sign-out", async (t) => {
  const f = await recovery(t);
  await f.store();
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const before = await readFile(file);
  const term = await f.start();
  await term.see(empty);
  await term.enter("/accounts");
  await term.see(/✓ Account 1[\s\S]*Account 2[\s\S]*Add an account/);
  await term.accept("Account 2");
  await term.see(/Now using Account 2/);
  assert.equal(f.requests.length, 0);
  assert.ok(before.equals(await readFile(file)));
  await term.enter("Private question");
  await term.see(answered);
  assert.deepEqual(f.accounts, ["second"]);
  await term.enter("/logout");
  await term.see(/Sign out Account 2[\s\S]*other Senpi[\s\S]*→ Keep/);
  term.send("\r");
  await term.see(empty);
  assert.ok(before.equals(await readFile(file)));
  await term.enter("/logout");
  await term.see(/→ Keep/);
  await term.accept("Sign out");
  await term.see(/Signed out/);
  const expected = JSON.parse(before.toString());
  expected["fixture-oauth"].accounts.pop();
  assert.ok(
    (await import("node:util")).isDeepStrictEqual(JSON.parse(await readFile(file, "utf8")), expected),
  );
  await term.enter("Follow up");
  await term.see(/Account 1[\s\S]*Add an account/);
  term.send("\r");
  await term.see(typed("Follow up"));
  term.send("\r");
  await term.see(/Keep this chat[\s\S]*Send in a new chat/);
  assert.deepEqual(f.accounts, ["second"]);
  term.send("\x1b");
  await term.see(typed("Follow up"));
  await term.close();
});

test("Account login: rejected key retries privately, unavailable check saves once", async (t) => {
  const f = await provider(t);
  const file = join(f.env.SENPI_CODING_AGENT_DIR, "auth.json");
  const before = await readFile(file);
  f.checks.length = 0;
  f.behavior.checkStatus = 401;
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("/login fixture --api-key");
  await term.see(/→ Keep using this account/);
  await term.accept("Add another account");
  await term.see(/Hidden input/);
  const rejected = crypto.randomUUID();
  term.send(`${rejected}\r`);
  await term.see(/key was rejected[\s\S]*Hidden input/);
  assert.ok(before.equals(await readFile(file)));
  f.behavior.checkStatus = 503;
  const replacement = crypto.randomUUID();
  term.send(`${replacement}\r`);
  await term.see(/Key saved \(not checked\)/);
  await term.close();
  assert.ok(!term.bytes().includes(rejected) && !term.bytes().includes(replacement));
  assert.deepEqual(f.checks, [false, false]);
  assert.equal(f.requests.length, 0);
  const saved = await readFile(file, "utf8");
  assert.ok(saved.includes(replacement) && !saved.includes(rejected));
});

for (const form of ["direct", "paste", "split", "shorthand", "bare"] as const)
  test(`Account login: a direct command and key in one write never reach the draft (${form})`, async (t) => {
    const f = await provider(t);
    const term = await launch(t, f, chatArgs);
    await term.see(empty);
    const marker = "private-macro-value";
    const commands = {
      direct: `/login fixture --api-key\r${marker}\r`,
      paste: `\x1b[200~/login fixture\n${marker}\x1b[201~`,
      split: `/login fixture --api-key\r\x1b[200~${marker}\x1b[201~`,
      shorthand: `/logi fixture\r${marker}\r`,
      bare: `\x1b[200~/login\n${marker}\x1b[201~`,
    };
    term.send(commands[form]);
    const grid = await term.see(form === "split" ? /masked prompt|Keep using/ : /masked prompt/);
    assert.ok(!term.bytes().includes(marker));
    if (grid.includes("Keep using")) term.send("\r");
    await term.see(empty);
    await term.close();
    assert.ok(!term.bytes().includes(marker));
  });
const restored = /Press Enter to send[\s\S]*│ › Harbor question/;
const answered = /Harbor ready[\s\S]*Type your message/;

test("Prompts: recall after restart retains a refusal and a successful /resume retires the draft", async (t) => {
  const f = await recovery(t);
  const first = await f.start();
  await first.see(empty);
  await first.enter("Harbor question");
  await first.see(signChoice);
  await first.accept("Not now");
  await first.see(typed("Harbor question"));
  await first.close();
  const plain = await f.start();
  await plain.see(/ata -c[\s\S]*Type your message/);
  await plain.close();
  const next = await f.start(["-c"]);
  await next.see(typed("Harbor question"));
  next.send("\x15");
  await next.see(empty);
  next.send("\x10");
  await next.see(/→ Harbor question/);
  next.send("\r");
  await next.see(typed("Harbor question"));
  assert.equal(f.requests.length, 0);
  next.send("\r");
  await next.see(signChoice);
  assert.equal(f.refreshes(), 1);
  next.send("\r");
  (await f.callback())("first");
  await next.see(restored);
  next.send("\x03");
  await next.see(empty);
  await next.enter("/resume");
  await next.see(answered);
  await next.enter("/new");
  await next.see(/Ataraxia[\s\S]*Type your message/);
  await next.close();
  assert.equal(f.requests.length, 1);
});

for (const [form, pasted, question] of [
  ["NFD", "하버 질문 테스트".normalize("NFD"), "하버 질문 테스트"],
  ["zero-width space", "Harbor\u200b question", "Harbor question"],
] as const)
  for (const side of [false, true])
    test(`Pasted ${form} recovers once in ${side ? "side" : "main"} chat`, async (t) => {
      const f = await recovery(t);
      const term = await f.start();
      await term.see(/Type your message/);
      if (side) {
        term.send("\x14");
        await term.see(/Ask on the side/);
      }
      term.send(`\x1b[200~${pasted}\x1b[201~`);
      await term.see(/│ › (?!Type your|Ask on the side)\S/);
      term.send("\r");
      await term.see(signChoice);
      if (side) {
        await term.accept("Not now");
        await term.see(/│ › (?!Ask on the side)\S/);
        term.send("\x03");
        await term.see(/Ask on the side/);
        await term.enter(question);
        await term.see(signChoice);
        assert.equal(f.refreshes(), 1);
      }
      term.send("\r");
      (await f.callback())("first");
      const draft = await term.see(/(Press Enter to send|Use \/resume)[\s\S]*│ › \S/);
      assert.equal(f.requests.length, 0);
      term.send("\r");
      const reply = await term.see(done(/Harbor ready/, side ? /Ask on the side/ : /Type your message/));
      if (!side) {
        f.behavior.answer = "Second copy";
        await term.enter("/resume");
        await term.see(/Resume session|Second copy/);
        term.send("\x1b");
        await term.see(/Type your message/);
      }
      await term.close();
      assert.equal(f.requests.length, 1);
      assert.ok(draft.includes(`│ › ${question}`) && draft.includes("Press Enter to send"));
      assert.equal(reply.split(question).length, 2);
      assert.ok(JSON.stringify(f.requests[0]?.messages).includes(question));
      const signal = AbortSignal.timeout(LIMIT);
      const saved = await sessions(f.ws, signal);
      assert.equal(saved.length, side ? 0 : 1);
      if (saved[0]) {
        const chat = await restoreChat(f.ws, saved[0].id, signal);
        assert.deepEqual(
          chat.turns.map((turn) => turn.query),
          [question],
        );
        assert.deepEqual(chat.unanswered, []);
      }
    });

for (const route of [
  "automatic",
  "new chat",
  "history",
  "intervening",
  "changed",
  "restart",
  "queued",
]) {
  test(`Pending recovery: ${route} keeps the original identity until answered`, async (t) => {
    const f = await recovery(t);
    const idle = /Type your message/;
    const question = "Harbor question";
    let term = await f.start();
    f.behavior.retryAfter = "600";
    await term.see(idle);
    if (route === "new chat") {
      await f.store();
      await term.enter("Earlier question");
      await term.see(answered);
      await f.store("second");
      f.behavior.mode = "unavailable";
      await term.enter(question);
      await term.see(/Keep this chat/);
      await term.accept("Send in a new chat");
    } else {
      const paused = route === "history" ? f.pauseRefresh() : undefined;
      await term.enter(question);
      if (paused) {
        const response = await paused;
        term.send("Separate draft");
        await term.see(typed("Separate draft"));
        response.writeHead(401).end();
      }
      await term.see(signChoice);
      term.send("\r");
      (await f.callback())(route === "intervening" ? "first" : "second");
      if (route === "history") {
        await term.see(/Use \/resume[\s\S]*│ › Separate draft/);
        term.send("\x15");
        await term.see(idle);
        term.send("\x1b[A");
        await term.see(typed(question));
      } else await term.see(restored);
      if (route === "automatic") {
        f.behavior.mode = "unavailable";
        term.send("\r");
      }
    }
    if (route === "automatic" || route === "new chat") {
      await term.see(/Server unavailable[\s\S]*600s[\s\S]*│ › Harbor question/);
      f.behavior.mode = "answer";
      term.send("\r");
    } else if (route === "history") term.send("\r");
    else {
      term.send("\x03");
      await term.see(idle);
      if (route === "restart") {
        await f.store("first", true);
        await term.enter("Other refusal");
        await term.see(/Account 1[\s\S]*Add an account/);
        assert.equal(f.requests.length, 0);
        term.send("\r");
        await term.see(/Now using Account 1[\s\S]*│ › Other refusal/);
        term.send("\r");
        await term.see(signChoice);
        await term.close();
        await f.store("second");
        term = await f.start(["-c"]);
        await term.see(typed(question));
        term.send("\x03");
        await term.see(idle);
        await term.enter("Other refusal");
      } else {
        f.behavior.answer = "Other answer";
        if (route === "queued") {
          const paused = f.pauseRefresh();
          await f.store("first", true);
          // Restore the chosen destination before creating the unrelated turn.
          await term.enter("/accounts");
          await term.see(/Account 1[\s\S]*Add an account/);
          assert.equal(f.requests.length, 0);
          term.send("\r");
          await term.see(/Now using Account 1/);
          await term.enter("Other message");
          const response = await paused;
          await term.enter(question);
          await term.see(/↳ 1 +Harbor question/);
          await f.store("second");
          response.writeHead(401).end();
          await term.see(signChoice);
          await term.accept("Not now");
          await term.see(typed("Other message"));
          term.send("\x15");
          await term.see(idle);
          term.send("\x1b[A");
          await term.see(typed(question));
          f.behavior.answer = "Harbor ready";
          term.send("\r");
          await term.see(/Account changed[\s\S]*Account 2[\s\S]*│ › Harbor question/);
          assert.equal(f.requests.length, 0);
          term.send("\r");
        } else {
          await term.enter("Other message");
          await term.see(/Other answer[\s\S]*Type your message/);
          f.behavior.answer = "Harbor ready";
          for (const c of question) term.send(c);
          await term.see(/│ › Harbor question/);
          term.send("\r");
          if (route === "changed") {
            await term.see(/Keep this chat/);
            assert.deepEqual(f.accounts, ["second"]);
            await term.close();
            return;
          }
        }
      }
    }
    await term.see(answered);
    const count = f.requests.length;
    if (route !== "restart" && route !== "queued") {
      f.behavior.answer = "Sent again";
      await term.enter("/resume");
      const result = await term.see(/Resume session|Sent again|Not now|Keep this chat/);
      assert.match(result, /Resume session/);
      assert.equal(f.requests.length, count);
      term.send("\x1b");
      await term.see(/Type your message/);
    }
    await term.close();
    const signal = AbortSignal.timeout(LIMIT);
    const [saved] = await sessions(f.ws, signal);
    assert.ok(saved);
    const chat = await restoreChat(f.ws, saved.id, signal);
    assert.deepEqual(
      chat.unanswered?.map((row) => row.query),
      route === "restart" ? [question] : route === "queued" ? ["Other message"] : [],
    );
    assert.equal(
      chat.turns.filter((turn) => turn.query === (route === "restart" ? "Other refusal" : question))
        .length,
      1,
    );
  });
}

async function failedTurnHint(term: Awaited<ReturnType<typeof launch>>, ws: Workspace, query: string) {
  const screen = await term.see(new RegExp(`Server unavailable[\\s\\S]*600s[\\s\\S]*│ › ${query}`));
  assert.doesNotMatch(screen, /\/resume turn /);
  const s = AbortSignal.timeout(LIMIT);
  const [file] = await sessions(ws, s);
  assert.ok(file);
  const id = (await restoreChat(ws, file.id, s)).unanswered?.findLast((p) => p.query === query)?.id;
  assert.ok(id);
  return id;
}

test("A separate 503 with identical text is not retired by sign-in recovery", async (t) => {
  const f = await recovery(t);
  f.behavior.retryAfter = "600";
  await f.store();
  const term = await f.start();
  await term.see(/Type your message/);
  f.behavior.mode = "unavailable";
  await term.enter("Harbor question");
  const original = await failedTurnHint(term, f.ws, "Harbor question");
  term.send("\x03");
  await term.see(/Type your message/);
  f.behavior.mode = "expired";
  await term.enter("Harbor question");
  await term.see(signChoice);
  term.send("\r");
  (await f.callback())("second");
  await term.see(restored);
  f.behavior.mode = "answer";
  term.send("\r");
  await term.see(answered);
  await term.close();
  const signal = AbortSignal.timeout(LIMIT);
  const [saved] = await sessions(f.ws, signal);
  assert.ok(saved);
  const chat = await restoreChat(f.ws, saved.id, signal);
  assert.deepEqual(
    chat.unanswered?.map((row) => row.id),
    [original],
  );
  assert.equal(chat.turns.length, 1);
});

test("Automatic resend stops at a second refusal even without a completed login", async (t) => {
  const f = await recovery(t);
  const term = await f.start();
  await term.see(/Type your message/);
  await term.enter("Harbor question");
  await term.see(signChoice);
  await term.accept("Not now");
  await term.see(typed("Harbor question"));
  await f.store("second");
  f.behavior.mode = "expired";
  term.send("\r");
  await term.see(/Account changed[\s\S]*Account 2[\s\S]*│ › Harbor question/);
  assert.equal(f.requests.length, 0);
  term.send("\r");
  const result = await term.see(/Access still denied[\s\S]*(Not now|│ › Harbor question)/);
  assert.doesNotMatch(result, /Not now/);
  term.send(" x");
  await term.see(/│ › Harbor question x/);
  assert.deepEqual(f.accounts, ["second"]);
  await term.close();
});

for (const state of ["draft", "running", "queued", "queued and draft"]) {
  test(`Review: leaving a refused side chat preserves main work (${state})`, async (t) => {
    const working = state !== "draft";
    const queued = state.startsWith("queued");
    const draft = state.endsWith("draft");
    const f = await recovery(t);
    await f.store();
    const term = await f.start();
    await term.see(/Type your message/);
    await term.enter("Main turn");
    await term.see(answered);
    if (working) {
      const started = Promise.withResolvers<void>();
      f.behavior.mode = "stall";
      f.behavior.onStart = started.resolve;
      await term.enter("Work in progress");
      await bounded(started.promise, () => "Main request never started");
      if (queued) {
        await term.enter("Queued next");
        await term.see(/↳ 1 +Queued next/);
      }
      f.behavior.mode = "answer";
    }
    await f.store("second");
    await term.enter("/btw Harbor question");
    await term.see(/Keep this chat/);
    if (draft) {
      term.send("\r");
      await term.see(typed("Harbor question"));
      term.send("\x14");
      await term.see(working ? /Queue a message/ : answered);
      term.send("Main unsent draft");
      await term.see(typed("Main unsent draft"));
      term.send("\x14");
      await term.see(typed("Harbor question"));
      term.send("\r");
      await term.see(/Keep this chat/);
    }
    f.behavior.answer = "New main reply";
    await term.accept("Send in a new chat");
    const shown = await term.see(
      /New main reply[\s\S]*│ › (Main unsent draft|Queued next|Type your message)/,
    );
    assert.doesNotMatch(
      JSON.stringify(f.requests.at(-1)),
      /Main unsent draft|Main turn|Work in progress|Queued next/,
    );
    if (draft) assert.match(shown, /│ › Main unsent draft/);
    if (queued && draft) {
      term.send("\x15");
      await term.see(/Type your message/);
      term.send("\x1b[A");
      await term.see(/│ › Queued next/);
    } else if (queued) assert.match(shown, /│ › Queued next/);
    term.send("\x04");
    assert.equal(await term.exitCode(), 0);
  });
}

for (const failure of ["expired", "unavailable"])
  test(`Review: a replaced model retries the older failed ID, not the last unanswered one (${failure})`, async (t) => {
    const f = await provider(t, { alternate: true });
    const term = await launch(t, f, ["--model", "fixture/fixture"], { cols: 100 });
    await term.see(/Type your message/);
    f.behavior.answer = "Earlier ok";
    await term.enter("Earlier turn");
    await term.see(/Earlier ok[\s\S]*Type your message/);
    f.behavior.mode = "unsupported";
    await term.enter("Alpha question");
    await term.see(/unavailable for this account[\s\S]*│ › Alpha question/);
    term.send("\x03");
    await term.see(/Type your message/);
    f.behavior.mode = "unavailable";
    f.behavior.retryAfter = "600";
    await term.enter("Beta unrelated");
    await failedTurnHint(term, f.ws, "Beta unrelated");
    term.send("\x03");
    await term.see(/Type your message/);
    await term.enter("/model fixture/alternate");
    await term.see(/◢ alternate[\s\S]*Type your message/);
    f.behavior.mode = failure;
    await term.enter("Alpha question");
    if (failure === "unavailable") {
      const hinted = await failedTurnHint(term, f.ws, "Alpha question");
      await term.close();
      const signal = AbortSignal.timeout(LIMIT);
      const [session] = await sessions(f.ws, signal);
      assert.ok(session);
      const chat = await restoreChat(f.ws, session.id, signal);
      const alpha = chat.unanswered?.find((row) => row.query === "Alpha question");
      assert.ok(alpha);
      assert.equal(hinted, alpha.id);
      return;
    }
    await term.see(/Sign in to fixture[\s\S]*Not now/);
    term.send("\r");
    await term.see(/Hidden input/);
    term.send(`${f.secret}\r`);
    await term.see(/Press Enter to send[\s\S]*│ › Alpha question/);
    f.behavior.mode = "answer";
    f.behavior.answer = "Alpha answered";
    term.send("\r");
    await term.see(/Alpha answered[\s\S]*Type your message/);
    await term.close();
    const signal = AbortSignal.timeout(LIMIT);
    const [session] = await sessions(f.ws, signal);
    assert.ok(session);
    const chat = await restoreChat(f.ws, session.id, signal);
    assert.deepEqual(
      chat.turns.map((turn) => turn.query),
      ["Earlier turn", "Alpha question"],
    );
    assert.deepEqual(
      chat.unanswered?.map((row) => row.query),
      ["Beta unrelated"],
    );
  });

test("A key refused after completed sign-in offers sign-in again after restart", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "expired";
  const args = ["--model", "fixture/fixture"];
  let term = await launch(t, f, args);
  await term.see(/Type your message/);
  await term.enter("Key question");
  await term.see(/Sign in to fixture[\s\S]*Not now/);
  term.send("\r");
  await term.see(/Hidden input/);
  term.send(`${f.secret}\r`);
  await term.see(/Press Enter to send[\s\S]*│ › Key question/);
  term.send("\r");
  await term.see(/Access still denied[\s\S]*│ › Key question/);
  assert.equal(f.requests.length, 2);
  await term.close();
  term = await launch(t, f, ["-c", ...args]);
  await term.see(typed("Key question"));
  term.send("\r");
  await term.see(/Sign in to fixture[\s\S]*Not now/);
  await term.accept("Not now");
  await term.see(typed("Key question"));
  term.send("\r");
  await term.see(/Sign in to fixture[\s\S]*Not now/);
  assert.deepEqual(f.authorized, [true, true, true]);
  await term.close();
});

for (const change of ["adding", "replacing", "refused again"]) {
  test(`Review: restart with a model key (${change})`, async (t) => {
    const configured = change !== "adding";
    const f = await provider(t);
    const dir = f.env.SENPI_CODING_AGENT_DIR;
    await writeFile(join(dir, "auth.json"), "{}");
    const path = join(dir, "models.json");
    const models = JSON.parse(await readFile(path, "utf8"));
    if (configured) {
      models.providers.fixture.apiKey = "stale";
      await writeFile(path, JSON.stringify(models));
    }
    const args = ["--model", "fixture/fixture"];
    f.behavior.mode = "expired";
    let term = await launch(t, f, args);
    await term.see(/Type your message/);
    await term.enter("Key question");
    await term.see(/Not now/);
    await term.accept("Not now");
    await term.see(typed("Key question"));
    await term.close();
    models.providers.fixture.apiKey = f.secret;
    await writeFile(path, JSON.stringify(models));
    f.behavior.mode = change === "refused again" ? "expired" : "answer";
    f.behavior.answer = "Key accepted";
    term = await launch(t, f, ["-c", ...args]);
    await term.see(typed("Key question"));
    term.send("\r");
    if (change === "refused again") {
      await term.see(/Sign in to fixture[\s\S]*Not now/);
      await term.accept("Not now");
      await term.see(typed("Key question"));
      term.send("\r");
      await term.see(/Not now/);
    } else assert.match(await term.see(/Key accepted|Not now/), /Key accepted/);
    assert.deepEqual(f.authorized, configured ? [false, true] : [true]);
    await term.close();
  });
}

for (const retype of [false, true]) {
  test(`Review: one saved answer after ${retype ? "clearing and retyping" : "changing account"}`, async (t) => {
    const f = await recovery(t);
    let term = await f.start();
    await term.see(/Type your message/);
    await term.enter("Harbor question");
    await term.see(signChoice);
    term.send("\r");
    (await f.callback())(retype ? "first" : "second");
    await term.see(restored);
    if (retype) {
      term.send("\x03");
      await term.see(/Type your message/);
      await term.enter("Harbor question");
    } else term.send("\r");
    await term.see(answered);
    assert.equal(JSON.stringify(f.requests[0]?.messages).match(/Harbor question/g)?.length, 1);
    await term.close();
    const signal = AbortSignal.timeout(LIMIT);
    const saved = await sessions(f.ws, signal);
    assert.equal(saved.length, 1);
    const [session] = saved;
    assert.ok(session);
    const chat = await restoreChat(f.ws, session.id, signal);
    assert.deepEqual(chat.unanswered, []);
    assert.equal(chat.turns.length, 1);
    term = await f.start(["-c"]);
    const display = await term.see(answered);
    assert.equal(display.match(/Harbor question/g)?.length, 1);
    await term.enter("/sessions");
    const picker = await term.see(/Resume session[\s\S]*Esc cancel/);
    assert.equal(
      picker
        .split("Resume session")
        .at(-1)
        ?.match(/Harbor question/g)?.length,
      1,
    );
    term.send("\x1b");
    await term.see(/Type your message/);
    await term.close();
  });
}

test("Recovery: manual /resume asks again; editing releases the refused question", async (t) => {
  const f = await recovery(t);
  const term = await f.start();
  await term.see(/Type your message/);
  await term.enter("Harbor question");
  await term.see(signChoice);
  await term.accept("Not now");
  await term.see(typed("Harbor question"));
  term.send("\x03");
  await term.see(/Type your message/);
  await term.enter("/resume");
  await term.see(signChoice);
  assert.equal(f.refreshes(), 1);
  assert.equal(f.requests.length, 0);
  await term.accept("Not now");
  await term.see(typed("Harbor question"));
  await f.store();
  term.send(" edited");
  await term.see(/│ › Harbor question edited/);
  term.send("\r");
  await term.see(answered);
  assert.equal(f.requests.length, 1);
  assert.match(JSON.stringify(f.requests[0]), /Harbor question edited/);
  await term.close();
});
for (const mode of ["typing", "queued", "hidden"]) {
  test(`Recovery: ${mode} during an outstanding refresh`, async (t) => {
    const f = await recovery(t);
    const term = await f.start();
    await term.see(/Type your message/);
    const waiting = f.pauseRefresh();
    await term.enter(mode === "hidden" ? "/btw Harbor question" : "Harbor question");
    const response = await waiting;
    if (mode === "hidden") {
      term.send("\x14");
      await term.see(/Type your message/);
    } else if (mode === "queued") {
      await term.enter("Next draft");
      await term.see(/↳ 1 +Next draft/);
    } else {
      term.send("Next draft");
      await term.see(typed("Next draft"));
    }
    response.writeHead(401).end();
    if (mode === "hidden") {
      await term.see(/BTW · Ctrl\+T to return/);
      term.send("Main draft");
      await term.see(typed("Main draft"));
      term.send("\x14");
    }
    await term.see(signChoice);
    await term.accept("Not now");
    await term.see(typed(mode === "typing" ? "Next draft" : "Harbor question"));
    if (mode === "hidden") {
      term.send("\x14");
      await term.see(typed("Main draft"));
    } else {
      term.send("\x15");
      await term.see(/Type your message/);
      term.send("\x1b[A");
      await term.see(typed(mode === "typing" ? "Harbor question" : "Next draft"));
    }
    assert.equal(f.requests.length, 0);
    await term.close();
  });
}

for (const anonymous of [false, true]) {
  test(`Recovery: another terminal signs in with unchanged login ID (anonymous: ${anonymous})`, async (t) => {
    const f = await recovery(t, anonymous);
    if (anonymous) await f.store();
    const term = await f.start();
    await term.see(/Type your message/);
    await term.enter("Harbor question");
    if (anonymous) await term.see(answered);
    else {
      await term.see(signChoice);
      await term.accept("Not now");
      await term.see(typed("Harbor question"));
    }
    const other = await f.start();
    await other.see(/Type your message/);
    await other.enter("/login fixture-oauth");
    await other.see(/→ Keep using this account/);
    await other.accept("Add another account");
    (await f.callback())("first");
    await other.see(/Signed in/);
    await other.close();
    // The writer drops the just-added slot. Re-select the original without
    // minting a new receipt: only the other terminal's sign-in changed it.
    await f.store();
    if (!anonymous) {
      term.send("\x03");
      await term.see(empty);
    }
    await term.enter("/accounts");
    await term.see(/Account 1[\s\S]*Add an account/);
    term.send("\r");
    await term.see(/Now using Account 1/);
    if (anonymous) {
      await term.enter("Protected followup");
      await term.see(/Continue this chat/);
      term.send("\x1b");
      await term.see(typed("Protected followup"));
    } else {
      await term.enter("Harbor question");
      await term.see(answered);
    }
    assert.deepEqual(f.accounts, ["first"]);
    await term.close();
  });
}
for (const account of ["second", "first", "anonymous"]) {
  test(`Recovery: expired refresh, one Enter as ${account}`, async (t) => {
    const f = await recovery(t);
    const term = await f.start();
    await term.see(/Type your message/);
    await term.enter("Harbor question");
    await term.see(signChoice);
    assert.equal(await present(f.opened), false);
    assert.equal(f.refreshes(), 1);
    term.send("\r");
    (await f.callback())(account, account === "anonymous");
    await term.see(restored);
    assert.equal(f.requests.length, 0);
    term.send("\r");
    await term.see(answered);
    assert.deepEqual(f.accounts, [account]);
    await term.close();
    const signal = AbortSignal.timeout(5000);
    const [latest] = await sessions(f.ws, signal);
    assert.ok(latest);
    const chat = await restoreChat(f.ws, latest.id, signal);
    assert.deepEqual(
      chat.turns.map((turn) => turn.query),
      ["Harbor question"],
    );
    assert.deepEqual(chat.unanswered, []);
  });
}

for (const cancel of ["Not now", "Esc", "anonymous", "side"]) {
  test(`Recovery: ${cancel} keeps the question and asks again without a request`, async (t) => {
    const f = await recovery(t, cancel === "anonymous");
    const term = await f.start();
    await term.see(/Type your message/);
    await term.enter(`${cancel === "side" ? "/btw " : ""}Harbor question`);
    await term.see(signChoice);
    if (cancel === "Esc") {
      term.send("\r");
      await f.callback();
      await term.see(/Waiting for sign-in +Esc cancel/);
      term.send("\x1b");
      await term.see(typed("Harbor question"));
      term.send("\r");
      await term.see(signChoice);
    }
    for (let i = 0; i < 2; i++) {
      await term.accept("Not now");
      await term.see(typed("Harbor question"));
      term.send("\r");
      await term.see(signChoice);
    }
    assert.equal(f.refreshes(), 1);
    assert.equal(f.requests.length, 0);
    term.send("\r");
    (await f.callback(cancel === "Esc" ? 2 : 1))();
    await term.see(restored);
    term.send("\r");
    await term.see(cancel === "side" ? /Harbor ready[\s\S]*Ask on the side/ : answered);
    assert.deepEqual(f.accounts, ["second"]);
    await term.close();
  });
}

for (const anonymous of [true, false])
  test(`Recovery: second refusal keeps the draft without another panel (anonymous: ${anonymous})`, async (t) => {
    const f = await recovery(t, anonymous);
    const term = await f.start();
    await term.see(/Type your message/);
    await term.enter("Harbor question");
    await term.see(signChoice);
    term.send("\r");
    (await f.callback())();
    await term.see(restored);
    f.behavior.mode = "expired";
    term.send("\r");
    await term.see(/Access still denied[\s\S]*│ › Harbor question/);
    assert.deepEqual(f.accounts, ["second"]);
    assert.equal(await readFile(f.opened, "utf8"), "1");
    await term.close();
  });

test("Recovery: missing pin offers sign-in once, Esc leaves the draft", async (t) => {
  const f = await recovery(t);
  await f.store("missing");
  const term = await f.start();
  await term.see(/Type your message/);
  await term.enter("Harbor question");
  await term.see(/pinned account is missing[\s\S]*Not now/);
  term.send("\x1b");
  await term.see(typed("Harbor question"));
  assert.equal(f.requests.length, 0);
  assert.equal(await present(f.opened), false);
  await term.close();
});

test("Recovery: two busy failures survive restart and retire every failed ID on success", async (t) => {
  const f = await recovery(t);
  await f.store();
  let term = await f.start();
  await term.see(/Type your message/);
  await term.enter("Earlier turn");
  await term.see(answered);
  const busy = join(f.root, "busy");
  await writeFile(busy, "");
  await term.enter("Harbor question");
  const kept = /Harbor ready[\s\S]*store is busy[\s\S]*│ › Harbor question/;
  await term.see(kept);
  const signal = AbortSignal.timeout(30000);
  const [session] = await sessions(f.ws, signal);
  assert.ok(session);
  // Opening a session through restoreChat here would compete with the writer's lock.
  const recorded = fileState(dirname(session.path), async () => {
    const ids = new Set<string>();
    for (const line of (await readFile(session.path, "utf8")).trim().split("\n")) {
      const entry = JSON.parse(line);
      if (entry.customType === "ata-attempt" && entry.data.failureCode === "auth_busy")
        ids.add(entry.data.id);
    }
    return ids.size === 2 || undefined;
  });
  term.send("\r");
  await recorded;
  await term.see(kept);
  assert.equal(f.requests.length, 1);
  await term.close();
  const failed = await restoreChat(f.ws, session.id, signal);
  assert.equal(failed.unanswered?.filter((row) => row.failureCode === "auth_busy").length, 2);
  await unlink(busy);
  term = await f.start(["-c"]);
  await term.see(typed("Harbor question"));
  f.behavior.answer = "Recovered once";
  term.send("\r");
  await term.see(/Recovered once[\s\S]*Type your message/);
  await term.close();
  term = await f.start(["-c"]);
  const display = await term.see(/Recovered once[\s\S]*Type your message/);
  assert.equal(display.match(/Harbor question/g)?.length, 1);
  await term.enter("/resume");
  await term.see(/Resume session/);
  assert.equal(f.requests.length, 2);
  term.send("\x1b");
  await term.see(/Type your message/);
  await term.close();
  assert.deepEqual((await restoreChat(f.ws, session.id, signal)).unanswered, []);
});

for (const where of ["main", "side", "login"]) {
  test(`Recovery: ${where} protects copied history from another account`, async (t) => {
    const f = await recovery(t);
    await f.store();
    const term = await f.start();
    await term.see(/Type your message/);
    await term.enter("Private history");
    await term.see(answered);
    if (where === "side") {
      f.behavior.answer = "Side ready";
      await term.enter("/btw Same account");
      await term.see(/Side ready/);
      assert.match(JSON.stringify(f.requests.at(-1)), /Private history/);
      term.send("\x14");
      await term.see(answered);
    }
    if (where === "login") {
      await term.enter("/login fixture-oauth");
      await term.see(/→ Keep using this account/);
      await term.accept("Add another account");
      (await f.callback())();
      await term.see(/Signed in/);
    } else await f.store("second");
    const count = f.requests.length;
    await term.enter(`${where === "main" ? "" : "/btw "}Harbor question`);
    await term.see(/Keep this chat[\s\S]*Send in a new chat/);
    assert.equal(f.requests.length, count);
    term.send("\r");
    await term.see(typed("Harbor question"));
    if (where !== "main") {
      term.send("\x14");
      await term.see(answered);
      term.send("\x14");
      await term.see(typed("Harbor question"));
    } else await term.see(/Private history[\s\S]*Harbor ready/);
    assert.equal(f.requests.length, count);
    term.send("\r");
    await term.see(/Keep this chat/);
    f.behavior.answer = "Fresh chat";
    await term.accept("Send in a new chat");
    await term.see(/Fresh chat[\s\S]*Type your message/);
    assert.equal(f.requests.length, count + 1);
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /Private history|Harbor ready/);
    await term.close();
  });
}

for (const lang of ["en", "ko"]) {
  test(`Search session: ${lang} index hint is limited to the build, even across /new`, async (t) => {
    const f = await provider(t);
    const preload = join(f.root, "index-phases.mjs");
    await writeFile(
      preload,
      `
      import {registerHooks} from "node:module";
      import {existsSync, watch, writeFileSync} from "node:fs";
      let reads=0;
      globalThis.phase = (name) => new Promise(resolve => {
        const id = name === "build" ? name : "read" + (++reads);
        const release = () => { if (existsSync(id + ".go")) { watcher.close(); resolve(); } };
        const watcher = watch(".",release);
        writeFileSync(id + ".ready", "");
        release();
      });
      registerHooks({load(url,ctx,next){
        const result=next(url,ctx);
        if(!url.endsWith("/src/search-index.ts"))return result;
        const source=Buffer.from(result.source).toString()
          .replace("const rules = await loadRules(ws);", 'await globalThis.phase("build"); $&')
          .replace(/async function retrieveAsync\\([^]*?\\) \\{/, '$& await globalThis.phase("read");');
        return {...result,source};
      }});`,
    );
    const term = await launch(t, f, [...chatArgs, "--lang", lang], { node: ["--import", preload] });
    const idle = lang === "ko" ? ready : empty;
    const hint =
      lang === "ko"
        ? /이 대화의 첫 검색 때 색인을 만듭니다\./
        : /The first search in this chat builds the index\./;
    const timer =
      lang === "ko" ? /노트를 찾고 있습니다\s+(\d+)s\s+Esc/ : /Searching notes\s+(\d+)s\s+Esc/;
    await term.see(idle);
    for (const i of [1, 2, 3]) {
      if (i === 3) {
        await term.enter("/new");
        await term.see(done(/Ataraxia/, idle));
      }
      f.behavior.mode = "search";
      f.behavior.answer = `Answer ${i}`;
      await term.enter(`Find ${i}`);
      if (i === 1) {
        await term.see(done(hint, timer));
        await writeFile(join(f.root, "build.go"), "");
      }
      await fileState(f.root, () => stat(join(f.root, `read${i}.ready`)));
      const tick = Number(timer.exec(await term.see(timer))?.[1]);
      const grid = await term.see(new RegExp(timer.source.replace("(\\d+)", `(?!${tick}s)\\d+`)));
      assert.doesNotMatch(grid, hint);
      await writeFile(join(f.root, `read${i}.go`), "");
      await term.see(done(new RegExp(`Answer ${i}`), idle));
    }
    await term.close();
  });
}

test("Search session: separate questions refresh the same index", async (t) => {
  const f = await provider(t);
  const preload = join(f.root, "build-count.mjs");
  await writeFile(
    preload,
    `import {registerHooks} from 'node:module';
 registerHooks({load(url,ctx,next){
   const result=next(url,ctx);
   if(!url.endsWith('/src/search-index.ts'))return result;
   const text=Buffer.from(result.source).toString();
   const source=text.replace('const rules = await loadRules(ws);','if(globalThis.built)throw Error("unexpected rebuild");globalThis.built=true;const rules = await loadRules(ws);');
   if(source===text)throw Error('missing counter');
   return {...result,source};
 }});`,
  );
  const term = await launch(t, f, chatArgs, { node: ["--import", preload] });
  await term.see(empty);
  for (const [i, marker] of ["PRIVATE_PASSAGE", "UPDATED_RESULT", "LAST_RESULT"].entries()) {
    if (i) await writeFile(join(f.ws.vault, "Evidence.md"), `retrieval ${marker}`);
    f.behavior.mode = "search";
    f.behavior.answer = `Answer ${i}`;
    await term.enter(`Search ${i}`);
    await term.see(new RegExp(`Answer ${i}.*Type your message`, "s"));
    assert.ok(JSON.stringify(f.requests.at(-1)?.messages.at(-1)).includes(marker));
  }
  assert.equal(f.requests.length, 6);
  await term.close();
});
for (const scenario of ["slow", "escape", "failure"]) {
  test(`Search session: ${scenario} index leaves the answer running`, async (t) => {
    const f = await provider(t);
    const preload = join(f.root, "index-latency.mjs");
    await writeFile(
      preload,
      `import {registerHooks} from 'node:module';
    registerHooks({load(url,ctx,next){
      const result=next(url,ctx);
      if(!url.endsWith('/src/search-index.ts'))return result;
      const text=Buffer.from(result.source).toString();
      const source=text.replace('const rules = await loadRules(ws);',${JSON.stringify(scenario === "failure" ? 'throw new Error("EACCES: permission denied, read /PRIVATE_PATH");' : "await new Promise(done=>setTimeout(done,10500));const rules = await loadRules(ws);")});
      if(text===source)throw Error('missing index injection');
      return {...result,source};
    }});`,
    );
    const term = await launch(t, f, chatArgs, { node: ["--import", preload], cols: 50 });
    await term.see(empty);
    f.behavior.mode = "search";
    f.behavior.answer = "Finished here.";
    await term.enter("Find retrieval");
    if (scenario !== "failure") {
      await term.see(/The first search in this chat builds the index\.[\s\S]*Searching notes\s+[0-4]s/);
      if (scenario === "escape") term.send("\x1b");
      else await term.see(/Searching notes\s+[6-9]s/);
    }
    const grid = await term.see(/Finished here[\s\S]*Type your message/);
    assert.equal(f.requests.length, 2);
    if (scenario === "slow") assert.match(JSON.stringify(f.requests[1]), /PRIVATE_PASSAGE/);
    else {
      assert.doesNotMatch(JSON.stringify(f.requests[1]) + grid, /PRIVATE_PATH|PRIVATE_PASSAGE/);
      assert.equal(
        grid.match(scenario === "escape" ? /Search stopped/g : /Permission denied/g)?.length,
        1,
      );
    }
    await term.close();
  });
}
test("Stopped history: Ctrl+C reaches the side snapshot and later main requests", async (t) => {
  const f = await provider(t);
  f.behavior.mode = "partial";
  f.behavior.pieces = ["visible Ctrl C text"];
  const term = await launch(t, f, chatArgs);
  await term.see(empty);
  await term.enter("partial question");
  await term.see(/visible Ctrl C text/);
  term.send("\x03");
  await term.see(/Stopped/);
  f.behavior.mode = "answer";
  f.behavior.answer = "Side answer";
  await term.enter("/btw follow up");
  await term.see(/Side answer/);
  term.send("\x14");
  await term.see(empty);
  f.behavior.answer = "Main answer";
  await term.enter("follow up again");
  await term.see(/Main answer/);
  assert.equal(f.requests.length, 3);
  for (const packet of f.requests.slice(1))
    assert.match(JSON.stringify(packet), /partial question.*visible Ctrl C text.*stopped by user/);
  await term.close();
});
test("Stopped history: restart and confirm once with an unidentified account", async (t) => {
  const f = await recovery(t, true);
  await f.store();
  const first = await f.start();
  await first.see(empty);
  await first.enter("Private history");
  await first.see(answered);
  f.behavior.mode = "partial";
  f.behavior.pieces = ["Visible piece."];
  await first.enter("Second");
  await first.see(/Visible piece/);
  first.send("\x1b");
  await first.see(/Stopped/);
  await first.close();
  f.behavior.mode = "answer";
  f.behavior.answer = "Confirmed once";
  const term = await f.start(["-c"]);
  await term.see(/Visible piece/);
  await term.enter("Continue here");
  await term.see(/Continue this chat/);
  assert.equal(f.requests.length, 2);
  term.send("\x1b[A");
  await term.see(/→ Continue this chat/);
  term.send("\r");
  const grid = await term.see(/Confirmed once[\s\S]*Type your message|→ Keep the draft/);
  assert.match(grid, /Confirmed once/);
  assert.equal(f.requests.length, 3);
  assert.match(
    JSON.stringify(f.requests.at(-1)),
    /Private history.*Visible piece.*stopped by user.*Continue here/,
  );
  await term.close();
});

test("Recovery: confirmation covers one message, keeping the draft and starting fresh share nothing", async (t) => {
  const f = await recovery(t, true);
  await f.store();
  const term = await f.start();
  await term.see(/Type your message/);
  await term.enter("Private history");
  await term.see(answered);
  await f.store();
  await term.enter("Harbor question");
  const confirmation = done(
    said("earlier messages in this chat to the current account"),
    /→ Keep the draft[\s\S]*Send in a new chat[\s\S]*Continue this chat/,
  );
  await term.see(confirmation);
  assert.equal(f.requests.length, 1);
  f.behavior.answer = "Confirmed once";
  term.send("\x1b[A");
  await term.see(/→ Continue this chat/);
  term.send("\r");
  await term.see(/Confirmed once[\s\S]*Type your message/);
  assert.match(JSON.stringify(f.requests.at(-1)), /Private history/);
  await f.store();
  await term.enter("Next message");
  await term.see(confirmation);
  term.send("next message");
  term.send("\r");
  await term.see(typed("Next message"));
  assert.equal(f.requests.length, 2);
  term.send("\r");
  await term.see(confirmation);
  f.behavior.answer = "New answer";
  await term.accept("Send in a new chat");
  await term.see(/New answer/);
  assert.equal(f.requests.length, 3);
  assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /Private history|Confirmed once/);
  await term.close();
});

test("A browser that cannot open leaves the manual link and the unanswered question on screen", async (t) => {
  const f = await fixture(t);
  await mkdir(f.env.SENPI_CODING_AGENT_DIR, { recursive: true });
  const preload = join(f.root, "without-browser.mjs");
  await writeFile(preload, withoutBrowser(import.meta.resolve("@code-yeongyu/senpi")));
  const term = await launch(t, f, ["--lang", "ko"], { node: ["--import", pathToFileURL(preload).href] });
  await term.see(ready);
  await term.enter("합성 질문 A");
  await term.see(done(/합성 질문 A[\s\S]*\/login/));
  await term.enter("/login fixture-oauth");
  const manual = await term.see(/login\.fixture\.invalid {2}· {2}Ctrl\+Y로 링크를 복사하세요/);
  assert.match(manual, /합성 질문 A/);
  assert.match(manual, /Ctrl\+Y 링크 복사/);
  term.send("\x1b");
  const cancelled = await term.see(done(/합성 질문 A/));
  assert.doesNotMatch(cancelled, /login\.fixture\.invalid/);
  await term.close();
});

const fence = "\x60\x60\x60";
const counted = (text: string) => Array.from(text).length.toLocaleString("en-US");

test("/copy 2, /copy code and /copy all take the stored text and report its length", async (t) => {
  const f = await provider(t);
  const board = await clipboard(f);
  const term = await launch(t, { root: f.root, env: board.env }, chatArgs, {
    node: board.node,
    cols: 50,
  });
  await term.see(empty);
  await term.enter("/copy code");
  await term.see(/No code block in this conversation/);
  const long = `    value = "${"wrapped ".repeat(12)}end"`;
  const answers = [
    `One\n\n${fence}sh\necho one\n${fence}`,
    `Two\n\n${fence}python\ndef two():\n${long}\n${fence}\n\nthen\n\n${fence}\n  plain block\n\ttabbed\n${fence}`,
    `Three ${"word ".repeat(260)}last`,
  ];
  for (const [i, answer] of answers.entries()) {
    f.behavior.answer = answer;
    await term.enter(`Question ${i + 1}\nsecond line`);
    // The second answer is longer than twelve lines and folds.
    await term.see([/echo one/, /\+10 lines/, /word\s+last/][i] ?? empty);
    await term.see(empty);
  }
  const blocks = ["echo one", `def two():\n${long}`, "  plain block\n\ttabbed"];
  const all = answers.map((answer, i) => `> Question ${i + 1}\n> second line\n\n${answer}`).join("\n\n");
  for (const [command, shown, copied] of [
    ["/copy", `Copied the last answer\\. ${counted(answers[2] ?? "")} characters`, answers[2]],
    ["/copy 2", `Copied answer 2 from the end\\. ${counted(answers[1] ?? "")} characters`, answers[1]],
    ["/copy 3", `Copied answer 3 from the end\\. ${counted(answers[0] ?? "")} characters`, answers[0]],
    ["/copy 4", "This conversation has 3 answers", answers[0]],
    ["/copy code", `Copied the last code block\\. ${counted(blocks[2] ?? "")} characters`, blocks[2]],
    [
      "/copy code 2",
      `Copied code block 2 from the end\\. ${counted(blocks[1] ?? "")} characters`,
      blocks[1],
    ],
    [
      "/copy code 3",
      `Copied code block 3 from the end\\. ${counted(blocks[0] ?? "")} characters`,
      blocks[0],
    ],
    ["/copy code 4", "This conversation has 3 code blocks", blocks[0]],
    ["/copy all", `Copied the conversation\\. ${counted(all)} characters`, all],
    ["/copy everything", "\\/copy code", all],
    ["/copy 0", "\\/copy code", all],
  ] as const) {
    await term.enter(command);
    await term.see(new RegExp(`${shown.replaceAll(" ", "\\s+")}[\\s\\S]*Type your message`));
    assert.equal(await board.read(), copied, command);
  }
  assert.match(counted(answers[2] ?? ""), /^1,\d{3}$/);
  await term.close();
  assert.equal(f.requests.length, 3);
  const [saved] = await sessions(f.ws, AbortSignal.timeout(5000));
  assert.ok(saved);
  assert.doesNotMatch(await readFile(saved.path, "utf8"), /\/copy/);
});

test("/copy without a working clipboard keeps the text in a private file and shows where", async (t) => {
  const f = await provider(t);
  const { env, node } = await clipboard(f, false);
  const term = await launch(t, { root: f.root, env }, [...chatArgs, "--lang", "ko"], {
    node,
    cols: 120,
  });
  const answer = `항구 준비 완료\n\n${fence}sh\nmake harbor\n${fence}`;
  f.behavior.answer = answer;
  await term.see(ready);
  await term.enter("질문");
  await term.see(done(/make harbor/));
  const file = join(f.ws.state, "copied", "last.md");
  for (const [command, text] of [
    ["/copy", answer],
    ["/copy code", "make harbor"],
    ["/copy all", `> 질문\n\n${answer}`],
  ] as const) {
    await term.enter(command);
    const screen = await term.see(
      done(new RegExp(`복사하지 못했습니다[\\s\\S]*${counted(text)}자를\\s+파일에\\s+저장했습니다`)),
    );
    assert.doesNotMatch(screen, /복사했습니다|Clipboard unavailable/);
    assert.match(
      screen,
      process.platform === "linux"
        ? /클립보드를\s+사용할\s+수\s+없습니다\.\s+필요한\s+프로그램:\s+`[\s\S]+\.\s+[\d,]+자를/
        : /클립보드를\s+사용할\s+수\s+없습니다\.\s+[\d,]+자를/,
    );
    assert.ok(screen.replace(/\s+/g, "").includes(file), screen);
    assert.equal(await readFile(file, "utf8"), text);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(dirname(file))).mode & 0o777, 0o700);
  }
  assert.deepEqual(await readdir(dirname(file)), ["last.md"]);
  await term.close();
  assert.equal(f.requests.length, 1);
});

test("/copy over SSH keeps an answer that is too long for the terminal in the private file", async (t) => {
  const f = await provider(t);
  const board = await clipboard(f);
  f.behavior.answer = "long words ".repeat(7000).trim();
  const ssh = { ...board.env, SSH_TTY: "/dev/stub" };
  const term = await launch(t, { root: f.root, env: ssh }, chatArgs, { node: board.node, cols: 120 });
  await term.see(empty);
  await term.enter("Question");
  await term.see(/long words[\s\S]*Type your message/);
  await term.enter("/copy");
  const file = join(f.ws.state, "copied", "last.md");
  const screen = await term.see(/Too long for your terminal[\s\S]*Saved 76,999 characters to/);
  assert.ok(screen.replace(/\s+/g, "").includes(file), screen);
  assert.equal(await readFile(file, "utf8"), f.behavior.answer);
  await term.close();
});

test("/copy completes its argument with Tab and lists the forms in help", async (t) => {
  const term = await launch(t, await provider(t), chatArgs);
  await term.see(empty);
  term.send("/copy c");
  await term.see(/Tab complete[\s\S]*│ › \/copy c +│/);
  term.send("\t");
  await term.see(/│ › \/copy code +│/);
  term.send("\x03");
  await term.see(empty);
  term.send("/copy a");
  await term.see(/│ › \/copy a +│/);
  term.send("\t");
  await term.see(/│ › \/copy all +│/);
  term.send("\x03");
  await term.see(empty);
  await term.close();
  for (const t of [(_: string, en: string) => en, (ko: string) => ko]) {
    const copy = commands(t).find((command) => command.name === "copy");
    assert.ok(copy?.argumentHint);
    assert.equal(copy.requiresArguments, false);
    assert.deepEqual(
      (await copy.getArgumentCompletions?.(""))?.map((item) => item.value),
      ["2", "code", "all"],
    );
    assert.match(help(t).text ?? "", /\/copy \S*2\S* \| code \| all/);
  }
});

test("Source selection: a wrapped code line and a link copy as they were written", async (t) => {
  const f = await provider(t);
  const { env, node, read } = await clipboard(f);
  const linked = { ...env, TERM_PROGRAM: "vscode" };
  const term = await launch(t, { root: f.root, env: linked }, chatArgs, { node, cols: 50, rows: 28 });
  const code = `if ready:\n    total = add(${Array.from({ length: 8 }, (_, i) => `value_${i}`).join(", ")})\n    done()`;
  const link = "Read [the guide](https://example.com/guide?x=1) first. END";
  f.behavior.answer = `${link}\n\n${fence}python\n${code}\n${fence}`;
  await term.see(empty);
  await term.enter("Example");
  const grid = (await term.see(/done\(\)[\s\S]*Type your message/)).split("\n");
  assert.ok(term.bytes().includes("\x1b]8;;https://example.com/guide?x=1\x1b\\"));
  assert.ok(grid.some((row) => row.includes("┆ ")));
  assert.ok(grid.every((row) => !row.includes("example.com")));
  const point = (str: string, last = false) => {
    const y = grid.findIndex((row) => row.includes(str));
    assert.notEqual(y, -1, str);
    const row = grid[y] ?? "";
    return `${visibleWidth(row.slice(0, row.indexOf(str))) + (last ? str.length : 1)};${y + 1}`;
  };
  for (const [from, to, source] of [
    [point("if ready"), point("done()", true), code],
    [point("Read"), point("END", true), link],
  ] as const) {
    term.send(`\x1b[<0;${from}M\x1b[<32;${to}M\x1b[<0;${to}m`);
    await term.see(new RegExp(`Copied ${source.length} characters|Original source`));
    assert.equal(await read(), source);
  }
  await term.close();
});
