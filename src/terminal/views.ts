import {
  Markdown,
  type SelectList,
  type SlashCommand,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import wrap from "wrap-ansi";
import { type AsideResult, asideDocs } from "../aside.ts";
import type { Source } from "../capture.ts";
import type { Chat } from "../chat.ts";
import { interview } from "../profile.ts";
import { redact } from "../safety.ts";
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
} from "./design.ts";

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
};

export function commands(t: Translate): SlashCommand[] {
  const catalog = [
    ["login", "", "계정 연결", "Sign in to a provider"],
    ["model", "", "모델 선택", "Choose a model"],
    ["btw", "", "별도 대화", "Ask a side question"],
    ["new", "", "새 대화", "Start a new chat"],
    ["sessions", "", "대화 이어가기", "Resume a conversation"],
    ["thinking", "", "추론 강도", "Choose reasoning effort"],
    ["open", "", "편집기에서 노트 열기", "Open a cited note in your editor"],
    ["ask", "question", "노트에서 답변 찾기", "Answer from notes"],
    ["search", "query", "노트에서 근거 찾기", "Search notes"],
    ["research", "topic or URL", "주제 조사 또는 웹 원문 읽기", "Research a topic or URL"],
    ["aside", "", "Aside에 직접 요청", "Ask Aside"],
    ["recent", "", "최근 노트", "Recent notes"],
    ["capture", "", "열어 둔 웹 원문 저장", "Save the open article"],
    ["read", "number or path", "노트나 출처 열기", "Open a note or source"],
    ["compose", "request", "근거를 인용한 초안", "Draft from evidence"],
    ["verify", "claim", "주장을 원문과 대조", "Check a claim"],
    ["note", "title | text", "원문을 새 노트로 저장", "Save a text source"],
    ["details", "", "출처와 사용량 펼치기", "Toggle source details"],
    ["history", "", "이전 질문과 사용량", "Review earlier lookups"],
    ["resume", "", "중단한 답변이나 대화 이어가기", "Retry an interruption or resume a chat"],
    ["interview", "", "나에게 맞는 답변 설정", "Personalize answers"],
    ["remember", "preference", "검토할 기억 제안", "Propose a preference"],
    ["memory", "", "저장한 기억과 제안 검토", "Review approved and pending memory"],
    ["approve", "id", "제안한 기억 승인", "Approve one proposal"],
    ["reject", "id", "제안한 기억 거절", "Reject one proposal"],
    ["undo", "", "마지막 기억 승인 취소", "Undo an approval"],
    ["init", "folder", "기본 폴더 선택", "Choose a default folder"],
    ["home", "", "처음 화면으로", "Return home"],
    ["help", "", "명령어와 단축키", "Commands and shortcuts"],
    ["quit", "", "종료", "Exit Ataraxia"],
  ] as const;
  return catalog.map(([name, hint, ko, en]) => ({
    name,
    description: t(ko, en),
    argumentHint: hint || undefined,
    requiresArguments: !!hint,
  }));
}

export function help(t: Translate): Page {
  const shortcuts = t(
    "Esc 뒤로 또는 중단 · Ctrl+O 상세 · PgUp/PgDn 스크롤",
    "Ctrl+L model · Ctrl+R sessions · Ctrl+O details · Esc back or cancel",
  );
  return {
    title: t("명령어", "Commands"),
    caption: shortcuts,
    text: [
      t(
        "일상 대화는 그대로 입력하세요. /open 1 로 인용한 노트를 편집기에서 엽니다.",
        "Type a message. /open 1 opens a cited note in your Markdown editor.",
      ),
      t(
        "웹 문서를 열고 /capture 를 입력해야 저장됩니다.",
        "Open an article, then use /capture to save it.",
      ),
      "",
      ...commands(t).map(
        (c) => `- \x60/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}\x60  ${c.description}`,
      ),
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

function bodyLines(body: string, w: number, p: Colors) {
  // CommonMark needs a boundary between bold punctuation and a Korean suffix.
  const text = new Markdown(
    redact(body).replace(/(\*\*[^*\n]*[\p{P}\p{S}]\*\*)(?=[가-힣])/gu, "$1\ufeff"),
    0,
    0,
    {
      heading: p.sail.bold,
      link: p.ink.underline,
      linkUrl: p.quiet,
      code: p.warm,
      codeBlock: p.ink,
      codeBlockBorder: p.line,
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
    {
      transform(value, width) {
        if (!/[가-힣]/.test(value) || /[\x60~|]/.test(value)) return value;
        return value
          .split("\n")
          .map((line) =>
            /^[가-힣a-z0-9]/i.test(line) && !/[*_<>\\]|\]\(/.test(line)
              ? wrap(line.replace(/ (?=\[\d+\])/g, "\u00a0"), Math.max(1, width), {
                  hard: true,
                }).replace(/\u00a0(?=\[\d+\])/g, " ")
              : line,
          )
          .join("\n");
      },
    },
  );

  return text.render(w).map((line) => line.replaceAll("\ufeff", ""));
}
export function show(page: Page, width: number, p: Colors, t: Translate) {
  return inset(width, (w) => {
    const rows = ["", "", ...wrapTextWithAnsi(redact(page.title), w).map((line) => p.ink.bold(line))];
    if (page.caption)
      rows.push(...wrapTextWithAnsi(redact(page.caption), w).map((line) => p.quiet(line)));
    rows.push("");
    if (page.text) rows.push(...bodyLines(page.text, w, p), "");
    if (page.tasks) rows.push(...page.tasks.list.render(w), "");
    if (page.recent)
      for (const [i, row] of page.recent.entries()) {
        rows.push(p.quiet(`[${i + 1}]  `) + p.ink(clipped(row.title, w - 5)));
        if (page.expanded) rows.push(`     ${p.quiet(clipped(redact(row.path), w - 5))}`);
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
        job?.usage ? formatUsage(job.usage) : undefined,
        job?.usage
          ? t(
              `모델 ${job.usage.calls}회  ·  도구 ${job.usage.tools}회`,
              `Model calls ${job.usage.calls}  ·  Tool calls ${job.usage.tools}`,
            )
          : undefined,
      ];
      for (const value of evidence)
        if (value) rows.push(...wrapTextWithAnsi(redact(value), w).map((line) => p.quiet(line)));
    }
    for (const note of page.notes ?? [])
      rows.push(...wrapTextWithAnsi(redact(note), w).map((line) => p.quiet(line)));
    return rows;
  });
}

export function conversation(
  chat: Chat,
  draft: string,
  live: string,
  expanded: boolean,
  width: number,
  p: Colors,
  t: Translate,
) {
  const x = margin(width);
  const w = Math.max(4, width - 2 * x);
  const rows: string[] = [""];
  function user(question: string) {
    const lines = wrap(redact(question), Math.max(1, w - 4), { hard: true }).split("\n");
    for (const [i, line] of lines.entries()) {
      const prefix = i === 0 ? p.accent.bold(" › ") : "   ";
      rows.push(p.user(prefix + p.ink(line) + spaces(w - 3 - visibleWidth(line))));
    }
    rows.push("");
  }
  function answer(text: string) {
    for (const line of bodyLines(text, w - 3, p)) rows.push(`   ${line}`);
    rows.push("");
  }
  for (const turn of chat.turns.slice(-40)) {
    user(turn.query);
    const body = turn.reply.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
    answer(body);
    const cited = new Set([...body.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
    for (const [i, ref] of turn.sources.entries()) {
      if (!expanded && !cited.has(i + 1)) continue;
      rows.push(`   ${p.accent(`[${i + 1}]`)} ${p.quiet(clipped(redact(ref.title), w - 10))}`);
      if (expanded)
        for (const line of wrapTextWithAnsi(redact(citation({ ...ref, text: "" })), w - 6))
          rows.push(`      ${p.mist(line)}`);
    }
    if (turn.partial)
      rows.push(
        `   ${p.warm(t("일부 노트만 검색했습니다.", "Search covered only part of this folder."))}`,
      );
    if (expanded && turn.usage) {
      const usage = turn.usage;
      for (const line of wrapTextWithAnsi(
        `${turn.reply.model}   ${formatUsage(usage)}   ${usage.calls} ${usage.calls === 1 ? "call" : "calls"} · ${usage.tools} ${usage.tools === 1 ? "tool" : "tools"}`,
        w - 3,
      ))
        rows.push(`   ${p.quiet(line)}`);
    }
    if (turn.sources.length || expanded) rows.push("");
  }
  if (draft || chat.pending) {
    user(draft || chat.pending || "");
    if (live) answer(live);
    else if (!draft)
      rows.push(`   ${p.quiet(t("미완료   /resume 으로 재시도", "No reply   /resume to retry"))}`, "");
  }
  return rows.map((line) => spaces(x) + clipped(line, w));
}
