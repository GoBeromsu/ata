import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { type Editor, Key, matchesKey } from "@earendil-works/pi-tui";
import { privateBytes } from "../capture-state.ts";
import type { Workspace } from "../config.ts";
import { exclusive, redact, replaceOwned, statIfPresent } from "../safety.ts";
import type { Select } from "./choose.ts";
import type { Translate } from "./design.ts";
import { composerFolder, composerKey, limit, safe } from "./drafts.ts";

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
  editor.onChange = finish;
  function move(key: string, entries: string[]) {
    if (editor.isShowingAutocomplete()) return false;
    const up = matchesKey(key, Key.up);
    if (!up && !matchesKey(key, Key.down)) return false;
    const { line, col } = editor.getCursor();
    if (!browse && (!up || line || col)) return false;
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

export function prompts(ws: Workspace) {
  const file = `${composerKey(ws)}.v1.jsonl`;
  const path = async () => join(await composerFolder(ws, "prompts"), file);
  let entries: string[] = [];
  let pending: string[] = [];
  let withheld = false;
  let writing = Promise.resolve(true);
  async function open() {
    try {
      if (await statIfPresent(join(ws.state, "prompts"))) entries = await load(await path());
      return true;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return false;
    }
  }
  async function flush() {
    if (!pending.length) return true;
    const batch = pending;
    pending = [];
    try {
      const target = await path();
      await exclusive(target, async () => {
        const merged = recent([...batch, ...(await load(target))]);
        await replaceOwned(
          target,
          `${merged
            .reverse()
            .map((text) => JSON.stringify(text))
            .join("\n")}\n`,
        );
      });
      return true;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      pending = recent([...pending, ...batch]);
      return false;
    }
  }
  function remember(text: string, persist = true) {
    if (!text || text === entries[0]) return;
    if (!safe.safeParse(text).success) {
      withheld = true;
      return;
    }
    entries = recent([text, ...entries]);
    if (!persist) return;
    pending = recent([text, ...pending]);
    // A first question on the setup screen must not initialize the profile.
    if (ws.vault) writing = writing.then(flush);
  }
  async function clear() {
    await writing;
    const target = await path();
    await exclusive(target, async () => {
      if (await statIfPresent(target)) await unlink(target);
    });
    pending = [];
    entries = [];
    withheld = false;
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
    get withheld() {
      return withheld;
    },
    finish: () => (ws.vault ? writing : flush()),
  };
}
