import { join } from "node:path";
import { LineCounter, parse, YAMLParseError } from "yaml";
import { z } from "zod";
import { templateName, type Workspace } from "./config.ts";
import { hash, readBounded, relativeName, UserError } from "./safety.ts";
import { allowed, fileStamp } from "./scope.ts";

const kind = z.enum(["Text", "List", "Number", "Checkbox", "Date", "DateTime", "Tags"]);
const property = z.strictObject({
  required: z.boolean().default(false),
  allowed: z
    .array(z.union([z.string(), z.number(), z.boolean()]))
    .min(1)
    .optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  meaning: z.string().max(512).optional(),
});
const schema = z.strictObject({
  types: z.record(templateName, kind),
  templates: z.record(
    templateName,
    z.strictObject({
      folder: z.string().refine(relativeName),
      properties: z.record(templateName, property).default({}),
    }),
  ),
});
export type Rules = z.infer<typeof schema>;
export class RuleError extends UserError {}
const builtins = { aliases: "List", cssclasses: "List", tags: "Tags" } as const;
export type Finding = {
  path: string;
  property: string;
  value: unknown;
  rule: unknown;
  reason: string;
  unchecked: boolean;
};
function matches(type: z.infer<typeof kind>, v: unknown) {
  switch (type) {
    case "Text":
      return typeof v === "string";
    case "Checkbox":
      return typeof v === "boolean";
    case "Number":
      return typeof v === "number" && Number.isFinite(v);
    case "Date":
      return z.iso.date().safeParse(v).success;
    case "DateTime":
      return z.iso.datetime({ local: true, offset: true }).safeParse(v).success;
    case "List":
    case "Tags":
      return (
        Array.isArray(v) &&
        v.every((x) => typeof x === "string" && (type === "List" || /^[\p{L}\p{N}_/-]+$/u.test(x)))
      );
  }
}
export function diagnose(rules: Rules, path: string, meta: Record<string, unknown>, defaults = false) {
  const issues: Finding[] = [];
  function issue(property: string, rule: unknown, reason: string, unchecked = false) {
    issues.push({
      path,
      property,
      value: reason === "location" ? path : (meta[property] ?? null),
      rule,
      reason,
      unchecked,
    });
  }
  const key = meta.template;
  const binding =
    typeof key === "string" && Object.hasOwn(rules.templates, key) ? rules.templates[key] : undefined;
  if (!binding) issue("template", Object.keys(rules.templates), "unknown-template", true);
  else if (!defaults && !path.startsWith(`${binding.folder}/`))
    issue("path", binding.folder, "location");
  for (const [name, type] of Object.entries(rules.types)) {
    const rule = binding?.properties[name];
    const value = meta[name];
    if (
      value == null ||
      (typeof value === "string" && !value.trim()) ||
      (Array.isArray(value) && !value.length)
    ) {
      if (rule?.required && !defaults) issue(name, rule, "required");
      if (value == null || value === "") continue;
    }
    if (!matches(type, value)) issue(name, type, "type");
    else if (
      rule &&
      ((rule.allowed &&
        !(Array.isArray(value) ? value : [value]).every((v) => rule.allowed?.includes(v))) ||
        (typeof value === "number" &&
          (value < (rule.min ?? -Infinity) || value > (rule.max ?? Infinity))))
    )
      issue(name, rule, "range");
  }
  return issues;
}
export async function loadRules(ws: Workspace) {
  const config = ws.config.knowledge;
  if (!config) return;
  const stamps = new Map<string, string>();
  async function source(path: string) {
    const stamp = fileStamp(ws, path);
    if (!stamp)
      throw new RuleError(
        `Check ${allowed(ws, path) ? path : "config.yaml: knowledge"}: inaccessible or unsafe file.`,
      );
    stamps.set(path, stamp);
    const bytes = await readBounded(join(ws.vault, path), 262144);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  const raw = await source(config.rules);
  const lineCounter = new LineCounter();
  let document: unknown;
  try {
    document = parse(raw, { lineCounter, maxAliasCount: 0, prettyErrors: false });
  } catch (error) {
    if (error instanceof YAMLParseError) {
      const { line, col } = lineCounter.linePos(error.pos[0]);
      throw new RuleError(`Check ${config.rules}:${line}:${col}: invalid YAML.`);
    }
    throw new RuleError(`Check ${config.rules}: invalid rule document.`);
  }
  const parsed = schema.safeParse(document);
  if (!parsed.success) {
    const keys = parsed.error.issues[0]?.path.filter((part) => templateName.safeParse(part).success);
    throw new RuleError(`Check ${config.rules}: ${keys?.join(".") || "schema"}.`);
  }
  const rules = parsed.data;
  for (const [key, type] of Object.entries(builtins)) {
    if (rules.types[key] && rules.types[key] !== type)
      throw new RuleError(`Check ${config.rules}: types.${key} must be ${type}.`);
    rules.types[key] = type;
  }
  const seen = new Set<string>();
  const bodies: Record<string, string> = {};
  for (const [key, item] of Object.entries(rules.templates)) {
    const canonical = key.normalize().toLowerCase();
    if (
      seen.has(canonical) ||
      item.folder === config.directory ||
      item.folder.startsWith(`${config.directory}/`)
    )
      throw new RuleError(`Check ${config.rules}: templates.${key}.folder (ambiguous mapping).`);
    seen.add(canonical);
    for (const [name, rule] of Object.entries(item.properties)) {
      const type = rules.types[name];
      if (
        !type ||
        ((rule.min !== undefined || rule.max !== undefined) && type !== "Number") ||
        (rule.min ?? -Infinity) > (rule.max ?? Infinity) ||
        rule.allowed?.some((v) => !matches(type, type === "List" || type === "Tags" ? [v] : v))
      )
        throw new RuleError(
          `Check ${config.rules}: templates.${key}.properties.${name} (invalid constraint).`,
        );
    }
    bodies[key] = await source(`${config.directory}/${key}.md`);
  }
  const key = JSON.stringify(config);
  function check() {
    if (key !== JSON.stringify(ws.config.knowledge))
      throw new UserError("Knowledge configuration changed.");
    for (const [path, stamp] of stamps)
      if (fileStamp(ws, path) !== stamp) throw new UserError("Rule or template changed.");
  }
  check();
  return { rules, bodies, digest: hash(JSON.stringify([config, raw, bodies])), check };
}
