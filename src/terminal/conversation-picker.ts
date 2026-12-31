import { watch } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Chat } from "../chat.ts";
import type { Workspace } from "../config.ts";
import { damageNotice } from "../conversation-list.ts";
import { IncompleteDeletion, retryDeletion } from "../conversation-storage.ts";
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
  if (action?.cmd === "delete" && action.arg) {
    if (action.arg !== "retry")
      throw new UserError(
        t("/delete 또는 /delete retry를 사용하세요.", "Use /delete or /delete retry."),
      );
    const completed = await retryDeletion(ws);
    return {
      message: completed
        ? t("삭제 정리를 마쳤습니다.", "Deletion cleanup complete.")
        : t("남은 정리가 없습니다.", "No pending cleanup."),
    };
  }
  let initial = view.initial;
  for (;;) {
    let rows = await conversations(ws, signal, initial);
    initial = undefined;
    if (!rows.length) throw new UserError(t("저장된 대화가 없습니다.", "No conversations yet."));
    const choices = rows.map((row) => choice(row, view));
    const warnings = () => [
      ...new Set(rows.flatMap((r) => (r.damage ? [damageNotice(r.damage, t)] : []))),
    ];
    const details = warnings();
    const load = async (child: AbortSignal, progress: (loading?: boolean) => void) => {
      // Subscribe before reconciling the initial snapshot. A write during
      // any pass schedules one more pass; scans never overlap.
      let changed = Promise.withResolvers<void>();
      const wake = () => changed.resolve();
      const watcher = watch(join(ws.state, "conversations"), (_, file) => {
        if (!file || file.endsWith(".jsonl")) wake();
      });
      let failure: Error | undefined;
      watcher.on("error", (error) => {
        failure = error;
        wake();
      });
      child.addEventListener("abort", wake, { once: true });
      try {
        while (!child.aborted) {
          const next = await conversations(ws, child);
          if (child.aborted) return;
          const updated = next.map((row) => choice(row, view));
          for (const [i, row] of next.entries()) {
            if (i % 16 === 0) await setImmediate();
            if (child.aborted) return;
            const item = updated[i];
            if (!item) continue;
            try {
              const body = await conversationText(ws, row, child);
              item.body = `${row.title.toLowerCase()}\n${body}`;
            } catch (error) {
              if (child.aborted) return;
              if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                wake();
                continue;
              }
              throw error;
            }
          }
          if (child.aborted) return;
          rows = next;
          choices.splice(0, choices.length, ...updated);
          details.splice(0, details.length, ...warnings());
          progress(false);
          await changed.promise;
          if (failure) throw failure;
          changed = Promise.withResolvers<void>();
        }
      } finally {
        child.removeEventListener("abort", wake);
        watcher.close();
      }
    };
    const value = action
      ? `${action.cmd}:${current.id}`
      : (
          await choose(
            {
              title: t("대화 이어가기", "Resume session"),
              conversations: true,
              details,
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
      const hidden = row.title === "…" || !row.title;
      if (hidden && row.damage !== "lines")
        throw new UserError(t("제목을 확인할 수 없습니다.", "Cannot verify the title."));
      const title = hidden ? row.id : row.title;
      const response = await choose(
        {
          title: t(
            `"${title}" 대화를 삭제할까요? 초안과 대기 메시지도 삭제하며 되돌릴 수 없습니다. 입력 기록과 저장한 노트는 남습니다.`,
            `Delete "${title}"? Drafts and waiting messages will also be deleted. Cannot be undone. Prompt history and saved notes stay.`,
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
        try {
          await editConversation(ws, row, { action: "delete" });
        } catch (error) {
          if (error instanceof IncompleteDeletion && current.file === row.path) view.deleted();
          throw error;
        }
        if (current.file === row.path) view.deleted();
        if (action || rows.length === 1)
          return { message: t("대화를 삭제했습니다.", "Conversation deleted.") };
      } else if (action) return { message: t("대화를 유지합니다.", "Conversation kept.") };
    }
  }
}
