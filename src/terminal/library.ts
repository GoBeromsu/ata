import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initialize, type Workspace } from "../config.ts";
import { markdownPaths, readNote } from "../vault.ts";

export type Shelf = {
  count: number;
  limited: boolean;
  latest: { path: string; title: string }[];
};

export async function shelf(ws: Workspace, signal: AbortSignal): Promise<Shelf> {
  const paths = [];
  let limited = false;
  for await (const path of markdownPaths(ws, signal)) {
    if (paths.length >= 5000) {
      limited = true;
      break;
    }
    const info = await lstat(join(ws.vault, path)).catch(() => undefined);
    if (info?.isFile() && info.nlink === 1) paths.push({ path, time: info.mtimeMs });
  }
  const latest = [];
  for (const row of paths.sort((a, b) => b.time - a.time || a.path.localeCompare(b.path)).slice(0, 12)) {
    const note = await readNote(ws, row.path).catch(() => undefined);
    if (note) latest.push({ path: note.path, title: note.title });
    if (latest.length === 3) break;
  }
  return { count: paths.length, limited, latest };
}

export async function demo(ko: boolean) {
  const root = await mkdtemp(join(tmpdir(), "ata-demo-"));
  const dispose = () => rm(root, { recursive: true, force: true });
  try {
    const ws = await initialize({ home: join(root, "profile"), vault: join(root, "Fieldnotes") });
    const examples = ko
      ? [
          [
            "01 - 질문",
            "질문으로 시작하는 독서",
            "책을 덮기 전에 다음에 풀고 싶은 질문을 하나 정한다. 인용할 쪽과 떠오른 생각은 다른 줄에 쓴다.",
          ],
          [
            "02 - 연결",
            "노트를 연결하는 세 가지 실마리",
            "같은 문제, 서로 다른 결론, 그리고 아직 답을 찾지 못한 질문을 연결한다. [[01 - 질문]]",
          ],
          [
            "03 - 간격",
            "간격 효과와 복습 시점",
            "복습 간격을 조절하면 장기 기억에 어떤 변화가 생길까? 다음 번에는 일주일 뒤에 같은 문제를 풀어 보자.",
          ],
          [
            "04 - 기록",
            "결정의 이유를 남기는 법",
            "결정과 함께 대안, 포기한 것, 판단을 바꿀 조건을 적는다. 결과가 나온 뒤에 원래 판단을 다시 읽는다.",
          ],
          [
            "05 - 회상",
            "다시 읽기보다 먼저 떠올리기",
            "인출 연습에서는 책을 덮고 아는 것을 떠올린다. 기억에서 빠진 내용만 표시해 다시 읽는다. [[03 - 간격]]",
          ],
          [
            "06 - 실험",
            "일주일 뒤에도 기억에 남는 것",
            "가상 실험에서 참가자 48명이 인출 연습 후 일주일 뒤에 회상 검사를 받았다. 평균 정답률은 84%였다.\n\n## 다음 질문\n같은 시간을 들여 다시 읽은 집단과도 비교해 볼 것.",
          ],
        ]
      : [
          [
            "01 - Questions",
            "Reading with a question",
            "Before closing the book, write one question to return to. Keep the page number and the interpretation on separate lines.",
          ],
          [
            "02 - Links",
            "Three reasons to link a note",
            "Link shared problems, conflicting conclusions and unanswered questions. [[01 - Questions]]",
          ],
          [
            "03 - Spacing",
            "When to revisit an idea",
            "What changes when we stretch the interval between study sessions? Try the same problem again one week later.",
          ],
          [
            "04 - Decisions",
            "Remembering the reason for a decision",
            "Record the alternatives, the opportunity cost and the observation that would change the decision.",
          ],
          [
            "05 - Retrieval",
            "Recall before rereading",
            "In retrieval practice, close the book and recall what you know. Check only the gaps. [[03 - Spacing]]",
          ],
          [
            "06 - Experiment",
            "What we remember a week later",
            "In a fictional study, 48 learners took a recall test one week after retrieval practice. The average score was 84%.\n\n## Next question\nCompare with a group that spent the same time rereading.",
          ],
        ];
    for (const [file, title, body] of examples)
      await writeFile(
        join(ws.vault, `${file}.md`),
        `---\ntitle: ${title}\ntags: [demo]\n---\n\n# ${title}\n\n${body}\n`,
      );
    return { ws, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
