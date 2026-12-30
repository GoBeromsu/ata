import { randomUUID } from "node:crypto";
import { lstat, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { privateBytes, privateFolder } from "../capture-state.ts";
import type { Workspace } from "../config.ts";
import { currentScope } from "../context.ts";
import {
  directory,
  hash,
  redact,
  replaceOwned,
  statIfPresent,
  subdirectory,
  UserError,
} from "../safety.ts";

const safe = z.string().refine((text) => redact(text) === text);
const draft = z.strictObject({ text: safe, queued: safe.optional() });
export type Draft = z.infer<typeof draft>;
const limit = 8 * 1024 * 1024;

function prefix(ws: Workspace, id?: string) {
  return `${hash(id ?? (ws.vault ? currentScope(ws).project : process.cwd()))}-`;
}

async function folder(ws: Workspace) {
  const state = ws.vault
    ? await privateFolder(ws)
    : await subdirectory(await directory(ws.home), "workspaces/chat");
  const path = await subdirectory(state, "composer");
  if ((await lstat(path)).mode & 0o077) throw new UserError("Expected a private draft directory.");
  return path;
}

// Writers never reuse a name. An empty exit cannot erase another terminal's work.
export async function saveDraft(ws: Workspace, id: string | undefined, input: Draft) {
  const deadline = Promise.withResolvers<false>();
  const timer = setTimeout(() => deadline.resolve(false), 750);
  try {
    return await Promise.race([writeDraft(ws, id, input), deadline.promise]);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function writeDraft(ws: Workspace, id: string | undefined, input: Draft) {
  const text = safe.safeParse(input.text).data ?? "";
  const queued = safe.safeParse(input.queued).data;
  if (text || queued) {
    const value = JSON.stringify({ text, queued });
    if (Buffer.byteLength(value) > limit) return false;
    const name = `${prefix(ws, id)}${Date.now()}-${randomUUID()}.json`;
    await replaceOwned(join(await folder(ws), name), value);
  }
  return text === input.text && queued === input.queued;
}

export async function takeDraft(ws: Workspace, id?: string) {
  if (!(await statIfPresent(join(ws.state, "composer")))) return;
  const path = await folder(ws);
  const key = prefix(ws, id);
  const names = (await readdir(path)).filter((name) => name.startsWith(key) && name.endsWith(".json"));
  let broken = false;
  for (const name of names.sort()) {
    const file = join(path, name);
    // Claim before reading: concurrent unlinks of one path can both report success.
    const claim = join(path, `.reading-${randomUUID()}`);
    try {
      await rename(file, claim);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if ("code" in error && error.code === "ENOENT") continue;
      throw error;
    }
    try {
      const value = draft.parse(JSON.parse((await privateBytes(claim, limit)).toString("utf8")));
      await unlink(claim);
      return value;
    } catch (error) {
      await rename(claim, file);
      if (!(error instanceof Error)) throw error;
      broken = true;
    }
  }
  if (broken) throw new UserError("Could not restore a draft.");
}
