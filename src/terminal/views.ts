import { Markdown, type SlashCommand, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type AsideResult, asideDocs } from "../aside.ts";
import type { Source } from "../capture.ts";
import { interview } from "../profile.ts";
import { redact } from "../safety.ts";
import type { Job } from "../tasks.ts";
import type { Evidence } from "../vault.ts";
import { type Colors, clipped, formatUsage, inset, resultLines, type Translate } from "./design.ts";

export type Page = {
  title: string;
  caption?: string;
  text?: string;
  items?: Evidence[];
  job?: Job;
  details?: string;
  recent?: { title: string; path: string }[];
  expanded?: boolean;
  source?: Source;
  notes?: string[];
};

export function commands(t: Translate): SlashCommand[] {
  const catalog = [
    ["search", "query", "노트에서 근거 찾기", "Find a local passage"],
    ["research", "topic or URL", "주제 조사 또는 웹 원문 읽기", "Look up a topic or URL"],
    ["aside", "", "Aside에 직접 요청", "Ask Aside explicitly"],
    ["recent", "", "최근 노트", "Recently changed notes"],
    ["capture", "", "열어 둔 웹 원문 저장", "Save the open article"],
    ["read", "number or path", "노트나 출처 열기", "Open a note or source"],
    ["compose", "request", "근거를 인용한 초안", "Draft from evidence"],
    ["verify", "claim", "주장을 원문과 대조", "Check a claim"],
    ["note", "title | text", "원문을 새 노트로 저장", "Save a text source"],
    ["details", "", "출처와 사용량 펼치기", "Toggle source details"],
    ["history", "", "작업 기록과 사용량", "Review tasks and usage"],
    ["resume", "", "중단한 작업 다시 시도", "Retry the last interruption"],
    ["interview", "", "나에게 맞는 답변 설정", "Personalize answers"],
    ["remember", "preference", "검토할 기억 제안", "Propose a preference"],
    ["memory", "", "저장한 기억과 제안 검토", "Review approved and pending memory"],
    ["approve", "id", "제안한 기억 승인", "Approve one proposal"],
    ["reject", "id", "제안한 기억 거절", "Reject one proposal"],
    ["undo", "", "마지막 기억 승인 취소", "Undo an approval"],
    ["model", "provider/id or off", "이번 실행의 모델 선택", "Choose a model for this session"],
    ["init", "folder", "내 보관함 연결", "Connect a vault"],
    ["home", "", "처음 화면으로", "Return home"],
    ["help", "", "명령어와 단축키", "Commands and shortcuts"],
    ["quit", "", "종료", "Exit Ata"],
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
    "Esc back or cancel · Ctrl+O details · PgUp/PgDn scroll",
  );
  return {
    title: t("명령어", "Commands"),
    caption: shortcuts,
    text: [
      t(
        "질문을 바로 입력하거나 결과 번호를 입력해 원문을 여세요.",
        "Ask a question or enter a result number to open its source.",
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

const onboarding = [
  ["What length and tone work best for you?", "Start with a concise conclusion"],
  ["Which sources do you prefer?", "Prioritize primary sources"],
  [
    "How should I handle unsupported assumptions?",
    "Separate fact and assumption, then offer a counterpoint",
  ],
  ["Which cues help you find knowledge again?", "Optional · project, decision or question"],
];
export function interviewPage(answers: string[], t: Translate): Page {
  const i = answers.length;
  const row = interview[i];
  return {
    title: t("답변 취향 설정", "Personalize answers"),
    caption: row ? `${i + 1} / ${interview.length}` : "USER.md",
    text: row
      ? `### ${t(row.question, onboarding[i]?.[0] ?? "")}\n\n${t("예시", "Example")}  ·  ${t(row.hint, onboarding[i]?.[1] ?? "")}\n\n${t("Enter로 건너뛰기 · Esc로 취소", "Enter to skip · Esc to cancel")}`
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

export function show(page: Page, width: number, p: Colors, t: Translate) {
  return inset(width, (w) => {
    const rows = ["", "", ...wrapTextWithAnsi(redact(page.title), w).map((line) => p.ink.bold(line))];
    if (page.caption)
      rows.push(...wrapTextWithAnsi(redact(page.caption), w).map((line) => p.quiet(line)));
    rows.push("");
    if (page.text) {
      const text = new Markdown(
        redact(page.text),
        0,
        0,
        {
          heading: p.ink.bold,
          link: p.ink.underline,
          linkUrl: p.quiet,
          code: p.ink,
          codeBlock: p.ink,
          codeBlockBorder: p.line,
          quote: p.quiet,
          quoteBorder: p.line,
          hr: p.line,
          listBullet: p.quiet,
          bold: p.ink.bold,
          italic: p.paint.italic,
          strikethrough: p.paint.strikethrough,
          underline: p.paint.underline,
        },
        { color: p.ink },
      );
      rows.push(...text.render(w), "");
    }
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
      const { job, details } = page;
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
