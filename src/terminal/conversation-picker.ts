import { setImmediate } from "node:timers/promises";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Chat } from "../chat.ts";
import type { Workspace } from "../config.ts";
import {
  type Conversation,
  conversations,
  conversationText,
  editConversation,
  type Listings,
} from "../conversations.ts";
import { UserError } from "../safety.ts";
import type { Select } from "./choose.ts";
import { clipped, type Translate } from "./design.ts";

type View = {
  readonly ws: Workspace;
  readonly current: Chat;
  readonly initial?: Listings;
  readonly width: number;
  readonly choose: Select;
  readonly t: Translate;
  readonly deleted: () => void;
};
function age(date: Date, compact: boolean, t: Translate) {
  const now = new Date();
  const minutes = Math.max(0, Math.floor((+now - +date) / 60000));
  const days = Math.round(
    (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) -
      Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) /
      86400000,
  );
  const clock = date.toTimeString().slice(0, 5);
  if (days === 1 && !compact) return t(`어제 ${clock}`, `yesterday ${clock}`);
  if (days >= 1) return compact ? t(`${days}일`, `${days}d`) : t(`${days}일 전`, `${days} d ago`);
  if (minutes < 1) return t("방금", "now");
  const n = minutes < 60 ? minutes : Math.floor(minutes / 60);
  const unit = minutes < 60 ? t("분", "m") : t("시간", "h");
  return compact ? `${n}${unit}` : t(`${n}${unit} 전`, `${n} ${unit} ago`);
}
function choice(row: Conversation, view: View) {
  const { width, t } = view;
  const short = width < 70;
  const meta = `${age(row.modified, short, t)} · ${short ? t(`${row.count}턴`, `${row.count}t`) : t(`${row.count}턴`, `${row.count} ${row.count === 1 ? "turn" : "turns"}`)}`;
  return {
    value: row.id,
    label: `${clipped(row.title, Math.min(58, width - 10) - visibleWidth(meta) - 2)}  ${meta}`,
    body: `${row.title.toLowerCase()}\n${row.body}`,
  };
}
export async function manage(
  view: View,
  signal: AbortSignal,
  action?: { readonly cmd: string; readonly arg: string },
) {
  const { ws, current, choose, t } = view;
  let initial = view.initial;
  const loaded = new Map<string, string>();
  for (;;) {
    const rows = await conversations(ws, signal, initial);
    initial = undefined;
    if (!rows.length) throw new UserError(t("저장된 대화가 없습니다.", "No conversations yet."));
    const choices = rows.map((row) => choice(row, view));
    const load = async (child: AbortSignal, progress: () => void) => {
      // Yield to the first paint. Keep each subsequent batch interruptible.
      for (const [i, row] of rows.entries()) {
        if (i % 16 === 0) {
          await setImmediate();
          if (i) progress();
        }
        if (child.aborted) return;
        const key = `${row.id}:${row.leaf}`;
        let body = loaded.get(key);
        if (body === undefined) {
          try {
            body = await conversationText(ws, row, child);
          } catch (error) {
            if (child.aborted) return;
            if (
              error instanceof UserError ||
              (error instanceof Error && "code" in error && error.code === "ENOENT")
            )
              continue;
            throw error;
          }
          loaded.set(key, body);
        }
        const item = choices[i];
        if (item) item.body = `${row.title.toLowerCase()}\n${body}`;
      }
    };
    const value = action
      ? `${action.cmd}:${current.id}`
      : (
          await choose(
            {
              title: t("대화 이어가기", "Resume session"),
              conversations: true,
              choices,
              load,
              hint: t(
                "^R 이름 변경 · Del 삭제 · Enter · ^D/Esc 닫기",
                "^R Rename · Del Delete · Enter · ^D/Esc cancel",
              ),
            },
            signal,
          )
        ).value;
    if (!value.includes(":")) return { id: value };
    const [op, id] = value.split(":");
    const row = rows.find((r) => r.id === id);
    if (!row || (action && row.path !== current.file))
      throw new UserError(t("먼저 대화를 여세요.", "Open a conversation first."));
    if (op === "rename") {
      const title =
        action?.arg ||
        (
          await choose(
            {
              title: t("대화 이름 변경", "Rename conversation"),
              nestedChat: true,
              filter: row.title,
              visibleInput: true,
              hint: t("Enter 저장 · Esc 취소", "Enter save · Esc cancel"),
            },
            signal,
          )
        ).value;
      if (!title) {
        if (action) return { message: "" };
        continue;
      }
      const name = await editConversation(ws, row, { action: "rename", title, current });
      if (action) return { message: t(`이름 변경: ${name}`, `Renamed: ${name}`) };
    }
    if (op === "delete") {
      if (row.title === "…" || !row.title)
        throw new UserError(t("제목을 확인할 수 없습니다.", "Cannot verify the title."));
      const response = await choose(
        {
          title: t(
            `"${row.title}" 대화를 삭제할까요? 초안과 대기 메시지도 삭제하며 되돌릴 수 없습니다. 입력 기록과 저장한 노트는 남습니다.`,
            `Delete "${row.title}"? Drafts and waiting messages will also be deleted. Cannot be undone. Prompt history and saved notes stay.`,
          ),
          fixed: true,
          nestedChat: true,
          choices: [
            { value: "keep", label: t("유지", "Keep") },
            { value: "delete", label: t("삭제", "Delete") },
          ],
        },
        signal,
      );
      if (response.value === "delete") {
        signal.throwIfAborted();
        await editConversation(ws, row, { action: "delete" });
        if (current.file === row.path) view.deleted();
        if (action || rows.length === 1)
          return { message: t("대화를 삭제했습니다.", "Conversation deleted.") };
      } else if (action) return { message: t("대화를 유지합니다.", "Conversation kept.") };
    }
  }
}
