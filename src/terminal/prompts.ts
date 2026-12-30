import { randomUUID } from "node:crypto";
import { readdir, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Editor, Key, matchesKey } from "@earendil-works/pi-tui";
import { wordWrapLine } from "@earendil-works/pi-tui/dist/components/editor.js";
import { privateBytes } from "../capture-state.ts";
import type { Workspace } from "../config.ts";
import { exclusive, type RejectedQuestion, redact, replaceOwned, statIfPresent } from "../safety.ts";
import type { Select } from "./choose.ts";
import type { Translate } from "./design.ts";
import { composerFolder, composerKey, limit, safe, withinSaveDeadline } from "./drafts.ts";

export function rejection(error: RejectedQuestion, t: Translate) {
  return error.hint
    ? t(
        `민감한 내용이 있어 보내지 않았습니다: ${error.hint}`,
        `Not sent: possible sensitive text near ${error.hint}`,
      )
    : t(
        `보내지 않았습니다. 메시지를 1~${error.limit}자로 입력하세요.`,
        `Not sent. Enter a message of 1 to ${error.limit} characters.`,
      );
}

// Newest first in memory; oldest first on disk. Count the actual JSONL bytes.
function recent(values: readonly string[]) {
  const rows: string[] = [];
  let bytes = 0;
  for (const text of values) {
    if (!text || text === rows.at(-1)) continue;
    bytes += Buffer.byteLength(JSON.stringify(text)) + 1;
    if (bytes > limit) break;
    rows.push(text);
    if (rows.length === 1000) break;
  }
  return rows;
}

async function load(path: string) {
  if (!(await statIfPresent(path))) return [];
  const lines = (await privateBytes(path, limit)).toString("utf8").split("\n");
  const entries: string[] = [];
  for (const line of lines.reverse()) {
    if (!line) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value === "string" && safe.safeParse(value).success) entries.push(value);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return recent(entries);
}

// Each editor browses a snapshot, so a background reply cannot move the selection.
export function navigator(editor: Editor, remember: (text: string) => void) {
  let browse: { entries: string[]; index: number; draft: string } | undefined;
  function finish() {
    if (browse?.draft) remember(browse.draft);
    browse = undefined;
  }
  function move(key: string, entries: string[], width: number) {
    if (editor.isShowingAutocomplete()) return false;
    const up = matchesKey(key, Key.up);
    if (!up && !matchesKey(key, Key.down)) return false;
    const { line, col } = editor.getCursor();
    if (!browse && (!up || line || col)) return false;
    if (browse) {
      const lines = editor.getLines();
      if (line !== (up ? 0 : lines.length - 1)) return false;
      // Use the editor's own wrap offsets, including rows scrolled out of view.
      // With zero padding pi-tui reserves one cell for the cursor.
      const rows = wordWrapLine(lines[line] ?? "", Math.max(1, width - 1));
      if (up ? col >= (rows[1]?.startIndex ?? Infinity) : col < (rows.at(-1)?.startIndex ?? 0))
        return false;
    }
    const state = browse ?? { entries, index: -1, draft: editor.getExpandedText() };
    const index = state.index + (up ? 1 : -1);
    const value = index < 0 ? state.draft : state.entries[index];
    if (value === undefined) return false;
    browse = undefined;
    editor.setText(value);
    browse = index < 0 ? undefined : { ...state, index };
    return true;
  }
  return {
    move,
    finish,
    reset() {
      browse = undefined;
    },
  };
}

export function prompts(ws: Workspace, session: Map<string, string[]>) {
  const file = `${composerKey(ws)}.v1.jsonl`;
  const key = join(ws.state, file);
  const path = async () => join(await composerFolder(ws, "prompts"), file);
  let entries: string[] = [];
  let pending: string[] = [];
  let writing = Promise.resolve(true);
  async function open(t: Translate) {
    const retained = session.get(key);
    if (retained) {
      entries = retained;
      return;
    }
    try {
      if (!(await statIfPresent(join(ws.state, "prompts")))) return;
      const target = await path();
      try {
        entries = await load(target);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        // A different terminal may have replaced the file. Recheck it under the writer lock.
        return await exclusive(target, async () => {
          const info = await statIfPresent(target);
          if (!info) return;
          if (!info.isFile() || info.nlink !== 1) throw error;
          if (info.size <= limit && !(info.mode & 0o077) && info.mode & 0o400) {
            entries = await load(target);
            return;
          }
          const moved = `${file}.broken-${randomUUID()}`;
          await rename(target, join(dirname(target), moved));
          return t(
            `읽지 못해 옮긴 입력 기록: ${moved}`,
            `Moved unreadable prompt history aside: ${moved}`,
          );
        });
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return t(`입력 기록 읽기 실패: ${file}`, `Could not read prompt history: ${file}`);
    }
  }
  async function flush(wait = true) {
    if (!pending.length) return true;
    const batch = pending;
    pending = [];
    try {
      const target = await path();
      await exclusive(
        target,
        async () => {
          const merged = recent([...batch, ...(await load(target))]);
          await replaceOwned(
            target,
            `${merged
              .reverse()
              .map((text) => JSON.stringify(text))
              .join("\n")}\n`,
          );
        },
        wait,
      );
      return true;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      pending = recent([...pending, ...batch]);
      return false;
    }
  }
  function remember(text: string, persist = true) {
    if (!text || text === entries[0]) return;
    entries = recent([text, ...entries]);
    const storable = safe.safeParse(text).success;
    // Only scopes with memory-only prompts need a snapshot when switching projects.
    if (!storable || session.has(key)) session.set(key, entries);
    if (!storable || !persist) return;
    pending = recent([text, ...pending]);
    // A first question on the setup screen must not initialize the profile.
    if (ws.vault) writing = writing.then(() => flush());
  }
  async function clear() {
    await writing;
    const target = await path();
    await exclusive(target, async () => {
      // write-file-atomic appends a decimal uint32 to this exact filename.
      const folder = dirname(target);
      for (const name of await readdir(folder)) {
        const suffix = name.slice(file.length);
        if (
          name === file ||
          (name.startsWith(file) && /^\.(?:\d{1,10}|broken-[a-f\d-]{36})$/.test(suffix))
        )
          await unlink(join(folder, name));
      }
    });
    pending = [];
    entries = [];
    session.delete(key);
  }
  async function pick(choose: Select, t: Translate, s: AbortSignal) {
    const snapshot = entries;
    const { value } = await choose(
      {
        title: t("이전 입력", "Earlier prompts"),
        choices: snapshot.map((text, i) => ({
          value: String(i),
          label: redact(text).replace(/\s+/g, " "),
        })),
        hint: t("↑↓ 이동   Enter 불러오기   Esc 취소", "↑↓ move   Enter recall   Esc cancel"),
      },
      s,
    );
    return snapshot[Number(value)];
  }
  return {
    open,
    remember,
    clear,
    pick,
    get entries() {
      return entries;
    },
    finish() {
      // The failed batch is back in pending. Never wait a second time for a lock.
      const attempt = ws.vault ? writing : flush();
      return withinSaveDeadline(attempt.then((saved) => saved || flush(false)));
    },
  };
}
