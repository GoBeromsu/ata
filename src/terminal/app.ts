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
  SelectList,
  type SelectListTheme,
  stripTerminalSequences,
  TuiAltScreen,
  VStack,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { capture, textSource } from "../capture.ts";
import {
  homePath,
  initialize,
  type Location,
  modelName,
  resolveWorkspace,
  type Workspace,
} from "../config.ts";
import { decide, interview, interviewText, pending, profileText, propose, revise } from "../profile.ts";
import { explain, redact, UserError } from "../safety.ts";
import type { Answer, Job } from "../tasks.ts";
import { buildIndex, passage, readNote } from "../vault.ts";
import { clipped, cover, ends, inset, palette, type Translate } from "./design.ts";
import { shelf } from "./library.ts";
import { browserPage, commands, help, interviewPage, type Page, show } from "./views.ts";

type Options = Location & {
  lang?: string;
  local?: boolean;
  continue?: boolean;
  resume?: boolean | string;
};
const box = (render: (w: number) => string[]): Component => ({ render, invalidate() {} });
function view(answer: Answer, t: Translate): Page {
  const { job, items, source, summary, notices } = answer;
  const research = job.mode === "research";
  const notes = notices
    .filter((s) => !s.startsWith("Source excerpts"))
    .map((s) =>
      s.startsWith("No matching")
        ? t("근거를 찾지 못했습니다. 검색어를 조금 줄여 보세요.", s)
        : s.startsWith("Partial topic")
          ? t("일부 단어만 맞는 자료는 제외했습니다.", s)
          : s,
    );
  return {
    title: source?.title ?? job.query,
    caption: research
      ? t("웹 조사 · 저장하지 않음", "Public research · Unsaved")
      : summary || !items.length
        ? undefined
        : t("원문 발췌", "Source excerpt"),
    text: summary,
    items,
    source,
    notes,
    job,
  };
}

export async function terminal(options: Options, signal: AbortSignal) {
  const ko = (options.lang ?? process.env.ATA_LANG ?? "en").toLowerCase().startsWith("ko");
  const t: Translate = (k, e) => (ko ? k : e);
  let ws = await resolveWorkspace(options, process.cwd());
  if (ws && options.local) delete ws.config.model;
  const state = ws?.state ?? homePath(options);
  const device = new ProcessTerminal({ onExternalStdoutWrite() {} });
  const ui = new TuiAltScreen(device, true, state, { mouse: false, copyOnSelect: false });
  let color = palette(process.env.ATA_THEME === "light");
  const listTheme: SelectListTheme = {
    selectedPrefix: (s) => color.accent(s),
    selectedText: (s) => color.ink.bold(s),
    description: (s) => color.quiet(s),
    scrollInfo: (s) => color.mist(s),
    noMatch: (s) => color.quiet(s),
  };
  const editor = new Editor(
    ui,
    {
      borderColor: (s) => color.line(s),
      selectList: {
        ...listTheme,
        renderRow: ({ primary, description, isSelected }) => {
          const label = `/${primary.replace(/^\//, "")}`;
          return (
            (isSelected ? color.accent("› ") + color.ink.bold(label) : color.quiet(`  ${label}`)) +
            color.quiet(description ?? "")
          );
        },
      },
    },
    { paddingX: 0, autocompleteMaxVisible: 5 },
  );
  const catalog = commands(t);
  const order = new Map(catalog.map(({ name }, i) => [name, i]));
  const provider = new CombinedAutocompleteProvider(
    catalog.map((c) => ({ ...c, argumentHint: undefined })),
    state,
    null,
  );
  // Only let the built-in command branch run. No path, @-mention, shell or project discovery.
  editor.setAutocompleteProvider({
    triggerCharacters: ["/"],
    async getSuggestions(lines, line, col, opts) {
      if (line !== 0 || !/^\/[a-z]*$/i.test(lines[0] ?? "")) return null;
      const result = await provider.getSuggestions(lines, line, col, { ...opts, force: false });
      // A bare slash opens the catalog. Keep fuzzy ranking for typed commands.
      if (result && !ws)
        result.items = result.items.filter(({ value }) =>
          ["init", "help", "quit", "home"].includes(value),
        );
      if (result?.prefix === "/") {
        result.items.sort(
          (a, b) => (order.get(a.value) ?? catalog.length) - (order.get(b.value) ?? catalog.length),
        );
      }
      return result;
    },
    applyCompletion: (...args) => provider.applyCompletion(...args),
  });

  let page: Page | undefined;
  let back: Page | undefined;
  let answers: string[] | undefined;
  let message = "";
  let busy: AbortController | undefined;
  let stage = "";
  let started = 0;
  let pendingQuestion = "";
  let current: Promise<void> | undefined;
  const done = Promise.withResolvers<void>();
  let exiting = false;
  const refresh = () => ui.requestRender();
  const main = box((w) => {
    if (pendingQuestion) return show({ title: pendingQuestion }, w, color, t);
    if (page) return show(page, w, color, t);
    if (editor.isShowingAutocomplete() || busy) return [];
    return cover(w, device.rows, color);
  });
  const scroll = new ScrollView(main, {
    primary: true,
    follow: "none",
    scrollbar: "auto",
    scrollbarThumbStyle: (s) => color.line(s),
  });
  function details() {
    if (!page || !(page.job || page.items?.length || page.details || page.recent?.length || page.tasks))
      return;
    page.expanded = !page.expanded;
    scroll.scrollToStart();
    refresh();
  }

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
  function activity() {
    const labels: Record<string, string> = {
      "Public sources": t("공개 자료를 찾고 있습니다", "Looking up public sources"),
      "Searching Markdown": t("노트를 찾고 있습니다", "Searching notes"),
      "Reading evidence": t("근거를 읽고 있습니다", "Reading sources"),
      "Retrying provider · 1/1": t("한 번 더 연결하고 있습니다", "Reconnecting once"),
    };
    if (busy?.signal.aborted) return t("중단 중", "Stopping");
    if (stage.startsWith("Model ·"))
      return t("근거를 바탕으로 답변을 쓰고 있습니다", "Drafting an answer from the sources");
    return labels[stage] ?? stage;
  }

  function hint() {
    if (!ws) return t("/init ~/Notes   폴더 선택", "/init ~/Notes   Choose a folder");
    if (answers) return t("답변 입력", "Your answer");
    if (page?.tasks) return t("↑↓ 선택   Enter 편집", "↑↓ choose   Enter edit");
    if (page?.source) return t("/capture 로 원문 저장", "/capture to save this source");
    return t("무엇을 찾을까요?", "Ask a question");
  }

  const composer: Component = {
    invalidate() {
      editor.invalidate();
    },
    render(width) {
      return inset(width, (w) => {
        const p = color;
        const rows: string[] = [];
        const editing = editor.render(Math.max(2, w - 3));
        // The library puts completions after the lower border. Keep the caret at the bottom.
        const end = editor.isShowingAutocomplete()
          ? editing.findLastIndex((s) => /^─+$/.test(stripTerminalSequences(s)))
          : editing.length - 1;
        const divider = Math.max(2, end);
        const menu = editing.slice(divider + 1);
        if (menu.length) rows.push(...menu.map((s) => ` ${s}`), "");
        if (message)
          rows.push(
            ...wrapTextWithAnsi(redact(message), w)
              .slice(0, 4)
              .map((s) => p.accent(s)),
          );
        const elapsed = (performance.now() - started) / 1000;
        const folder =
          ws && !page && !menu.length && !busy
            ? clipped(
                redact(basename(ws.vault).normalize("NFC")).replace(/\s+/g, " "),
                Math.max(4, w - 24),
              )
            : "";
        if (device.rows >= 10) {
          if (busy) {
            const frame =
              process.env.ATA_REDUCED_MOTION === "1"
                ? "·"
                : ("⠂⠒⠲⠴⠤⠠"[Math.floor(elapsed * 5) % 6] ?? "·");
            const label = activity();
            const delay = elapsed >= 5 ? `   ${Math.floor(elapsed)}s` : "";
            rows.push(
              ends(`${p.accent(frame)}  ${p.quiet(clipped(label + delay, w - 11))}`, p.mist("Esc"), w),
            );
          } else rows.push(p.line("─".repeat(w)));
          rows.push("");
        }
        const empty = !editor.getText();
        const current = editing[1] ?? "";
        const action = page?.tasks
          ? t("Ctrl+O 상세", "Ctrl+O details")
          : page?.items?.length || page?.recent?.length
            ? page.expanded
              ? t("1 ↵ 열기", "1 ↵ open")
              : t("1 ↵ 열기   Ctrl+O 상세", "1 ↵ open   Ctrl+O details")
            : folder;
        const cue = action && w > visibleWidth(action) + 18 ? p.quiet(action) : "";
        const available = w - visibleWidth(cue) - 6;
        const hintText = hint();
        const shortcuts = t("   / 명령어", "   / commands");
        const placeholder = ends(
          CURSOR_MARKER +
            p.quiet(clipped(hintText, available)) +
            (folder && visibleWidth(hintText + shortcuts) <= available ? p.mist(shortcuts) : ""),
          cue,
          w - 3,
        );
        rows.push(
          (busy ? p.line("›  ") : p.accent("›  ")) + (empty ? (busy ? "" : placeholder) : current),
        );
        rows.push(...editing.slice(2, divider).map((s) => `   ${s}`));
        if (device.rows >= 10) {
          const right = !empty || !cue ? folder : "";
          const context = menu.length
            ? t("Tab 완성   Esc 닫기", "Tab complete   Esc close")
            : ws?.config.model && !page
              ? clipped(redact(ws.config.model), Math.max(0, w - visibleWidth(right) - 3))
              : page?.expanded
                ? t("Ctrl+O 접기", "Ctrl+O collapse")
                : page?.details
                  ? t("Ctrl+O 상세", "Ctrl+O details")
                  : "";
          rows.push(ends(p.quiet(context), p.quiet(right), w));
        }
        if (device.rows >= 20) rows.push("");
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
      if (
        page?.tasks &&
        !editor.getText() &&
        [Key.up, Key.down, Key.enter].some((key) => matchesKey(data, key))
      ) {
        page.tasks.list.handleInput(data);
        return refresh();
      }
      if (!answers && matchesKey(data, Key.ctrl("o"))) return details();
      if (matchesKey(data, Key.escape)) {
        if (editor.isShowingAutocomplete()) {
          editor.handleInput(data);
          editor.setText("");
        } else if (editor.getText()) editor.setText("");
        else if (message) message = "";
        else if (page?.expanded) return details();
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
      message = "";
      editor.handleInput(data);
      refresh();
    },
  };

  function editQuestion(job: Job) {
    // A literal /note, /aside or number from a shell question stays an ask.
    const guard = job.mode !== "ask" || /^(?:\/|\d{1,2}$)/.test(job.query.trim());
    home();
    editor.setText((guard ? `/${job.mode} ` : "") + redact(job.query));
  }

  async function previous(ws: Workspace, s: AbortSignal, which: boolean | string = true) {
    const { history } = await import("../tasks.ts");
    const id = typeof which === "string" ? which : undefined;
    const rows = await history(ws, which === false ? 1 : 20, s, id);
    s.throwIfAborted();
    const title = t("최근 작업", "Recent tasks");
    if (!rows[0])
      return navigate({
        title,
        caption: id
          ? t("이 폴더에는 해당 작업이 없습니다.", "No matching task in this folder.")
          : t("아직 작업이 없습니다.", "No tasks yet."),
      });
    if (which !== true) return editQuestion(rows[0]);
    const list = new SelectList(
      rows.map((r, i) => ({
        value: String(i),
        label: `[${i + 1}]  ${redact(r.query).replace(/\s+/g, " ")}`,
        description: r.status !== "completed" ? r.status : r.mode === "ask" ? undefined : r.mode,
      })),
      Math.max(2, Math.min(9, device.rows - 14)),
      {
        ...listTheme,
        renderRow: ({ primary, description, isSelected }) =>
          (isSelected ? color.accent("› ") + color.ink.bold(primary) : color.quiet(`  ${primary}`)) +
          color.mist(description ?? ""),
      },
      { minPrimaryColumnWidth: 18, maxPrimaryColumnWidth: 56 },
    );
    list.onSelect = ({ value }) => {
      const row = rows[Number(value)];
      if (row) editQuestion(row);
    };
    navigate({ title, tasks: { list, rows } });
  }

  async function open(ws: Workspace, ref: string, s: AbortSignal) {
    const n = /^\d+$/.test(ref) ? Number(ref) - 1 : undefined;
    if (page?.tasks && n !== undefined) {
      const row = page.tasks.rows[n];
      if (!row)
        throw new UserError(t("목록에 있는 번호를 입력하세요.", "Enter a number from this list."));
      return editQuestion(row);
    }
    const item = n === undefined ? undefined : page?.items?.[n];
    const path = n === undefined ? ref : (item?.path ?? page?.recent?.[n]?.path);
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
    const start = Math.max(note.start + 1, item ? item.line - 4 : 1);
    const part = passage(note, Math.min(start, note.lines.length), 120);
    s.throwIfAborted();
    const match =
      item && item.digest !== note.digest
        ? t("검색 이후 노트가 바뀌었습니다.", "This note changed since the search.")
        : "";
    navigate({
      title: note.title,
      caption: `${note.path}:${item?.line ?? part.line}${note.source ? `  ·  ${note.source}` : ""}`,
      text: part.text.trimStart().startsWith(`# ${note.title}\n`)
        ? part.text.trimStart().split("\n").slice(1).join("\n").trimStart()
        : part.text,
      details: `sha256  ${note.digest}`,
      notes: [
        match,
        part.end < note.lines.length ? t("일부 문단 표시 중", "Showing an excerpt") : "",
      ].filter(Boolean),
    });
  }

  async function submit(text: string, s: AbortSignal) {
    if (answers && ws) {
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
    text = text.trim();
    if (!text) return;
    const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text);
    const cmd = match?.[1]?.toLowerCase() ?? "ask";
    const arg = match ? (match[2] ?? "").trim() : text;
    const definition = catalog.find((c) => c.name === cmd);
    if (definition?.requiresArguments && !arg) {
      editor.setText(`/${cmd} `);
      throw new UserError(`/${cmd} ${definition.argumentHint}`);
    }
    if (cmd === "quit" || cmd === "exit") return exit();
    if (cmd === "help") return navigate(help(t));
    if (cmd === "home") return home();
    if (cmd === "details") return details();
    if (cmd === "init") {
      const folder = arg.startsWith("~/") ? join(homedir(), arg.slice(2)) : arg;
      ws = await initialize({ home: options.home, vault: folder });
      if (options.local) delete ws.config.model;
      home();
      return;
    }
    if (!ws)
      throw new UserError(
        t("먼저 /init 폴더경로로 노트를 연결하세요.", "Choose a folder with /init <folder>."),
      );
    if (/^\d{1,2}$/.test(text)) return open(ws, text, s);
    if (cmd === "recent") {
      stage = t("최근 노트 읽는 중", "Reading recent notes");
      const info = await shelf(ws, s);
      return navigate({
        title: t("최근 노트", "Recent notes"),
        recent: info.latest,
        caption: info.latest.length ? undefined : t("노트가 아직 없습니다.", "No notes yet."),
      });
    }
    if (cmd === "aside") {
      stage = arg ? t("Aside의 응답을 기다리고 있습니다", "Waiting for Aside") : "Aside";
      refresh();
      const { aside } = await import("../aside.ts");
      const reply = await aside(arg, s, ws.config.limits.seconds);
      return navigate(browserPage(reply, t));
    }
    if (cmd === "read") return open(ws, arg, s);
    if (cmd === "search") {
      stage = "Searching Markdown";
      pendingQuestion = arg;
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
    if (cmd === "history") return previous(ws, s);
    if (cmd === "model") {
      if (arg === "off") delete ws.config.model;
      else if (options.local)
        throw new UserError(
          t("--local 실행 중에는 모델을 켤 수 없습니다.", "Model selection is disabled under --local."),
        );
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
      return;
    }
    if (
      cmd === "ask" ||
      cmd === "verify" ||
      cmd === "compose" ||
      cmd === "research" ||
      cmd === "resume"
    ) {
      pendingQuestion = cmd === "resume" ? t("이전 작업 이어가기", "Resuming the previous task") : arg;
      scroll.scrollToStart();
      const { runTask, resume } = await import("../tasks.ts");
      const hooks = {
        signal: s,
        onModelFailure: (answer: Answer) => navigate(view(answer, t)),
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
  function run(text: string, restore?: string | boolean) {
    if (busy || exiting) return;
    if (text && !answers && !/^\/(aside|note|remember|init|approve)\b/i.test(text.trim()))
      editor.addToHistory(redact(text));
    message = "";
    busy = new AbortController();
    stage = t("준비 중", "Preparing");
    started = performance.now();
    const timer = setInterval(refresh, process.env.ATA_REDUCED_MOTION === "1" ? 1000 : 125);
    const request = AbortSignal.any([
      signal,
      busy.signal,
      AbortSignal.timeout((ws?.config.limits.seconds ?? 90) * 1000),
    ]);
    current = (ws && restore !== undefined ? previous(ws, request, restore) : submit(text, request))
      .catch((error) => {
        message = explain(error);
        if (ko && message.startsWith("The model returned missing or unknown citations"))
          message = "답변의 인용 번호를 확인할 수 없어 원문만 표시합니다.";
        if (ko && message.startsWith("Cancelled")) message = "중단했습니다. 다시 시도하려면 /resume";
        if (ko && message.startsWith("Stopped waiting."))
          message =
            "대기를 중단했습니다. Aside 작업이 계속될 수 있습니다. 다시 요청하기 전에 Aside에서 확인하세요.";
      })
      .finally(() => {
        clearInterval(timer);
        pendingQuestion = "";
        busy = undefined;
        current = undefined;
        if (!exiting) refresh();
      });
  }

  editor.onSubmit = (text) => run(text);
  const frame = new VStack([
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
    ui.start();
    if (!process.env.ATA_THEME) {
      ui.setTerminalColorSchemeNotifications(true);
      const apply = ({ background: bg }: import("@earendil-works/pi-tui").TerminalColors) => {
        if (!bg || exiting) return;
        color = palette(bg.r * 0.2126 + bg.g * 0.7152 + bg.b * 0.0722 >= 150);
        refresh();
      };
      void ui
        .queryTerminalColors({ timeoutMs: 200, onLateReply: apply })
        .then(apply)
        .catch(() => {});
    }
    if (ws && (options.continue || options.resume)) run("", options.continue ? false : options.resume);
    await done.promise;
    await current;
  } finally {
    signal.removeEventListener("abort", exit);
    ui.stop();
  }
}
