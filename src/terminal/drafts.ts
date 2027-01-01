import { randomUUID } from "node:crypto";
import { lstat, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { privateBytes, privateFolder } from "../capture-state.ts";
import type { Workspace } from "../config.ts";
import { currentScope } from "../context.ts";
import {
  clean,
  directory,
  exclusive,
  hash,
  redact,
  replaceOwned,
  statIfPresent,
  subdirectory,
  UserError,
} from "../safety.ts";

export const safe = z.string().refine((text) => redact(text) === clean(text) && !text.includes("\x1b"));
const draft = z.strictObject({
  text: safe,
  retryId: z
    .string()
    .regex(/^[a-f0-9-]{1,64}$/i)
    .optional(),
  queued: z.union([safe, z.array(safe).max(20)]).optional(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type Draft = z.infer<typeof draft>;
export const limit = 8 * 1024 * 1024;

export function composerKey(ws: Workspace) {
  return hash(ws.vault ? currentScope(ws).project : process.cwd());
}

export async function composerFolder(ws: Workspace, child: "composer" | "prompts" | "copied") {
  const state = ws.vault
    ? await privateFolder(ws)
    : await subdirectory(await directory(ws.home), "workspaces/chat");
  const path = await subdirectory(state, child);
  if ((await lstat(path)).mode & 0o077) throw new UserError("Expected a private draft directory.");
  return path;
}

// Where a copy goes when no clipboard takes it: one private file, replaced by the next copy.
export async function keepCopy(ws: Workspace, text: string) {
  const file = join(await composerFolder(ws, "copied"), "last.md");
  await replaceOwned(file, text);
  return file;
}

// Writers never reuse a name. An empty exit cannot erase another terminal's work.
export function saveDraft(ws: Workspace, id: string | undefined, input: Draft) {
  return withinSaveDeadline(writeDraft(ws, id, input));
}

export async function withinSaveDeadline(operation: Promise<boolean>) {
  const deadline = Promise.withResolvers<false>();
  const timer = setTimeout(() => deadline.resolve(false), 750);
  try {
    return await Promise.race([operation, deadline.promise]);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function writeDraft(ws: Workspace, id: string | undefined, input: Draft) {
  const text = safe.safeParse(input.text).data ?? "";
  const queued = Array.isArray(input.queued)
    ? input.queued.filter((item) => safe.safeParse(item).success)
    : safe.safeParse(input.queued).data;
  if (text || queued?.length) {
    const value = JSON.stringify({
      text,
      retryId: text ? input.retryId : undefined,
      queued,
      revision: queued?.length ? input.revision : undefined,
    });
    if (Buffer.byteLength(value) > limit) return false;
    const key = id ? `${composerKey(ws)}.${hash(id)}` : composerKey(ws);
    const name = `${key}-${Date.now()}-${randomUUID()}.json`;
    await replaceOwned(join(await composerFolder(ws, "composer"), name), value);
  }
  return text === input.text && queued?.length === input.queued?.length;
}

type Restoration = { saved?: Draft; broken?: string; elsewhere?: boolean };

export async function takeDraft(ws: Workspace, id?: string, project?: string): Promise<Restoration> {
  if (!(await statIfPresent(join(ws.state, "composer")))) return {};
  const path = await composerFolder(ws, "composer");
  const scope = composerKey(ws);
  const key = id ? `${scope}.${hash(id)}` : scope;
  const result: Restoration = {};
  // Serialize consumption, so a crash before unlink leaves the original, scoped name.
  return exclusive(path, async () => {
    const files = (await readdir(path)).sort();
    result.elsewhere =
      !id && files.some((name) => name.startsWith(`${scope}.`) && name.endsWith(".json"));
    for (const name of files) {
      const original = name.replace(/^\.reading-/, "");
      // Old claims lost their name. Only the unprojected folder can recover them.
      const orphan = !id && ws.vault && !project && /^\.reading-[\da-f-]{36}$/.test(name);
      if (
        !orphan &&
        !(
          original.endsWith(".json") &&
          (original.startsWith(`${key}-`) || (id && original.startsWith(`${hash(id)}-`)))
        )
      )
        continue;
      const file = join(path, name);
      try {
        result.saved = draft.parse(JSON.parse((await privateBytes(file, limit)).toString("utf8")));
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        await rename(file, join(path, `.broken-${randomUUID()}`));
        result.broken = name;
        continue;
      }
      await unlink(file);
      break;
    }
    return result;
  });
}
