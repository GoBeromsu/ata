import { dirname } from "node:path";
import { activePending, type Chat, readConversation, sessions } from "./chat.ts";
import type { Workspace } from "./config.ts";
import { currentScope, replyText } from "./context.ts";
import { type Damage, transcript } from "./conversation-list.ts";
import { owned, removeConversation, retryDeletion } from "./conversation-storage.ts";
import { writer } from "./conversation-writer.ts";
import { clean, exclusive, redact, statIfPresent, UserError } from "./safety.ts";

export { presence } from "./conversation-storage.ts";
export function conversationTitle(value: string) {
  return Array.from(clean(value).replace(/\s+/g, " ").trim()).slice(0, 96).join("");
}
export type Conversation = {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly leaf: Chat["leaf"];
  readonly modified: Date;
  readonly count: number;
  readonly body: string;
  readonly inode: number;
  readonly damage?: Damage;
};

export type Listings = Awaited<ReturnType<typeof sessions>>;
export async function conversations(ws: Workspace, signal: AbortSignal, initial?: Listings) {
  const rows = initial ?? (await sessions(ws, signal));
  const ids = new Set<string>();
  const repeated = new Set<string>();
  for (const row of rows) {
    if (ids.has(row.id)) repeated.add(row.id);
    ids.add(row.id);
  }
  const result: Conversation[] = [];
  const project = currentScope(ws).project;
  for (const row of rows) {
    signal.throwIfAborted();
    if (
      repeated.has(row.id) ||
      row.id.includes(":") ||
      (row.project ? row.project !== project : "chatScope" in ws)
    )
      continue;
    const title = conversationTitle(redact(row.name));
    const checked = row.review ? await readConversation(ws, row, signal) : undefined;
    result.push({
      ...row,
      title: checked?.restricted ? "…" : title,
      body: checked ? searchable(checked) : "",
    });
  }
  return result;
}
function searchable(chat: Chat) {
  return [
    ...chat.turns.flatMap((turn) => [turn.query, replyText(turn.reply)]),
    ...activePending(chat).flatMap((turn) => [turn.query, turn.fragment ?? ""]),
  ]
    .join("\n")
    .normalize()
    .toLowerCase();
}
export async function conversationText(ws: Workspace, row: Conversation, signal: AbortSignal) {
  if (row.body) return row.body;
  if ((await owned(ws, row.path)) !== row.inode) return "";
  const chat = await readConversation(ws, row, signal);
  if (chat.leaf !== row.leaf || (!chat.project && "chatScope" in ws)) return "";
  return searchable(chat);
}

export async function editConversation(
  ws: Workspace,
  row: Conversation,
  edit:
    | { readonly action: "rename"; readonly title: string; readonly current: Chat }
    | { readonly action: "delete" },
) {
  const title = edit.action === "rename" ? conversationTitle(edit.title) : "";
  if (edit.action === "rename" && (!title || redact(title) !== title))
    throw new UserError("Enter a title without credentials.");
  // Even the lock must not be created through a substituted parent directory.
  if (edit.action === "delete" && !(await statIfPresent(row.path)) && (await retryDeletion(ws, row)))
    return "";
  await owned(ws, row.path);
  return exclusive(
    `${row.path}.run`,
    async () => {
      if ((await owned(ws, row.path)) !== row.inode)
        throw new UserError("Conversation changed. Reopen /sessions.");
      const stored = transcript(row.path, ws.state)?.row;
      const project = currentScope(ws).project;
      if (
        stored?.id !== row.id ||
        stored.leaf !== row.leaf ||
        (stored.project ? stored.project !== project : "chatScope" in ws)
      )
        throw new UserError("Conversation changed. Reopen /sessions.");
      if (edit.action === "delete") {
        await removeConversation(ws, row);
        return "";
      }
      const sm = writer(row.path, dirname(row.path));
      sm.appendSessionInfo(title);
      if (edit.current.file === row.path && edit.current.leaf === row.leaf) {
        edit.current.title = title;
        edit.current.leaf = sm.getLeafId();
      }
      return title;
    },
    false,
  );
}
