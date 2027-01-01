import { writeSync } from "node:fs";
import type { Chat } from "../chat.ts";
import type { Workspace } from "../config.ts";
import { conversationTitle } from "../conversations.ts";
import { redact } from "../safety.ts";
import type { Translate } from "./design.ts";

function safeTitle(chat: Chat) {
  if (chat.restricted || !chat.title) return "";
  return conversationTitle(redact(chat.title)).replace(/\S*[@＠]\S*/gu, "…");
}
function argument(value: string) {
  if (/^[\w./-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}
export function tab(t: Translate) {
  let last = "";
  function restore() {
    if (!last) return;
    last = "";
    process.off("exit", crash);
    writeSync(1, "\x1b[23;2t");
  }
  function crash() {
    restore();
    writeSync(1, "\x1b[?1049l\x1b[?25h");
  }
  return {
    restore,
    show(chat: Chat, writing: boolean) {
      if (!process.stdout.isTTY) return;
      const title = `ata - ${safeTitle(chat) || t("새 대화", "New conversation")}${writing ? " ●" : ""}`;
      if (title === last) return;
      if (!last) {
        process.once("exit", crash);
        writeSync(1, "\x1b[22;2t");
      }
      last = title;
      writeSync(1, `\x1b]2;${title}\x07`);
    },
    leave(chat: Chat, ws: Workspace, project?: string) {
      if (!process.stdout.isTTY || !process.stdin.isTTY || !chat.id) return;
      const args = ["ata", "-r", chat.id, "--home", ws.home];
      if (ws.vault) args.push("--vault", ws.vault);
      if (project) args.push("--project", project);
      else args.push("--no-project");
      if (args.some((arg) => /[\p{Cc}\p{Cf}]/u.test(arg))) return;
      process.stdout.write(`${args.map(argument).join(" ")}\n`);
    },
  };
}
