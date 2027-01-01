import { highlightCode, initTheme } from "@code-yeongyu/senpi";
import {
  copyLineSources,
  deferLineSources,
  Markdown,
  type SelectList,
  type SlashCommand,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { lexMarkdownTokens } from "@earendil-works/pi-tui/dist/components/markdown.js";
import { tokenSource } from "@earendil-works/pi-tui/dist/components/markdown-source.js";
import { rangeAt } from "@earendil-works/pi-tui/dist/source-ranges.js";
import wrap from "wrap-ansi";
import { type AsideResult, asideDocs } from "../aside.ts";
import { type AuditItem, type AuditReport, formatFindings } from "../audit.ts";
import type { Receipt, Source } from "../capture.ts";
import { activePending, type Chat, needsRecovery } from "../chat.ts";
import { sourceNumbers } from "../chat-references.ts";
import type { Difference, DraftDetail, draftList, Failure, openSearch } from "../commands.ts";
import { replyText } from "../context.ts";
import { koreanError } from "../error-language.ts";
import type { ChangePreview, HistoryEntry } from "../history.ts";
import { interview } from "../profile.ts";
import type { Project } from "../project.ts";
import { reason } from "../reply-flow.ts";
import { redact } from "../safety.ts";
import type { SavePreview } from "../save-turn.ts";
import { failureText } from "../summary.ts";
import type { Job } from "../tasks.ts";
import type { Evidence } from "../vault.ts";
import { citation } from "../vault.ts";
import {
  type Colors,
  clipped,
  formatUsage,
  inset,
  margin,
  resultLines,
  spaces,
  type Translate,
  unbreakable,
  wrapWords,
} from "./design.ts";
import { answerSources, type Edit, type Frame, plainSources, sourceBlock } from "./selection.ts";
import { hardBreaks, layouts, ranges } from "./transcript.ts";

export type Block = { label: string; lines: string[]; mark?: "-" | "+" };
export type Page = {
  title: string;
  caption?: string;
  text?: string;
  items?: Evidence[];
  job?: Job;
  tasks?: { list: SelectList; rows: Job[] };
  details?: string;
  recent?: { title: string; path: string }[];
  expanded?: boolean;
  source?: Source;
  notes?: string[];
  warning?: string;
  // Text shown as written under its own label, never rendered as Markdown.
  blocks?: Block[];
  rows?: { label: string; detail?: string }[];
  // One command per row. Entering a row number runs it.
  select?: string[];
};

export function commands(t: Translate): SlashCommand[] {
  const catalog = [
    ["login", "", "계정 연결", "Sign in to a provider"],
    ["model", "", "모델 선택", "Choose a model"],
    ["accounts", "", "저장 계정 선택 및 추가", "Choose or add a saved account"],
    ["logout", "", "계정 하나에서 로그아웃", "Sign out of one account"],
    ["btw", "", "별도 대화", "Ask a side question"],
    ["new", "", "새 대화", "Start a new chat"],
    ["sessions", "", "대화 이어가기", "Resume a conversation"],
    ["thinking", "", "추론 강도", "Choose reasoning effort"],
    ["open", "", "편집기에서 노트 열기", "Open a cited note in your editor"],
    ["ask", "question", "노트에서 답변 찾기", "Answer from notes"],
    ["search", "query", "노트에서 근거 찾기", "Search notes"],
    ["research", "topic or URL", "주제 조사 또는 웹 원문 읽기", "Research a topic or URL"],
    ["settings", "", "설정 변경", "Change settings"],
    ["status", "", "현재 설정 보기", "Show current settings"],
    ["version", "", "버전과 업데이트 상태", "Version and update status"],
    ["language", "", "언어 변경", "Change language"],
    ["rename", "", "대화 이름 바꾸기", "Rename conversation"],
    ["delete", "", "대화 삭제", "Delete conversation"],
    ["aside", "", "Aside에 직접 요청", "Ask Aside"],
    ["recent", "", "최근 노트", "Recent notes"],
    ["capture", "", "열어 둔 웹 원문 저장", "Save the open article"],
    ["read", "number or path", "노트나 출처 열기", "Open a note or source"],
    ["compose", "request", "근거를 인용한 초안", "Draft from evidence"],
    ["verify", "claim", "주장을 원문과 대조", "Check a claim"],
    ["note", "title | text", "원문을 새 노트로 저장", "Save a text source"],
    ["save", "", "답변 저장 미리보기", "Preview saving an answer"],
    ["project", "", "프로젝트 선택·만들기", "Choose or create a project"],
    ["pin", "", "노트를 근거로 고정", "Pin a note as evidence"],
    ["exclude", "", "프로젝트에서 제외", "Hide a note or folder"],
    ["style", "", "내 문체 예문 지정", "Approve a style example"],
    ["drafts", "", "보류한 초안 보기·발행", "Review and publish held drafts"],
    ["edit", "note", "노트 수정 미리보기", "Preview a note edit"],
    ["versions", "", "ata가 바꾼 이력", "Changes ata made"],
    ["restore", "number or ID", "노트 변경 되돌리기 미리보기", "Preview undoing a note change"],
    ["audit", "", "ata 밖에서 바뀐 노트 점검", "Check edits made outside ata"],
    ["copy", "[2 | code | all]", "답변, 코드, 대화 복사", "Copy an answer, code or the chat"],
    ["find", "words", "대화에서 찾기", "Find in this chat"],
    ["compact", "", "이전 대화 요약", "Summarize earlier turns"],
    ["summary", "", "모델용 요약 보기", "Open the model summary"],
    ["details", "", "출처와 사용량 펼치기", "Toggle source details"],
    ["history", "", "이전 질문과 사용량", "Review earlier lookups"],
    ["prompts", "", "이전 입력 검색", "Find earlier prompts"],
    ["resume", "", "중단한 답변이나 대화 이어가기", "Retry an interruption or resume a chat"],
    ["interview", "", "나에게 맞는 답변 설정", "Personalize answers"],
    ["remember", "preference", "검토할 기억 제안", "Propose a preference"],
    ["memory", "", "저장한 기억과 제안 검토", "Review approved and pending memory"],
    ["approve", "id", "제안한 기억 승인", "Approve one proposal"],
    ["reject", "id", "제안한 기억 거절", "Reject one proposal"],
    ["undo", "", "마지막 기억 승인 취소", "Undo a memory approval"],
    ["init", "folder", "기본 폴더 선택", "Choose a default folder"],
    ["home", "", "처음 화면으로", "Return home"],
    ["help", "", "명령어와 단축키", "Commands and shortcuts"],
    ["quit", "", "종료", "Exit Ataraxia"],
    ["exit", "", "종료", "Exit Ataraxia"],
  ] as const;
  const hints: Record<string, string> = {
    question: "질문",
    query: "검색어",
    "topic or URL": "주제 또는 URL",
    "number or path": "번호 또는 경로",
    request: "요청",
    claim: "주장",
    "title | text": "제목 | 원문",
    note: "노트",
    "number or ID": "번호 또는 ID",
    words: "검색어",
    preference: "선호 사항",
    id: "ID",
    folder: "폴더",
  };
  // What Tab offers after a command.
  const choices: Record<string, [value: string, ko: string, en: string][]> = {
    copy: [
      ["2", "끝에서 두 번째 답변", "The answer before the last"],
      [
        "code",
        "마지막 코드 블록 · code 2 는 그 앞 블록",
        "The last code block · code 2 is the one before",
      ],
      ["all", "대화 전체", "The whole conversation"],
    ],
  };
  return catalog.map(([name, hint, ko, en]) => ({
    name,
    description: t(ko, en),
    argumentHint: hint ? t(hints[hint] ?? hint, hint) : undefined,
    // A hint in brackets is optional.
    requiresArguments: !!hint && !hint.startsWith("["),
    getArgumentCompletions: choices[name]
      ? (prefix: string) =>
          (choices[name] ?? [])
            .filter(([value]) => value.startsWith(prefix.trim().toLowerCase()))
            .map(([value, korean, english]) => ({
              value,
              label: value,
              description: t(korean, english),
            }))
      : undefined,
  }));
}

const groups = [
  [
    "대화",
    "Conversation",
    [
      "login",
      "model",
      "accounts",
      "logout",
      "thinking",
      "btw",
      "new",
      "sessions",
      "settings",
      "status",
      "version",
      "language",
      "rename",
      "delete",
      "prompts",
      "resume",
      "copy",
      "find",
      "compact",
      "summary",
      "details",
      "home",
      "help",
      "quit",
      "exit",
    ],
  ],
  [
    "찾기와 쓰기",
    "Find and draft",
    ["ask", "search", "read", "open", "recent", "compose", "verify", "research", "aside", "history"],
  ],
  ["프로젝트와 문체", "Projects and style", ["project", "pin", "exclude", "style"]],
  [
    "저장과 되돌리기",
    "Save and restore",
    ["save", "capture", "note", "drafts", "edit", "versions", "restore", "audit"],
  ],
  [
    "기억과 설정",
    "Memory and setup",
    ["interview", "remember", "memory", "approve", "reject", "undo", "init"],
  ],
] as const;
const examples = [
  [
    "/project create alpha | Work",
    "프로젝트 만들기. 전환은 /project alpha, 해제는 /project off",
    "Create a project. Switch with /project alpha, leave with /project off",
  ],
  ["/pin 2", "목록 2번을 근거로 고정. 지울 때는 --remove", "Pin item 2 as evidence. Undo with --remove"],
  ["/exclude Work/Private", "노트나 폴더를 프로젝트에서 제외", "Hide a note or folder from the project"],
  ["/style 1", "목록 1번 구절을 내 문체 예문으로 지정", "Approve passage 1 as a style example"],
  [
    "/search --mode graph harbor",
    "lexical · semantic · graph · hybrid",
    "lexical · semantic · graph · hybrid",
  ],
  [
    "/save",
    "보이는 답변이나 /compose 결과의 저장 미리보기",
    "Preview saving the visible answer or /compose result",
  ],
  [
    "/edit Note.md --file new.md",
    "파일의 새 전체 내용으로 수정 미리보기",
    "Preview an edit from a complete new file",
  ],
  [
    "/edit Note.md | ...",
    "입력한 새 전체 내용으로 수정 미리보기",
    "Preview an edit from the complete text you enter",
  ],
  ["/versions", "번호를 입력하면 되돌리기 미리보기", "Enter a number to preview undoing it"],
  [
    '/drafts recover 1 --fields {"status":"new"}',
    "보류한 초안에 속성을 채워 발행 미리보기",
    "Preview publishing a held draft with added properties",
  ],
] as const;

function sections(t: Translate) {
  const all = commands(t);
  const line = (c: SlashCommand) =>
    `- \x60/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}\x60  ${c.description}`;
  const grouped = new Set<string>(groups.flatMap(([, , names]) => names));
  const other = all.filter((c) => !grouped.has(c.name));
  return [
    ...groups.flatMap(([ko, en, names]) => [
      "",
      `## ${t(ko, en)}`,
      ...names.flatMap((name) => all.filter((c) => c.name === name).map(line)),
    ]),
    ...(other.length ? ["", `## ${t("그 밖에", "Other")}`, ...other.map(line)] : []),
    "",
    t(
      "대화 목록은 다른 터미널의 변경도 반영합니다. 읽을 수 없는 줄은 건너뛰고 원본을 유지합니다. 빈 파일과 새 버전은 읽기 전용입니다. Delete는 확인 후 대화·요약부터 지우고 초안·대기열·색인을 정리합니다. 기본값은 유지입니다. Esc 또는 Ctrl+D로 한 단계 닫습니다. 정리에 실패하면 /delete retry를 사용하세요. 입력 기록과 저장한 노트는 남습니다. 안전하게 표시할 수 있으면 종료 시 다시 열 명령이 나옵니다.",
      "Search while messages load. The list updates across terminals. Unreadable lines are skipped and preserved. Empty files and newer formats are read-only. Delete asks first (Keep selected), then permanently removes the transcript and summaries before cleaning up drafts, queued messages and the index. Use /delete retry if cleanup fails. Esc or Ctrl+D closes one layer. Prompt history and saved notes stay. On exit, paste the resume command when shown.",
    ),
    `## ${t("저장 계정", "Saved accounts")}`,
    t(
      "/accounts 에서 ✓는 사용 중인 계정입니다. Enter 선택, Ctrl+R 이름 저장, Del 로그아웃, Esc 취소. 이름은 로그아웃할 때 지워집니다. /logout 은 다른 Senpi 프로그램에도 적용되므로 기본값은 유지입니다.",
      "/accounts marks the current account with ✓. Enter selects, Ctrl+R saves a name until sign-out, Del signs out, Esc cancels. /logout defaults to Keep because it affects other Senpi programs too.",
    ),
    t(
      "계정 확인 중에는 Esc로 취소할 수 있습니다. 직전 계정이거나 처음 쓰는 유일한 계정이면 바로 보냅니다. 계정이 바뀌었거나 처음에 여러 개면 확인 후 Enter를 다시 누르세요. 다른 곳에서 로그아웃했다면 /accounts 에서 다시 선택하세요.",
      "Esc cancels the account check. The last account, or a single account on first use, needs one Enter. If it changed or there are several on first use, check the account and press Enter again. After an external sign-out, choose again with /accounts.",
    ),
    t(
      "손상된 accounts.json은 /accounts, /login, ata login에서 따로 보관하고 새로 만듭니다. 별도 계정 ID가 없는 서비스는 공통 로그인 ID가 바뀔 때 같은 키나 토큰인지 확인할 수 없으면 이름과 선택을 잊습니다. 모델 목록 조회 성공은 대화 권한을 보장하지 않습니다.",
      "/accounts, /login and ata login set a damaged accounts.json aside and start fresh. If a shared login ID changes and ata cannot verify the same account, choose and name it again. Retrieving the model list does not verify chat access.",
    ),
    t(
      "/login 에서 계정을 추가합니다. Ctrl+U 전체 링크, Ctrl+B 브라우저 열기, Ctrl+Y 링크 복사. API 키는 가려진 입력란에만 넣으세요. 확인하지 못한 키는 저장해도 인증이 보장되지 않습니다.",
      "Add with /login. Ctrl+U shows the full link, Ctrl+B opens it and Ctrl+Y copies it. Only enter keys at the masked prompt. A saved, unchecked key may not work.",
    ),
    "",
    `## ${t("입력과 이동", "Editing and navigation")}`,
    t(
      "다음 요청이 문맥의 80%를 넘을 것으로 예상되면 이전 대화를 요약합니다. /compact도 최근 대화는 그대로 둡니다. /summary 요약 보기 · Esc 중단. 같은 모델과 계정을 사용하며 토큰이 듭니다. 실패하면 기존 요약을 유지하고 다섯 차례 대화 후 다시 시도합니다. /compact로 바로 시도할 수 있습니다.",
      "Above an estimated 80% of context, ata summarizes older turns. /compact also keeps recent turns. /summary opens the summary. Esc cancels. This uses tokens on the same model and account. After failure ata keeps the last valid summary and waits five turns, or use /compact to retry now.",
    ),
    t(
      "휠은 세 줄씩 이동합니다. 한 칸을 넘어 드래그해 원문을 복사하세요. 클릭이나 더블클릭으로는 복사하지 않습니다. 터미널 자체 선택은 Terminal.app에서 Fn, iTerm2에서 Option, VS Code에서 terminal.integrated.macOptionClickForcesSelection을 켠 뒤 Option, 그 외에는 보통 Shift를 누르고 드래그하세요.",
      "Wheel: three rows. Drag more than one cell to copy the source. Clicks and double-clicks do not copy. For native selection, drag with Fn in Terminal.app, Option in iTerm2, Option in VS Code after enabling terminal.integrated.macOptionClickForcesSelection, or usually Shift elsewhere.",
    ),
    t(
      "빈 입력란에서 Ctrl+F 또는 /find 로 대화 검색, Enter 이전, ↑ 다음, Esc 맨 아래. Ctrl+O로 긴 글을 펼칩니다. 일반 대화는 인용 없이도 이어집니다. 필요할 때만 노트를 검색합니다. 출처를 확인하려면 /ask를 쓰세요.",
      "Ctrl+F on empty input or /find searches this chat. Enter older, ↑ newer, Esc bottom. Ctrl+O expands long messages. Chat needs no citations. Notes are searched only when needed. Use /ask for checked sources.",
    ),
    t(
      "/copy 는 마지막 답변, /copy 2 는 그 앞 답변, /copy code 는 마지막 코드 블록(code 2 는 그 앞), /copy all 은 대화 전체를 원문대로 복사하고 글자 수를 알려 줍니다. 클립보드를 쓸 수 없으면 비공개 파일에 저장하고 경로를 보여 줍니다. 링크는 터미널이 지원하면 전체 주소로 열리며, 이름이 다른 사이트를 가리키면 실제 주소를 함께 보여 줍니다.",
      "/copy takes the last answer, /copy 2 the one before, /copy code the last code block (code 2 the one before) and /copy all the conversation, as written, and reports the number of characters. Without a clipboard the text goes to a private file whose path is shown. Links open with their full address where the terminal supports it. A label that names another site is followed by the real address.",
    ),
    t(
      "답변 중 Enter로 최대 20개까지 대기합니다. ↑로 마지막 메시지 수정, Alt+↑↓로 선택, Enter 수정, Del 삭제, Ctrl+↑↓ 순서 변경, Ctrl+N 다음 메시지 바로 전송. Ctrl+Shift+↑/↓로 질문 사이를 이동합니다.",
      "Enter queues up to 20 messages. ↑ edits the last. Alt+↑/↓ opens the queue: Enter edits, Del removes and Ctrl+↑/↓ moves. Ctrl+N stops and sends the next message. Ctrl+Shift+↑/↓ jumps between prompts.",
    ),
    t(
      "노트를 찾는 동안 Esc는 검색만 취소하고 답변은 이어집니다. 첫 검색에서 색인을 만들고 이후 변경된 노트를 반영합니다. Ctrl+C는 답변을 멈추며 Ctrl+D로 종료해도 중단된 부분은 대화에 남습니다.",
      "While searching notes, Esc cancels only the lookup. The model can still answer. The first search builds the index; later searches refresh it. Ctrl+C stops the reply. Ctrl+D saves the stopped part when quitting.",
    ),
    t(
      "답변을 중단하면 대기 메시지가 입력창으로 돌아옵니다. /resume 으로 다시 시도하세요. 재시도에 성공하거나 빈 입력창에서 Enter를 누르면 순서대로 전송합니다. 재시도 대기 중 빈 입력창에서 Enter는 즉시 재시도, Esc는 취소입니다. 제한 시간은 시도마다 적용됩니다.",
      "Stopping a reply restores waiting messages. /resume retries. A successful retry or Enter on empty input continues the queue in order. During backoff, Enter on empty input retries now and Esc cancels. The time limit applies per attempt.",
    ),
    t(
      "Home/End는 줄 처음과 끝으로 이동합니다. 입력이 비었거나 Ctrl을 함께 누르면 대화를 스크롤합니다.",
      "Home/End move within the line. With Ctrl or an empty input they scroll the conversation.",
    ),
    t(
      "응답 중 Ctrl+C는 응답을 멈춥니다. 빈 입력란에서 2초 안에 두 번 누르면 종료합니다. Ctrl+D는 본 대화 초안을 저장하고 종료합니다. Ctrl+Z로 일시 중단하고 셸에서 fg로 돌아옵니다.",
      "Ctrl+C stops a reply. On empty input, press twice within two seconds to quit. Ctrl+D saves the main draft and quits. Ctrl+Z suspends; run fg in the shell to return.",
    ),
    t(
      "/로 명령을 열고 Tab으로 완성하세요. 후보가 하나일 때만 줄여 쓸 수 있습니다. 오타는 방향키로 고치거나 새로 입력하세요. 목록에서 Enter로 선택하세요.",
      "Open commands with / and complete with Tab. Only unique prefixes run. Use arrows to edit a typo or type to replace it. Press Enter to select a visible choice.",
    ),
    t(
      "ata가 채운 글이나 새 목록·질문이 보이면 0.5초 뒤에 Enter를 누르세요. 글을 덧붙여도 일찍 누른 Enter마다 0.5초를 다시 셉니다. 직접 쓴 새 글, ↑로 불러온 글, 로그인 후 재전송과 실패한 질문 재시도는 바로 됩니다.",
      "Wait 0.5 s after a supplied draft, list or question appears. Each early Enter restarts the pause, even if you add text. New messages you type, ↑ recall, sign-in recovery and retries need no pause.",
    ),
    "",
    `## ${t("예시", "Examples")}`,
    ...examples.map(([usage, ko, en]) => `- \x60${usage}\x60  ${t(ko, en)}`),
  ];
}

export function help(t: Translate): Page {
  const shortcuts = t("PgDn · 아래에 더 있음", "PgDn · more below");
  return {
    title: t("명령어", "Commands"),
    caption: shortcuts,
    text: [
      t("Enter 보내기 · 답변 중에는 대기열에 추가", "Enter send · queue during a reply"),
      ...[
        ["Ctrl+J / Shift+Enter / Option+Enter", t("줄바꿈", "new line")],
        ["Esc", t("중단 / 뒤로", "stop / back")],
        ["PgUp / PgDn", t("스크롤", "scroll")],
        ["Ctrl+Home / Ctrl+End", t("맨 위 / 아래", "top / bottom")],
        ["↑ ↓ / Ctrl+P", t("입력 기록", "prompt history")],
        ["Ctrl+F", t("대화에서 찾기", "find in chat")],
        ["Ctrl+L / Shift+Tab", t("모델 / 추론 강도", "model / effort")],
        ["Ctrl+R", t("대화 목록 · 목록에서 이름 변경", "chats · rename in list")],
        ["Delete", t("목록에서 삭제 확인", "confirm deletion in list")],
        ["Ctrl+T", t("별도 대화", "side chat")],
        ["Ctrl+O", t("상세 정보", "details")],
        ["Ctrl+D", t("목록 닫기 / 입력 중 저장 후 종료", "close list / save draft and quit")],
      ].map(([key, label]) => `${key}  ·  ${label}`),
      "",
      t(
        "Ctrl+P 또는 /prompts로 이전 입력을 검색하세요. Enter는 보내지 않고 불러옵니다. ↑↓로 탐색하고 /prompts clear로 이 폴더와 프로젝트의 기록을 지웁니다.",
        "Ctrl+P or /prompts finds earlier prompts. Enter recalls without sending. Use ↑↓ to browse or /prompts clear to clear this folder and project's history.",
      ),
      t(
        "여러 줄에서는 ↑↓가 먼저 줄을 이동합니다. 별도 대화도 같은 기록을 씁니다. 민감한 입력은 이번 실행 중에만 불러올 수 있습니다. 종료 경고 뒤 Ctrl+D나 /quit을 반복하면 종료합니다.",
        "Arrows move between lines first. Side chats share this history. Sensitive prompts are recalled only in this session. Repeat Ctrl+D or /quit after a warning to leave.",
      ),
      t(
        "Ctrl+T 별도 대화 전환 · Ctrl+- 또는 Ctrl+_ 실행 취소 · Esc 두 번 또는 Ctrl+C로 지우고 ↑로 복원",
        "Ctrl+T switches side chats. Ctrl+- or Ctrl+_ undoes an edit. Esc twice or Ctrl+C clears text; ↑ recalls it.",
      ),
      t(
        "줄바꿈: Shift+Enter, Option+Enter 또는 Ctrl+J. Ctrl+K로 줄 끝까지 지우고 Ctrl+Y로 복원합니다.",
        "New line: Shift+Enter, Option+Enter or Ctrl+J. Ctrl+K cuts to the line end. Ctrl+Y restores it.",
      ),
      t(
        "일상 대화는 그대로 입력하세요. /open 1 로 인용한 노트를 편집기에서 엽니다.",
        "Type a message. /open 1 opens a cited note in your Markdown editor.",
      ),
      t(
        "웹 문서를 열고 /capture 를 입력해야 저장됩니다.",
        "Open an article, then use /capture to save it.",
      ),
      t(
        "/save 나 ‘적어’로 답변을 노트로 남깁니다.\n저장 미리보기를 확인한 뒤에만 씁니다.",
        "Enter /save or just 적어 to keep an answer.\nNothing is written until you confirm the preview.",
      ),
      t(
        "/edit 와 /restore 도 먼저 보여 줍니다.\n/undo 는 기억 승인만 취소합니다.",
        "/edit and /restore show the change first.\n/undo only reverts a memory approval.",
      ),
      ...sections(t),
    ].join("\n"),
  };
}

export function interviewPage(answers: string[], t: Translate): Page {
  const i = answers.length;
  const row = interview[i];
  return {
    title: t("답변 취향 설정", "Personalize answers"),
    caption: row ? `${i + 1} / ${interview.length}` : "USER.md",
    text: row
      ? `### ${t(row.question, row.en)}\n\n${t("예시", "Example")}  ·  ${t(row.hint, row.example)}\n\n${t("Enter로 건너뛰기 · Esc로 취소", "Enter to skip · Esc to cancel")}`
      : `### ${t("이 내용을 USER.md에 추가할까요?", "Append these choices to USER.md?")}\n\n${answers
          .map((a, n) => (a ? `- ${interview[n]?.key} · ${a}` : ""))
          .filter(Boolean)
          .join("\n")}\n\n${t("저장하려면 ‘네’ 입력 · 취소는 Esc", "Type yes to save · Esc to cancel")}`,
  };
}

export function browserPage(result: AsideResult, t: Translate): Page {
  if (result.kind === "status")
    return {
      title: "Aside",
      caption: result.version
        ? `CLI  ${result.version}`
        : t("Aside CLI를 찾을 수 없습니다.", "Aside CLI was not found."),
      text: [
        t(
          "직접 입력한 요청만 이 기기의 Aside로 보냅니다. 브라우저의 계정과 권한이 적용되며 이용료가 발생할 수 있습니다.",
          "Only your explicit request goes to local Aside. It may use signed-in accounts, perform actions and incur charges.",
        ),
        t(
          "\x60/aside 현재 페이지의 제목과 출처를 정리해 줘\x60",
          "\x60/aside Summarize the current page with sources\x60",
        ),
        "\x60/aside exec --session <id> <prompt>\x60",
        asideDocs,
      ].join("\n\n"),
    };
  if (result.kind === "unfinished")
    return {
      title: "Aside",
      caption: t(
        "대기가 끝났습니다. 브라우저 작업은 계속될 수 있습니다.",
        "The wait ended. The browser task may still be running.",
      ),
      text: `${t("중단하려면 터미널에서 실행하세요.", "To stop it, run in a terminal.")}\n\n\x60aside session stop --host local ${result.id}\x60`,
    };
  return { title: "Aside", text: result.text, details: `/aside exec --session ${result.id} <prompt>` };
}

type MarkdownToken = ReturnType<typeof lexMarkdownTokens>[number];
// Every code block pi-tui will frame, in order, with the columns it has inside its lists and quotes.
function* codeTokens(
  tokens: MarkdownToken[],
  width: number,
  depth = 0,
): Generator<{ token: MarkdownToken & { text: string; lang?: string }; width: number }> {
  for (const token of tokens) {
    if (token.type === "code") yield { token: token as MarkdownToken & { text: string }, width };
    else if (token.type === "blockquote") yield* codeTokens(token.tokens ?? [], width - 2);
    else if (token.type === "list")
      for (const [i, item] of (token.items as { task?: boolean; tokens: MarkdownToken[] }[]).entries()) {
        const mark = token.ordered ? `${(Number(token.start) || 0) + i}. ` : "- ";
        const room = width - 4 * depth - mark.length - (item.task ? 4 : 0);
        for (const child of item.tokens)
          yield* child.type === "list"
            ? codeTokens([child], width, depth + 1)
            : codeTokens([child], room);
      }
  }
}

// The code blocks of a Markdown text as the parser that draws them sees them:
// the code as it was written, and the lines the block takes.
function fences(text: string) {
  const blocks: { from: number; to: number; code: string; open: boolean }[] = [];
  const line = (at: number) => text.slice(0, at).split("\n").length - 1;
  for (const { token } of codeTokens(lexMarkdownTokens(text, { collectSources: true }), 0)) {
    const source = tokenSource(token);
    if (!source) continue;
    const raw = source.raw.text.trimEnd();
    const start = rangeAt(source.raw.ranges, 0)?.start ?? 0;
    const end = rangeAt(source.raw.ranges, raw.length - 1)?.end ?? start;
    let code = "";
    for (let i = 0; i < token.text.length; ) {
      const range = source.text && rangeAt(source.text.ranges, i);
      // The parser reads a tab as three spaces. One that is still whole is a tab again.
      const tab =
        range &&
        text.slice(range.start, range.end) === "\t" &&
        [1, 2].every(
          (n) => rangeAt(source.text?.ranges ?? source.raw.ranges, i + n)?.start === range.start,
        );
      code += tab ? "\t" : token.text[i];
      i += tab ? 3 : 1;
    }
    const mark = /^ {0,3}(\x60{3,}|~{3,})/.exec(raw)?.[1];
    const last = raw.includes("\n") ? raw.slice(raw.lastIndexOf("\n") + 1).trim() : "";
    const closed = !mark || (last.startsWith(mark) && !last.replaceAll(mark[0] ?? "", ""));
    blocks.push({ from: line(start), to: line(end) + 1, code, open: !closed });
  }
  return blocks;
}
// What /copy code offers: the code inside each frame, byte for byte.
export const codeBlocks = (text: string) => fences(text).map((block) => block.code);

// pi-tui shrinks a table that is too wide until words are cut. Such a table is
// written as one record per row, which reads at any width.
function* records(text: string, width: number, links: boolean) {
  if (!text.includes("|")) return;
  const rule = /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\|/, "")
      .replace(/(?<!\\)\|$/, "")
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replaceAll("\\|", "|"));
  // The widest word pi-tui will draw for a cell, as it counts it.
  const word = (cell: string) =>
    Math.min(
      30,
      Math.max(
        0,
        ...cell
          .replace(/!?\[([^\]]*)\]\(([^)\s]*)[^)]*\)/g, links ? "$1" : "$1 ($2)")
          .replace(/\*\*|__|~~|[*\x60]/g, "")
          .split(/\s+/)
          .map((part) => visibleWidth(part)),
      ),
    );
  const lines = text.split("\n");
  const starts = [0];
  for (const line of lines) starts.push((starts.at(-1) ?? 0) + line.length + 1);
  let fenced: ReturnType<typeof fences> | undefined;
  for (let i = 0; i < lines.length - 1; i++) {
    const head = lines[i] ?? "";
    if (!head.includes("|") || !rule.test(lines[i + 1] ?? "")) continue;
    const names = cells(head);
    if (names.length !== cells(lines[i + 1] ?? "").length) continue;
    fenced ??= fences(text);
    const block = fenced.find((row) => i >= row.from && i < row.to);
    if (block) {
      i = block.to - 1;
      continue;
    }
    let end = i + 2;
    while (end < lines.length && lines[end]?.trim() && lines[end]?.includes("|")) end++;
    const rows = lines.slice(i + 2, end).map(cells);
    const indent = /^ */.exec(head)?.[0] ?? "";
    const room = width - indent.length - 3 * names.length - 1;
    const widest = names.map((name, n) =>
      Math.max(word(name), ...rows.map((row) => word(row[n] ?? ""))),
    );
    if (room >= names.length && widest.reduce((a, b) => a + Math.max(1, b), 0) <= room) continue;
    yield {
      start: starts[i] ?? 0,
      end: (starts[end - 1] ?? 0) + (lines[end - 1]?.length ?? 0),
      // A table without rows yet still shows its column names.
      text: (rows.length ? rows : [names.map(() => "")])
        .map((row) =>
          names
            .map((name, n) => {
              const label = !name || /[*_\x60[]/.test(name) ? name : `**${name}**`;
              return `${indent}${label ? `${label}: ` : ""}${row[n] || (rows.length ? "—" : "")}`.trimEnd();
            })
            .join("  \n"),
        )
        .join("\n\n"),
    };
    i = end - 1;
  }
}

// The text pi-tui draws, and how its positions relate to the source.
function prepare(source: string, width: number, links: boolean) {
  const edits: Edit[] = [];
  let text = "";
  // CommonMark needs a boundary between bold punctuation and a Korean suffix.
  const seam = /\*\*[^*\n]*[\p{P}\p{S}]\*\*(?=[가-힣])/gu;
  function keep(from: number, to: number) {
    const part = source.slice(from, to);
    let last = 0;
    for (const found of part.matchAll(seam)) {
      const end = found.index + found[0].length;
      text += `${part.slice(last, end)}\ufeff`;
      edits.push({ at: text.length - 1, length: 1, start: from + end, end: from + end });
      last = end;
    }
    text += part.slice(last);
  }
  let cursor = 0;
  for (const table of records(source, width, links)) {
    keep(cursor, table.start);
    const written = table.text.replace(seam, "$&\ufeff");
    edits.push({ at: text.length, length: written.length, start: table.start, end: table.end });
    text += written;
    cursor = table.end;
  }
  keep(cursor, source.length);
  return { ...unbreakable(text), edits };
}

// What ata writes into a row besides colors. A held link waits for its
// address, which pi-tui hands over only after the link text. A note carries
// that address and never reaches the terminal.
const OPEN = "\x1b]8;;";
const END = "\x1b\\";
const HELD = `${OPEN}ata:`;
const NOTE = "\x1b]7717;";
const BEL = "\x07";
const FIRST = "│ ";
const CONTINUED = "┆ ";

// The address a terminal may open: http or https, never with a user part.
function web(address: string) {
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) return;
  const url = new URL(address);
  url.username = "";
  url.password = "";
  return url;
}
const site = (url: URL) => url.hostname.replace(/^www\./, "");
// Endings of file and project names. The first kind is no top-level domain; the second is also one.
const FILE =
  /\.(?:jsx?|tsx?|mjs|cjs|json|ya?ml|toml|html?|css|txt|csv|pdf|xml|java|go|rb|php|cpp|hpp|ipynb|lock|docx?|xlsx?|pptx?|png|jpe?g|gif|svg)$/i;
const FILE_OR_HOST = /\.(?:md|sh|py|rs|pl|cc|so|ps|zip|mov)$/i;
// Whether a label names a host, as an address or a bare domain, other than the one it leads to.
function misleading(label: string, url: URL) {
  const words = label.trim().split(/\s+/);
  return words.some((word) => {
    const text = word.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "");
    let address = text;
    if (!/^https?:\/\//i.test(text)) {
      if (!/^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(?:[:/?#]\S*)?$/u.test(text)) return false;
      if (FILE.test(text) && !text.includes("/")) return false;
      // README.md is a file when it is part of a title or the address ends with it.
      if (FILE_OR_HOST.test(text) && (words.length > 1 || url.pathname.endsWith(`/${text}`)))
        return false;
      address = `https://${text}`;
    }
    return URL.canParse(address) && site(new URL(address)) !== site(url);
  });
}

// Senpi colors code with its own dark or light theme, and washes a language
// it does not know in one color. Such text stays plain.
let themed: boolean | undefined;
function colored(code: string, lang: string | undefined, p: Colors) {
  const plain = code.split("\n").map((line) => p.ink(line));
  if (!lang || p.paint.level < 2) return plain;
  if (themed !== p.light) {
    initTheme(p.light ? "light" : "dark");
    themed = p.light;
  }
  const lines = highlightCode(code, lang);
  const wash = highlightCode(code);
  return lines.every((line, i) => line === wash[i]) ? plain : lines.map((line) => p.ink(line));
}

// Links are resolved once every row is known: the address of a held link
// follows its text, possibly on a later row.
function linked(rows: string[]) {
  if (!rows.some((row) => row.includes(HELD))) return rows;
  type Slot = { label: string; url?: string };
  const waiting = new Map<string, Slot[]>();
  const parts = rows.map((row) => {
    const pieces: (string | Slot)[] = [];
    let rest = row;
    for (;;) {
      const held = rest.indexOf(HELD);
      const note = rest.indexOf(NOTE);
      if (note >= 0 && (held < 0 || note < held)) {
        const end = rest.indexOf(BEL, note);
        const [label = "", url = ""] = rest
          .slice(note + NOTE.length, end)
          .split(";")
          .map(decodeURIComponent);
        for (const slot of waiting.get(label) ?? []) slot.url = url;
        waiting.delete(label);
        pieces.push(rest.slice(0, note));
        rest = rest.slice(end + 1);
      } else if (held >= 0) {
        const end = rest.indexOf(END, held);
        const slot = { label: decodeURIComponent(rest.slice(held + HELD.length, end)) };
        waiting.set(slot.label, [...(waiting.get(slot.label) ?? []), slot]);
        pieces.push(rest.slice(0, held), slot);
        rest = rest.slice(end + END.length);
      } else break;
    }
    pieces.push(rest);
    return pieces;
  });
  return parts.map((pieces) => {
    let row = "";
    let dropped = false;
    for (const piece of pieces) {
      if (typeof piece === "string") {
        row += dropped ? piece.replace(OPEN + END, "") : piece;
        dropped = false;
        continue;
      }
      // Without a note the label is the address itself.
      const url = piece.url ?? web(piece.label)?.href;
      if (url) row += OPEN + url + END;
      dropped = !url;
    }
    return row;
  });
}

// The first characters of a row with the colors written before each of them.
const leading = (row: string, n: number) =>
  new RegExp(`^(?:(?:${"\x1b"}\\[[\\d;]*m)*[^${"\x1b"}]){${n}}`).exec(row)?.[0] ?? "";

type Wrapped = Map<string, { line: string; lead: number; texts: string[] }>;
function bodyLines(body: string, w: number, p: Colors) {
  const source = redact(body);
  const { text, restore, edits } = prepare(source, w, p.links);
  const wrapped: Wrapped = new Map();
  // pi-tui does not say how wide a block may be inside a list or a quote, and it draws equal
  // code once for every place. The narrowest place of each code and language fits them all.
  let places: { widths: Map<string, number>; least: number } | undefined;
  function within(key: string) {
    if (!places) {
      places = { widths: new Map(), least: w };
      for (const { token, width } of codeTokens(lexMarkdownTokens(text), w)) {
        for (const name of [`code:${token.text}`, `lang:${token.lang ?? ""}`])
          places.widths.set(name, Math.min(width, places.widths.get(name) ?? w));
        places.least = Math.min(places.least, width);
      }
    }
    return places.widths.get(key) ?? places.least;
  }
  // A code line wider than the frame continues under its own indentation.
  function hang(line: string, width: number) {
    const room = Math.max(4, width - FIRST.length);
    if (visibleWidth(line) <= room) return line;
    const plain = stripTerminalSequences(line);
    const indent = visibleWidth(/^ */.exec(plain)?.[0] ?? "");
    const lead = Math.min(indent, Math.floor(room / 2));
    // pi-tui keeps a space that carries a color at the start of a continued row.
    const rows = wrapTextWithAnsi(
      sliceByColumn(line, indent, visibleWidth(line) - indent),
      room - lead,
    ).map((row, i) => {
      const text = stripTerminalSequences(row);
      const blank = i ? text.length - text.trimStart().length : 0;
      return blank ? sliceByColumn(row, blank, visibleWidth(row) - blank) : row;
    });
    const texts = rows.map((row) => stripTerminalSequences(row));
    const shown = rows.map((row, i) => `${i ? CONTINUED : ""}${spaces(lead)}${row}`);
    wrapped.set(shown.map((row) => stripTerminalSequences(row)).join("\n"), {
      line: plain,
      lead,
      texts,
    });
    return shown.join("\n");
  }
  let label = "";
  let framed = false;
  const raw = new Markdown(
    text,
    0,
    0,
    {
      heading: p.sail.bold,
      link(shown) {
        label = restore(stripTerminalSequences(shown));
        const styled = p.ink.underline(shown);
        return p.links ? HELD + encodeURIComponent(label) + END + styled + OPEN + END : styled;
      },
      // pi-tui passes " (address)" when the label is not the address itself.
      linkUrl(suffix) {
        if (!p.links) return p.quiet(suffix);
        const written = suffix.slice(2, -1);
        const url = web(restore(written));
        const honest = url && !misleading(label, url);
        const note = `${NOTE}${encodeURIComponent(label)};${honest ? encodeURIComponent(url.href) : ""}${BEL}`;
        if (honest) return note;
        if (!url) return note + p.quiet(suffix);
        // The label names another host: the label opens nothing and the real address is shown.
        const at = /^[a-z]+:\/\/(?:[^/?#@]*@)?/i.exec(written)?.[0].length ?? 0;
        const name = /^[^/:?#]*/.exec(written.slice(at))?.[0] ?? "";
        const address =
          p.quiet(written.slice(0, at)) + p.warm.bold(name) + p.quiet(written.slice(at + name.length));
        const real = url.hostname === restore(name).toLowerCase() ? "" : p.warm(` → ${url.hostname}`);
        return `${note}${p.quiet(" (")}${OPEN}${url.href}${END}${address}${OPEN}${END}${real}${p.quiet(")")}`;
      },
      code: p.warm,
      codeBlock: p.ink,
      // Called with the opening fence and then with the closing one.
      codeBlockBorder(fence) {
        framed = !framed;
        const language = fence.slice(3).trim().split(/\s+/)[0];
        return framed
          ? `╭─${language ? ` ${clipped(language, Math.max(1, within(`lang:${fence.slice(3)}`) - 3))}` : ""}`
          : "╰─";
      },
      // Plain text: pi-tui matches a code row to its source line by this length.
      codeBlockIndent: FIRST,
      highlightCode(code, lang) {
        const width = within(`code:${code}`);
        return colored(code, lang?.trim().split(/\s+/)[0], p).map((line) => hang(line, width));
      },
      quote: p.quiet,
      quoteBorder: p.line,
      hr: p.line,
      listBullet: p.accent,
      bold: p.paint.bold,
      italic: p.paint.italic,
      strikethrough: p.paint.strikethrough,
      underline: p.paint.underline,
    },
    { color: p.ink },
  ).render(w);

  const lines = linked(raw.map((row) => restore(row.replaceAll("\ufeff", ""))));
  // Color each frame ata drew: a top row, code rows and a bottom row in one column.
  const frames: Frame[] = [];
  for (let top = 0; top < lines.length; top++) {
    // Before the frame: the indentation, quote bars and list marks it sits in.
    const indent = /^((?: |│ |- |\d+\. |\[[ x]\] )*)╭─/.exec(
      stripTerminalSequences(lines[top] ?? ""),
    )?.[1]?.length;
    if (indent === undefined) continue;
    const inner = (row: number) => stripTerminalSequences(lines[row] ?? "").slice(indent);
    let bottom = top + 1;
    while (inner(bottom).startsWith(FIRST) || inner(bottom).startsWith(CONTINUED)) bottom++;
    if (!inner(bottom).startsWith("╰─")) continue;
    for (let row = top; row <= bottom; row++) {
      const mark = inner(row).slice(0, row === top || row === bottom ? 2 : 1);
      const line = lines[row] ?? "";
      const before = leading(line, indent);
      const rest = line.slice(before.length + leading(line.slice(before.length), mark.length).length);
      // The mark of a continued line is brighter than the frame, so a wrap is not read as a new line.
      const tone = mark === CONTINUED[0] ? p.quiet : p.mist;
      lines[row] = before + p.well(tone(mark) + (row === top ? p.quiet(rest) : rest));
    }
    frames.push({ top, bottom, indent });
    top = bottom;
  }
  answerSources(raw, lines, { source, edits, frames, wrapped });
  return lines;
}
// A fixed mark leads every row of literal text, so the text cannot pose as a label.
function literal(text: string, width: number) {
  return redact(text)
    .split("\n")
    .flatMap((line) =>
      wrap(line.replace(/\t/g, "  "), Math.max(1, width), { hard: true, trim: false }).split("\n"),
    );
}

export function show(page: Page, width: number, p: Colors, t: Translate) {
  return inset(width, (w) => {
    const rows = ["", "", ...wrapWords(redact(page.title), w).map((line) => p.ink.bold(line))];
    if (page.caption) rows.push(...wrapWords(redact(page.caption), w).map((line) => p.quiet(line)));
    if (page.warning)
      for (const line of wrap(redact(page.warning), Math.max(1, w), { hard: true }).split("\n"))
        rows.push(p.warm(line));
    rows.push("");
    if (page.text) rows.push(...bodyLines(page.text, w, p), "");
    for (const block of page.blocks ?? []) {
      rows.push(...wrapWords(redact(block.label), w).map((line) => p.sail.bold(line)));
      const mark = block.mark ? p.accent(`${block.mark} `) : p.line("│ ");
      const tone = block.mark === "-" ? p.quiet : p.ink;
      const lines = block.lines.flatMap((line) => literal(line, w - 2));
      for (const line of lines.length ? lines : ["—"]) rows.push(mark + tone(line));
      rows.push("");
    }
    if (page.tasks) rows.push(...page.tasks.list.render(w), "");
    if (page.recent)
      for (const [i, row] of page.recent.entries()) {
        rows.push(p.quiet(`[${i + 1}]  `) + p.ink(clipped(row.title, w - 5)));
        if (page.expanded) rows.push(`     ${p.quiet(clipped(redact(row.path), w - 5))}`);
        rows.push("");
      }
    for (const [i, row] of (page.rows ?? []).entries()) {
      const lead = page.select ? p.quiet(`[${i + 1}]`.padEnd(5)) : p.accent("·    ");
      for (const [n, line] of literal(row.label, w - 5).entries())
        rows.push((n ? "     " : lead) + p.ink(line));
      if (row.detail)
        for (const line of wrapWords(redact(row.detail), Math.max(1, w - 5)))
          rows.push(`     ${p.quiet(line)}`);
      rows.push("");
    }
    if (page.items?.length) {
      if (page.text) rows.push(p.quiet(t("출처", "Sources")), "");
      rows.push(
        ...resultLines(page.items, w, p, !!page.expanded, !!page.text && page.job?.mode !== "verify"),
      );
    }
    if (page.expanded) {
      const job = page.tasks
        ? page.tasks.rows[Number(page.tasks.list.getSelectedItem()?.value)]
        : page.job;
      const details = page.tasks && job ? `${job.status}  ·  ${job.id}` : page.details;
      const evidence = [
        details,
        job
          ? `${job.mode}  ·  ${job.model ?? t("로컬", "local")}  ·  ${job.ended ?? job.started}`
          : undefined,
        job?.usage ? formatUsage(job.usage, t) : undefined,
        job?.usage
          ? t(
              `모델 ${job.usage.calls}회  ·  도구 ${job.usage.tools}회`,
              `Model calls ${job.usage.calls}  ·  Tool calls ${job.usage.tools}`,
            )
          : undefined,
      ];
      for (const value of evidence)
        if (value) rows.push(...wrapWords(redact(value), w).map((line) => p.quiet(line)));
    }
    for (const note of page.notes ?? [])
      rows.push(...wrapWords(redact(note), w).map((line) => p.quiet(line)));
    return rows;
  });
}

// While an answer arrives, a fence line that is still being written would
// show as backticks and then as half a label. It appears once its line is complete.
const settled = (live: string) =>
  live.replace(
    /(^|\n)((?:[ \t>]|[-+*][ \t]|\d{1,9}[.)][ \t])*)(?:\x60{1,2}|~{1,2}|(?:\x60{3,}|~{3,})[^\n]*)$/,
    (_, start: string, before: string) => start + (/[^\s>]/.test(before) ? before : ""),
  );

const frames = new WeakMap<
  Chat,
  {
    turns: Chat["turns"];
    count: number;
    pending: string;
    summary?: Chat["summary"];
    width: number;
    p: Colors;
    t: Translate;
    expanded: boolean;
    lines: string[];
  }
>();
const rendered = new WeakMap<
  Chat["turns"][number],
  {
    width: number;
    p: Colors;
    t: Translate;
    expanded: boolean;
    rows: string[];
    breaks: number[];
    folded: boolean;
    notice?: string;
  }
>();

// Answered and unanswered questions in the order they were asked.
function inOrder(chat: Chat, pending = activePending(chat)) {
  return [...chat.turns, ...pending].sort(
    (a, b) =>
      ("position" in a ? (a.position ?? a.at) : a.at) - ("position" in b ? (b.position ?? b.at) : b.at),
  );
}
// Every text that may hold code for /copy code: the answers, and what arrived of one that was stopped.
export const answerTexts = (chat: Chat) =>
  inOrder(chat).flatMap((turn) => {
    const text = "reply" in turn ? replyText(turn.reply) : turn.stopped ? turn.fragment : undefined;
    return text ? [text] : [];
  });
// The conversation as text for /copy all: each question quoted, each answer as it was written.
export function conversationText(chat: Chat) {
  return inOrder(chat)
    .map((turn) => {
      const question = redact(turn.query).replace(/^/gm, "> ").replace(/ +$/gm, "");
      const answer = "reply" in turn ? replyText(turn.reply) : turn.fragment;
      return answer ? `${question}\n\n${answer}` : question;
    })
    .join("\n\n");
}

export function conversation(
  chat: Chat,
  draft: string,
  live: string,
  expanded: boolean,
  width: number,
  p: Colors,
  t: Translate,
  activeId?: string,
) {
  const pendingKey = JSON.stringify([
    draft,
    live,
    activeId,
    chat.pending,
    chat.unanswered,
    chat.restricted,
    chat.backgroundRestricted,
  ]);
  const frame = frames.get(chat);
  if (
    frame &&
    frame.turns === chat.turns &&
    frame.count === chat.turns.length &&
    frame.pending === pendingKey &&
    frame.summary === chat.summary &&
    frame.width === width &&
    frame.p === p &&
    frame.t === t &&
    frame.expanded === expanded
  )
    return frame.lines;
  const x = margin(width);
  const w = Math.max(4, width - 2 * x);
  const rows: string[] = [""];
  const starts = new Map<string, number>();
  const folded = new Set<string>();
  let activeTurn: string | undefined;
  const breaks = new Set<number>();
  let boundaries: number[] = [];
  const pad = (line: string) => spaces(x) + clipped(line, w);
  let ready = 0;
  function finish() {
    for (; ready < rows.length; ready++) rows[ready] = pad(rows[ready] ?? "");
  }
  function fold(text: string, markdown = false) {
    if (expanded) return text;
    const lines = text.split("\n");
    const n = lines.length - 3;
    if (activeTurn && lines.length > 12) folded.add(activeTurn);
    if (lines.length <= 12) return text;
    const kept = lines.slice(0, 3);
    // A code block left open by the cut would draw the notice as code.
    const cut = markdown ? fences(kept.join("\n")).find((block) => block.open) : undefined;
    if (cut && cut.from < kept.length - 1) {
      // The closing fence stands in the same quote or list item as the opening one.
      const [, before = "", mark = ""] = /^(.*?)(\x60{3,}|~{3,})/.exec(kept[cut.from] ?? "") ?? [];
      kept.push(before.replace(/[^\s>]/g, " ") + mark);
    } else if (cut) kept.length = cut.from;
    return `${kept.join("\n")}\n${t(`… +${n}줄 (Ctrl+O 펼치기)`, `… +${n} lines (Ctrl+O to expand)`)}`;
  }
  function user(question: string) {
    const lines: string[] = [];
    const text = fold(redact(question));
    const begin = rows.length;
    for (const source of text.split("\n")) {
      if (lines.length) boundaries.push(rows.length + lines.length);
      lines.push(...wrap(source, Math.max(1, w - 4), { hard: true }).split("\n"));
    }
    for (const [i, line] of lines.entries()) {
      const prefix = i === 0 ? p.accent.bold(" › ") : "   ";
      rows.push(p.user(prefix + p.ink(line) + spaces(w - 3 - visibleWidth(line))));
    }
    plainSources(text, lines);
    copyLineSources(lines, rows, begin, x + 3);
    rows.push("");
  }
  function answer(text: string) {
    const body = bodyLines(text, w - 3, p);
    const begin = rows.length;
    for (const i of hardBreaks(text, body)) boundaries.push(rows.length + i);
    for (const line of body) rows.push(`   ${line}`);
    copyLineSources(body, rows, begin, x + 3);
    rows.push("");
  }
  const pending = activePending(chat);
  const ordered = inOrder(chat, pending);
  const summary = chat.summary;
  const remembered = summary
    ? ordered.filter((turn) => "reply" in turn || (turn.stopped && turn.cancelled && turn.origin))
    : [];
  const boundary =
    summary &&
    (summary.lastId
      ? remembered.find((row) => ("reply" in row ? row.turnId : row.id) === summary.lastId)
      : remembered[summary.count - 1]);
  function divider() {
    if (!summary) return;
    const ids = new Set(remembered.slice(0, summary.count));
    const numbers = ordered.flatMap((turn, i) => (ids.has(turn) ? [i + 1] : []));
    const n = ranges(numbers);
    rows.push(p.line("─".repeat(w)));
    const notice =
      n === "1"
        ? t(
            "첫 대화를 모델용으로 요약했습니다. 원문은 위에서 읽을 수 있습니다.",
            "Turn 1 is now summarized for the model. You can still read it above.",
          )
        : t(
            `${n}번째 대화를 모델용으로 요약했습니다. 원문은 위에서 읽을 수 있습니다.`,
            `Turns ${n} are now summarized for the model. You can still read them above.`,
          );
    rows.push(
      ...wrapWords(notice, w).map((line) => p.accent(line)),
      p.quiet(t("/summary 요약 보기", "/summary to open")),
      "",
    );
  }
  let previousLoss = "";
  for (const turn of ordered) {
    finish();
    const id = "reply" in turn ? turn.turnId : turn.id;
    activeTurn = id;
    if (id) starts.set(id, rows.length);
    boundaries = [];
    const omitted = "reply" in turn ? turn.omissions : undefined;
    const loss = omitted?.compressed.length
      ? t(
          "모델에는 이전 대화의 일부를 발췌해서 보냅니다.",
          "The model receives extracts of some earlier turns.",
        )
      : omitted?.omitted
        ? t("일부 대화가 문맥 한도를 넘었습니다.", "Some earlier turns do not fit in context.")
        : omitted?.shortSummary
          ? t("요약의 일부만 보냅니다.", "The model receives only part of the summary.")
          : "";
    const notice = loss === previousLoss ? "" : loss;
    previousLoss = loss;
    const cached = "reply" in turn && rendered.get(turn);
    if (
      cached &&
      cached.notice === notice &&
      cached.width === width &&
      cached.p === p &&
      cached.t === t &&
      cached.expanded === expanded
    ) {
      for (const offset of cached.breaks) breaks.add(rows.length + offset);
      if (id && cached.folded) folded.add(id);
      const start = rows.length;
      rows.push(...cached.rows);
      deferLineSources([cached.rows], rows, start);
      ready = rows.length;
      if (turn === boundary) divider();
      continue;
    }
    const begin = rows.length;
    user(turn.query);
    if (!("reply" in turn)) {
      if (turn.fragment) answer(turn.id === activeId ? settled(turn.fragment) : turn.fragment);
      for (const row of boundaries) breaks.add(row);
      if (turn.id === activeId) continue;
      const hint = turn.cancelled
        ? t(
            "중단됨. 다른 질문을 하거나 /resume 으로 다시 시도하세요.",
            "Stopped. Ask something else, or /resume to try again.",
          )
        : turn.failureCode === "model_not_found"
          ? t("/model 에서 다른 모델을 선택하세요.", "Choose another model with /model.")
          : needsRecovery(turn)
            ? t("전송 보류 · /resume", "Not sent · /resume")
            : turn.fragment
              ? t(
                  `연결이 끊겼습니다${turn.cause ? `: ${reason(turn.cause, t)}` : ""}. /resume 으로 다시 시도하세요.`,
                  `Interrupted${turn.cause ? `: ${reason(turn.cause, t)}` : ""}. /resume to try again.`,
                )
              : t("응답 없음 · /resume 으로 재시도", "No reply · /resume to try again");
      for (const line of wrapWords(hint, w - 3)) rows.push(`   ${p.quiet(line)}`);
      rows.push("");
      if (turn === boundary) divider();
      continue;
    }
    const body = replyText(turn.reply);
    answer(fold(body, true));
    const cited = sourceNumbers(body, turn.sourceStarts);
    for (const [i, ref] of turn.sources.entries()) {
      if (!cited.has(i + 1)) continue;
      rows.push(`   ${p.accent(`[${i + 1}]`)} ${p.quiet(clipped(redact(ref.title), w - 10))}`);
      if (expanded)
        for (const line of wrapWords(redact(citation({ ...ref, text: "" })), w - 6))
          rows.push(`      ${p.mist(line)}`);
    }
    if (turn.searchIssue) {
      const reason = {
        stopped: t("검색을 중단했습니다.", "Search stopped."),
        permission: t("검색 권한이 없습니다.", "Search unavailable: Permission denied."),
        missing: t("검색할 폴더를 찾지 못했습니다.", "Search folder not found."),
        storage: t("저장 공간이 부족해 검색하지 못했습니다.", "Search failed: disk full."),
        index: t("노트 색인을 만들지 못했습니다.", "Could not build the note index."),
      }[turn.searchIssue];
      rows.push(...wrapWords(reason, w - 3).map((line) => `   ${p.warm(line)}`));
    } else if (turn.partial)
      rows.push(
        `   ${p.warm(t("일부 노트만 검색했습니다.", "Search covered only part of this folder."))}`,
      );
    const o = turn.omissions;
    if (notice) rows.push(...wrapWords(notice, w).map((line) => p.warm(line)), "");
    if (o && (o.failed || o.invalid || (notice && o.compressed.length))) {
      const notice = o.failure
        ? failureText(o.failure, t)
        : o.failed
          ? t(
              "요약하지 못해 이전 대화를 줄였습니다.",
              "Could not summarize. Earlier context was shortened.",
            )
          : o.invalid
            ? t("이전 요약은 더 이상 사용하지 않습니다.", "The previous summary is no longer in use.")
            : "";
      if (notice) rows.push(...wrapWords(notice, w).map((line) => p.warm(line)), "");
      for (const id of o.compressed) {
        const index = chat.turns.findIndex((row) => row.turnId === id);
        const n = chat.turns[index]?.query.split("\n").length ?? 0;
        if (n > 12)
          rows.push(
            ...wrapWords(
              t(
                `${index + 1}번째 대화의 ${n}줄은 모델에 발췌만 보냅니다.`,
                `Your ${n}-line paste from turn ${index + 1} is now an excerpt for the model.`,
              ),
              w,
            ),
            "",
          );
      }
    }
    if (expanded && o && (o.compressed.length || o.omitted || o.restricted)) {
      const label = t(
        `문맥 · 압축 ${o.compressed.length} · 생략 ${o.omitted} · 권한 제외 ${o.restricted}`,
        `Context · compressed ${o.compressed.length} · omitted ${o.omitted} · restricted ${o.restricted}`,
      );
      for (const line of wrapWords(label, w - 3)) rows.push(`   ${p.warm(line)}`);
    }
    if (expanded && turn.usage) {
      const usage = turn.usage;
      const model = turn.execution?.servedModel ?? turn.reply.responseModel;
      const label =
        model ??
        t(
          `요청 모델 ${turn.reply.model} · 응답 모델 미확인`,
          `Requested ${turn.reply.model} · served model unverified`,
        );
      for (const line of wrapWords(
        `${redact(label)}   ${formatUsage(usage, t)}   ${t(`모델 ${usage.calls}회 · 도구 ${usage.tools}회`, `${usage.calls} ${usage.calls === 1 ? "call" : "calls"} · ${usage.tools} ${usage.tools === 1 ? "tool" : "tools"}`)}`,
        w - 3,
      ))
        rows.push(`   ${p.quiet(line)}`);
    }
    if (expanded && turn.turnId) rows.push(`   ${p.quiet(`/save ${turn.turnId}`)}`);
    if (turn.sources.length || expanded) rows.push("");
    finish();
    for (const row of boundaries) breaks.add(row);
    const block = sourceBlock(rows, begin);
    rendered.set(turn, {
      width,
      p,
      t,
      expanded,
      rows: block,
      folded: !!id && folded.has(id),
      breaks: boundaries.map((row) => row - begin),
      notice,
    });
    if (turn === boundary) divider();
  }
  const restricted = (chat.restricted ?? 0) + (chat.backgroundRestricted ?? 0);
  if (restricted)
    rows.push(
      ...wrapWords(
        t(
          `접근 권한으로 대화 ${restricted}개를 제외했지만 이후 답변에는 그 내용이 남아 있을 수 있습니다.`,
          `Restricted turns: ${restricted}. Later answers may still mention them.`,
        ),
        w,
      ).map((line) => p.warm(line)),
    );
  if (!activeId && (draft || (!pending.length && chat.pending))) {
    user(draft || chat.pending || "");
    if (live) answer(settled(live));
    else if (!draft)
      rows.push(`   ${p.quiet(t("미완료   /resume 으로 재시도", "No reply   /resume to retry"))}`, "");
  }
  finish();
  const lines = rows;
  layouts.set(lines, { width, expanded, starts, breaks, folded });
  frames.set(chat, {
    pending: pendingKey,
    turns: chat.turns,
    count: chat.turns.length,
    summary: chat.summary,
    width,
    p,
    t,
    expanded,
    lines,
  });
  return lines;
}

type Pair = readonly [ko: string, en: string];
const say = (t: Translate, [ko, en]: Pair) => t(ko, en);
const fingerprint = (digest: string) => `sha256 ${digest.slice(0, 16)}…`;
const place = (row: { path: string; line?: number; end?: number }) =>
  `${row.path}${row.line ? `:${row.line}${row.end && row.end !== row.line ? `–${row.end}` : ""}` : ""}`;

const korean: [RegExp, string][] = [
  [
    /^The model returned missing or unknown citations/,
    "답변의 인용 번호를 확인할 수 없어 원문만 표시합니다.",
  ],
  [
    /^Stopped waiting\./,
    "대기를 중단했습니다. Aside 작업이 계속될 수 있습니다. 다시 요청하기 전에 Aside에서 확인하세요.",
  ],
  [/^The credential store is busy/, "인증 저장소가 사용 중입니다. 잠시 후 다시 시도하세요."],
  [
    /^The credential store could not be verified/,
    "인증 저장소를 확인할 수 없습니다. Senpi 로그인 상태를 확인하세요.",
  ],
  [/^Unknown provider|^Choose a provider/, "서비스를 찾을 수 없습니다. /login 에서 선택하세요."],
  [/^Use \/login or/, "/login 또는 /login 서비스 이름을 사용하세요. 키는 가려진 입력란에만 입력하세요."],
  [
    /^This is not the version you reviewed|^Stale preview|^The note changed during the preview/,
    "미리보기 뒤에 노트가 바뀌어 적용하지 않았습니다. 다시 미리보기 하세요.",
  ],
  [/^Later edit; restore refused/, "그 뒤에 수정된 노트라 되돌리지 않았습니다."],
  [
    /^Body change not authorized/,
    "본문 변경을 허용하지 않았거나 보호된 문장이 바뀝니다. 속성만 바꾸거나 --allow-body 를 쓰세요.",
  ],
  [/^Protected (metadata|authorship) changed/, "보호된 속성은 바꿀 수 없습니다."],
  [/^Unauthorized path/, "이 프로젝트에서 허용하지 않은 경로입니다."],
  [/^Note not found or outside/, "노트를 찾을 수 없거나 허용 범위 밖입니다."],
  [/^Expected an existing note/, "이미 있는 노트만 수정할 수 있습니다."],
  [/^Unknown project/, "없는 프로젝트입니다. /project create 이름 으로 만드세요."],
  [/^Different project/, "다른 프로젝트의 대화입니다. /project 로 전환하거나 /new 로 시작하세요."],
  [/^No change requested/, "바뀐 내용이 없습니다."],
  [/^Choose a completed turn/, "완료된 턴의 ID를 그대로 입력하세요. Ctrl+O 로 확인할 수 있습니다."],
  [
    /^Original (conversation|turn|composition)|^Select the original/,
    "원래 대화나 초안이 바뀌었거나 없어 저장할 수 없습니다. 내용을 다시 만들어 내지 않습니다.",
  ],
  [/^Source (bytes|passage)/, "인용한 원문이 바뀌어 저장할 수 없습니다."],
  [/^Save preview changed|^Review the original preview/, "미리보기가 바뀌었습니다. 다시 확인하세요."],
  [/^Semantic search sends/, "의미 검색은 노트 내용을 임베딩 서버로 보냅니다. --local 없이 실행하세요."],
  [/^Choose a search mode/, "검색 방식은 lexical, semantic, graph, hybrid 중 하나입니다."],
  [/^Conversation open in another/, "다른 터미널에서 이 대화를 닫은 뒤 다시 시도하세요."],
  [/^Conversation changed/, "대화가 바뀌었습니다. /sessions에서 다시 여세요."],
  [/^Unsafe conversation/, "안전한 대화 경로인지 확인할 수 없습니다."],
  [/^Enter a title without/, "인증 정보를 제외한 제목을 입력하세요."],
  [/^Permission denied/, "권한이 없습니다. 노트 폴더와 프로필 권한을 확인하세요."],
  [/^Path not found/, "경로를 찾지 못했습니다. 폴더와 파일 이름을 확인하세요."],
  [/^This item is busy/, "사용 중입니다. 진행 중인 작업이 끝나면 다시 시도하세요."],
  [/^There is no space/, "기기에 저장 공간이 부족합니다."],
  [/^Operation failed/, "작업이 실패했습니다. ata doctor로 설정과 권한을 확인하세요."],
  [
    /^Automatic installation requires/,
    "macOS 또는 Linux에서 전역으로 설치한 ata만 자동 업데이트할 수 있습니다.",
  ],
  [/^Choose an available level/, "/thinking에서 지원하는 추론 강도를 선택하세요."],
  [/^This session changed/, "다른 터미널에서 이 대화가 바뀌었습니다. /sessions 로 다시 여세요."],
  [/^Change held/, "변경을 보류했습니다. 복구 저장소, 정책, Git 승인을 확인하세요."],
];
export function localized(message: string, t: Translate) {
  const found = korean.find(([pattern]) => pattern.test(message));
  return t(found?.[1] ?? koreanError(message), message);
}

const methodNames = {
  lexical: ["키워드", "lexical"],
  graph: ["링크", "graph"],
  semantic: ["의미", "semantic"],
  hybrid: ["통합", "hybrid"],
} as const;

export function searchPage(
  query: string,
  found: Awaited<ReturnType<ReturnType<typeof openSearch>>>,
  t: Translate,
): Page {
  const { items, notes, skipped, limited, methods, coverage: c } = found;
  const used = methods.map((method) => say(t, methodNames[method])).join(" + ");
  const remarks = [];
  if (limited || skipped)
    remarks.push(
      t("읽지 못한 노트가 있습니다. ata doctor로 확인하세요.", "Some notes skipped. Check ata doctor."),
    );
  if (!items.length) remarks.push(t("검색어를 짧게 줄여 보세요.", "Try a shorter search term."));
  return {
    title: query,
    items,
    caption: `${notes} ${t("노트", "notes")}  /  ${items.length} ${t("결과", "results")}${used ? `  ·  ${used}` : ""}`,
    details: t(
      `색인 ${c.indexed}/${c.total} · 제외 ${c.excluded} · 실패 ${c.failed} · 미완료 ${c.incomplete}`,
      `${c.indexed}/${c.total} indexed · ${c.excluded} excluded · ${c.failed} failed · ${c.incomplete} incomplete`,
    ),
    notes: remarks,
  };
}

export function projectPage(
  info: Project & { unavailablePins?: number; changedStyles?: number },
  t: Translate,
): Page {
  const notes = [];
  if (info.unavailablePins)
    notes.push(
      t(
        `고정한 노트 ${info.unavailablePins}개를 읽을 수 없습니다.`,
        `${info.unavailablePins} pinned notes cannot be read.`,
      ),
    );
  if (info.changedStyles)
    notes.push(
      t(
        `문체 예문 ${info.changedStyles}개가 바뀌어 다시 지정해야 합니다.`,
        `${info.changedStyles} style examples changed and need approval again.`,
      ),
    );
  return {
    title: info.name,
    caption: t("프로젝트", "Project"),
    blocks: [
      { label: t("폴더", "Folders"), lines: info.folders ?? [t("폴더 전체", "Whole folder")] },
      { label: t("고정한 근거", "Pinned evidence"), lines: info.pin.map(place) },
      { label: t("제외", "Excluded"), lines: info.exclude.map(place) },
      { label: t("문체 예문", "Style examples"), lines: info.style.map(place) },
      ...(info.prefer.length
        ? [{ label: t("선호 출처", "Preferred sources"), lines: info.prefer.map((p) => p.source) }]
        : []),
    ],
    details: `${t("연결한 코드 폴더", "Paired code folders")}  ${info.code.join(", ") || "—"}  ·  revision ${info.revision}`,
    notes,
  };
}

export function entriesPage(
  title: string,
  project: string,
  entries: readonly { path: string; line?: number; end?: number; reason?: string }[],
  t: Translate,
): Page {
  return {
    title,
    caption: entries.length ? project : `${project}  ·  ${t("아직 없습니다.", "Nothing here yet.")}`,
    rows: entries.map((entry) => ({ label: place(entry), detail: entry.reason })),
  };
}

export function savedPage(
  receipt: Receipt,
  t: Translate,
  title = t("원문을 보관했습니다.", "Source saved"),
): Page {
  return {
    title: receipt.created ? title : t("이미 보관한 원문입니다.", "Source already saved"),
    caption: receipt.path,
    text: `${receipt.title}\n\n\x60SHA-256 ${receipt.sha256}\x60`,
    notes: [
      `/read ${receipt.path}`,
      ...(receipt.warnings ?? []).map((warning) => localized(warning, t)),
    ],
  };
}

// Held and partial results are never shown with the wording of a completed save.
export function heldPage(result: Failure, t: Translate): Page {
  if (result.status === "partial")
    return {
      title: t(
        "일부만 적용됐습니다. 완료된 저장이 아닙니다.",
        "Partly applied. This is not a completed save.",
      ),
      caption: `${t("복구 기록", "Recovery record")} ${result.operationId ?? ""}`,
      warning: t(
        "다시 시도하기 전에 /versions 에서 상태를 확인하세요.",
        "Check /versions before you retry.",
      ),
      notes: ["/versions"],
    };
  return {
    title: t("보류했습니다. 노트는 바뀌지 않았습니다.", "Held. No note was changed."),
    caption: result.draftId
      ? `${t("초안", "Draft")} ${result.draftId}`
      : t("남긴 초안이 없습니다.", "Nothing was stored."),
    warning: result.draftId
      ? t(
          "필수 정보나 승인을 확인하지 못해 발행하지 않았습니다. 입력한 내용은 이 컴퓨터의 초안으로 남겼습니다.",
          "A required fact or approval is unconfirmed, so nothing was published. Your text is kept as a draft on this computer.",
        )
      : localized(result.error, t),
    notes: result.draftId ? [`/drafts show ${result.draftId.slice(0, 8)}`] : [],
  };
}

export function savePage(preview: SavePreview, t: Translate): Page {
  const ready = preview.status === "ready";
  const cite = (c: { id: number; path: string; line: number; digest: string }) => [
    `[${c.id}] ${c.path}:${c.line}`,
    fingerprint(c.digest),
  ];
  const warnings = [];
  if (preview.plain)
    warnings.push(t("확인한 출처가 없는 답변입니다.", "Answer without a checked source."));
  if (!ready)
    warnings.push(
      t(
        "확인되지 않은 인용·링크나 모델 정보가 있어 저장할 수 없습니다.",
        "Cannot save: a quotation, a link or the served model is unverified.",
      ),
    );
  if (preview.partial)
    warnings.push(
      t("검색이 일부 노트만 다뤘을 수 있습니다.", "Search may have covered only part of this folder."),
    );
  return {
    title: t("저장 미리보기", "Save preview"),
    caption: ready
      ? t("새 노트가 됩니다. 아직 쓰지 않았습니다.", "This becomes a new note. Nothing is written yet.")
      : undefined,
    warning: warnings.join(" ") || undefined,
    blocks: [
      { label: t("사용자 발화", "Your message"), lines: [preview.userText] },
      ...(preview.quotes.length
        ? [
            {
              label: t("확인한 출처 인용", "Verified quotations"),
              lines: preview.quotes.flatMap((q) => [...cite(q), q.text]),
            },
          ]
        : []),
      ...(preview.references.length
        ? [{ label: t("참조한 구절", "Passage references"), lines: preview.references.flatMap(cite) }]
        : []),
      {
        label: t("모델 해석 · 확인되지 않음", "Model interpretation · not verified"),
        lines: [preview.interpretation],
      },
    ],
    notes: [
      `${t("모델", "Model")} ${preview.model ?? t("확인 불가", "unknown")}  ·  ${t("추론 강도", "effort")} ${preview.effort}  ·  ${t("턴", "turn")} ${preview.turnId}`,
    ],
  };
}

function diffBlocks(diff: Difference, t: Translate): Block[] {
  const blocks: Block[] = [
    {
      label: t(
        `${diff.line}행부터 삭제 ${diff.removedLines}줄`,
        `From line ${diff.line}: ${diff.removedLines} removed`,
      ),
      mark: "-",
      lines: diff.removed.map((line) => line.replace(/\r$/, "")),
    },
    {
      label: t(`추가 ${diff.addedLines}줄`, `${diff.addedLines} added`),
      mark: "+",
      lines: diff.added.map((line) => line.replace(/\r$/, "")),
    },
  ];
  return blocks.filter((block) => block.lines.length);
}
function diffNotes(diff: Difference, t: Translate) {
  const hidden = diff.removedLines - diff.removed.length + diff.addedLines - diff.added.length;
  return hidden
    ? [t(`앞부분만 표시 · ${hidden}줄 더 있음`, `Showing the start · ${hidden} more lines`)]
    : [];
}

export function changePage(preview: ChangePreview, diff: Difference, t: Translate): Page {
  return {
    title: preview.deletes
      ? t("삭제 미리보기", "Delete preview")
      : preview.kind === "restore"
        ? t("되돌리기 미리보기", "Restore preview")
        : t("수정 미리보기", "Edit preview"),
    caption: `${preview.path}  ·  ${t("아직 적용하지 않았습니다.", "Nothing is written yet.")}`,
    warning: preview.deletes
      ? t("ata가 만든 이 노트 파일을 삭제합니다.", "This removes the note file that ata created.")
      : undefined,
    blocks: diffBlocks(diff, t),
    notes: [
      ...diffNotes(diff, t),
      `${preview.beforeBytes} → ${preview.afterBytes} bytes${preview.expectedDigest ? `  ·  ${fingerprint(preview.expectedDigest)}` : ""}`,
      t(
        "그사이 노트가 바뀌면 적용하지 않습니다.",
        "If the note changes before you confirm, nothing is applied.",
      ),
    ],
  };
}

export function appliedPage(entry: HistoryEntry, t: Translate): Page {
  return {
    title:
      entry.afterDigest === null
        ? t("노트를 삭제했습니다.", "Note deleted")
        : entry.kind === "restore"
          ? t("이전 내용으로 되돌렸습니다.", "Restored")
          : t("노트를 수정했습니다.", "Note updated"),
    caption: entry.path,
    details: entry.id,
    notes: [
      t("되돌리려면 /versions", "Undo with /versions"),
      ...(entry.commit ? [`Git ${entry.commit.slice(0, 12)}`] : []),
    ],
  };
}

const changeKinds = {
  create: ["생성", "create"],
  edit: ["수정", "edit"],
  restore: ["되돌리기", "restore"],
} as const;
const changeStates = {
  prepared: ["준비만 됨", "prepared only"],
  applied: ["적용됨", "applied"],
  partial: ["일부만 적용 · 확인 필요", "partial · check it"],
} as const;
function localTime(iso: string) {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function versionsPage(rows: HistoryEntry[], t: Translate, path?: string): Page {
  return {
    title: t("ata가 바꾼 이력", "Changes ata made"),
    caption: rows.length
      ? (path ?? t("최근 변경부터", "Newest first"))
      : t("기록한 변경이 없습니다.", "No changes recorded."),
    rows: rows.map((row) => ({
      label: row.path,
      detail: `${localTime(row.time)}  ·  ${say(t, changeKinds[row.kind])}  ·  ${say(t, changeStates[row.status])}  ·  ${row.id.slice(0, 8)}`,
    })),
    select: rows.map((row) => `/restore ${row.id}`),
    notes: rows.length
      ? [t("번호로 되돌리기 미리보기를 엽니다.", "Enter a number to preview undoing it.")]
      : [],
  };
}

const draftKinds = {
  capture: ["보관 대기", "held capture"],
  edit: ["수정 대기", "held edit"],
  proposal: ["추가 제안", "proposed addition"],
} as const;

function draftKind(kind: string, t: Translate) {
  const pair = Object.entries(draftKinds).find(([name]) => name === kind)?.[1];
  return pair ? say(t, pair) : kind;
}

export function draftsPage(rows: Awaited<ReturnType<typeof draftList>>, t: Translate): Page {
  return {
    title: t("보류한 초안", "Held drafts"),
    caption: rows.length
      ? t("이 컴퓨터에만 있는 초안입니다.", "Not notes yet. Kept on this computer only.")
      : t("보류한 초안이 없습니다.", "No held drafts."),
    rows: rows.map((row) => ({
      label: row.title ?? row.path,
      detail: `${draftKind(row.kind, t)}  ·  ${row.id.slice(0, 8)}${row.title ? `  ·  ${row.path}` : ""}`,
    })),
    select: rows.map((row) => `/drafts show ${row.id}`),
  };
}

const SHOWN_LINES = 200;
export function draftPage(
  draft: DraftDetail,
  t: Translate,
  added: { template?: string; reflection?: string; fields?: Record<string, unknown> } = {},
): Page {
  const common = {
    caption: `${draftKind(draft.kind, t)}  ·  ${draft.path}`,
    details: `${draft.id}  ·  revision ${draft.revision}`,
    select: [`/drafts recover ${draft.id}`],
  };
  const publish = t("발행 미리보기는 /drafts recover 1", "Preview publishing with /drafts recover 1");
  if (draft.kind === "edit")
    return {
      ...common,
      title: t("보류한 수정", "Held edit"),
      warning: draft.stale
        ? t("보류한 뒤에 노트가 바뀌었습니다.", "The note changed after this edit was held.")
        : undefined,
      blocks: diffBlocks(draft.diff, t),
      notes: [...diffNotes(draft.diff, t), publish],
    };
  const lines = draft.content.split("\n");
  const reflection = added.reflection ?? draft.reflection;
  const template = added.template ?? draft.template;
  const fields = Object.entries({ ...draft.fields, ...added.fields });
  return {
    ...common,
    title: draft.title,
    warning: draft.target
      ? t(
          `이미 저장한 원문입니다 · ${draft.target}. 이 제안은 읽기만 할 수 있습니다.`,
          `Already saved as ${draft.target}. This proposal can only be read.`,
        )
      : undefined,
    blocks: [
      { label: t("원문", "Original"), lines: lines.slice(0, SHOWN_LINES) },
      ...(reflection ? [{ label: t("내 생각", "Reflection"), lines: [reflection] }] : []),
      ...(fields.length
        ? [
            {
              label: t("속성", "Properties"),
              lines: fields.map(
                ([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
              ),
            },
          ]
        : []),
      ...(template ? [{ label: t("템플릿", "Template"), lines: [template] }] : []),
    ],
    notes: [
      ...(lines.length > SHOWN_LINES
        ? [t(`앞 ${SHOWN_LINES}줄만 표시 중`, `Showing the first ${SHOWN_LINES} lines`)]
        : []),
      ...(draft.url ? [draft.url] : []),
      ...(draft.target ? [] : [publish]),
    ],
  };
}

const auditChanges = {
  new: ["새 노트", "new"],
  unchanged: ["변경 없음", "unchanged"],
  external: ["ata 밖에서 바뀜", "changed outside ata"],
  ata: ["ata가 바꿈", "changed by ata"],
  missing: ["사라짐", "missing"],
  unknown: ["확인 불가", "unknown"],
} as const;
const auditStates = {
  ok: ["정상", "ok"],
  "parse-error": ["속성 해석 실패", "unreadable properties"],
  unverifiable: ["검증 불가", "unverifiable"],
  invalid: ["규칙에 맞지 않음", "invalid"],
  missing: ["없음", "missing"],
} as const;
const SHOWN_ROWS = 40;

// earlier holds what the watcher already reported, since each audit reports a change only once.
export function auditPage(report: AuditReport, earlier: AuditItem[], t: Translate): Page {
  const notable = report.items.filter(
    (item) => item.change === "external" || item.status !== "ok" || item.findings?.length,
  );
  const seen = new Set(notable.map((item) => item.path));
  const found = [...notable, ...earlier.filter((item) => !seen.has(item.path))];
  const shown = found.slice(0, SHOWN_ROWS);
  return {
    title: t("변경 점검", "Change audit"),
    caption: t(
      `확인 ${report.items.length} · 제외 ${report.excluded} · 미완료 ${report.incomplete}`,
      `${report.items.length} checked · ${report.excluded} excluded · ${report.incomplete} incomplete`,
    ),
    rows: shown.map((item) => ({
      label: item.path,
      detail: `${say(t, auditChanges[item.change])}  ·  ${say(t, auditStates[item.status])}${formatFindings(item)}`,
    })),
    select: shown.map((item) => `/read ${item.path}`),
    notes: [
      ...(report.policyError ? [report.policyError] : []),
      found.length
        ? t("ata는 바뀐 노트를 고치지 않습니다.", "ata reports outside edits and never fixes them.")
        : t("밖에서 바뀐 노트가 없습니다.", "No outside edits found."),
      ...(found.length > shown.length
        ? [t(`외 ${found.length - shown.length}개`, `${found.length - shown.length} more`)]
        : []),
    ],
  };
}
