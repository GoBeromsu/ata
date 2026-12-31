import { writeSync } from "node:fs";
import type { Chat } from "../chat.ts";
import { conversationTitle } from "../conversations.ts";
import { redact } from "../safety.ts";
import type { Translate } from "./design.ts";

function safeTitle(chat: Chat) {
  if (chat.restricted || !chat.title) return "";
  return conversationTitle(redact(chat.title)).replace(/\S*@\S*/gu, "…");
}
export function tab(t: Translate) {
  let last = "";
  function restore() {
    if (!last) return;
    last = "";
    process.off("exit", restore);
    writeSync(1, "\x1b[23;2t");
  }
  return {
    restore,
    show(chat: Chat, writing: boolean) {
      if (!process.stdout.isTTY) return;
      const title = `ata - ${safeTitle(chat) || t("새 대화", "New conversation")}${writing ? " ●" : ""}`;
      if (title === last) return;
      if (!last) {
        process.once("exit", restore);
        writeSync(1, "\x1b[22;2t");
      }
      last = title;
      writeSync(1, `\x1b]2;${title}\x07`);
    },
    leave(chat: Chat) {
      if (!process.stdout.isTTY || !process.stdin.isTTY) return;
      const name = safeTitle(chat);
      const saved = name ? t(`"${name}" 저장됨. `, `saved "${name}". `) : "";
      process.stdout.write(
        `ata: ${saved}${t("계속: ata -c · 선택: ata -r", "Continue: ata -c · Choose: ata -r")}\n`,
      );
    },
  };
}
