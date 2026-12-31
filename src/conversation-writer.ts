import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SessionManager } from "@code-yeongyu/senpi";
import { transcript } from "./conversation-list.ts";
import { UserError } from "./safety.ts";

export type Writer = Pick<
  SessionManager,
  | "getEntries"
  | "getLeafId"
  | "getSessionId"
  | "getSessionFile"
  | "persistHeaderNow"
  | "appendSessionInfo"
  | "appendMessage"
  | "appendCustomEntry"
>;
// Called only under the transcript's .run lock. Senpi normally owns writes,
// but its recovery truncates a partial line and cannot open a lost header.
export function writer(file: string, folder: string): Writer {
  const snapshot = transcript(file, dirname(folder));
  if (!snapshot) throw new UserError("Conversation changed. Reopen /sessions.");
  const { row, entries } = snapshot;
  if (row.damage === "newer" || row.damage === "empty")
    throw new UserError("Read-only conversation. Start /new to send a question.");
  if (!row.damage && !snapshot.needsSeparator) return SessionManager.open(file, folder);
  let leaf = row.leaf;
  let size = snapshot.size;
  let separator = snapshot.needsSeparator ? "\n" : "";
  function append(record: object) {
    const id = randomUUID();
    const line = `${separator}${JSON.stringify({ ...record, id, parentId: leaf, timestamp: new Date().toISOString() })}\n`;
    const fd = openSync(
      file,
      constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1 || info.ino !== row.inode || info.size !== size)
        throw new UserError("Conversation changed. Reopen /sessions.");
      writeFileSync(fd, line);
      size += Buffer.byteLength(line);
      separator = "";
      leaf = id;
      return id;
    } finally {
      closeSync(fd);
    }
  }
  return {
    getEntries: async () => entries,
    getLeafId: () => leaf,
    getSessionId: () => row.id,
    getSessionFile: () => file,
    async persistHeaderNow() {
      throw new UserError("Conversation changed. Reopen /sessions.");
    },
    appendSessionInfo: (name) => append({ type: "session_info", name }),
    appendMessage: (message) => append({ type: "message", message }),
    appendCustomEntry: (customType, data) => append({ type: "custom", customType, data }),
  };
}
