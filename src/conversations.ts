import { lstatSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir, realpath, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SessionManager } from "@code-yeongyu/senpi";
import { activePending, type Chat, readConversation, sessions } from "./chat.ts";
import type { Workspace } from "./config.ts";
import { currentScope, replyText } from "./context.ts";
import { clean, exclusive, hash, redact, statIfPresent, UserError } from "./safety.ts";

// Each terminal owns one marker. Create while holding .run and keep until drafts are saved.
export function presence() {
  let active: { readonly path: string; readonly inode: number } | undefined;
  function close() {
    if (
      active &&
      realpathSync(active.path).normalize() === active.path.normalize() &&
      lstatSync(active.path).ino === active.inode
    )
      unlinkSync(active.path);
    active = undefined;
  }
  return {
    close,
    open(ws: Workspace, chat: Chat) {
      const file = chat.file;
      if (!file) return;
      const marker = `${file}.open-${process.pid}`;
      if (active?.path === marker) return;
      if (
        dirname(file) !== join(ws.state, "conversations") ||
        realpathSync(file).normalize() !== file.normalize() ||
        !lstatSync(file).isFile()
      )
        throw new UserError("Unsafe conversation path.");
      writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
      close();
      active = { path: marker, inode: lstatSync(marker).ino };
    },
  };
}

async function remove(ws: Workspace, row: Conversation) {
  const folder = dirname(row.path);
  const prefix = `${row.path}.open-`;
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    if (path.startsWith(prefix) && path !== `${prefix}${process.pid}`)
      throw new UserError("Conversation open in another terminal.");
  }
  const drafts = join(ws.state, "composer");
  if (await statIfPresent(drafts)) {
    if ((await realpath(drafts)).normalize() !== drafts.normalize())
      throw new UserError("Unsafe conversation path.");
    if ((await readdir(drafts)).some((name) => name.includes(`${hash(row.id)}-`)))
      throw new UserError("Open this conversation and review its saved draft before deleting.");
  }
  if ((await owned(ws, row.path)) !== row.inode)
    throw new UserError("Conversation changed. Reopen /sessions.");
  await unlink(row.path);
}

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
};

async function owned(ws: Workspace, file: string) {
  const folder = join(ws.state, "conversations");
  const info = await lstat(file);
  if (
    dirname(file) !== folder ||
    (await realpath(file)).normalize() !== file.normalize() ||
    !info.isFile() ||
    info.nlink !== 1 ||
    !file.endsWith(".jsonl")
  )
    throw new UserError("Unsafe conversation path.");
  return info.ino;
}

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
  for (const row of rows) {
    signal.throwIfAborted();
    try {
      if (repeated.has(row.id) || row.id.includes(":")) continue;
      const inode = await owned(ws, row.path);
      const chat = await readConversation(ws, row, signal);
      if (!chat.project && "chatScope" in ws) continue;
      const waiting = activePending(chat);
      const body = [
        ...chat.turns.flatMap((turn) => [turn.query, replyText(turn.reply)]),
        ...waiting.flatMap((turn) => [turn.query, turn.fragment ?? ""]),
      ]
        .join("\n")
        .normalize()
        .toLowerCase();
      result.push({
        id: row.id,
        path: row.path,
        title: chat.restricted ? "…" : conversationTitle(redact(row.name ?? "")),
        leaf: chat.leaf,
        modified: row.modified,
        count: chat.turns.length + waiting.length,
        body,
        inode,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof UserError)) throw error;
    }
  }
  return result;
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
  await owned(ws, row.path);
  return exclusive(
    `${row.path}.run`,
    async () => {
      if ((await owned(ws, row.path)) !== row.inode)
        throw new UserError("Conversation changed. Reopen /sessions.");
      const sm = SessionManager.open(row.path, dirname(row.path));
      const project = currentScope(ws).project;
      if (
        sm.getSessionId() !== row.id ||
        sm.getLeafId() !== row.leaf ||
        (await sm.getEntries()).some(
          (e) => e.type === "custom" && e.customType === "ata-project" && e.data !== project,
        )
      )
        throw new UserError("Conversation changed. Reopen /sessions.");
      if (edit.action === "delete") {
        await remove(ws, row);
        return "";
      }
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
