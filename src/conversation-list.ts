import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import {
  CURRENT_SESSION_VERSION,
  parseSessionEntries,
  type SessionEntry,
  type SessionHeader,
} from "@code-yeongyu/senpi";
import type { Workspace } from "./config.ts";
import { statIfPresent, UserError } from "./safety.ts";

export type Damage = "empty" | "newer" | "lines";
export function damageNotice(issue: Damage, t: (ko: string, en: string) => string) {
  switch (issue) {
    case "empty":
      return t("빈 파일입니다. 읽기 전용으로 열었습니다.", "Empty file. Read-only.");
    case "newer":
      return t("더 새 버전의 대화입니다. 읽기 전용으로 열었습니다.", "Newer version. Read-only.");
    case "lines":
      return t(
        "읽을 수 없는 줄을 건너뛰었습니다. 원본은 유지됩니다.",
        "Skipped unreadable lines. Original bytes preserved.",
      );
  }
}
// Do not let a damaged last line choose the leaf or a misplaced header
// claim a transcript. With no header, only ata's own dated UUID name works.
export function transcript(path: string, state: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) return;
    const raw = readFileSync(fd, "utf8");
    const parsed = parseSessionEntries(raw);
    const entries: SessionEntry[] = [];
    let broken = false,
      header: SessionHeader | undefined,
      project: string | undefined,
      name = "",
      count = 0,
      review = false;
    for (const entry of parsed) {
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.id !== "string" ||
        !entry.id ||
        typeof entry.type !== "string"
      ) {
        broken = true;
        continue;
      }
      if (entry.type === "session") {
        if (header || entry.cwd !== state || entries.length) return;
        header = entry;
        continue;
      }
      if (entry.type === "message") {
        if (
          !entry.message ||
          typeof entry.message.role !== "string" ||
          (entry.message.role === "assistant" &&
            (!Array.isArray(entry.message.content) ||
              entry.message.content.some(
                (part) =>
                  !part ||
                  typeof part.type !== "string" ||
                  (part.type === "text" && typeof part.text !== "string"),
              )))
        ) {
          broken = true;
          continue;
        }
        if (entry.message.role === "user" && typeof entry.message.content === "string") count++;
      }
      if (entry.type === "session_info" && entry.name !== undefined) {
        if (typeof entry.name !== "string") {
          broken = true;
          continue;
        }
        if (entry.name) name = entry.name;
      }
      if (entry.type === "custom") {
        if (entry.customType === "ata-project" && typeof entry.data === "string") {
          if (project && project !== entry.data) return;
          project = entry.data;
        }
        if (entry.customType === "ata-references") {
          if (
            !entry.data ||
            typeof entry.data !== "object" ||
            !("sources" in entry.data) ||
            !Array.isArray(entry.data.sources) ||
            entry.data.sources.some(
              (source) =>
                !source ||
                typeof source.path !== "string" ||
                (source.route !== undefined && !Array.isArray(source.route)),
            )
          ) {
            broken = true;
            continue;
          }
          const origin = "origin" in entry.data ? entry.data.origin : undefined;
          if (
            entry.data.sources.length ||
            !origin ||
            typeof origin !== "object" ||
            !("paths" in origin) ||
            !Array.isArray(origin.paths) ||
            origin.paths.length
          )
            review = true;
        }
      }
      entries.push(entry);
    }
    const id =
      header?.id ??
      /^\d{4}-\d\d-\d\dT[\d-]+Z_([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.jsonl$/i.exec(
        basename(path),
      )?.[1];
    if (!id) return;
    const damage: Damage | undefined =
      (header?.version ?? 0) > CURRENT_SESSION_VERSION
        ? "newer"
        : !entries.length
          ? "empty"
          : !header || broken || parsed.length !== raw.trim().split("\n").length
            ? "lines"
            : undefined;
    if (!name && !damage) return;
    const row = {
      id,
      path,
      name: name || id,
      project,
      count,
      review: review || !!damage,
      modified: info.mtime,
      inode: info.ino,
      leaf: entries.at(-1)?.id ?? null,
      damage,
    };
    return { row, entries, size: info.size, needsSeparator: raw.length > 0 && !raw.endsWith("\n") };
  } finally {
    closeSync(fd);
  }
}
export async function sessions(ws: Workspace, signal: AbortSignal) {
  const dir = join(ws.state, "conversations");
  if (!(await statIfPresent(dir))) return [];
  if ((await realpath(dir)).normalize() !== dir.normalize())
    throw new UserError("Unsafe conversation path.");
  const result = [];
  for (const [index, file] of (await readdir(dir, { withFileTypes: true })).entries()) {
    if (index % 32 === 31) await setImmediate();
    signal.throwIfAborted();
    if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
    try {
      const row = transcript(join(dir, file.name), ws.state)?.row;
      if (row) result.push(row);
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        ["ENOENT", "ELOOP", "EACCES"].includes(String(error.code))
      )
        continue;
      throw error;
    }
  }
  return result.sort((a, b) => +b.modified - +a.modified || b.path.localeCompare(a.path));
}
