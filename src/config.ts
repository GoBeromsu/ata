import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import Mustache from "mustache";
import { parse, parseDocument } from "yaml";
import { z } from "zod";
import { type Appearance, saveAppearance } from "./language.ts";
import {
  directory,
  exclusive,
  hash,
  publish,
  readBounded,
  relativeName,
  replaceOwned,
  statIfPresent,
  subdirectory,
  UserError,
} from "./safety.ts";
import type { Effort } from "./senpi.ts";

const field = z.union([
  z.string().max(512),
  z.number(),
  z.boolean(),
  z.array(z.string().max(128)).max(60),
]);
export const reserved = [
  "title",
  "tags",
  "source",
  "captured",
  "snapshot",
  "ata_id",
  "sha256",
  "template",
  "previous_sha256",
  "resolved_url",
  "media_type",
  "content_sha256",
];
const fieldKey = z
  .string()
  .regex(/^[\p{L}][\p{L}\p{N}_-]{0,63}$/u)
  .refine((k) => !reserved.includes(k) && !Object.hasOwn(Object.prototype, k), "Reserved field");
export const extraFields = z.record(fieldKey, field);
export const templateName = z
  .string()
  .regex(/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,48}$/u)
  .refine((k) => !Object.hasOwn(Object.prototype, k));
const template = z
  .strictObject({
    folder: z.string().refine(relativeName, "Use a relative, visible folder"),
    tags: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(80)
          .regex(/^[\p{L}\p{N}_/-]+$/u),
      )
      .max(40)
      .default([]),
    fields: extraFields.default({}),
    body: z.string().min(1).max(16384),
  })
  .superRefine(({ body }, ctx) => {
    try {
      const names = ["title", "content", "reflection", "source", "captured", "snapshot"];
      const parsed = Mustache.parse(body);
      if (
        !parsed.every(([kind, name]) => kind === "text" || (kind === "name" && names.includes(name))) ||
        !parsed.some(([kind, name]) => kind === "name" && name === "content")
      )
        throw new Error();
    } catch {
      ctx.addIssue({
        code: "custom",
        path: ["body"],
        message: "Use {{content}} and supported plain fields only",
      });
    }
  });
export const modelName = z
  .string()
  .max(180)
  .regex(/^[\w.-]+\/[\w:/.-]+$/);
// Weakest first. The type keeps the names equal to Senpi's.
export const effortName = z.enum({
  off: "off",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
  persistent: "persistent",
} satisfies { [Level in Effort]: Level });
export const configSchema = z
  .strictObject({
    version: z.literal(1),
    vault: z.string().min(1).optional(),
    knowledge: z
      .strictObject({
        directory: z.string().refine(relativeName),
        rules: z
          .string()
          .regex(/\.ya?ml$/i)
          .refine(relativeName),
      })
      .optional(),
    model: modelName.optional(),
    effort: effortName.optional(),
    defaultTemplate: templateName,
    templates: z.record(templateName, template),
    limits: z
      .strictObject({
        seconds: z.number().int().min(2).max(600).default(90),
        turns: z.number().int().min(1).max(12).default(5),
        results: z.number().int().min(1).max(12).default(5),
      })
      .prefault({}),
  })
  .refine((c) => Object.hasOwn(c.templates, c.defaultTemplate), {
    path: ["defaultTemplate"],
    message: "Unknown template",
  });

export type Config = z.infer<typeof configSchema>;
export type Workspace = {
  home: string;
  vault: string;
  state: string;
  config: Config;
};
export type Location = { home?: string; vault?: string; model?: string };

export function homePath(options: Location = {}) {
  return resolve(options.home ?? process.env.ATA_HOME ?? join(homedir(), ".ata"));
}

export const defaultFile = (name: string) =>
  readFile(new URL(`../defaults/${name}`, import.meta.url), "utf8");
export async function optionalText(path: string, limit = 65_536) {
  if (!(await statIfPresent(path))) return;
  return (await readBounded(path, limit)).toString("utf8");
}

export function parseConfig(source: string): Config {
  let raw: unknown;
  try {
    raw = parse(source, { maxAliasCount: 0, prettyErrors: false });
  } catch {
    throw new UserError("config.yaml is invalid YAML. Check indentation and duplicate keys.");
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new UserError(
      `Invalid config.yaml • ${issue?.path.join(".") || "schema"} (v1). Check the example in defaults/config.yaml.`,
    );
  }
  return parsed.data;
}

export async function configText(home: string) {
  return (await optionalText(join(home, "config.yaml"))) ?? (await defaultFile("config.yaml"));
}

async function profileRoot(options: Location) {
  const home = homePath(options);
  if (await statIfPresent(home)) return realpath(home);
  const parent = dirname(home);
  return (await statIfPresent(parent))
    ? resolve(await realpath(parent), home.slice(parent.length + 1))
    : home;
}
async function settings(options: Location) {
  const home = await profileRoot(options);
  const config = parseConfig(await configText(home));
  if (options.model) {
    if (!modelName.safeParse(options.model).success)
      throw new UserError("Use provider/model for --model.");
    config.model = options.model;
  }
  return { home, config };
}

export async function conversationOnly(options: Location): Promise<Workspace> {
  const { home, config } = await settings(options);
  return { home, config, vault: "", state: join(home, "workspaces", "chat") };
}

export async function resolveWorkspace(
  options: Location,
  currentFolder?: string,
): Promise<Workspace | undefined> {
  const { home, config } = await settings(options);
  const chosen = options.vault || process.env.ATA_VAULT;
  const saved = config.vault && resolve(home, config.vault);
  const requested = chosen ? resolve(chosen) : saved || currentFolder;
  if (!requested) return;
  const vault = await realpath(requested).catch(() => undefined);
  if (!vault || !(await stat(vault)).isDirectory())
    throw new UserError("Folder not found. Check --vault or use ata init <folder>.");
  const root = await realpath(home).catch(() => home);
  const inferred = !chosen && !saved;
  if (
    inferred &&
    (vault === dirname(vault) || vault === (await realpath(homedir()).catch(() => homedir())))
  )
    return;
  if (vault === root || vault.startsWith(root + sep) || root.startsWith(vault + sep)) {
    if (inferred) return;
    throw new UserError("Keep your Ataraxia profile outside your vault.");
  }
  if (config.knowledge && (!saved || vault !== (await realpath(saved).catch(() => undefined))))
    delete config.knowledge;
  const state = join(home, "workspaces", hash(vault).slice(0, 24));
  return { home, config, vault, state };
}

export async function workspace(options: Location = {}, currentFolder?: string): Promise<Workspace> {
  const ws = await resolveWorkspace(options, currentFolder);
  if (!ws) throw new UserError("Choose a folder with --vault <folder> or ata init <folder>.");
  return ws;
}

export async function updateSetting(
  home: string,
  change: { vault?: string; model?: string; effort?: Effort } | { appearance: Appearance },
) {
  if ("appearance" in change) return saveAppearance(home, change.appearance);
  await directory(home);
  const file = join(home, "config.yaml");
  await exclusive(file, async () => {
    const original = await configText(home);
    const previous = parseConfig(original);
    const doc = parseDocument(original);
    if (change.vault !== undefined) {
      const saved = previous.vault
        ? await realpath(resolve(home, previous.vault)).catch(() => undefined)
        : undefined;
      if (previous.knowledge && saved !== change.vault) doc.delete("knowledge");
      doc.set("vault", change.vault);
    }
    if (change.model) {
      if (!modelName.safeParse(change.model).success)
        throw new UserError("Use ata model provider/id or ata model off.");
      doc.set("model", change.model);
    } else if ("model" in change) doc.delete("model");
    if (change.effort) doc.set("effort", change.effort);
    const next = doc.toString();
    parseConfig(next);
    await replaceOwned(file, next);
  });
}

export async function initialize(options: Location & { vault: string }) {
  const home = await profileRoot(options);
  const vault = await directory(resolve(options.vault));
  const root = await realpath(home).catch(() => home);
  if (vault === root || vault.startsWith(root + sep) || root.startsWith(vault + sep))
    throw new UserError("Keep your Ataraxia profile separate from your vault.");
  await directory(home);
  await subdirectory(home, "skills");
  for (const name of [
    "SOUL.md",
    "USER.md",
    "skills/ask.md",
    "skills/compose.md",
    "skills/verify.md",
    "skills/research.md",
  ]) {
    await publish(join(home, name), await defaultFile(name));
  }
  await updateSetting(home, { vault });
  const ws = await workspace({ ...options, vault });
  await directory(ws.state);
  await publish(join(ws.state, "MEMORY.md"), await defaultFile("MEMORY.md"));
  return ws;
}
