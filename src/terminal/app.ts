import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  type Component,
  CURSOR_MARKER,
  isKeyRepeat,
  isKittyProtocolActive,
  Key,
  matchesKey,
  ScrollView,
  SelectList,
  type SelectListTheme,
  stripTerminalSequences,
  VStack,
  visibleWidth,
} from "@earendil-works/pi-tui";
import wordWrap from "wrap-ansi";
import { accountView, type Destination } from "../account-display.ts";
import { activeRow, type Inventory, inventory } from "../accounts.ts";
import { type AuditItem, watchAudit } from "../audit.ts";
import {
  AdmissionFailure,
  AuthenticationFailed,
  DraftRequired,
  ModelUnavailable,
  type Refusal,
  repairAccounts,
  restartedKey,
} from "../auth.ts";
import { capture, textSource } from "../capture.ts";
import {
  activePending,
  type Chat,
  compactChat,
  conversationRows,
  EscStop,
  hasProtectedContent,
  needsRecovery,
  nextEffort,
  normalizeQuestion,
  type PendingTurn,
  pendingTurn,
  resumable,
  setPendingEffort,
  waitingQuestion,
} from "../chat.ts";
import { sourceNumbers } from "../chat-references.ts";
import { failure, openKnowledge, openSearch, searchMode } from "../commands.ts";
import {
  conversationOnly,
  homePath,
  initialize,
  type Location,
  modelName,
  resolveWorkspace,
  updateSetting,
  type Workspace,
} from "../config.ts";
import { currentScope, replyText } from "../context.ts";
import { damageNotice } from "../conversation-list.ts";
import { type Listings, presence } from "../conversations.ts";
import { type Appearance, appearance, interfaceLanguage, language } from "../language.ts";
import type { Access } from "../permissions.ts";
import { capturePolicy } from "../policy.ts";
import { decide, interview, interviewText, pending, profileText, propose, revise } from "../profile.ts";
import { PassingError, type Retry, reason, ScopeChanged } from "../reply-flow.ts";
import { explain, RejectedQuestion, redact, statIfPresent, UserError } from "../safety.ts";
import { accessRevision, allowed } from "../scope.ts";
import type { Effort, efforts } from "../senpi.ts";
import { failureText, verified } from "../summary.ts";
import type { Answer, Job } from "../tasks.ts";
import { passage, readNote } from "../vault.ts";
import { accountMenu } from "./accounts.ts";
import { type Panel, prompt, signIn } from "./choose.ts";
import { closestProvider, privateLogin, resolveCommand, startsText } from "./commands.ts";
import {
  clipped,
  cover,
  ends,
  hud,
  margin,
  palette,
  spaces,
  type Translate,
  wrapWords,
} from "./design.ts";
import { type Draft, keepCopy, safe, saveDraft, takeDraft } from "./drafts.ts";
import { ChatScreen, composerInput, draftEnter, edit, pasteGuard, viewportKeys } from "./editor.ts";
import { finder } from "./find.ts";
import {
  type Desk,
  options as flags,
  inline,
  knowledge,
  saveOptions,
  type Target,
} from "./knowledge.ts";
import { openInEditor, openLogin, overSsh, shelf, trackMouse } from "./library.ts";
import { navigator, prompts, rejection } from "./prompts.ts";
import { Outbox } from "./queue.ts";
import { ChatTerminal } from "./selection.ts";
import { tab } from "./tab.ts";
import { anchorView } from "./transcript.ts";
import {
  answerTexts,
  browserPage,
  codeBlocks,
  commands,
  conversation,
  conversationText,
  heldPage,
  help,
  interviewPage,
  localized,
  type Page,
  savedPage,
  searchPage,
  show,
} from "./views.ts";

type Options = Location & {
  lang?: string;
  local?: boolean;
  continue?: boolean;
  resume?: boolean | string;
  // false ignores the project paired with the current folder.
  project?: string | boolean;
};
const box = (render: (w: number) => string[]): Component => ({ render, invalidate() {} });

type Recovery = {
  readonly question: string;
  readonly pending?: PendingTurn;
  readonly refused?: Refusal;
};
type Send = {
  readonly queued?: string;
  readonly resumeId?: string;
  readonly recovery?: Recovery;
  readonly automatic?: boolean;
  readonly confirmed?: boolean;
};

function recoveryAction(
  error: DraftRequired | AuthenticationFailed,
  send: Send,
  protectedChat: boolean,
) {
  if (send.automatic) return "notice";
  if (error instanceof AuthenticationFailed) return error.refusal?.signedIn ? "notice" : "login";
  if (!(error instanceof AdmissionFailure)) return send.resumeId && !protectedChat ? "fresh" : "notice";
  switch (error.code) {
    case "multiple_slots":
    case "account_unavailable":
    case "pin_changed":
    case "sign_in_required":
      return "login";
    case "account_changed_before_refresh":
    case "account_changed_after_refresh":
      return protectedChat ? "changed" : "fresh";
    case "account_unverified":
      return protectedChat ? "confirm" : "fresh";
    case "auth_busy":
    case "auth_failed":
    case "screen_changed":
      return "notice";
    default:
      return error.code satisfies never;
  }
}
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
          : localized(s, t),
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
  const savedUI = await appearance(homePath(options));
  let ko = (await interfaceLanguage(options.lang, savedUI)) === "ko";
  let theme: Appearance["theme"] =
    process.env.ATA_THEME === "light" || process.env.ATA_THEME === "dark"
      ? process.env.ATA_THEME
      : (savedUI.theme ?? "system");
  let systemLight = false;
  const t: Translate = (k, e) => (ko ? k : e);
  let ws = await resolveWorkspace(options, process.cwd());
  let scope = ws ?? (await conversationOnly(options));
  if (options.local) delete scope.config.model;
  const state = scope.state;
  // Notes, drafts and the conversation go through the selected project. Projects, memory and task
  // history stay on the folder itself.
  let access: Access = { ws: scope, check() {} };
  let noteSearch: ReturnType<typeof openSearch> | undefined;
  let embedded: ReturnType<typeof openSearch> | undefined;
  const observed = new Map<string, AuditItem>();
  let outside = 0;
  const recount = () => {
    outside = [...observed.keys()].filter((path) => allowed(access.ws, path)).length;
  };
  function adopt(next: Access) {
    access = next;
    scope = next.ws;
    noteSearch = undefined;
    embedded = undefined;
    recount();
  }
  // One search per open project. Hybrid uses keywords and links; note text reaches the embedding
  // server only for semantic mode or when the person adds --embedding.
  function noteFinder(embedding: boolean) {
    if (embedding) {
      embedded ??= openSearch(access, { embedding, local: options.local });
      return embedded;
    }
    noteSearch ??= openSearch(access, { local: options.local });
    return noteSearch;
  }
  const projectName = () => access.project?.project.name;
  const titleBar = tab(t);
  const device = new ChatTerminal({ onExternalStdoutWrite() {} });
  const ui = new ChatScreen(device, true, state, {
    mouse: true,
    wheelScrollLines: 3,
    copyOnSelect: false,
    copySelection: async (text) => {
      if (/^[\s\u2500-\u257f]+$/u.test(text)) return "";
      const result = await copyText(text);
      if (result !== true) return result;
      const count = Array.from(text).length;
      return t(
        `${count}자 복사했습니다.`,
        `Copied ${count} ${count === 1 ? "character" : "characters"}.`,
      );
    },
  });
  device.copyOnRelease = (enabled) => ui.setCopyOnSelect(enabled);
  let color = palette(theme === "light");
  const listTheme: SelectListTheme = {
    selectedPrefix: (s) => color.accent(s),
    selectedText: (s) => color.ink.bold(s),
    description: (s) => color.quiet(s),
    scrollInfo: (s) => color.mist(s),
    noMatch: (s) => color.quiet(s),
  };
  const catalog = commands(t);
  const paste = pasteGuard();
  const deliberate = draftEnter(() => Math.round(process.uptime() * 1000));
  let closedByCtrlD = Number.NEGATIVE_INFINITY;
  let loadingChats = false;
  const privateHistory = new Map<string, string[]>();
  let history = prompts(scope, privateHistory);
  let exitWarning = "";
  const blockedLogin = new WeakSet<object>();
  const privateInput = () =>
    t(
      "입력을 폐기했습니다. 키는 가려진 입력란에만 입력하세요. Esc 취소",
      "Input discarded. Use the masked prompt for keys. Esc to cancel.",
    );
  let providerNames: readonly string[] = [];
  function makeEditor(side = false) {
    const available = catalog.filter(({ name }) => {
      if (side)
        return ["btw", "copy", "find", "details", "help", "prompts", "quit", "exit"].includes(name);
      if (
        options.local &&
        ["login", "logout", "accounts", "model", "btw", "thinking", "new", "compact"].includes(name)
      )
        return false;
      return (
        ws ||
        [
          "init",
          "help",
          "quit",
          "exit",
          "home",
          "login",
          "logout",
          "accounts",
          "model",
          "btw",
          "copy",
          "compact",
          "summary",
          "find",
          "new",
          "sessions",
          "settings",
          "language",
          "status",
          "version",
          "rename",
          "delete",
          "prompts",
          "resume",
          "thinking",
          "aside",
        ].includes(name)
      );
    });
    const editor = composerInput(ui, () => color, listTheme, available, scope.state, input);
    const browse = navigator(editor, (text) => history.remember(text));
    editor.onChange = (text) => {
      browse.finish();
      if (privateLogin(editor.getExpandedText(), providerNames)) {
        blockedLogin.add(editor);
        editor.setText("");
        message = privateInput();
        return;
      }
      if (room.editor === editor && !text) room.supplied = undefined;
      if (
        exitWarning &&
        text &&
        !["/quit", "/exit"].some((command) => command.startsWith(text.trim().toLowerCase()))
      )
        exitWarning = "";
    };
    return Object.assign(editor, { browse });
  }
  type Room = {
    supplied?: object;
    chat: Chat;
    savedText?: string;
    background?: ReturnType<typeof conversationRows>;
    parent?: Pick<Chat, "binding" | "id">;
    sideRefusals?: Map<string, Recovery>;
    deferred?: () => void;
    draft?: string;
    activeId?: string;
    stream?: string;
    progress?: string;
    cancelSearch?: () => void;
    buildingIndex?: boolean;
    searchStarted?: number;
    queue: Outbox;
    countdown?: Retry;
    repeat?: PendingTurn;
    refusedCommand?: string;
    choseCompletion?: boolean;
    expansion?: string;
    cleared?: string;
    notice?: string;
    expanded?: boolean;
    stop?: AbortController;
    done?: Promise<void>;
    started?: number;
    // The level of the question being answered.
    effort?: Effort;
    editor: ReturnType<typeof makeEditor>;
  };
  let thread: Room = { chat: { turns: [] }, editor: makeEditor(), queue: new Outbox() };
  let side: Room | undefined;
  let room = thread;
  // Set only while a reopened chat keeps the effort of its last turn. Otherwise the config decides.
  let thinking: Effort | undefined;
  let reasoning: Awaited<ReturnType<typeof efforts>> | undefined;
  let panel: Panel | undefined;
  let reviewing = false;
  // The last /compose result. Only this original object can be saved.
  let composed: { answer: Answer; page: Page } | undefined;
  let watching: { stop: AbortController; done: Promise<void> } | undefined;
  let notice = "";
  let loginLink: URL | undefined;
  let revealLink = false;
  let linkPage = 0;
  let signedOut = false;
  let activeLabel = "";
  let shownAccount: string | undefined;
  const opening = new AbortController();
  let loadingAccount: Promise<void> | undefined;
  let checkingAccount = false;
  async function waitForAccount(s: AbortSignal) {
    if (!loadingAccount || shownAccount !== undefined) return;
    checkingAccount = true;
    const cancel = () => opening.abort();
    s.addEventListener("abort", cancel, { once: true });
    try {
      ui.renderNow();
      await loadingAccount;
      s.throwIfAborted();
    } finally {
      checkingAccount = false;
      s.removeEventListener("abort", cancel);
    }
  }
  const screen = {
    show(next: Destination) {
      const first = shownAccount === undefined;
      const changed = first ? next.first : shownAccount !== next.proof;
      shownAccount = next.proof;
      signedOut = false;
      const label = next.label();
      activeLabel = t(label.replace(/^Account /, "계정 "), label);
      if (first && !exiting) ui.renderNow();
      return changed;
    },
  };
  let managingAccounts = false;
  let unsent = "";
  let retry: string | undefined;
  // Only the owning picker may consume its typeahead. Never replay sign-in into chat.
  let early: string[] | undefined;
  let saveHint = false;
  let queueRecall: Room | undefined;
  function enterTarget() {
    if (search) return search;
    if (panel) return panel;
    if (room.queue.selected !== undefined) return room.queue;
    if (answers) return page;
    if (!room.editor.getText()) {
      if (page?.tasks) return page.tasks;
      if (!room.stop && room.queue.size) return room.queue;
    }
    return room.supplied;
  }
  function showSupplied(target: Room) {
    const text = target.editor.getExpandedText();
    if (text && target.repeat?.query !== text && !recoveryFor(target, normalizeQuestion(text)))
      target.supplied = {};
  }
  function selectDraft(text: string) {
    restoreText(room, text, true);
  }
  const openChoice = prompt(t, listTheme, (next) => {
    // finish() unmounts synchronously. The finally cleanup after finish
    // or Esc must not start a second handoff after the editor has appeared.
    if (!next && !panel) return;
    panel = next;
    if (next) {
      for (const key of early?.splice(0) ?? []) next.handleInput(key);
    } else {
      early ??= [];
    }
    refresh();
  });
  let repairNotice = "";
  const choose: typeof openChoice = (question, s) => {
    const title = repairNotice ? `${repairNotice}\n${question.title}` : question.title;
    repairNotice = "";
    return openChoice({ ...question, title }, s);
  };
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
  let armed: { text: string; time: number; timer: NodeJS.Timeout } | undefined;
  let quit: { time: number; timer: NodeJS.Timeout } | undefined;
  const refresh = () => ui.requestRender();
  function resetQuit() {
    clearTimeout(quit?.timer);
    quit = undefined;
  }
  function disarm() {
    clearTimeout(armed?.timer);
    armed = undefined;
  }
  function clearComposer() {
    const text = room.editor.getExpandedText();
    if (room.repeat) {
      room.repeat = undefined;
      room.notice = "";
    }
    room.refusedCommand = undefined;
    room.editor.browse.finish();
    history.remember(text);
    if (!text.trimStart().startsWith("/") || !room.cleared) room.cleared = text;
    room.editor.setText("");
    disarm();
    refresh();
  }
  let search: ReturnType<typeof finder> | undefined;
  let newOutput = false;
  const main = box((w) => {
    if (pendingQuestion) return show({ title: pendingQuestion }, w, color, t);
    if (page) return show(page, w, color, t);
    if (
      search ||
      room.chat.turns.length ||
      room.draft ||
      room.chat.unanswered?.length ||
      room.chat.pending
    ) {
      const rows = conversation(
        room.chat,
        room.draft ?? "",
        room.stream ?? "",
        Boolean(room.expanded || search),
        w,
        color,
        t,
        room.activeId,
      );
      reflow(rows);
      return search?.draw(rows, refresh) ?? rows;
    }
    if (room === side)
      return show(
        {
          title: "BTW",
          caption: t(
            "여기서 나눈 대화는 본 대화에 들어가지 않습니다.",
            "A side conversation. Only you can bring it back to the main chat.",
          ),
        },
        w,
        color,
        t,
      );
    if (room.editor.isShowingAutocomplete() || busy || panel) return [];
    return cover(w, device.rows, color);
  });
  const scroll = new ScrollView(main, {
    primary: true,
    follow: "end",
    scrollbar: "auto",
    scrollbarThumbStyle: (s) => color.line(s),
  });
  const reflow = anchorView(scroll, refresh);
  function details() {
    if (!page && room.chat.turns.length) {
      room.expanded = !room.expanded;
      return refresh();
    }
    if (!page || !(page.job || page.items?.length || page.details || page.recent?.length || page.tasks))
      return;
    page.expanded = !page.expanded;
    scroll.scrollToStart();
    refresh();
  }

  function paged(data: string) {
    const down = matchesKey(data, Key.pageDown);
    if (!down && !matchesKey(data, Key.pageUp)) return false;
    scroll.scrollBy((down ? 1 : -1) * Math.max(1, scroll.viewportHeight - 2));
    refresh();
    return true;
  }

  function navigate(next?: Page, remember = true) {
    back = remember ? page : undefined;
    page = next;
    if (!next) scroll.scrollToEnd();
    else scroll.scrollTo(0, { disableFollow: true });
    refresh();
  }
  function home() {
    answers = undefined;
    message = "";
    navigate(undefined, false);
  }
  function leave(cleared?: string) {
    thread.editor.browse.finish();
    side?.editor.browse.finish();
    const texts = [
      thread.editor.getExpandedText(),
      ...thread.queue.messages,
      unsent,
      side?.editor.getExpandedText(),
      ...(side?.queue.messages ?? []),
    ];
    if (
      !exitWarning &&
      (privateHistory.size || texts.some((text) => text && !safe.safeParse(text).success))
    ) {
      exitWarning = t(
        "민감한 입력은 저장되지 않습니다. Ctrl+D 또는 /quit을 한 번 더 누르면 종료합니다.",
        "Cannot save sensitive text. Press Ctrl+D or /quit again to leave.",
      );
      return refresh();
    }
    if (cleared) restoreText(room, cleared);
    thread.stop?.abort(new EscStop());
    side?.stop?.abort(new EscStop());
    exit();
  }
  function exit() {
    if (exiting) return;
    exiting = true;
    opening.abort();
    resetQuit();
    disarm();
    watching?.stop.abort();
    busy?.abort();
    thread.stop?.abort();
    side?.stop?.abort();
    done.resolve();
  }
  function activity() {
    const labels: Record<string, string> = {
      "Public sources": t("공개 자료를 찾고 있습니다", "Looking up public sources"),
      "Searching Markdown": t("노트를 찾고 있습니다", "Searching notes"),
      "Reading evidence": t("근거를 읽고 있습니다", "Reading sources"),
      Summarizing: t("이전 대화 요약 중", "Summarizing earlier turns"),
      "Retrying provider · 1/1": t("한 번 더 연결하고 있습니다", "Reconnecting once"),
    };
    const current = busy ? stage : (room.progress ?? "");
    if (busy?.signal.aborted || room.stop?.signal.aborted) return t("중단 중", "Stopping");
    if (current.startsWith("Model ·"))
      return room.stream
        ? t("답변 중", "Writing")
        : t(
            `${scope.config.model?.split("/")[0]} 응답 대기 중`,
            `Waiting for ${scope.config.model?.split("/")[0]}`,
          );
    return labels[current] ?? current;
  }

  function citedTurn() {
    const turn = room.chat.turns.findLast((row) => row.sources.length);
    if (!turn) return;
    const answer = turn.reply.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
    const ids = sourceNumbers(answer, turn.sourceStarts);
    const sources = turn.sources.map((source, i) => (ids.has(i + 1) ? source : undefined));
    const first = Array.from(ids)
      .find((n) => sources[n - 1])
      ?.toString();
    return first ? { sources, first } : undefined;
  }

  function hint() {
    if (answers) return t("답변 입력", "Your answer");
    if (page?.tasks) return t("↑↓ 선택   Enter 편집", "↑↓ choose   Enter edit");
    if (page?.source) return t("/capture 로 원문 저장", "/capture to save this source");
    if (page && composed?.page === page) return t("/save 로 저장 미리보기", "/save to preview saving");
    if (room.stop) return t("다음 메시지 입력", "Queue a message…");
    if (room === side) return t("별도 질문", "Ask on the side…");
    if (options.local) return t("무엇을 찾을까요?", "Search your notes…");
    return t("메시지를 입력하세요", "Type your message…");
  }

  function shortcuts(width: number, reasoning = true) {
    const fit = (...choices: string[]) => choices.find((text) => visibleWidth(text) <= width) ?? "";
    if (answers) return fit("Esc");
    if (page?.items?.length || page?.recent?.length)
      return fit(t("1 ↵ 열기   ^O 상세", "1 ↵ open   ^O details"), "1 ↵  ^O", "1 ↵");
    if (page?.select?.length) return fit(t("1 ↵ 열기", "1 ↵ open"), "1 ↵");
    if (page?.tasks) return fit(t("^O 상세", "^O details"), "^O");
    if (room.stop) return fit("Ctrl+T /btw", "/btw");
    const recall = t("Ctrl+P 기록", "Ctrl+P prompts");
    if (room === side) return fit(`${recall}   Ctrl+T  ↩`, "Ctrl+T  ↩", "Esc");
    if (options.local) return fit(`${recall}   /`, t("/ 명령어", "/ commands"), "/");
    if (!scope.config.model)
      return fit(
        `${recall}   ${ws ? "/login   /model   /search" : "/login   /init"}`,
        "/login   /model",
        "/login",
        "/",
      );
    const actions = reasoning ? t("⇧Tab 추론   ", "⇧Tab think   ") : "";
    return fit(
      `${actions}Ctrl+T /btw   ${recall}   ${t("^L 모델   ^R 대화", "^L model   ^R sessions")}   /`,
      `Ctrl+T /btw   ${recall}   ^L  ^R`,
      "Ctrl+T /btw   ^P",
      "Ctrl+T /btw",
      "/",
    );
  }

  const accounts = accountMenu(scope.home, choose, t, displayList);
  function displayList(list: Inventory) {
    const row = activeRow(list);
    const name = row ? accounts.label(row) : (list.external ?? "");
    if (list.provider === scope.config.model?.split("/")[0]) {
      shownAccount = list.proof;
      activeLabel = name;
      if (name) signedOut = false;
    }
    return { title: list.title, name };
  }
  async function accountLabel(provider: string, s: AbortSignal) {
    const { runtime } = await import("../senpi.ts");
    const list = await inventory(await runtime(s), {
      provider,
      home: scope.home,
      signal: s,
      interactive: true,
    });
    s.throwIfAborted();
    if (s === opening.signal && (checkingAccount || shownAccount !== undefined))
      return { title: list.title, name: activeLabel };
    return displayList(list);
  }
  async function displayAccount(s: AbortSignal) {
    if (s !== opening.signal) opening.abort();
    const provider = scope.config.model?.split("/")[0];
    activeLabel = "";
    shownAccount = undefined;
    if (!provider || s.aborted) return;
    try {
      await accountLabel(provider, s);
    } catch (error) {
      // A missing or unreadable store must not prevent opening a saved chat.
      if (!s.aborted && !(error instanceof UserError)) throw error;
    }
  }
  async function manageAccounts(
    mode: "login" | "accounts" | "logout",
    provider: string,
    s: AbortSignal,
  ) {
    if (options.local)
      throw new UserError(
        t("로컬 모드에서는 계정을 변경할 수 없습니다.", "Account changes are disabled under --local."),
      );
    managingAccounts = true;
    try {
      const result = await accounts.manage(mode, provider, s);
      if ("add" in result) {
        managingAccounts = false;
        if (mode !== "login") await connect(result.add, s, true);
        return true;
      }
      if (result.message) {
        if (result.provider === scope.config.model?.split("/")[0] && result.provider) {
          signedOut = !!result.empty;
          activeLabel = (await accountLabel(result.provider, s)).name;
        }
        message = result.message;
        if (!result.empty && room.editor.getText()) room.supplied = {};
      }
      return false;
    } finally {
      managingAccounts = false;
    }
  }
  let editorWidth = 0;
  const composer: Component = {
    invalidate() {
      room.editor.invalidate();
    },
    render(width) {
      if (!exiting) titleBar.show(thread.chat, !!thread.stop || !!side?.stop);
      const x = margin(width),
        w = Math.max(6, width - 2 * x),
        p = color;
      const wrap = (lines: string[]) => lines.map((line) => spaces(x) + clipped(line, w));
      const target = enterTarget();
      deliberate.draw(target);
      const reminder = deliberate.hint(t, !!target && target === room.supplied);
      const pause = reminder ? [p.accent(clipped(reminder, w))] : [];
      if (search) return wrap([...pause, ...search.render(w)]);
      if (managingAccounts && !panel) return wrap([p.quiet(t("계정 확인 중", "Checking accounts"))]);
      if ((panel || notice) && !exitWarning) {
        const text = visibleWidth(notice) > w ? notice.replace("  ·  ", "\n") : notice;
        const rows = text ? wrapWords(text, w).map((s) => p.ink(s)) : [];
        if (room.expansion) rows.unshift(p.accent(room.expansion));
        if (loginLink) {
          rows.push(
            ...wrapWords(
              p.warm(
                t(
                  "Ctrl+B 브라우저 열기   Ctrl+Y 링크 복사   Ctrl+U 전체 링크",
                  "Ctrl+B open browser   Ctrl+Y copy link   Ctrl+U full link",
                ),
              ),
              w,
            ),
            "",
          );
          if (revealLink) {
            const href = loginLink.href;
            const size = w * Math.max(1, device.rows - rows.length - (panel ? 14 : 8));
            const pages = Math.ceil(href.length / size);
            linkPage = Math.min(linkPage, pages - 1);
            const start = linkPage * size;
            for (let i = start; i < Math.min(start + size, href.length); i += w)
              rows.push(`\x1b]8;;${href}\x1b\\${href.slice(i, i + w)}\x1b]8;;\x1b\\`);
            if (pages > 1) rows.push(p.quiet(`PgUp/PgDn  ${linkPage + 1}/${pages}`));
          }
        }
        if (panel) rows.push(...panel.render(w, p, Math.max(4, device.rows - rows.length)));
        else rows.push("", p.quiet(t("인증 대기 중   Esc 취소", "Waiting for sign-in   Esc cancel")));
        return wrap([
          p.edge("─".repeat(w)),
          "",
          ...pause,
          ...rows.slice(-Math.max(3, device.rows - 4)),
          "",
        ]);
      }
      const rows: string[] = [];
      const inner = Math.max(2, w - 6);
      if (scroll.isFollowingEnd) newOutput = false;
      if (newOutput)
        rows.push(p.accent(t("새 출력 · 입력하면 아래로 이동", "New output · type to follow")));
      editorWidth = inner;
      const editing = ui.draft(room.editor, inner);
      if (!busy) queueRecall = undefined;
      const end = room.editor.isShowingAutocomplete()
        ? editing.findLastIndex((s) => /^─+$/.test(stripTerminalSequences(s)))
        : editing.length - 1;
      const divider = Math.max(2, end),
        menu = editing.slice(divider + 1);
      const model = scope.config.model;
      const recent = room.chat.turns.at(-1);
      const last =
        recent && model === `${recent.reply.provider}/${recent.reply.model}` ? recent : undefined;
      const n = room.chat.summary?.model === model ? room.chat.summary?.count : undefined;
      const missing = (last?.omissions?.omitted ?? 0) + (last?.omissions?.compressed.length ?? 0);
      if (
        n ||
        missing ||
        last?.omissions?.restricted ||
        room.chat.summaryInvalid ||
        room.chat.compactUsage
      ) {
        const summaryLabel = n
          ? t(`대화 ${n}개 요약됨`, `${n} ${n === 1 ? "turn" : "turns"} summarized`)
          : missing
            ? t(`대화 ${missing}개 축약됨`, `${missing} turns shortened`)
            : room.chat.compactUsage
              ? t("요약 사용량", "Summary usage")
              : t("일부 대화 제외됨", "Some turns excluded");
        const label =
          n && missing
            ? t(`요약 ${n} · 축약 ${missing}`, `${n} summarized · ${missing} shortened`)
            : summaryLabel;
        const usage = room.chat.compactUsage;
        rows.push(
          p.warm(
            clipped(
              `${label}${n ? " · /summary" : ""}${usage ? ` · ↑${usage.input} ↓${usage.output}` : ""}`,
              w,
            ),
          ),
        );
      }
      const status =
        exitWarning ||
        (checkingAccount && t("계정 확인 중 · Esc 취소", "Checking the account · Esc cancel")) ||
        (quit && t("Ctrl+C를 한 번 더 누르면 종료합니다", "Press Ctrl+C again to quit")) ||
        (armed && t("Esc를 한 번 더 누르면 지웁니다", "Press Esc again to clear")) ||
        message ||
        room.notice ||
        (outside
          ? t(
              `ata 밖에서 바뀐 노트 ${outside}개 · /audit`,
              `${outside} ${outside === 1 ? "note" : "notes"} changed outside ata · /audit`,
            )
          : "");
      if (menu.length) {
        rows.push(...menu.map((s) => `  ${s}`), "");
      }
      if (room.expansion) rows.push(p.accent(room.expansion));
      if (saveHint && !reminder)
        rows.push(
          p.accent(
            clipped(t("준비가 끝나면 Enter를 다시 누르세요.", "Press Enter again when ready."), w),
          ),
        );
      if (reminder && !exitWarning) rows.push(...wrapWords(p.accent(reminder), w));
      if (
        !status &&
        !reminder &&
        !page &&
        !menu.length &&
        !options.local &&
        !scope.config.model &&
        !room.editor.getText() &&
        !room.chat.id
      )
        rows.push(
          ...wrapWords(
            p.quiet(
              t(
                "/login 입력 후 Enter로 계정을 연결하세요.",
                "Type /login and press Enter to connect an account.",
              ),
            ),
            w,
          ),
        );
      if (status && status !== reminder)
        rows.push(
          ...wordWrap(redact(status), w, { hard: true })
            .split("\n")
            .slice(0, status.includes(".broken-") ? Math.max(3, device.rows - 8) : 3)
            .map((s) => p.accent(s)),
        );
      const q = room.queue;
      if (q.size) {
        rows.push(...q.rows(w, t).map((s) => p.quiet(s)));
        if (q.selected === undefined) {
          const count = t(
            `${q.size}개 대기 중`,
            `${q.size} ${q.size === 1 ? "message" : "messages"} waiting`,
          );
          const hint = room.stop
            ? t("Alt+↑↓ 편집 · Ctrl+N 바로 전송", "Alt+↑↓ edit · Ctrl+N send next now")
            : !room.editor.getText()
              ? t(
                  `${count} · Enter로 순서대로 전송`,
                  q.size === 1
                    ? `${count}. Enter sends the next one.`
                    : `${count}. Enter sends the next, then the rest in order.`,
                )
              : room.repeat?.query === room.editor.getExpandedText() ||
                  recoveryFor(room, normalizeQuestion(room.editor.getExpandedText()))
                ? t(
                    `${count} · Enter로 재시도, 성공하면 순서대로 전송`,
                    `${count}. Enter retries, then sends the queue on success.`,
                  )
                : t(
                    `${count} · 입력을 비우고 Enter로 순서대로 전송`,
                    `${count}. Clear input, then Enter to continue in order.`,
                  );
          rows.push(...wrapWords(hint, w).map((line) => p.quiet(line)));
        }
      }
      const wait = room.countdown;
      if (wait) {
        const cause = reason(wait.cause, t) + (wait.cause === "timeout" ? ` (${wait.elapsed}s)` : "");
        const action = room.editor.getText()
          ? t("Enter 대기열 추가", "Enter queues")
          : t("Enter 즉시", "Enter now");
        rows.push(
          ...wrapWords(
            t(
              `${cause} · ${wait.seconds}초 후 재시도 (${wait.attempt}/3) · ${action} · Esc 취소`,
              `${cause}. Trying again in ${wait.seconds}s (${wait.attempt} of 3) · ${action} · Esc cancel`,
            ),
            w,
          ).map((s) => p.accent(s)),
        );
      }
      const active = !!room.stop || !!busy;
      if (room.buildingIndex) {
        rows.push(
          ...wrapWords(
            t(
              "이 대화의 첫 검색 때 색인을 만듭니다.",
              "The first search in this chat builds the index.",
            ),
            w,
          ).map((line) => p.quiet(line)),
        );
      }
      const elapsed =
        (performance.now() - (busy ? started : (room.searchStarted ?? room.started ?? started))) / 1000;
      const spin =
        process.env.ATA_REDUCED_MOTION === "1" ? "·" : ("⠂⠒⠲⠴⠤⠠"[Math.floor(elapsed * 5) % 6] ?? "·");
      const progress =
        active && !wait
          ? `${spin}  ${activity()}${room.cancelSearch || elapsed > 5 ? `  ${Math.floor(elapsed)}s` : ""}   Esc`
          : undefined;
      const activityHints = progress
        ? [progress, `${activity()} · Esc`, `${spin}  Esc`, "Esc"]
        : menu.length
          ? [t("Tab 완성   Esc 닫기", "Tab complete   Esc close"), "Tab  Esc", "Esc"]
          : room === side
            ? [
                thread.stop
                  ? t("BTW  ·  본 대화 응답 중", "BTW  ·  main working")
                  : t("BTW  ·  Ctrl+T 복귀", "BTW  ·  Ctrl+T return"),
                "BTW  Ctrl+T",
                "BTW",
              ]
            : side?.deferred
              ? [t("BTW · Ctrl+T 로 돌아가기", "BTW · Ctrl+T to return"), "BTW"]
              : undefined;
      const folder = [projectName(), ws && basename(ws.vault).normalize("NFC")]
        .flatMap((name) => (name ? [redact(name).replace(/\s+/g, " ")] : []))
        .join(" · ");
      const first = page ? undefined : citedTurn()?.first;
      const detail = first
        ? [
            t(`/open ${first} 원문   ^O 상세`, `/open ${first} source   ^O details`),
            `/open ${first}   ^O`,
            `/open ${first}`,
          ]
        : undefined;
      if (device.rows > 8)
        rows.push(
          hud(w, p, {
            t,
            model: signedOut ? undefined : model,
            account: activeLabel,
            folder,
            local: options.local,
            thinking: (room.stop ? room.effort : fitted(askedEffort())) ?? last?.thinking,
            percent: room.chat.compactUsage ? undefined : last?.percent,
            usage: room.chat.compactUsage ?? last?.usage,
            activity: activityHints,
            detail,
          }),
        );
      const cursor = room.editor.getText();
      const label = signedOut ? t("/login 로그인", "/login to sign in") : hint();
      const tips = shortcuts(inner - visibleWidth(label) - 2, last?.reasoning);
      const placeholder = ends(CURSOR_MARKER + p.quiet(clipped(label, inner)), p.mist(tips), inner);
      const outline = room === side ? p.warm : p.edge;
      if (device.rows >= 7) rows.push(outline(`╭${"─".repeat(w - 2)}╮`));
      const draft = cursor ? editing.slice(1, divider) : [placeholder];
      for (const [i, line] of draft.entries()) {
        const segment = clipped(line, inner);
        rows.push(
          outline("│") +
            (i ? "   " : p.accent.bold(" › ")) +
            segment +
            spaces(inner - visibleWidth(segment)) +
            " " +
            outline("│"),
        );
      }
      if (device.rows >= 7) rows.push(outline(`╰${"─".repeat(w - 2)}╯`));
      if (device.rows >= 14) {
        const newline = t(
          "줄바꿈: Shift+Enter, Option+Enter 또는 Ctrl+J",
          "New line: Shift+Enter, Option+Enter or Ctrl+J",
        );
        const tip = visibleWidth(newline) <= w ? newline : t("줄바꿈: Ctrl+J", "New line: Ctrl+J");
        const action = room.refusedCommand
          ? t("← 수정 · 새로 입력하면 교체", "← edit · Type to replace")
          : ends(tip, t("^D 본 대화 초안 저장 후 종료", "^D save main draft and quit"), w);
        rows.push(p.quiet(action));
      }
      return wrap(rows);
    },
    handleInput(data) {
      const enter = data !== "\n" && matchesKey(data, Key.enter);
      const repeat = isKeyRepeat(data);
      if (enter && (queueRecall === room || deliberate.press(enterTarget(), repeat))) return refresh();
      if (search && !matchesKey(data, Key.ctrl("z"))) {
        if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) {
          search.close();
          search = undefined;
        } else search.key(data);
        return refresh();
      }
      if (data.startsWith("\x1b[200~")) {
        const keys = paste.decode(
          data,
          busy || answers || room === side || thread.stop || side?.stop
            ? undefined
            : room.editor.getText(),
          !!panel || room.queue.selected !== undefined || (!!page?.tasks && !room.editor.getText()),
        );
        if (!keys) return;
        if (Array.isArray(keys)) {
          // Unframed input split into individual characters, not stored events.
          for (const key of keys) {
            if (exiting) break;
            composer.handleInput?.(key);
          }
          return;
        }
        if (typeof keys !== "string") {
          message = t(
            "로그인 자동 입력을 차단했습니다. 키는 가려진 입력란에만 입력하세요.",
            "Login macro blocked. Enter keys only in the masked prompt.",
          );
          return refresh();
        }
      }
      const interrupt = matchesKey(data, Key.ctrl("c"));
      if (interrupt && repeat) return;
      if (!busy) saveHint = false;
      const isEscape = matchesKey(data, Key.escape);
      room.expansion = undefined;
      if (!interrupt && quit) {
        resetQuit();
        refresh();
      }
      if (!isEscape) disarm();
      if (matchesKey(data, Key.ctrl("z"))) {
        titleBar.restore();
        if (!ui.suspend()) message = t("일시 중단을 지원하지 않습니다.", "Suspend unavailable.");
        return refresh();
      }
      if (matchesKey(data, Key.ctrl("d"))) {
        const now = performance.now();
        if (repeat || (!panel?.conversations && !panel?.nestedChat && now - closedByCtrlD < 500)) {
          closedByCtrlD = now;
          return;
        }
        if (!panel && loadingChats) {
          closedByCtrlD = now;
          busy?.abort();
          return;
        }
        if (!panel?.conversations && !panel?.nestedChat) return leave();
        closedByCtrlD = now;
        panel.handleInput("\x1b");
        return refresh();
      }
      closedByCtrlD = Number.NEGATIVE_INFINITY;
      if (!panel && blockedLogin.has(room.editor)) {
        if (isEscape || interrupt || enter) blockedLogin.delete(room.editor);
        message = privateInput();
        return refresh();
      }
      if (exitWarning && (panel || isEscape)) {
        exitWarning = "";
        return refresh();
      }
      if (loginLink && busy && matchesKey(data, Key.ctrl("u"))) {
        linkPage = 0;
        revealLink = !revealLink;
        return refresh();
      }
      if (loginLink && revealLink && (matchesKey(data, Key.pageUp) || matchesKey(data, Key.pageDown))) {
        linkPage = Math.max(0, linkPage + (matchesKey(data, Key.pageDown) ? 1 : -1));
        return refresh();
      }
      if (loginLink && busy && (matchesKey(data, Key.ctrl("b")) || matchesKey(data, Key.ctrl("y")))) {
        const url = loginLink;
        const open = matchesKey(data, Key.ctrl("b"));
        const showStatus = (status: string) => {
          if (loginLink === url) {
            notice = `${url.hostname}  ·  ${status}`;
            refresh();
          }
        };
        const request = open
          ? openLogin(url, busy.signal)
          : import("@code-yeongyu/senpi").then(({ copyToClipboard }) => copyToClipboard(url.href));
        void request.then(
          () =>
            showStatus(
              open
                ? t("브라우저에서 계속하세요", "Check your browser")
                : t("링크 복사됨", "Link copied"),
            ),
          () =>
            showStatus(
              open ? t("링크를 복사해 주세요.", "Try copying the link") : t("복사 실패", "Copy failed"),
            ),
        );
        return;
      }
      if (panel) {
        if (panel.nestedChat && isEscape) {
          panel.handleInput(data);
          return refresh();
        }
        if (reviewing && paged(data)) return;
        if (isEscape || interrupt) {
          busy?.abort();
          panel = undefined;
          return refresh();
        }
        panel.handleInput(data);
        return refresh();
      }
      if (!busy && !answers) {
        if (!page && !room.editor.getText() && matchesKey(data, Key.ctrl("f"))) {
          search = finder("", scroll, t);
          return refresh();
        }
        const queue = room.queue;
        if (queue.selected !== undefined && data === "\n") return;
        if (isEscape && room.cancelSearch) {
          room.cancelSearch();
          return refresh();
        }
        if (!(isEscape && room.stop) && queue.handle(data, selectDraft)) return refresh();
        if (queue.size && !room.editor.getText() && matchesKey(data, Key.up)) {
          queueRecall = room;
          room.supplied = undefined;
          room.editor.setText(queue.take(queue.size - 1) ?? "");
          return refresh();
        }
        if (enter && !room.editor.getText()) {
          if (room.countdown) return room.countdown.now();
          if (!room.stop && queue.size) return sendNext(room);
        }
        if (room.stop && queue.size && matchesKey(data, Key.ctrl("n"))) {
          queue.steer = true;
          room.stop.abort();
          return refresh();
        }
        if (matchesKey(data, Key.ctrl("p"))) return run("/prompts");
        if (matchesKey(data, Key.ctrl("t"))) return asideChat();
        if (!thread.stop && !side?.stop && room !== side) {
          if (matchesKey(data, Key.ctrl("l"))) return run("/model");
          if (matchesKey(data, Key.ctrl("r"))) return run("/sessions");
          if (matchesKey(data, Key.shift("tab"))) return run("/thinking");
        }
        if (room.stop && ((isEscape && !room.editor.isShowingAutocomplete()) || interrupt)) {
          message = "";
          queue.steer = false;
          const count = queue.size;
          if (count) {
            room.editor.setText(queue.restore(room.editor.getExpandedText()));
            showSupplied(room);
            message = t(
              `대기 메시지 ${count}개를 입력창에 복원했습니다.`,
              `${count} waiting messages are back in the input.`,
            );
          }
          room.stop.abort(new EscStop());
          return refresh();
        }
      }
      if (busy) {
        if (isEscape || interrupt) {
          early = [];
          busy.abort();
        } else if (enter) {
          saveHint = true;
          refresh();
        } else if (!matchesKey(data, Key.ctrl("s"))) early?.push(data);
        return;
      }
      if (interrupt) {
        if (room.editor.getText()) return clearComposer();
        const time = Date.now();
        if (quit && time - quit.time < 2000) {
          resetQuit();
          return leave();
        }
        resetQuit();
        quit = {
          time,
          timer: setTimeout(() => {
            resetQuit();
            refresh();
          }, 2000).unref(),
        };
        return refresh();
      }
      if (
        page?.tasks &&
        !room.editor.getText() &&
        data !== "\n" &&
        [Key.up, Key.down, Key.enter].some((key) => matchesKey(data, key))
      ) {
        page.tasks.list.handleInput(data);
        return refresh();
      }
      if (!answers && matchesKey(data, Key.ctrl("o"))) return details();
      if (isEscape) {
        if (room.editor.isShowingAutocomplete()) {
          room.editor.handleInput(data);
        } else if (room.editor.getText()) {
          const text = room.editor.getText();
          const time = Date.now();
          if (armed?.text === text && time - armed.time < 800) return clearComposer();
          disarm();
          armed = {
            text,
            time,
            timer: setTimeout(() => {
              disarm();
              if (!exiting) refresh();
            }, 800).unref(),
          };
        } else if (room === side) return changeRoom(thread);
        else if (room.notice) room.notice = "";
        else if (message) message = "";
        else if (!page && room.expanded) return details();
        else if (page?.expanded) return details();
        else if (answers) {
          answers = undefined;
          home();
        } else navigate(back, false);
        return refresh();
      }
      if (paged(data)) return;
      if (!answers && (matchesKey(data, Key.f1) || data === "\x1b[P")) {
        navigate(help(t));
        return;
      }
      if (!room.editor.getText()) {
        if (matchesKey(data, Key.home)) return ui.scrollToTop();
        if (matchesKey(data, Key.end)) return ui.scrollToBottom();
      }
      message = "";
      if (
        room.refusedCommand &&
        room.refusedCommand === room.editor.getExpandedText() &&
        startsText(data)
      ) {
        history.remember(room.refusedCommand, false);
        room.editor.setText("");
      }
      room.refusedCommand = undefined;
      if (!answers && room.editor.browse.move(data, history.entries, editorWidth)) {
        room.supplied = undefined;
        return refresh();
      }
      // A highlighted default is not a choice. Tab or arrow navigation opts in.
      const list = room.editor.isShowingAutocomplete();
      if (list && matchesKey(data, Key.enter) && !room.choseCompletion) room.editor.handleInput("\x1b");
      room.choseCompletion = list && (matchesKey(data, Key.up) || matchesKey(data, Key.down));
      // Submit clears the editor before input() consumes the restored turn.
      const editing = room;
      if (!page && startsText(data)) scroll.scrollToEnd();
      edit(room.editor, data);
      if (!editing.editor.getText()) editing.repeat = undefined;
      refresh();
    },
  };

  // The level to ask for when this text, or this unanswered question, is sent.
  function askedEffort(
    { chat, editor } = room,
    text = editor.getExpandedText(),
    question = waitingQuestion(chat, scope.config.model, text),
  ) {
    return nextEffort(chat, scope.config.model, thinking ?? scope.config.effort, question);
  }
  // The level that is sent for it, following Senpi's default.
  function fitted(level: Effort | undefined) {
    if (!reasoning || reasoning.model !== scope.config.model) return;
    return level && reasoning.levels.includes(level) ? level : reasoning.fallback;
  }
  // Await this before showing a new model or chat: typing is ignored until the command ends.
  async function effortsOf(model: string | undefined, s: AbortSignal) {
    if (!model) return;
    const { efforts } = await import("../senpi.ts");
    // Only the display needs this. A model that cannot be read is reported when a message is sent.
    return efforts(model, s).catch(() => undefined);
  }
  // Returns the message to show when the choice could not be saved.
  async function saveChoice(save: () => Promise<void>, failed: (reason: string) => string) {
    try {
      await save();
    } catch (error) {
      return failed(localized(explain(error), t));
    }
  }
  const sessionOnly = (name: string) => (reason: string) =>
    t(
      `이번 세션에만 적용합니다. 저장하지 못했습니다. ${reason}`,
      `${name} applies to this session only. ${reason}`,
    );

  // /copy, /copy 2, /copy code and /copy all take the stored text, never the rows on screen.
  // Answers and code blocks are counted from the end: 1 is the last one.
  function copyAnswer(form: string) {
    const [match, kind, digits] = /^(?:(code|all)\b\s*)?(\d*)$/.exec(form.toLowerCase()) ?? [];
    const n = digits ? Number(digits) : 1;
    const result = page?.job ? page.text : undefined;
    const answers = room.chat.turns.map((turn) => replyText(turn.reply)).filter(Boolean);
    const pick = <T>(rows: T[]) => rows.at(-n);
    let text: string | undefined;
    let done = "";
    if (match === undefined || n < 1 || (kind === "all" && digits))
      message = t(
        "/copy, /copy 2, /copy code, /copy all 중에서 쓰세요.",
        "Use /copy, /copy 2, /copy code or /copy all.",
      );
    else if (kind === "all") {
      text = conversationText(room.chat);
      done = t("대화 전체를 복사했습니다.", "Copied the conversation.");
    } else if (kind === "code") {
      const blocks = (result ? [result] : answerTexts(room.chat)).flatMap(codeBlocks);
      text = pick(blocks);
      done =
        n === 1
          ? t("마지막 코드 블록을 복사했습니다.", "Copied the last code block.")
          : t(`끝에서 ${n}번째 코드 블록을 복사했습니다.`, `Copied code block ${n} from the end.`);
      if (text === undefined)
        message = blocks.length
          ? t(
              `이 대화의 코드 블록은 ${blocks.length}개입니다.`,
              `This conversation has ${blocks.length} code ${blocks.length === 1 ? "block" : "blocks"}.`,
            )
          : t("이 대화에는 코드 블록이 없습니다.", "No code block in this conversation.");
    } else {
      // Without a number, a result on screen (/ask, /compose) is the answer meant.
      text = digits ? pick(answers) : (result ?? (page?.job ? undefined : answers.at(-1)));
      done =
        n > 1
          ? t(`끝에서 ${n}번째 답변을 복사했습니다.`, `Copied answer ${n} from the end.`)
          : page && !page.job
            ? t("마지막 대화 답변을 복사했습니다.", "Copied the last chat answer.")
            : t("마지막 답변을 복사했습니다.", "Copied the last answer.");
      if (text === undefined && digits && answers.length)
        message = t(
          `이 대화의 답변은 ${answers.length}개입니다.`,
          `This conversation has ${answers.length} ${answers.length === 1 ? "answer" : "answers"}.`,
        );
    }
    if (!text) {
      if (text === "" && kind === "code")
        message = t("이 코드 블록은 비어 있습니다.", "That code block is empty.");
      message ||= t("아직 복사할 답변이 없습니다.", "Nothing to copy yet.");
      return refresh();
    }
    const size = letters(text);
    void copyText(text, true).then((outcome) => {
      message = outcome !== true ? outcome : `${done} ${t(`${size}자.`, `${size} characters.`)}`;
      if (!exiting) refresh();
    });
  }
  const letters = (text: string) => Array.from(text).length.toLocaleString("en-US");

  // keep: a copy asked for with /copy is never lost. Without a clipboard it goes to a private file.
  async function copyText(text: string, keep = false): Promise<true | string> {
    const kept = async (problem: string) => {
      if (!keep) return problem;
      try {
        const file = await keepCopy(scope, text);
        const size = letters(text);
        const reason = problem.trim().replace(/(?<![.!?])$/, ".");
        return `${reason} ${t(`${size}자를 파일에 저장했습니다: ${file}`, `Saved ${size} characters to ${file}`)}`;
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        return problem;
      }
    };
    const { env, platform } = process;
    // Here Senpi can only ask the terminal to copy, and no terminal confirms that it did.
    const unconfirmed =
      overSsh() ||
      env.MOSH_CONNECTION ||
      (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY && !env.TERMUX_VERSION);
    try {
      const { copyToClipboard } = await import("@code-yeongyu/senpi");
      await copyToClipboard(text);
      // Senpi sends a terminal at most 100,000 base64 characters.
      if (unconfirmed && Buffer.byteLength(text) > 75_000)
        return kept(
          t(
            "너무 길어 터미널로 보내지 못했습니다. 원격 컴퓨터의 클립보드를 확인하세요.",
            "Too long for your terminal. Check the remote clipboard.",
          ),
        );
      return unconfirmed
        ? t(
            "터미널에 복사를 요청했습니다. 붙여넣어 확인하세요.",
            "Asked your terminal to copy. Paste to check.",
          )
        : true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      return kept(`${t("복사하지 못했습니다.", "Copy failed.")} ${localized(reason, t)}`);
    }
  }

  function closeSide() {
    side?.editor.browse.finish();
    if (side) history.remember(side.editor.getExpandedText());
    side = undefined;
    room = thread;
  }

  const opened = presence();
  function reset(chat: Chat = { turns: [] }, editor = thread.editor, saved?: Draft) {
    if (!chat.file) opened.close();
    const previous = room.editor.getExpandedText();
    const carried = thread.editor.getExpandedText() || thread.cleared;
    for (const queued of thread.queue.messages) history.remember(queued);
    if (thread.queue.size && !thread.editor.getText()) editor.setText(thread.queue.restore(""));
    thread = { chat, editor, savedText: saved?.text, queue: new Outbox(saved?.queued) };
    thread.queue.revision = saved?.revision;
    closeSide();
    if (editor.getText() && (saved || chat.pending)) editor.setText("");
    const pending = chat.pending && !options.local ? pendingTurn(chat) : undefined;
    if (pending && needsRecovery(pending)) restoreText(thread, pending.query);
    if (saved?.text && restoreText(thread, saved.text) && saved.retryId)
      thread.repeat = activePending(chat).find(
        (row) =>
          row.id === saved.retryId && row.query === saved.text && (row.cause || row.review === "access"),
      );
    if (carried) restoreText(thread, carried);
    if (unsent) restoreText(thread, unsent);
    thread.supplied = undefined;
    if (previous !== editor.getExpandedText()) showSupplied(thread);
    unsent = "";
    retry = undefined;
    thinking = undefined;
    home();
  }

  async function restoreDraft(chat: Chat, editor = thread.editor) {
    let saved: Draft | undefined;
    let warning: string | undefined;
    try {
      const result = await takeDraft(scope, chat.id, projectName());
      saved = result.saved;
      if (result.broken)
        warning = t(`초안 복원 실패: ${result.broken}`, `Could not restore draft: ${result.broken}`);
      else if (result.elsewhere)
        warning = t(
          "저장된 대화에 초안이 있습니다. ata -c 또는 /sessions",
          "Draft in a saved chat. Use ata -c or /sessions.",
        );
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      warning = t("초안을 복원하지 못했습니다.", "Could not restore a draft.");
    }
    reset(chat, editor, saved);
    thread.notice =
      warning ??
      (thread.editor.getText() && (saved?.text || chat.pending)
        ? t("Enter로 보내세요.", "Press Enter to send.")
        : thread.notice);
  }

  async function switchHistory() {
    thread.editor.browse.finish();
    closeSide();
    const saved = await history.finish();
    history = prompts(scope, privateHistory);
    const warning = await history.open(t);
    await restoreDraft({ turns: [] }, makeEditor());
    if (warning) thread.notice = warning;
    else if (!saved) thread.notice = t("입력 기록에 접근할 수 없습니다.", "Prompt history unavailable.");
  }

  async function selectProject(name?: string) {
    if (!ws) return;
    const before = projectName();
    adopt(await openKnowledge(ws, { project: name }));
    const now = projectName();
    if (now === before) {
      message = now
        ? t(`이미 프로젝트 ${now} 입니다.`, `Already in project ${now}.`)
        : t("선택한 프로젝트가 없습니다.", "No project is selected.");
      return;
    }
    // Text read under the previous project must not reach the next one.
    composed = undefined;
    await switchHistory();
    message =
      thread.notice ||
      (now
        ? t(`프로젝트 ${now} · 새 대화를 시작합니다.`, `Project ${now} · new chat`)
        : t("프로젝트 없음 · 새 대화를 시작합니다.", "No project · new chat"));
  }

  // After a rule of the open project changed: open it again and drop what the new rules hide.
  async function reopen(s: AbortSignal) {
    if (!ws) return;
    adopt(await openKnowledge(ws, { project: projectName() }));
    closeSide();
    const { id } = thread.chat;
    if (!id) return;
    const { restoreChat } = await import("../chat.ts");
    thread.chat = await restoreChat(scope, id, s);
  }

  // Cancel is the first choice, so Enter alone never approves a write.
  async function confirmed(title: string, accept: string, s: AbortSignal) {
    reviewing = true;
    try {
      const { value } = await choose(
        {
          title,
          choices: [
            { value: "no", label: t("취소", "Cancel") },
            { value: "yes", label: accept },
          ],
          hint: t("Enter 확인   Esc 취소   PgDn 더 보기", "Enter confirm   Esc cancel   PgDn more"),
        },
        s,
      );
      return value === "yes";
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return false;
      throw error;
    } finally {
      reviewing = false;
    }
  }

  // Outside edits are watched only in a vault whose capture policy the owner has set up.
  function watchNotes() {
    watching?.stop.abort();
    watching = undefined;
    const folder = ws;
    if (!folder) return;
    const stop = new AbortController();
    const until = AbortSignal.any([signal, stop.signal]);
    const done = (async () => {
      if (!folder.config.knowledge && !(await statIfPresent(join(folder.state, "policy.json")))) return;
      if (!(await capturePolicy(folder))) return;
      await watchAudit(
        folder,
        (report) => {
          if (until.aborted) return;
          for (const item of report.items)
            if (item.change === "external" || item.change === "missing") observed.set(item.path, item);
          recount();
          refresh();
        },
        until,
      );
    })().catch((error) => {
      if (until.aborted || exiting) return;
      message = `${t("밖에서 바뀐 노트를 지켜보지 못합니다. /audit 로 점검하세요.", "Unable to watch for outside edits. Use /audit.")} · ${localized(explain(error), t)}`;
      refresh();
    });
    watching = { stop, done };
  }

  function noteRef(ref: string): Target {
    if (!/^\d{1,2}$/.test(ref)) return { path: ref };
    const n = Number(ref) - 1;
    const item = page?.items?.[n] ?? (!page ? citedTurn()?.sources[n] : undefined);
    const path = item?.path ?? page?.recent?.[n]?.path;
    if (!path || (item && item.path === item.source))
      throw new UserError(
        t("목록에 있는 노트 번호를 입력하세요.", "Enter a note number from this list."),
      );
    return { path, line: item?.line, end: item?.end };
  }

  function desk(base: Workspace, s: AbortSignal): Desk {
    const cancel = busy?.signal;
    return {
      t,
      base,
      access,
      page,
      signal: s,
      budget: () =>
        AbortSignal.any([
          signal,
          ...(cancel ? [cancel] : []),
          AbortSignal.timeout(scope.config.limits.seconds * 1000),
        ]),
      show: navigate,
      dismiss(text) {
        navigate(back, false);
        message = text;
      },
      confirm: (title, accept) => confirmed(title, accept, s),
      choose,
      note: noteRef,
      select: selectProject,
      reopen: () => reopen(s),
      answer(turnId) {
        if (turnId) return { ws: scope, selection: { chat: thread.chat, turnId } };
        if (page && composed?.page === page) return { ws: base, selection: composed.answer };
        if (!page && room === thread && thread.chat.turns.length)
          return { ws: scope, selection: { chat: thread.chat } };
        throw new UserError(
          t(
            "저장할 완료 답변이 화면에 없습니다. 답변이나 /compose 결과가 보일 때 /save 를 입력하세요.",
            "No completed answer is on screen. Use /save while a reply or a /compose result is visible.",
          ),
        );
      },
      observed() {
        const rows = [...observed.values()].filter((item) => allowed(access.ws, item.path));
        for (const row of rows) observed.delete(row.path);
        recount();
        return rows;
      },
    };
  }

  function restoreText(target: Room, text: string, priority = false) {
    const editing = target.editor.getExpandedText();
    if (editing === text) return false;
    if (editing && !priority) {
      history.remember(text);
      target.notice ??= t("다른 입력은 Ctrl+P로 불러오세요.", "Ctrl+P recalls the other draft.");
      return false;
    }
    if (editing) history.remember(editing);
    target.editor.setText(text);
    if (priority || !target.draft) showSupplied(target);
    return true;
  }

  function recoveryFor(target: Room, question: string): Recovery | undefined {
    const pending = activePending(target.chat).findLast(
      (row) =>
        row.query === question &&
        (needsRecovery(row) || (row.cancelled && row.failureCode === "screen_changed")),
    );
    return pending
      ? { question, pending, refused: pending.refused }
      : target.sideRefusals?.get(question);
  }

  function resumeQuestion(
    target: Room,
    recovery: Recovery,
    send: Pick<Send, "confirmed" | "queued"> = {},
  ) {
    const { pending, question } = recovery;
    const resumeId =
      target !== side &&
      !(restartedKey(recovery.refused) && !hasProtectedContent(target.chat, target.background)) &&
      pending?.denied &&
      pending.attempt === 1 &&
      pending.binding?.account &&
      pending.model === scope.config.model
        ? pending.id
        : undefined;
    talk(question, target, { recovery, resumeId, ...send });
  }

  function dispatchRecovery() {
    if (busy || exiting || room.stop) return;
    const action = room.deferred;
    room.deferred = undefined;
    action?.();
  }

  function recover(
    target: Room,
    error: DraftRequired | AuthenticationFailed,
    send: Send & { failedId?: string },
  ) {
    const question = target.draft;
    if (!question) return;
    const pending = send.failedId ? pendingTurn(target.chat, send.failedId) : undefined;
    const refused =
      error instanceof AuthenticationFailed
        ? error.refusal
        : (send.recovery?.refused ?? pending?.refused);
    const recovery = { question, pending, refused };
    const action = recoveryAction(
      error,
      send,
      !!send.queued ||
        (!!pending?.binding && !send.resumeId && !send.recovery) ||
        hasProtectedContent(target.chat, target.background),
    );
    const provider = scope.config.model?.split("/")[0];
    const reason =
      error instanceof AuthenticationFailed
        ? t(
            !error.denied
              ? "로그인이 필요합니다."
              : refused?.signedIn
                ? "다시 거부되었습니다. 다른 계정으로 로그인하세요."
                : "인증이 만료되었습니다 (401).",
            error.denied ? error.reason : "Sign-in required.",
          )
        : error instanceof AdmissionFailure
          ? t(
              {
                sign_in_required: "다시 로그인한 뒤 보내세요.",
                multiple_slots: "/accounts 에서 계정을 선택하세요.",
                pin_changed: "고정한 계정이 없습니다. 다시 로그인해 계정을 선택하세요.",
                account_unavailable: "선택한 계정을 사용할 수 없습니다.",
                account_changed_before_refresh: "계정이 바뀌어 이 대화를 보내지 않았습니다.",
                account_changed_after_refresh: "인증 갱신 중 계정이 바뀌어 이 대화를 보내지 않았습니다.",
                account_unverified: "이 대화의 계정을 확인할 수 없습니다.",
                auth_busy: "인증 저장소가 사용 중입니다. 잠시 후 다시 보내세요.",
                auth_failed: "인증 저장소를 확인할 수 없습니다.",
                screen_changed: error.firstDisplay
                  ? "이 계정을 사용합니다. Enter로 보내세요."
                  : "계정이 변경되었습니다. 계정을 확인하고 Enter를 다시 누르세요.",
              }[error.code],
              error.message,
            )
          : t("계정을 확인할 수 없습니다.", error.message);
    target.notice = reason;
    target.sideRefusals?.set(question, recovery);
    const restored = restoreText(target, question);
    if (action === "notice") return;
    target.deferred = () => {
      if (action === "fresh") {
        if (!restored || target.editor.getExpandedText() !== question) return;
        target.editor.setText("");
        return talk(question, target, { recovery, automatic: true });
      }
      run({
        waits: true,
        async task(s) {
          if (error instanceof AdmissionFailure && error.code === "multiple_slots" && provider) {
            await manageAccounts("accounts", provider, s);
            return;
          }
          let label = provider;
          if (action === "login") {
            const { loginOptions } = await import("../senpi.ts");
            label =
              (await loginOptions(s)).find((option) => option.provider === provider)?.label || provider;
          }
          const choices =
            action === "login"
              ? [
                  { value: "login", label: t(`${label} 로그인`, `Sign in to ${label}`) },
                  { value: "keep", label: t("나중에", "Not now") },
                ]
              : [
                  action === "confirm"
                    ? { value: "keep", label: t("초안 유지", "Keep the draft") }
                    : { value: "keep", label: t("이 대화 유지", "Keep this chat") },
                  { value: "new", label: t("새 대화에서 보내기", "Send in a new chat") },
                  ...(action === "confirm"
                    ? [{ value: "continue", label: t("이 대화 계속하기", "Continue this chat") }]
                    : []),
                ];
          const title =
            action === "confirm"
              ? `${reason} ${t("계속하면 이 대화의 이전 메시지도 현재 계정으로 전송합니다.", "Continuing sends earlier messages in this chat to the current account.")}`
              : reason;
          const { value } = await choose(
            {
              title: action !== "login" && activeLabel ? `${title}\n${activeLabel}` : title,
              choices,
              fixed: true,
            },
            s,
          );
          s.throwIfAborted();
          if (value === "keep") return;
          if (value === "login") {
            target.deferred = () =>
              run({ waits: true, task: (signal) => connect(provider ?? "", signal, true) });
            return;
          }
          if (value === "new" && thread.stop) {
            thread.stop.abort();
            await thread.done;
            s.throwIfAborted();
          }
          target.deferred = () => {
            if (restored && target.editor.getExpandedText() === question) target.editor.setText("");
            if (value === "continue") return resumeQuestion(target, recovery, { confirmed: true });
            // The stopped reply may already have returned its queue to editor history.
            const editing = target === side ? target.editor.getExpandedText() : "";
            reset();
            if (editing) restoreText(room, editing);
            talk(question, room, { recovery, automatic: true });
          };
        },
      });
    };
  }

  function sendNext(target: Room) {
    const q = target.queue;
    const current = currentScope(scope);
    const revision = accessRevision(scope, current.revision);
    if (q.revision && q.revision !== revision && q.revision !== current.revision) {
      target.notice = t(
        "권한이 변경되었습니다. 입력을 검토하세요.",
        "Permissions changed. Review the input.",
      );
      target.editor.setText(q.restore(target.editor.getExpandedText()));
      showSupplied(target);
      return refresh();
    }
    q.paused = false;
    const next = q.take();
    if (next) talk(next, target, { queued: revision });
  }

  function talk(input: string, target = room, send: Send = {}) {
    const question = normalizeQuestion(input);
    const { resumeId, recovery } = send;
    if (target.stop) {
      if (target.queue.size >= 20) {
        restoreText(target, input);
        message = t("대기 메시지는 최대 20개입니다.", "Queue full (20 messages).");
        return refresh();
      }
      if (!target.queue.size)
        target.queue.revision = accessRevision(scope, currentScope(scope).revision);
      target.queue.messages.push(input);
      refresh();
      return;
    }
    if (!scope.config.model) {
      unsent = question;
      return navigate({
        title: redact(question),
        text: /[가-힣]/.test(question)
          ? "안녕하세요. 대화를 시작하려면 /login 으로 로그인하거나 /model 에서 모델을 골라 주세요."
          : "Sign in with /login or choose a connected model with /model to start chatting.",
        notes: [
          ws
            ? t("모델 없이 노트 찾기   /search 검색어", "Search without a model   /search <words>")
            : t("폴더 선택   /init 폴더", "Choose a folder   /init <folder>"),
        ],
      });
    }
    if (!resumeId && !recovery) {
      const match = recoveryFor(target, question);
      if (match) return resumeQuestion(target, match, { queued: send.queued });
      if (
        !send.queued &&
        target.repeat?.query === question &&
        target.chat.unanswered?.includes(target.repeat)
      ) {
        if (target === side) resumeQuestion(target, { question, pending: target.repeat });
        else talk(input, target, { resumeId: target.repeat.id });
        return;
      }
    }
    target.repeat = undefined;
    if (room === target) home();
    retry = undefined;
    target.stream = "";
    target.draft = question;
    target.notice = "";
    target.expanded = false;
    const controller = new AbortController();
    target.stop = controller;
    target.progress = t("준비 중", "Preparing");
    target.started = performance.now();
    const repeated = resumeId ? pendingTurn(target.chat, resumeId) : recovery?.pending;
    const level = askedEffort(target, question, repeated);
    target.effort = fitted(level);
    const timer = setInterval(refresh, process.env.ATA_REDUCED_MOTION === "1" ? 1000 : 160);
    const s = AbortSignal.any([controller.signal, signal]);
    let continueQueue = false;
    let failedId: string | undefined;
    // Capture an early Enter synchronously, before an import can let the
    // startup read paint a destination the user had not seen on Enter.
    target.done = waitForAccount(s)
      .catch((error) => {
        if (s.aborted) restoreText(target, input);
        throw error;
      })
      .then(() => import("../chat.ts"))
      .then(async ({ converse }) => {
        const prior = recovery?.pending;
        await accountView.run(screen, () =>
          converse(scope, target.chat, question, {
            queued: send.queued,
            onRetry(wait) {
              target.countdown = wait;
              if (!wait) target.started = performance.now();
              refresh();
            },
            onPending(id) {
              if (target === thread) opened.open(scope, target.chat);
              target.activeId = id;
              refresh();
            },
            onFailedTurn(id) {
              failedId = id;
            },
            resumeId,
            recovery: recovery ? true : undefined,
            refused: recovery?.refused,
            confirmed: send.confirmed,
            supersedes:
              !resumeId && prior && target.chat.unanswered?.includes(prior)
                ? [prior.id, ...(prior.supersedes ?? [])]
                : undefined,
            parent: target.parent,
            signal: s,
            thinking: level,
            background: target.background,
            onText: (_delta, visible) => {
              target.stream = visible;
              if (room === target && !scroll.isFollowingEnd) newOutput = true;
              refresh();
            },
            onSearch(cancel, building) {
              target.cancelSearch = cancel;
              target.buildingIndex = building;
              target.searchStarted = cancel ? (target.searchStarted ?? performance.now()) : undefined;
              refresh();
            },
            onProgress: (label) => {
              target.progress = label;
              refresh();
            },
          }),
        );
        target.sideRefusals?.delete(question);
        if (target.cleared && normalizeQuestion(target.cleared) === question) target.cleared = undefined;
        continueQueue = true;
      })
      .catch((error) => {
        if (exiting) return;
        if (error instanceof DraftRequired || error instanceof AuthenticationFailed)
          return recover(target, error, { ...send, failedId });
        if (error instanceof RejectedQuestion) {
          target.notice = rejection(error, t);
          if (!restoreText(target, input) && target.editor.getExpandedText() !== input)
            target.notice = `${t("↑로 거부된 질문 복원", "Up recalls the refused question")} · ${target.notice}`;
          return;
        }
        const stopped = error instanceof Error && error.name === "AbortError";
        const timeout = error instanceof Error && error.name === "TimeoutError";
        target.notice = stopped
          ? t("중단했습니다.", "Stopped")
          : timeout
            ? t("제한 시간에 도달했습니다.", "Time limit reached")
            : localized(explain(error), t);
        if (error instanceof PassingError) {
          const cause =
            reason(error.cause, t) + (error.cause === "timeout" ? ` (${error.elapsed}s)` : "");
          const late = error.retryAt;
          target.notice = late
            ? t(
                `${cause}. ${error.delay}초 후 (${late}) 다시 시도하세요.`,
                `${cause}. Try again in ${error.delay}s (${late}).`,
              )
            : target.stream
              ? t(
                  `응답 중단: ${cause}. /resume 으로 재시도하세요.`,
                  `Interrupted: ${cause}. /resume to try again.`,
                )
              : t(
                  `응답 없음: ${cause}. Enter로 다시 시도하세요.`,
                  `No reply: ${cause}. Press Enter to try again.`,
                );
          if (!target.stream) {
            if (restoreText(target, question))
              target.repeat = target.chat.unanswered?.find((p) => p.id === failedId);
            else if (!late)
              target.notice = t(
                `응답 없음: ${cause}. Ctrl+P로 질문을 불러오세요.`,
                `No reply: ${cause}. Ctrl+P recalls the question.`,
              );
          }
        } else if (error instanceof Error && "code" in error && error.code === "ELOCKED") {
          target.notice = t(
            "다른 터미널에서 이 대화를 사용 중입니다. 잠시 후 다시 보내세요.",
            "This conversation is busy in another terminal. Try again later.",
          );
          restoreText(target, question);
        } else if (error instanceof ScopeChanged) {
          target.notice = error.project
            ? t("프로젝트가 바뀌었습니다. 원래 프로젝트를 다시 여세요.", error.message)
            : t("접근 권한이 바뀌었습니다. 질문을 검토하세요.", error.message);
          if (restoreText(target, question))
            target.repeat = target.chat.unanswered?.find((p) => p.id === failedId);
        } else if (
          error instanceof ModelUnavailable ||
          (error instanceof Error &&
            "code" in error &&
            ["EROFS", "EACCES", "EPERM"].includes(String(error.code))) ||
          (error instanceof UserError && error.message.startsWith("Read-only conversation.")) ||
          send.automatic ||
          (send.queued && !stopped) ||
          (error instanceof UserError && error.message.includes("another terminal"))
        )
          restoreText(target, question);
      })
      .finally(() => {
        clearInterval(timer);
        target.draft = undefined;
        target.activeId = undefined;
        target.stream = undefined;
        target.stop = undefined;
        target.done = undefined;
        const q = target.queue;
        const advance =
          q.steer ||
          (continueQueue && !s.aborted && (!q.paused || !!repeated) && q.selected === undefined);
        q.steer = false;
        if (!exiting && q.size && advance) sendNext(target);
        else if (q.size) q.paused = true;
        if (target === room) dispatchRecovery();
        if (!exiting) refresh();
      });
    refresh();
  }

  function changeRoom(next: Room) {
    showSupplied(next);
    room = next;
    home();
    dispatchRecovery();
  }
  function asideChat(question?: string) {
    if (!scope.config.model) {
      message = t("먼저 /model 로 모델을 고르세요.", "Choose a model with /model first.");
      return refresh();
    }
    if (room === side && !question) {
      changeRoom(thread);
      return;
    }
    if (room === thread && question && side?.deferred) {
      restoreText(thread, `/btw ${question}`);
      return changeRoom(side);
    }
    if (!side || (room === thread && question && !side.stop))
      side = {
        chat: { turns: [], backgroundRestricted: thread.chat.restricted },
        background: conversationRows(thread.chat),
        queue: side?.queue ?? new Outbox(),
        sideRefusals: new Map(),
        parent: { id: thread.chat.id, binding: thread.chat.binding },
        editor: side?.editor ?? makeEditor(true),
      };
    if (room !== side) changeRoom(side);
    if (question && !busy) {
      history.remember(question);
      talk(question);
    }
  }

  async function chooseModel(s: AbortSignal, query = "", provider?: string, success = "") {
    if (options.local)
      throw new UserError(
        t("--local 실행 중에는 모델을 켤 수 없습니다.", "Model selection is disabled under --local."),
      );
    if (query === "off") {
      delete scope.config.model;
      activeLabel = "";
      signedOut = false;
      thinking = undefined;
      message = t("모델 연결을 껐습니다.", "Model off for this session.");
      return;
    }
    stage = t("모델 확인 중", "Loading models");
    const { runtime } = await import("../senpi.ts");
    const rt = await runtime(s);
    const models = await rt.getAvailable(provider, { signal: s });
    const available = models
      .map((m) => `${m.provider}/${m.id}`)
      .filter((id) => modelName.safeParse(id).success);
    if (!available.length) {
      if (provider)
        throw new UserError(
          t("연결된 모델이 없습니다. /login 으로 확인하세요.", "No models available. Check /login."),
        );
      const action = await choose(
        {
          title: t("연결한 모델 없음", "No connected models"),
          choices: [
            { value: "login", label: "/login", description: t("계정 연결", "Sign in to a provider") },
          ],
        },
        s,
      );
      if (action.value === "login") return connect("", s);
      return;
    }
    const current = scope.config.model;
    // Signing in again keeps the model in use. It may be a --model override, so nothing is saved.
    if (provider && current && available.includes(current)) {
      reasoning = await effortsOf(current, s);
      home();
      message = success;
      return;
    }
    if (current && available.includes(current))
      available.unshift(...available.splice(available.indexOf(current), 1));
    if (query.includes("/") && !available.includes(query))
      throw new UserError("Model unavailable. Choose /model or sign in with /login.");
    const pick = available.includes(query)
      ? { value: query, save: false }
      : await choose(
          {
            title: provider
              ? `${success}\n${t("모델 선택", "Choose a model")}`
              : [t("모델 선택", "Choose a model"), activeLabel].filter(Boolean).join(" · "),
            choices: available.map((value) => {
              const slash = value.indexOf("/");
              const id = value.slice(slash + 1);
              const service = value.slice(0, slash);
              const name = rt.getModel(service, id)?.name || id;
              return {
                value,
                label: name,
                description:
                  (value === current ? "✓  " : "") +
                  (rt.getProvider(service)?.name || service) +
                  (name === id ? "" : ` · ${id}`),
              };
            }),
            filter: query,
            save: !!ws,
          },
          s,
        );
    s.throwIfAborted();
    if (thread.chat.model && thread.chat.model.split("/")[0] !== pick.value.split("/")[0]) {
      const consent = await choose(
        {
          title: t("다른 계정에 이 대화를 보내지 않습니다.", "Switch provider in a new chat?"),
          choices: [
            { value: "cancel", label: t("이 대화 유지", "Keep this chat") },
            { value: "new", label: t("새 대화 열기", "Start a new chat") },
          ],
        },
        s,
      );
      if (consent.value !== "new") return;
      reset();
    }
    // Input stays closed until this command ends, so save before the screen shows the new model.
    const folder = pick.save && ws ? { vault: ws.vault } : {};
    const unsaved = await saveChoice(
      () => updateSetting(scope.home, { ...folder, model: pick.value }),
      sessionOnly("Model"),
    );
    reasoning = await effortsOf(pick.value, s);
    if (pick.value !== scope.config.model) closeSide();
    scope.config.model = pick.value;
    signedOut = false;
    await displayAccount(s);
    if (pick.value !== current) thinking = undefined;
    home();
    if (unsent) {
      if (restoreText(room, unsent)) room.notice = t("Enter로 보내세요.", "Press Enter to send.");
      unsent = "";
    }
    if (unsaved) message = unsaved;
    else if (pick.save)
      message = t("기본 폴더와 모델을 저장했습니다.", "Default folder and model saved.");
  }
  async function connect(arg: string, s: AbortSignal, adding = false): Promise<void> {
    if (options.local) throw new UserError("Sign-in is disabled under --local.");
    stage = t("로그인 중", "Signing in");
    const result = await signIn(
      arg,
      choose,
      (text, link) => {
        notice = text;
        loginLink = link;
        if (!link) revealLink = false;
        refresh();
      },
      t,
      s,
      scope.home,
      async (id) => adding || manageAccounts("login", id, s),
    ).finally(() => {
      // Keys following the masked input belong neither to the model filter
      // nor to the composer. The next actual picker starts its own handoff.
      early = undefined;
    });
    s.throwIfAborted();
    if (!result) return;
    const provider = typeof result === "string" ? result : result.provider;
    const { title, name } = await accountLabel(provider, s);
    const success =
      typeof result !== "string"
        ? result.listed
          ? t(
              `${title} · ${name} 키 저장됨 (모델 목록 조회 성공)`,
              `Key saved for ${title} · ${name} (model list retrieved)`,
            )
          : t("키 저장됨 (확인하지 못함)", "Key saved (not checked)")
        : t(`${name} 로그인 완료 · ${title}`, `Signed in as ${name} · ${title}`);
    if (scope.config.model?.startsWith(`${provider}/`)) {
      signedOut = false;
      activeLabel = name;
    }
    await chooseModel(s, "", provider, success);
    const pending = room.chat.pending ? pendingTurn(room.chat) : undefined;
    if (
      !room.editor.getText() &&
      pending &&
      pending.model === scope.config.model &&
      pending.failureCode !== "model_not_found"
    ) {
      restoreText(room, pending.query);
    }
    if (recoveryFor(room, normalizeQuestion(room.editor.getText()))) {
      room.notice = "";
      message = `${success} · ${t("Enter로 보내세요.", "Press Enter to send")}`;
    } else if (pending)
      message = t("질문을 보내려면 /resume", "Use /resume to retry the pending question.");
  }
  async function manageChats(s: AbortSignal, action?: { cmd: string; arg: string }, initial?: Listings) {
    const { manage } = await import("./conversation-picker.ts");
    const result = await manage(
      {
        ws: scope,
        current: thread.chat,
        initial,
        width: device.columns,
        choose,
        t,
        deleted: () => {
          thread.queue = new Outbox();
          if (thread.savedText === thread.editor.getExpandedText()) thread.editor.setText("");
          reset();
        },
      },
      s,
      action,
    );
    if (result.message) message = result.message;
    return result.id;
  }
  async function openSession(s: AbortSignal, which: boolean | string = true) {
    const { sessions, restoreChat } = await import("../chat.ts");
    const listed = await sessions(scope, s);
    const rows = which === false ? listed.filter((row) => row.damage !== "empty") : listed;
    if (!rows.length || (typeof which === "string" && !rows.some((row) => row.id.startsWith(which)))) {
      if (ws) return previous(ws, s, which);
      message = t("저장된 대화가 없습니다.", "No conversations yet.");
      return;
    }
    const id =
      typeof which === "string"
        ? which
        : which === false
          ? rows[0]?.id
          : await manageChats(s, undefined, rows);
    if (!id) return;
    const chat = await restoreChat(scope, id, s);
    const previousProvider = scope.config.model?.split("/")[0];
    if (!options.local && chat.model && modelName.safeParse(chat.model).success) {
      const explicit = options.model;
      scope.config.model =
        explicit && explicit.split("/")[0] === chat.model.split("/")[0] ? explicit : chat.model;
    }
    reasoning = await effortsOf(scope.config.model, s);
    if (previousProvider !== scope.config.model?.split("/")[0]) signedOut = false;
    await displayAccount(s);
    opened.open(scope, chat);
    await restoreDraft(chat);
    if (scope.config.model === chat.model)
      thinking = nextEffort(chat, chat.model, undefined, waitingQuestion(chat, chat.model));
    if (!scope.config.model)
      message = t(
        "대화를 계속하려면 /model 에서 모델을 고르세요.",
        "Choose a model with /model to continue.",
      );
    if (chat.damage)
      message = [damageNotice(chat.damage, t), message || thread.notice].filter(Boolean).join(" · ");
  }
  function refusedCommand(raw: string) {
    restoreText(room, raw);
    room.refusedCommand = raw;
    refresh();
  }
  function input(typed: string, raw = typed) {
    if (busy || exiting) return;
    room.notice = "";
    message = "";
    if (answers) return run(typed);
    const result = room === side ? { text: typed } : resolveCommand(typed.trim(), catalog, t);
    if (result.error !== undefined) {
      message = result.error;
      return refusedCommand(raw);
    }
    room.expansion = result.expansion;
    const value = result.text.trim();
    if (!/^\/(?:quit|exit)$/i.test(value)) exitWarning = "";
    if (!/^\/(?:new|clear|project|init|model|sessions?|resume|quit|exit|prompts|copy)\b/i.test(value))
      room.cleared = undefined;
    if (/^\/prompts(?:\s|$)/i.test(value)) return run(value);
    if (/^\/(btw|side)(?:\s|$)/i.test(value)) {
      const question = value.replace(/^\/\S+\s*/, "");
      if (question && !scope.config.model) restoreText(room, raw);
      return asideChat(question);
    }
    if (/^\/copy(?:\s|$)/i.test(value)) return copyAnswer(value.slice(5).trim());
    if (/^\/find(?:\s|$)/i.test(value)) {
      home();
      search = finder(value.slice(5).trim(), scroll, t);
      return refresh();
    }
    if (room === side && /^\/(back|main|close)$/.test(value)) return changeRoom(thread);
    if (room === side && !room.stop && value === "/resume") {
      const pending = activePending(room.chat).at(-1);
      if (pending)
        return resumeQuestion(room, { question: pending.query, pending, refused: pending.refused });
      message = t("다시 시도할 질문이 없습니다.", "No unanswered question.");
      return refresh();
    }
    if (!value) return;
    // Only this exact message from the keyboard asks for a save preview. It is never sent as chat.
    const saving = value === "적어";
    if (
      !saving &&
      !value.startsWith("/") &&
      !options.local &&
      !(page && /^\d{1,2}$/.test(value) && (page.items || page.recent || page.tasks || page.select))
    ) {
      history.remember(raw);
      return talk(raw);
    }
    if (/^\/(?:quit|exit)$/i.test(value)) {
      return leave(room.cleared);
    }
    if (thread.stop || side?.stop) {
      message = t("응답을 기다리거나 Esc 로 중단하세요.", "Wait for the reply or press Esc to cancel.");
      history.remember(raw, false);
      return refresh();
    }
    if (room === side && !/^\/(help|details)$/.test(value)) {
      message = saving
        ? t(
            "별도 대화는 저장하지 않습니다. 입력 기록은 Ctrl+P로 확인하세요.",
            "A side chat is not saved as a note. Ctrl+P shows its prompts.",
          )
        : t(
            "별도 대화에서는 이 명령을 쓸 수 없습니다. Ctrl+T로 돌아가세요.",
            "Command unavailable here. Press Esc twice to clear or Ctrl+T to return.",
          );
      return saving ? refresh() : refusedCommand(raw);
    }
    run(saving ? "/save" : value, undefined, raw);
  }

  function editQuestion(job: Job) {
    home();
    selectDraft(`/${job.mode} ${redact(job.query)}`);
  }

  async function previous(ws: Workspace, s: AbortSignal, which: boolean | string = true) {
    const { history } = await import("../tasks.ts");
    const id = typeof which === "string" ? which : undefined;
    const rows = await history(ws, which === false ? 1 : 20, s, id);
    s.throwIfAborted();
    const title = t("최근 대화", "Recent conversations");
    if (!rows[0])
      return navigate({
        title,
        caption: id
          ? t("이 폴더에는 해당 대화가 없습니다.", "No matching conversation in this folder.")
          : t("아직 대화가 없습니다.", "No conversations yet."),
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
    const item =
      n === undefined ? undefined : (page?.items?.[n] ?? (!page ? citedTurn()?.sources[n] : undefined));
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

  async function submit(text: string, s: AbortSignal, raw = text): Promise<void> {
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
      restoreText(room, `/${cmd} `, true);
      throw new UserError(`/${cmd} ${definition.argumentHint}`);
    }
    if (cmd === "help") return navigate(help(t));
    if (cmd === "language") {
      const next = language(
        arg ||
          (
            await choose(
              {
                title: t("언어 · 한국어", "Language · English"),
                fixed: true,
                choices: [
                  { value: "ko", label: "한국어", description: ko ? "✓" : "" },
                  { value: "en", label: "English", description: ko ? "" : "✓" },
                ],
              },
              s,
            )
          ).value,
      );
      ko = next === "ko";
      // Transcript layout caches include localized details and use palette identity.
      color = palette(theme === "system" ? systemLight : theme === "light");
      for (const [i, c] of commands(t).entries()) {
        const item = catalog[i];
        if (item) Object.assign(item, c);
      }
      home();
      await displayAccount(s);
      message =
        (await saveChoice(
          () => updateSetting(scope.home, { appearance: { language: next } }),
          sessionOnly("Language"),
        )) ?? t("한국어로 변경했습니다.", "Language set to English.");
      return;
    }
    if (cmd === "settings" || cmd === "status" || cmd === "version") {
      const { settings } = await import("./settings.ts");
      const result = await settings(
        { ws: scope, effort: fitted(askedEffort()), account: activeLabel, theme, t, choose },
        s,
        cmd === "settings",
      );
      if (typeof result !== "string") return navigate(result);
      if (result === "accounts") {
        await manageAccounts("accounts", "", s);
        return;
      }
      if (result.startsWith("theme ")) {
        theme = result === "theme light" ? "light" : result === "theme dark" ? "dark" : "system";
        color = palette(theme === "system" ? systemLight : theme === "light");
        message =
          (await saveChoice(
            () => updateSetting(scope.home, { appearance: { theme } }),
            sessionOnly("Theme"),
          )) ?? t("테마를 변경했습니다.", "Theme changed.");
        return;
      }
      return submit(`/${result}`, s);
    }
    if (cmd === "compact") {
      if (options.local || !hasProtectedContent(thread.chat)) {
        message = t("요약할 대화가 없습니다.", "Nothing to summarize.");
        return;
      }
      stage = "Summarizing";
      home();
      const result = await compactChat(scope, thread.chat, s);
      if (result !== true)
        message = result
          ? failureText(result, t)
          : t("요약할 이전 대화가 없습니다.", "Nothing to summarize.");
      return;
    }
    if (cmd === "summary") {
      const value = verified(scope, conversationRows(thread.chat), thread.chat.summary);
      if (!value || value.model !== scope.config.model) {
        message = t("사용 가능한 요약이 없습니다.", "No summary available.");
        return;
      }
      return navigate({
        title: t("이전 대화 요약", "Earlier messages summarized"),
        blocks: [
          {
            label: t("모델용 요약 · 원문 아님", "For the model · not verbatim"),
            lines: value.text.split("\n"),
          },
        ],
      });
    }
    if (cmd === "prompts") {
      if (arg === "clear") {
        if (
          await confirmed(
            t("이 프로젝트의 입력 기록을 지울까요?", "Clear prompt history here?"),
            t("지우기", "Clear"),
            s,
          )
        ) {
          await history.clear();
          thread.editor.browse.reset();
          side?.editor.browse.reset();
          thread.cleared = undefined;
          if (side) side.cleared = undefined;
          message = t("입력 기록을 지웠습니다.", "Prompt history cleared.");
        }
        return;
      }
      if (arg) throw new UserError("/prompts [clear]");
      const selected = await history.pick(choose, t, s);
      if (selected) restoreText(room, selected, true);
      return;
    }
    if (cmd === "home") return home();
    if (cmd === "details") return details();
    if (
      !options.local &&
      (cmd === "login" || cmd === "accounts") &&
      (await repairAccounts(scope.home))
    ) {
      repairNotice = t(
        "손상된 accounts.json을 따로 보관하고 새로 만들었습니다.",
        "Damaged accounts.json was set aside and replaced.",
      );
    }
    if (cmd === "login") {
      if (arg) {
        if (!providerNames.length) {
          const { loginOptions } = await import("../senpi.ts");
          providerNames = (await loginOptions(s)).map((o) => o.provider);
        }
        if (privateLogin(text, providerNames)) {
          message = privateInput();
          return;
        }
        const [word = ""] = arg.split(/\s+/);
        if (!providerNames.includes(word) || !/^\S+(?: --api-key)?$/.test(arg)) {
          const suggestion = closestProvider(word, providerNames)?.name ?? "";
          message = t(
            `알 수 없는 서비스입니다. /login ${suggestion}`,
            `Unknown provider. Try /login ${suggestion}`,
          );
          return refusedCommand(raw);
        }
      }
      return connect(arg, s);
    }
    if (cmd === "accounts" || cmd === "logout") {
      await manageAccounts(cmd, arg || scope.config.model?.split("/")[0] || "", s);
      return;
    }
    if (cmd === "model") return chooseModel(s, arg);
    if (cmd === "thinking") {
      if (!scope.config.model)
        throw new UserError(t("먼저 /model 로 모델을 고르세요.", "Choose a model with /model first."));
      const { efforts } = await import("../senpi.ts");
      reasoning = await efforts(scope.config.model, s);
      const { levels } = reasoning;
      if (levels.length < 2)
        throw new UserError(
          t("이 모델은 추론 강도를 지원하지 않습니다.", "This model has no adjustable reasoning level."),
        );
      const pick =
        arg ||
        (
          await choose(
            {
              title: t("추론 강도", "Reasoning effort"),
              choices: levels.map((value) => ({
                value,
                label: value,
                description: value === fitted(askedEffort()) ? "✓" : "",
              })),
            },
            s,
          )
        ).value;
      const valid = levels.find((l) => l === pick);
      if (!valid) throw new UserError("Choose an available level with /thinking.");
      // A --model override lasts for this session, and so does the effort chosen for it.
      const override = scope.config.model === options.model;
      const unsaved = override
        ? undefined
        : await saveChoice(() => updateSetting(scope.home, { effort: valid }), sessionOnly("Effort"));
      scope.config.effort = valid;
      thinking = undefined;
      const kept = await saveChoice(
        () => setPendingEffort(scope, thread.chat, valid),
        (reason) =>
          t(
            `답을 받지 못한 질문의 강도는 그대로입니다. ${reason}`,
            `Unanswered questions keep theirs. ${reason}`,
          ),
      );
      const applied = override
        ? t("이번 세션에만 적용합니다.", "Effort applies to this session only.")
        : t("추론 강도를 저장했습니다.", "Effort saved.");
      message = kept ? `${unsaved ?? applied} ${kept}` : (unsaved ?? "");
      return;
    }
    if (cmd === "new" || cmd === "clear") return reset();
    if (cmd === "rename" || cmd === "delete") {
      await manageChats(s, { cmd, arg });
      return;
    }
    if (cmd === "sessions" || cmd === "session") return openSession(s, arg || true);
    if (cmd === "resume" && ((!arg && !retry) || /^turn(?:\s|$)/.test(arg))) {
      const fallback = !thread.chat.pending ? activePending(thread.chat).at(-1) : undefined;
      if (thread.chat.pending || arg || fallback) {
        if (arg && !/^turn\s+\S+$/.test(arg)) throw new UserError("Use /resume turn <id>.");
        const pending = pendingTurn(thread.chat, arg ? arg.split(/\s+/)[1] : fallback?.id);
        if (options.local || !resumable(pending, scope.config.model))
          throw new UserError("Select the original model with /model before retrying.");
        if (needsRecovery(pending))
          return resumeQuestion(thread, { question: pending.query, pending, refused: pending.refused });
        return talk(pending.query, thread, { resumeId: pending.id });
      }
      return openSession(s);
    }
    if (cmd === "resume" && arg) {
      const { sessions } = await import("../chat.ts");
      if ((await sessions(scope, s)).some((c) => c.id.startsWith(arg))) return openSession(s, arg);
    }
    if (cmd === "init") {
      const folder = arg.startsWith("~/") ? join(homedir(), arg.slice(2)) : arg;
      ws = await initialize({ home: options.home, vault: folder });
      // The new folder keeps this session's model and effort, including --local, --model and /model off.
      ws.config.model = scope.config.model;
      ws.config.effort = scope.config.effort;
      observed.clear();
      adopt({ ws, check() {} });
      composed = undefined;
      await switchHistory();
      watchNotes();
      return;
    }
    if (cmd === "aside") {
      stage = arg ? t("Aside의 응답을 기다리고 있습니다", "Waiting for Aside") : "Aside";
      refresh();
      const { aside } = await import("../aside.ts");
      const reply = await aside(arg, s, scope.config.limits.seconds);
      return navigate(browserPage(reply, t));
    }
    if (!ws)
      throw new UserError(
        t("먼저 /init 폴더경로로 노트를 연결하세요.", "Choose a folder with /init <folder>."),
      );
    if (/^\d{1,2}$/.test(text)) {
      const chosen = page?.select?.[Number(text) - 1];
      if (page?.select && !chosen)
        throw new UserError(t("목록에 있는 번호를 입력하세요.", "Enter a number from this list."));
      return chosen ? submit(chosen, s) : open(access.ws, text, s);
    }
    if (cmd === "recent") {
      stage = t("최근 노트 읽는 중", "Reading recent notes");
      const recent = await shelf(access.ws, s);
      return navigate({
        title: t("최근 노트", "Recent notes"),
        recent,
        caption: recent.length ? undefined : t("노트가 아직 없습니다.", "No notes yet."),
      });
    }
    if (cmd === "read") return open(access.ws, arg, s);
    if (cmd === "search") {
      const o = flags(arg, { mode: "word", embedding: "flag" }, t, false);
      const mode = searchMode(o.one("mode") ?? "hybrid");
      if (!o.rest) throw new UserError("/search query");
      stage = "Searching Markdown";
      pendingQuestion = o.rest;
      const find = noteFinder(o.has("embedding"));
      return navigate(searchPage(o.rest, await find(o.rest, { mode, signal: s }), t));
    }
    const handler = knowledge(cmd);
    if (handler) return handler(desk(ws, s), arg, raw);
    if (cmd === "history") return previous(ws, s);
    if (cmd === "open") {
      const previous = page ? undefined : citedTurn();
      const n = Number(arg || previous?.first || 1) - 1;
      const item = page ? (page.items?.[n] ?? page.recent?.[n]) : previous?.sources[n];
      if (!item || !Number.isSafeInteger(n) || n < 0)
        throw new UserError("Use /open with a cited note number.");
      await openInEditor(access.ws, item.path, s);
      return;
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
        text: [
          (await profileText(ws, "MEMORY.md")).replace(
            /^# Approved memory$/m,
            t("# 승인한 기억", "# Approved memory"),
          ),
          `## ${t("검토 대기", "Pending")}`,
          body || "—",
        ].join("\n\n"),
        notes: ["/approve <id>  ·  /reject <id>  ·  /undo"],
      });
    }
    if (cmd === "capture" || cmd === "note") {
      let src = page?.source;
      const { value, git } = await saveOptions(
        desk(ws, s),
        cmd === "note" ? (arg.split("|", 1)[0] ?? "") : arg,
      );
      if (cmd === "note") {
        const separator = arg.indexOf("|");
        if (separator < 1) throw new UserError(t("/note 제목 | 원문", "/note Title | original"));
        // The body keeps the whitespace typed around it.
        src = textSource(value, inline(raw));
      }
      if (!src)
        throw new UserError(
          t("먼저 /research URL 로 웹 원문을 열어 주세요.", "Open /research URL first."),
        );
      const receipt = await capture(
        access.ws,
        src,
        { template: cmd === "capture" && value ? value : undefined, git },
        s,
      );
      return navigate(savedPage(receipt, t));
    }
    if (
      cmd === "ask" ||
      cmd === "verify" ||
      cmd === "compose" ||
      cmd === "research" ||
      cmd === "resume"
    ) {
      pendingQuestion =
        cmd === "resume" ? t("이전 대화 이어가기", "Resuming the previous conversation") : arg;
      scroll.scrollToStart();
      const { runTask, resume } = await import("../tasks.ts");
      const hooks = {
        signal: s,
        project: projectName(),
        thinking: askedEffort(),
        onStart: (id: string) => {
          retry = id;
        },
        onModelFailure: (answer: Answer) => navigate(view(answer, t)),
        onProgress: (value: string) => {
          stage = value;
          refresh();
        },
      };
      try {
        const result =
          cmd === "resume" ? await resume(ws, arg || retry, hooks) : await runTask(ws, cmd, arg, hooks);
        retry = undefined;
        const shown = view(result, t);
        if ((result.job.mode === "compose" || result.job.mode === "verify") && result.summary)
          composed = { answer: result, page: shown };
        return navigate(shown);
      } catch (error) {
        if (!s.aborted && !/^(Cancelled|Time limit)/.test(explain(error))) retry = undefined;
        throw error;
      }
    }
    throw new UserError(
      t("알 수 없는 명령입니다. /help 로 목록을 확인하세요.", "Unknown command. Try /help."),
    );
  }
  function run(
    command: string | { waits: boolean; task(s: AbortSignal): Promise<void> },
    restore?: string | boolean,
    raw?: string,
  ) {
    if (busy || exiting) return;
    const text = typeof command === "string" ? command : "";
    if (
      text &&
      raw !== undefined &&
      !answers &&
      !/^\/(aside|login|note|edit|remember|init|approve|prompts)\b/i.test(text.trim())
    )
      history.remember(text, !text.trim().startsWith("/"));
    message = "";
    busy = new AbortController();
    loadingChats = restore === true || /^\/(?:sessions?|resume|rename|delete)$/i.test(text.trim());
    early = [];
    stage = t("준비 중", "Preparing");
    started = performance.now();
    const timer = setInterval(refresh, process.env.ATA_REDUCED_MOTION === "1" ? 1000 : 125);
    // A command that stops for the person's answer is not held to the limit of one request.
    const waits =
      (typeof command !== "string" && command.waits) ||
      /^\/(?:settings|language|delete|rename|sessions|login|logout|accounts|model|project|save|edit|restore|drafts|prompts)\b/i.test(
        text.trim(),
      ) ||
      (!!page?.select && /^\d{1,2}$/.test(text.trim()));
    const request = AbortSignal.any([
      signal,
      busy.signal,
      AbortSignal.timeout((waits ? 600 : scope.config.limits.seconds) * 1000),
    ]);
    current = (
      typeof command !== "string"
        ? command.task(request)
        : restore !== undefined
          ? openSession(request, restore)
          : accountView.run(screen, async () => {
              if (
                loadingAccount &&
                /^\/(?:ask|compose|verify|research|compact|resume)\b/i.test(text.trim())
              ) {
                try {
                  await waitForAccount(request);
                } catch (error) {
                  if (request.aborted && raw) restoreText(room, raw);
                  throw error;
                }
              }
              return submit(text, request, raw);
            })
    )
      .catch((error) => {
        if (
          error instanceof AdmissionFailure &&
          (error.code === "screen_changed" ||
            error.code === "account_changed_before_refresh" ||
            error.code === "multiple_slots")
        ) {
          if (raw) restoreText(room, raw);
          if (error.code === "multiple_slots") {
            const provider = scope.config.model?.split("/")[0];
            if (provider) room.deferred = () => run(`/accounts ${provider}`);
          }
          message =
            error.code === "account_changed_before_refresh"
              ? t(
                  "계정이 변경되어 이전 대화를 보내지 않았습니다. /accounts 에서 원래 계정을 선택하세요.",
                  "Account changed. Earlier messages were not sent. Choose the original account with /accounts.",
                )
              : t(
                  error.firstDisplay
                    ? "이 계정을 사용합니다. Enter로 보내세요."
                    : "계정이 변경되었습니다. 계정을 확인하고 Enter를 다시 누르세요.",
                  error.message,
                );
          return;
        }
        if (error instanceof RejectedQuestion && raw !== undefined) {
          history.remember(raw, false);
          restoreText(room, raw);
          message = rejection(error, t);
          return;
        }
        // Held and partial results are failures and get their own page, never a saved message.
        const refusal = failure(error);
        if (refusal.status) {
          message = "";
          if (!exiting) navigate(heldPage(refusal, t));
          return;
        }
        const diagnostic = error instanceof Error && error.name === "AbortError" ? "" : explain(error);
        if (diagnostic.startsWith("Cancelled"))
          message = t("중단했습니다. 다시 시도하려면 /resume", "Cancelled · /resume to retry");
        else if (diagnostic.startsWith("Time limit reached"))
          message = t(
            "시간을 초과했습니다. 다시 시도하려면 /resume",
            "Time limit reached · /resume to retry",
          );
        else message = localized(diagnostic, t);
      })
      .finally(() => {
        clearInterval(timer);
        pendingQuestion = "";
        loadingChats = false;
        if (repairNotice) {
          message = [repairNotice, message].filter(Boolean).join("\n");
          repairNotice = "";
        }
        busy = undefined;
        current = undefined;
        const keys = early;
        early = undefined;
        // Text and editing keys stay ordered, but a stored Enter cannot submit.
        if (!exiting && keys) {
          for (const key of keys) {
            if (busy) {
              composer.handleInput?.(key);
              continue;
            }
            if (matchesKey(key, Key.shift("tab")) && !room.stop && !side?.stop && room !== side) {
              run("/thinking");
              continue;
            }
            if (key === "\n" && isKittyProtocolActive()) continue;
            if (
              startsText(key) ||
              key === "\n" ||
              matchesKey(key, Key.backspace) ||
              matchesKey(key, Key.shift("enter")) ||
              matchesKey(key, Key.alt("enter")) ||
              matchesKey(key, Key.ctrl("j"))
            )
              edit(room.editor, key);
          }
        }
        dispatchRecovery();
        if (!exiting) refresh();
      });
  }

  const frame = new VStack([
    { component: scroll, basis: 0, grow: 1 },
    { component: composer, shrink: 0 },
  ]);
  ui.setLayoutRoot(frame);
  ui.setFocus(composer);
  const restoreKeys = viewportKeys();
  let startedScreen = false;
  const untrack = trackMouse((data) => device.write(data));
  signal.addEventListener("abort", exit, { once: true });
  ui.onTerminalColorSchemeChange((scheme) => {
    systemLight = scheme === "light";
    if (theme !== "system") return;
    color = palette(systemLight);
    refresh();
  });
  try {
    signal.throwIfAborted();
    // A project that cannot be opened ends the launch. Only --no-project opens the whole folder.
    if (options.project !== false) {
      const named = typeof options.project === "string" ? options.project : undefined;
      adopt(await openKnowledge(scope, { project: named, folder: named ? undefined : process.cwd() }));
      const name = projectName();
      if (name && !named)
        message = t(
          `이 폴더와 연결된 프로젝트 ${name} · /project 로 변경`,
          `Project ${name} is paired with this folder · /project to change`,
        );
    }
    history = prompts(scope, privateHistory);
    message = (await history.open(t)) ?? message;
    if (!options.continue && !options.resume) {
      const launchMessage = message;
      await restoreDraft(thread.chat);
      message = launchMessage;
    }
    // The first screen already shows the level. A busy sign-in store delays it by a second at most.
    const limit = AbortSignal.any([signal, AbortSignal.timeout(1000)]);
    reasoning = await effortsOf(scope.config.model, limit);
    // The budget limits waiting for the first frame, not the account read.
    loadingAccount = displayAccount(opening.signal).finally(() => {
      loadingAccount = undefined;
      if (startedScreen && !exiting) refresh();
    });
    if (!limit.aborted)
      await Promise.race([
        loadingAccount,
        new Promise<void>((resolve) => limit.addEventListener("abort", () => resolve(), { once: true })),
      ]);
    if (!options.local && !limit.aborted) {
      const { loginOptions } = await import("../senpi.ts");
      try {
        providerNames = (await loginOptions(limit)).map((o) => o.provider);
      } catch (error) {
        if (!limit.aborted && !(error instanceof UserError)) throw error;
      }
    }
    ui.start();
    startedScreen = true;
    process.stdin.prependListener("data", paste.observe);
    watchNotes();
    if (!process.env.ATA_THEME) {
      ui.setTerminalColorSchemeNotifications(true);
      const apply = ({ background: bg }: import("@earendil-works/pi-tui").TerminalColors) => {
        if (!bg || exiting) return;
        systemLight = bg.r * 0.2126 + bg.g * 0.7152 + bg.b * 0.0722 >= 150;
        if (theme !== "system") return;
        color = palette(systemLight);
        refresh();
      };
      void ui
        .queryTerminalColors({ timeoutMs: 200, onLateReply: apply })
        .then(apply)
        .catch(() => {});
    }
    if (options.continue || options.resume) run("", options.continue ? false : options.resume);
    await done.promise;
    await Promise.all([current, thread.done, side?.done, watching?.done, loadingAccount]);
  } finally {
    opening.abort();
    signal.removeEventListener("abort", exit);
    process.stdin.off("data", paste.observe);
    restoreKeys();
    ui.stop({ preserveScreen: true });
    titleBar.restore();
    untrack();
    thread.editor.browse.finish();
    side?.editor.browse.finish();
    const text = thread.editor.getExpandedText() || unsent;
    if (side) history.remember(side.editor.getExpandedText());
    for (const queued of side?.queue.messages ?? []) history.remember(queued);
    const [saved, stored] = await Promise.all([
      saveDraft(scope, thread.chat.id, {
        text,
        retryId: thread.repeat?.query === text ? thread.repeat.id : undefined,
        queued: thread.queue.messages,
        revision: thread.queue.revision,
      }),
      history.finish(),
    ]);
    opened.close();
    if (startedScreen) titleBar.leave(thread.chat, scope, projectName());
    if (!stored)
      process.stderr.write(t("입력 기록을 저장하지 못했습니다.\n", "Prompt history not saved.\n"));
    if (!saved || privateHistory.size)
      process.stderr.write(
        t(
          "민감한 내용이 있거나 저장할 수 없어 초안 일부를 저장하지 않았습니다.\n",
          "Draft not saved in full: sensitive text or storage unavailable.\n",
        ),
      );
  }
}
