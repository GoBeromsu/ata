import { lstatSync, realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { Workspace } from "./config.ts";
import { hash, relativeName, UserError } from "./safety.ts";

export type PathRules = {
  readonly allow?: readonly string[];
  readonly exclude?: readonly string[];
};
export type Scope = {
  readonly policy?: PathRules;
  readonly project?: PathRules;
  readonly host?: PathRules;
};

const grants = Symbol("trusted workspace restrictions");
type Scoped = Workspace & { readonly [grants]?: readonly (() => Scope)[] };

// Bind only on the trusted side of a request. A second binding can only narrow access.
export function withScope(ws: Scoped, scope: Scope | (() => Scope)): Workspace {
  const current = typeof scope === "function" ? scope : () => scope;
  const scoped: Scoped = { ...ws, [grants]: [...(ws[grants] ?? []), current] };
  return scoped;
}

// Compare the rules themselves, never the timestamps of the notes they protect.
export function accessRevision(ws: Scoped, revision: string) {
  const rules = (ws[grants] ?? []).map((current) => current());
  return rules.length ? hash(JSON.stringify([revision, rules])) : revision;
}

export function allowed(ws: Scoped, path: string) {
  if (!relativeName(path)) return false;
  const name = path.normalize("NFC");
  const matches = (root: string) => name === root || name.startsWith(`${root}/`);
  for (const current of ws[grants] ?? []) {
    const { policy, project, host } = current();
    for (const rules of [policy, project, host]) {
      if (!rules) continue;
      const { allow, exclude } = rules;
      if (
        allow &&
        !allow.includes(path) &&
        !allow.some((p) => matches(p.normalize("NFC")) && relativeName(p))
      )
        return false;
      if (
        exclude?.some((p) => {
          const key = p.normalize("NFC").toLowerCase();
          const lower = name.toLowerCase();
          return !relativeName(p) || lower === key || lower.startsWith(`${key}/`);
        })
      )
        return false;
    }
  }
  return true;
}

const markdown = (name: string) => /\.(md|markdown)$/i.test(name);
export function noteStamp(ws: Workspace, path: string, folders?: Set<string>) {
  if (markdown(path)) return fileStamp(ws, path, folders);
}
export function fileStamp(ws: Workspace, path: string, folders?: Set<string>) {
  if (!ws.vault || !allowed(ws, path)) return;
  const file = `${ws.vault}${sep}${path}`;
  if (file === ws.home || file.startsWith(ws.home + sep)) return;
  try {
    const target = folders ? dirname(file) : file;
    if (!folders?.has(target)) {
      if (realpathSync.native(target).normalize() !== target.normalize()) return;
      folders?.add(target);
    }
    const stat = lstatSync(file, { bigint: true });
    if (stat.isFile() && stat.nlink === 1n)
      return `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.mtimeNs}:${stat.size}`;
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
  }
}

export function requireNote(ws: Workspace, path: string) {
  const stamp = noteStamp(ws, path);
  if (!stamp) throw new UserError("Note not found or outside the authorized vault.");
  return stamp;
}

// Do not descend into hidden trees, links, or folders outside the vault.
export async function* inventory(ws: Workspace, signal?: AbortSignal) {
  const pending = [""];
  const folders = new Set<string>();
  while (pending.length) {
    signal?.throwIfAborted();
    const parent = pending.pop();
    if (parent === undefined) break;
    const folder = join(ws.vault, parent);
    if (!ws.vault || realpathSync.native(folder).normalize() !== folder.normalize())
      throw new UserError("Vault directory changed while scanning.");
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries) {
      signal?.throwIfAborted();
      const path = parent ? `${parent}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (relativeName(path) && join(ws.vault, path) !== ws.home) pending.push(path);
      } else if (markdown(path)) {
        yield { path, stamp: noteStamp(ws, path, folders) };
      }
    }
  }
}

export async function* markdownPaths(ws: Workspace, signal?: AbortSignal) {
  for await (const { path, stamp } of inventory(ws, signal)) if (stamp) yield path;
}
