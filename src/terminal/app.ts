import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  CombinedAutocompleteProvider,
  type Component,
  CURSOR_MARKER,
  Editor,
  Key,
  matchesKey,
  ProcessTerminal,
  ScrollView,
  stripTerminalSequences,
  TuiAltScreen,
  VStack,
} from "@earendil-works/pi-tui";
import { capture, textSource } from "../capture.ts";
import { initialize, type Location, modelName, settings, type Workspace, workspace } from "../config.ts";
import { decide, interview, interviewText, pending, profileText, propose, revise } from "../profile.ts";
import { explain, redact, UserError } from "../safety.ts";
import type { Answer } from "../tasks.ts";
import { buildIndex, passage, readNote } from "../vault.ts";
import { clipped, cover, ends, header, inset, palette, type Translate } from "./design.ts";
import { demo, type Shelf, shelf } from "./library.ts";
import { commands, help, interviewPage, type Page, show } from "./views.ts";

type Options = Location & { lang?: string; local?: boolean; demo?: boolean };
const box = (render: (w: number) => string[]): Component => ({ render, invalidate() {} });
const questions = [
  "인출 연습 일주일 뒤 평균 정답률은 얼마였지?",
  "What was the average recall score after one week?",
];

function view(answer: Answer, t: Translate): Page {
  const { job, items, source, summary, notices } = answer;
  const research = job.mode === "research";
  const notes = notices.map((s) =>
    s.startsWith("Source excerpts")
      ? t("원문 발췌 · 모델 선택은 /model", "Excerpts only · Choose a model with /model")
      : s.startsWith("No matching")
        ? t("검색 결과가 없습니다. 더 짧은 표현으로 시도해 보세요.", s)
        : s,
  );
  return {
    title: source?.title ?? job.query,
    caption: research
      ? t("웹 조사 · 저장하지 않음", "Public research · Unsaved")
      : `${job.mode}  /  ${job.model ?? t("내 보관함", "Local vault")}`,
    text: summary,
    items,
    source,
    notes,
    usage: job.usage,
  };
}

export async function terminal(options: Options, signal: AbortSignal) {
  const ko = options.lang ? options.lang === "ko" : (process.env.ATA_LANG ?? "ko").startsWith("ko");
  const t: Translate = (k, e) => (ko ? k : e);
  const configured = options.demo
    ? false
    : options.vault || process.env.ATA_VAULT || (await settings(options)).config.vault;
  const sample = configured ? undefined : await demo(ko);
  let isDemo = !!sample;
  let ws: Workspace = sample?.ws ?? (await workspace(options));
  if (options.local) delete ws.config.model;
  const device = new ProcessTerminal({ onExternalStdoutWrite() {} });
  const ui = new TuiAltScreen(device, true, ws.state, { mouse: false, copyOnSelect: false });
  let color = palette(process.env.ATA_THEME === "light");
  const editor = new Editor(
    ui,
    {
      borderColor: (s) => color.line(s),
      selectList: {
        selectedPrefix: (s) => color.apricot(s),
        selectedText: (s) => color.violet.bold(s),
        description: (s) => color.quiet(s),
        scrollInfo: (s) => color.mint(s),
        noMatch: (s) => color.quiet(s),
      },
    },
    { paddingX: 0, autocompleteMaxVisible: 5 },
  );
  const provider = new CombinedAutocompleteProvider(commands(t), ws.state, null);
  // Only let the built-in command branch run. No path, @-mention, shell or project discovery.
  editor.setAutocompleteProvider({
    triggerCharacters: ["/"],
    async getSuggestions(lines, line, col, opts) {
      if (line !== 0 || !/^\/[a-z]*$/i.test(lines[0] ?? "")) return null;
      return provider.getSuggestions(lines, line, col, { ...opts, force: false });
    },
    applyCompletion: (...args) => provider.applyCompletion(...args),
  });

  let info: Shelf = { count: 0, latest: [], limited: false };
  let page: Page | undefined;
  let back: Page | undefined;
  let answers: string[] | undefined;
  let message = "";
  let busy: AbortController | undefined;
  let stage = "";
  let started = 0;
  let current: Promise<void> | undefined;
  const done = Promise.withResolvers<void>();
  let exiting = false;
  const refresh = () => ui.requestRender();
  const main = box((w) =>
    page ? show(page, w, color, t) : cover(w, device.rows, info, isDemo, color, t),
  );
  const scroll = new ScrollView(main, {
    primary: true,
    follow: "none",
    scrollbar: "auto",
    scrollbarThumbStyle: (s) => color.violet(s),
  });
  const bar = box((w) =>
    header(w, device.rows, basename(ws.vault), info, ws.config.model, isDemo, color, t),
  );

  function navigate(next?: Page, remember = true) {
    back = remember ? page : undefined;
    page = next;
    scroll.scrollToStart();
    refresh();
  }
  function home() {
    answers = undefined;
    message = "";
    navigate(undefined, false);
  }
  function exit() {
    exiting = true;
    busy?.abort();
    done.resolve();
  }
  async function loadShelf(s: AbortSignal) {
    info = await shelf(ws, s);
    refresh();
  }
  const placeholder = () =>
    answers
      ? t("답변을 입력하세요", "Type your answer")
      : isDemo && !page
        ? (questions[ko ? 0 : 1] ?? "")
        : page?.source
          ? t("이 원문을 저장하려면 /capture", "Type /capture to save this article")
          : t("노트에 질문하거나 / 로 명령어 찾기", "Ask your notes or type / for commands");

  const composer: Component = {
    invalidate() {
      editor.invalidate();
    },
    render(width) {
      return inset(width, (w) => {
        const p = color;
        const rows: string[] = [];
        if (busy) {
          const elapsed = (performance.now() - started) / 1000;
          const frame =
            process.env.ATA_REDUCED_MOTION === "1"
              ? "◆"
              : (Array.from("⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏")[Math.floor(elapsed * 8) % 10] ?? "•");
          rows.push(
            p.mint(`${frame}  ${stage}`) +
              p.quiet(`  ${elapsed.toFixed(1)}s  /  ${ws.config.limits.seconds}s`),
          );
        } else if (message) rows.push(p.rose(redact(message)));
        const draft = editor.render(Math.max(2, w - 3));
        const blank = !editor.getText();
        for (const [i, line] of draft.entries()) {
          if (i === 1) {
            const hint = blank && !busy ? CURSOR_MARKER + p.quiet(clipped(placeholder(), w - 4)) : line;
            rows.push((busy ? p.line("·  ") : p.apricot.bold("❯  ")) + hint);
          } else if (i === 0 || (i > 1 && /^─+$/.test(stripTerminalSequences(line))))
            rows.push(p.line("─".repeat(w)));
          else rows.push(`   ${line}`);
        }
        if (device.rows >= 10) {
          const left = busy
            ? t("Esc  중단", "Esc  cancel")
            : editor.isShowingAutocomplete()
              ? t("↑↓ 선택   Tab 완성   Esc 닫기", "↑↓ pick   Tab complete   Esc close")
              : page
                ? t("Esc 뒤로   PgUp/Dn 스크롤", "Esc back   PgUp/Dn scroll")
                : t("/ 명령어   ↑ 이전 질문", "/ commands   ↑ previous");
          const right = editor.isShowingAutocomplete()
            ? ""
            : busy
              ? t("종료 Ctrl+D", "Ctrl+D quit")
              : isDemo && !page
                ? t("Tab 예시   ↵ 질문", "Tab example   ↵ ask")
                : page?.items?.length
                  ? t("번호 ↵ 원문", "No. ↵ open")
                  : t("Ctrl+C 종료", "Ctrl+C quit");
          rows.push(ends(p.quiet(left), p.quiet(right), w));
        }
        if (device.rows >= 23) rows.push("");
        return rows;
      });
    },
    handleInput(data) {
      if (matchesKey(data, Key.ctrl("d"))) return exit();
      if (matchesKey(data, Key.ctrl("c"))) {
        if (busy) return busy.abort();
        if (editor.getText()) {
          editor.setText("");
          return refresh();
        }
        return exit();
      }
      if (busy) {
        if (matchesKey(data, Key.escape)) busy.abort();
        return;
      }
      if (matchesKey(data, Key.escape)) {
        if (editor.isShowingAutocomplete()) editor.handleInput(data);
        else if (editor.getText()) editor.setText("");
        else if (message) message = "";
        else if (answers) {
          answers = undefined;
          home();
        } else navigate(back, false);
        return refresh();
      }
      if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.pageUp)) {
        scroll.scrollBy(
          (matchesKey(data, Key.pageDown) ? 1 : -1) * Math.max(1, scroll.viewportHeight - 2),
        );
        return refresh();
      }
      if (!answers && matchesKey(data, Key.f1)) {
        navigate(help(t));
        return;
      }
      if (!answers && matchesKey(data, Key.ctrl("k"))) {
        editor.setText("/");
        editor.openAutocomplete();
        return refresh();
      }
      if (matchesKey(data, Key.tab) && !page && !editor.getText() && isDemo) {
        editor.setText(questions[ko ? 0 : 1] ?? "");
        return refresh();
      }
      message = "";
      editor.handleInput(data);
      refresh();
    },
  };

  async function open(ref: string, s: AbortSignal) {
    const n = /^\d+$/.test(ref) ? Number(ref) - 1 : undefined;
    const item = n === undefined ? undefined : page?.items?.[n];
    const path = n === undefined ? ref : (item?.path ?? (!page ? info.latest[n]?.path : undefined));
    if (!path)
      throw new UserError(t("목록에 있는 번호를 입력하세요.", "Enter a number from this list."));
    if (item && item.path === item.source) {
      if (page?.source) {
        const src = page.source;
        navigate({
          title: src.title,
          caption: src.url,
          text: src.content.slice(0, 30000),
          source: src,
          notes: src.content.length > 30000 ? [t("앞부분만 표시 중", "Showing a preview")] : [],
        });
      } else {
        stage = t("웹 원문 읽는 중", "Reading article");
        const { article } = await import("../research.ts");
        const src = await article(path, s);
        navigate({ title: src.title, caption: src.url, text: src.content.slice(0, 30000), source: src });
      }
      return;
    }
    const note = await readNote(ws, path);
    const start = item ? Math.max(1, item.line - 4) : note.start + 1;
    const part = passage(note, Math.min(start, note.lines.length), 120);
    s.throwIfAborted();
    const match =
      item && item.digest !== note.digest
        ? t("검색 이후 노트가 바뀌었습니다.", "This note changed since the search.")
        : "";
    navigate({
      title: note.title,
      caption: `${note.path}:${item?.line ?? part.line}${note.source ? `  ·  ${note.source}` : ""}`,
      text: part.text,
      notes: [
        match,
        part.end < note.lines.length ? t("일부 문단 표시 중", "Showing an excerpt") : "",
      ].filter(Boolean),
    });
  }

  async function submit(text: string, s: AbortSignal) {
    if (answers) {
      if (answers.length < interview.length) {
        if (text) interviewText([text]);
        answers.push(text);
        if (answers.length === interview.length && !answers.some(Boolean)) return home();
        navigate(interviewPage(answers, t), false);
      } else if (/^(네|yes|y)$/i.test(text)) {
        await revise(ws, "USER.md", interviewText(answers));
        answers = undefined;
        navigate(
          {
            title: t("답변 취향을 저장했습니다.", "Preferences saved"),
            caption: "USER.md · ata preferences --undo",
          },
          false,
        );
      } else home();
      return;
    }
    if (!text) return;
    if (/^\d{1,2}$/.test(text)) return open(text, s);
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text);
    const cmd = match?.[1]?.toLowerCase() ?? "ask";
    const arg = match ? (match[2] ?? "").trim() : text;
    const definition = commands(t).find((c) => c.name === cmd);
    if (definition?.requiresArguments && !arg) {
      editor.setText(`/${cmd} `);
      throw new UserError(`/${cmd} ${definition.argumentHint}`);
    }
    if (cmd === "quit" || cmd === "exit") return exit();
    if (cmd === "help") return navigate(help(t));
    if (cmd === "home") {
      home();
      return loadShelf(s);
    }
    if (cmd === "init") {
      const folder = arg.startsWith("~/") ? join(homedir(), arg.slice(2)) : arg;
      ws = await initialize({ home: options.home, vault: folder });
      if (options.local) delete ws.config.model;
      isDemo = false;
      home();
      await loadShelf(s);
      return;
    }
    if (cmd === "read") return open(arg, s);
    if (cmd === "search") {
      const index = await buildIndex(ws, s);
      const items = index.search(arg);
      const caption = `${index.notes} ${t("노트", "notes")}  /  ${items.length} ${t("결과", "results")}`;
      const notes = [];
      if (index.limited || index.skipped)
        notes.push(
          t(
            "읽지 못한 노트가 있습니다. ata doctor로 확인하세요.",
            "Some notes skipped. Check ata doctor.",
          ),
        );
      if (!items.length) notes.push(t("검색어를 짧게 줄여 보세요.", "Try a shorter search term."));
      return navigate({ title: arg, items, caption, notes });
    }
    if (cmd === "history") {
      const { history } = await import("../tasks.ts");
      const rows = await history(ws, 20, s);
      const body = rows
        .map(
          (r) =>
            `- **${r.status}** · ${r.mode} · \x60${r.id.slice(0, 18)}\x60\n  ${r.query}${r.usage ? `  ·  ${r.usage.total} tokens  ·  cache ${r.usage.cacheRead}` : ""}`,
        )
        .join("\n\n");
      return navigate({
        title: t("최근 작업", "Recent tasks"),
        caption: "/resume <id>",
        text: body || t("아직 작업이 없습니다.", "No tasks yet."),
      });
    }
    if (cmd === "model") {
      if (arg === "off") delete ws.config.model;
      else if (modelName.safeParse(arg).success) ws.config.model = arg;
      else
        throw new UserError(
          t("/model 제공자/모델 또는 /model off", "Use /model provider/id or /model off"),
        );
      return navigate({
        title: ws.config.model ?? t("로컬 검색", "Local search"),
        caption: t("이번 실행에만 적용됩니다.", "Applies to this session only."),
      });
    }
    if (cmd === "interview") {
      answers = [];
      return navigate(interviewPage(answers, t), false);
    }
    if (
      cmd === "remember" ||
      cmd === "memory" ||
      cmd === "approve" ||
      cmd === "reject" ||
      cmd === "undo"
    ) {
      if (cmd === "remember") await propose(ws, arg);
      if (cmd === "approve" || cmd === "reject") await decide(ws, arg, cmd === "approve");
      if (cmd === "undo") await revise(ws, "MEMORY.md");
      const list = await pending(ws);
      const body = list.map((row) => `- \x60${row.id}\x60  ${row.text}`).join("\n");
      return navigate({
        title: t("기억 검토", "Review memory"),
        text: [await profileText(ws, "MEMORY.md"), `## ${t("검토 대기", "Pending")}`, body || "—"].join(
          "\n\n",
        ),
        notes: ["/approve <id>  ·  /reject <id>  ·  /undo"],
      });
    }
    if (cmd === "capture" || cmd === "note") {
      let src = page?.source;
      if (cmd === "note") {
        const separator = arg.indexOf("|");
        if (separator < 1) throw new UserError(t("/note 제목 | 원문", "/note Title | original"));
        src = textSource(arg.slice(0, separator).trim(), arg.slice(separator + 1).trim());
      }
      if (!src)
        throw new UserError(
          t("먼저 /research URL 로 웹 원문을 열어 주세요.", "Open /research URL first."),
        );
      const receipt = await capture(
        ws,
        src,
        { template: cmd === "capture" && arg ? arg : undefined },
        s,
      );
      navigate({
        title: receipt.created
          ? t("원문을 보관했습니다.", "Source saved")
          : t("이미 보관한 원문입니다.", "Source already saved"),
        caption: receipt.path,
        text: `${receipt.title}\n\n\x60SHA-256 ${receipt.sha256}\x60`,
        notes: [`/read ${receipt.path}`],
      });
      await loadShelf(s);
      return;
    }
    if (
      cmd === "ask" ||
      cmd === "verify" ||
      cmd === "compose" ||
      cmd === "research" ||
      cmd === "resume"
    ) {
      const { runTask, resume } = await import("../tasks.ts");
      const hooks = {
        signal: s,
        onProgress: (value: string) => {
          stage = value;
          refresh();
        },
      };
      const result =
        cmd === "resume"
          ? await resume(ws, arg || undefined, hooks)
          : await runTask(ws, cmd, arg, hooks);
      return navigate(view(result, t));
    }
    throw new UserError(
      t("알 수 없는 명령입니다. /help 로 목록을 확인하세요.", "Unknown command. Try /help."),
    );
  }
  editor.onSubmit = (text) => {
    if (busy || exiting) return;
    if (text && !answers && !/^\/(note|remember|init|approve)\b/i.test(text))
      editor.addToHistory(redact(text));
    message = "";
    busy = new AbortController();
    stage = t("준비 중", "Preparing");
    started = performance.now();
    const timer = setInterval(refresh, process.env.ATA_REDUCED_MOTION === "1" ? 1000 : 125);
    const run = AbortSignal.any([
      signal,
      busy.signal,
      AbortSignal.timeout(ws.config.limits.seconds * 1000),
    ]);
    current = submit(text, run)
      .catch((error) => {
        message = explain(error);
      })
      .finally(() => {
        clearInterval(timer);
        busy = undefined;
        current = undefined;
        if (!exiting) refresh();
      });
  };

  const frame = new VStack([
    { component: bar, shrink: 0, visible: (v) => v.height >= 9 },
    { component: scroll, basis: 0, grow: 1 },
    { component: composer, shrink: 0 },
  ]);
  ui.setLayoutRoot(frame);
  ui.setFocus(composer);
  editor.focused = true;
  signal.addEventListener("abort", exit, { once: true });
  ui.onTerminalColorSchemeChange((scheme) => {
    if (process.env.ATA_THEME) return;
    color = palette(scheme === "light");
    refresh();
  });
  try {
    signal.throwIfAborted();
    await loadShelf(signal);
    ui.start();
    await done.promise;
    await current;
  } finally {
    signal.removeEventListener("abort", exit);
    ui.stop();
    await sample?.dispose();
  }
}
