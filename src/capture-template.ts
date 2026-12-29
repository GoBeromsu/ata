import { parse } from "yaml";
import type { CaptureOptions } from "./capture.ts";
import { extraFields, templateName, type Workspace } from "./config.ts";
import { type CapturePolicy, Unconfirmed } from "./policy.ts";
import { UserError } from "./safety.ts";

export function render(
  pattern: string,
  values: Record<string, string>,
  mapped: boolean,
  templatePath?: string,
) {
  const warnings = new Set<string>();
  const used = new Set<string>();
  const expand = (text: string) =>
    text.replace(/\{\{([^{}]*)\}\}/g, (match, key: string) => {
      const token = key.trim();
      if (!Object.hasOwn(values, token)) {
        warnings.add("Unsupported placeholder left literal.");
        return match;
      }
      used.add(token);
      return values[token] ?? "";
    });
  const header = mapped ? /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(pattern) : null;
  const defaults: Record<string, unknown> = {};
  if (mapped && /^---\s*(?:\n|$)/.test(pattern)) {
    const location = templatePath ? `${templatePath}: ` : "";
    if (!header) throw new Unconfirmed(`${location}Unclosed template frontmatter.`);
    try {
      const fields: unknown = parse(header[1] ?? "", { maxAliasCount: 0, prettyErrors: false });
      if (!fields || typeof fields !== "object" || Array.isArray(fields))
        throw new Unconfirmed("Invalid mapping.");
      for (const [key, value] of Object.entries(fields)) {
        if (templatePath && value === null) continue;
        if (templatePath && key === "tags") {
          if (!Array.isArray(value) || !value.every((v) => typeof v === "string"))
            throw new Unconfirmed("Invalid tags.");
          defaults.tags = value;
          continue;
        }
        if (["title", "tags", "source_url"].includes(key)) continue;
        const parsed = extraFields.safeParse({
          [key]: typeof value === "string" ? expand(value) : value,
        });
        if (!parsed.success) throw new Unconfirmed("Unsupported template field.");
        Object.assign(defaults, parsed.data);
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      throw new Unconfirmed(`${location}Malformed template frontmatter.`);
    }
    used.clear();
  }
  let body = expand(pattern.slice(header?.[0].length ?? 0));
  if (!used.has("content") && !used.has("defuddle_content")) {
    warnings.add("Source appended.");
    body += `\n\n## Source\n${values.content}`;
  }
  if (values.reflection && !used.has("reflection")) {
    warnings.add("Reflection appended.");
    body += `\n\n## Reflection\n${values.reflection}`;
  }
  return { body, defaults, warnings: [...warnings] };
}

export function select(ws: Workspace, options: CaptureOptions, policy: CapturePolicy) {
  const templates = policy?.templates ?? ws.config.templates;
  const matches = Object.keys(templates).filter(
    (key) => !options.fields?.type || policy?.templates[key]?.type === options.fields.type,
  );
  const key =
    options.template ??
    (policy ? (matches.length === 1 ? matches[0] : undefined) : ws.config.defaultTemplate);
  if (key && !templateName.safeParse(key).success) throw new UserError("Unsafe template name.");
  const template = key && Object.hasOwn(templates, key) ? templates[key] : undefined;
  if (!template && !policy) throw new UserError("Unknown template. See templates in config.yaml.");
  return { key, template };
}
