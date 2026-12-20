#!/usr/bin/env node
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import chalk from "chalk";
import { Command, CommanderError } from "commander";
import { capture, provenance, type Source, textSource } from "./capture.ts";
import {
  homePath,
  initialize,
  type Location,
  settings,
  updateSetting,
  type Workspace,
  workspace,
} from "./config.ts";
import { decide, interview, interviewText, pending, profileText, propose, revise } from "./profile.ts";
import { explain, readBounded, redact, UserError } from "./safety.ts";
import type { Usage } from "./senpi.ts";
import type { Answer } from "./tasks.ts";
import { buildIndex, citation, type Evidence, MAX_NOTE, passage, readNote } from "./vault.ts";
import { version } from "./version.ts";

const command = new Command()
  .name("ata")
  .version(version)
  .description("A personal research agent for Markdown. Run ata to open the terminal workspace.")
  .option("--home <dir>", "profile and task directory (ATA_HOME)")
  .option("--vault <dir>", "Markdown folder for this command (ATA_VAULT)")
  .option("--model <provider/id>", "synthesize with this Senpi model for one command")
  .option("--local", "disable model synthesis for this command")
  .option("--json", "machine-readable output")
  .option("--lang <locale>", "terminal interface language, ko or en")
  .showSuggestionAfterError(false)
  .exitOverride()
  .configureOutput({ writeErr: () => {} });
const flags = () => command.opts<Location & { json?: boolean; local?: boolean; lang?: string }>();
const controller = new AbortController();
const { signal } = controller;
const cancel = () => controller.abort();

async function selected(): Promise<Workspace> {
  const ws = await workspace(flags());
  if (flags().local) delete ws.config.model;
  return ws;
}
function json(data: unknown) {
  return JSON.stringify(data, (_key, value) => (typeof value === "string" ? redact(value) : value));
}
function print(data: unknown, lines: string | string[]) {
  const message = Array.isArray(lines) ? lines.join("\n") : lines;
  process.stdout.write(`${flags().json ? json(data) : message}\n`);
}
function evidence(items: Evidence[]) {
  return items
    .map((item, i) =>
      [
        `${chalk.cyan(`[${i + 1}]`)} ${chalk.bold(redact(item.title))}`,
        redact(item.text),
        chalk.dim(redact(citation(item))),
      ].join("\n"),
    )
    .join("\n\n");
}
function usage(u?: Usage) {
  if (!u) return "";
  return chalk.dim(
    `${u.input} in · ${u.output} out · cache ${u.cacheRead} read / ${u.cacheWrite} write · ${u.cost === undefined ? "cost unknown" : `$${u.cost.toFixed(5)}`}`,
  );
}
function answer({ job, summary, items, notices }: Answer) {
  print(
    { job, summary, items, notices },
    [
      summary ? `${summary}\n` : "",
      evidence(items),
      ...notices.map((s) => chalk.yellow(s)),
      usage(job.usage),
      chalk.dim(`${job.mode} · ${job.id} · ${job.status}`),
    ].filter(Boolean),
  );
}
function integer(raw: string | undefined, fallback: number, maximum: number) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > maximum)
    throw new UserError(`Choose a number from 1 to ${maximum}.`);
  return n;
}
function deadline(ws: Workspace) {
  return AbortSignal.any([signal, AbortSignal.timeout(ws.config.limits.seconds * 1000)]);
}
function interactive() {
  if (!process.stdin.isTTY || !process.stdout.isTTY || flags().json)
    throw new UserError("This command needs an interactive terminal.");
}

command
  .command("init <folder>")
  .description("Choose or create a vault and install editable profile defaults")
  .action(async (folder: string) => {
    const ws = await initialize({ ...flags(), vault: folder });
    print({ vault: ws.vault, home: ws.home, state: ws.state }, [
      chalk.cyan("Ready"),
      redact(ws.vault),
      `Profile  ${redact(ws.home)}`,
      "Open with ata. Personalize with ata interview.",
    ]);
  });

command
  .command("doctor")
  .description("Check configuration and readable Markdown without a model request")
  .action(async () => {
    const ws = await selected();
    const { notes, skipped, limited } = await buildIndex(ws, deadline(ws));
    const writable = await access(ws.vault, constants.W_OK).then(
      () => true,
      () => false,
    );
    const info = {
      version,
      node: process.version,
      home: ws.home,
      vault: ws.vault,
      state: ws.state,
      model: ws.config.model ?? "local excerpts",
      notes,
      skipped,
      limited,
      writable,
      templates: Object.keys(ws.config.templates),
    };
    print(
      info,
      Object.entries(info).map(([key, value]) => chalk.cyan(key.padEnd(12)) + redact(String(value))),
    );
  });

command
  .command("search <query...>")
  .description("Rank local passages with line numbers")
  .option("-n, --limit <number>", "maximum notes, 1–12")
  .action(async (words: string[], opts: { limit?: string }) => {
    const ws = await selected();
    const index = await buildIndex(ws, deadline(ws));
    const items = index.search(words.join(" "), integer(opts.limit, ws.config.limits.results, 12));
    const { notes, skipped, limited } = index;
    print({ items, notes, skipped, limited }, [
      evidence(items) || "No matching evidence.",
      chalk.dim(`${notes} notes · ${skipped} skipped${limited ? " · index limit reached" : ""}`),
    ]);
  });
command
  .command("read <path>")
  .description("Read a visible vault-relative Markdown path")
  .option("--line <line>", "start at this line")
  .option("--count <number>", "up to 200 lines")
  .action(async (path: string, opts: { line?: string; count?: string }) => {
    const note = await readNote(await selected(), path);
    const result = passage(note, integer(opts.line, 1, note.lines.length), integer(opts.count, 60, 200));
    print(result, [chalk.cyan(redact(citation(result))), result.text]);
  });

for (const [mode, description] of [
  ["ask", "Answer from the selected Markdown folder"],
  ["compose", "Draft from matching passages"],
  ["verify", "Check a claim against the vault"],
  ["research", "Look up a public topic or URL without saving it"],
] as const) {
  command
    .command(`${mode} <query...>`)
    .description(description)
    .action(async (words: string[]) => {
      const { runTask } = await import("./tasks.ts");
      answer(await runTask(await selected(), mode, words.join(" "), { signal }));
    });
}

async function fromStdin() {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > MAX_NOTE) throw new UserError("Keep the source under 2 MiB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

type CaptureFlags = {
  text?: string;
  file?: string;
  stdin?: boolean;
  source?: string;
  template?: string;
  reflection?: string;
  fields?: string;
};
command
  .command("capture <title-or-url>")
  .description("Archive an article or an explicitly supplied text source")
  .option("--text <text>", "original Markdown or plain text")
  .option("--file <file>", "original UTF-8 file")
  .option("--stdin", "read original UTF-8 bytes from standard input")
  .option("--source <url>", "original URL for supplied text")
  .option("--template <name>", "configured note template")
  .option("--reflection <text>", "personal interpretation, separate from the source")
  .option("--fields <json>", "additional metadata as a JSON object")
  .action(async (title: string, opts: CaptureFlags) => {
    const ws = await selected();
    const budget = deadline(ws);
    const inputs = [opts.file, opts.text, opts.stdin].filter((v) => v !== undefined);
    let src: Source;
    if (inputs.length === 1) {
      if (opts.text !== undefined) src = textSource(title, opts.text, opts.source);
      else {
        const bytes = opts.file ? await readBounded(opts.file, MAX_NOTE) : await fromStdin();
        try {
          const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          src = { ...textSource(title, content, opts.source), raw: bytes };
        } catch {
          throw new UserError("Provide a UTF-8 text source.");
        }
      }
    } else if (!inputs.length && !opts.source && /^https?:\/\//i.test(title)) {
      const { article } = await import("./research.ts");
      src = await article(title, budget);
    } else
      throw new UserError("Choose an article URL, or a title and one of --stdin, --file and --text.");
    let fields: Record<string, unknown> | undefined;
    if (opts.fields) {
      try {
        fields = JSON.parse(opts.fields);
      } catch {
        throw new UserError("Use a JSON object for --fields.");
      }
    }
    const result = await capture(
      ws,
      src,
      { template: opts.template, reflection: opts.reflection, fields },
      budget,
    );
    print(result, [
      chalk.cyan(result.created ? "Saved" : "Already saved"),
      redact(result.path),
      chalk.dim(result.snapshot),
    ]);
  });

command
  .command("provenance <path>")
  .description("Inspect original URLs and verify every archived version")
  .action(async (path: string) => {
    const ws = await selected();
    const info = await provenance(ws, path, deadline(ws));
    print(info, [
      info.title,
      info.source ?? "Local source",
      ...(info.history?.map(
        (v) => `${v.valid ? "✓" : "!"} ${v.captured}  ${redact(v.path)}\n  ${v.sha256}`,
      ) ?? [`File SHA-256  ${info.sha256}`]),
    ]);
    if (info.history?.some((v) => !v.valid)) process.exitCode = 1;
  });

command
  .command("history")
  .description("Inspect recent work and provider metrics")
  .option("-n, --limit <n>", "entries, up to 100")
  .action(async (opts: { limit?: string }) => {
    const { history } = await import("./tasks.ts");
    const rows = await history(await selected(), integer(opts.limit, 20, 100), signal);
    print(
      rows,
      rows.length
        ? rows.map(
            (row) => `${row.id}  ${row.status} · ${row.mode} · ${redact(row.query)} ${usage(row.usage)}`,
          )
        : "No work recorded yet.",
    );
  });
command
  .command("resume [id]")
  .description("Retry interrupted read-only work. A model request may incur cost.")
  .action(async (id?: string) => {
    const { resume } = await import("./tasks.ts");
    answer(await resume(await selected(), id, { signal }));
  });

command
  .command("login [provider]")
  .description("Sign in using Senpi's native credential store")
  .option("--api-key", "prompt for a masked API key instead of OAuth")
  .action(async (provider: string | undefined, opts: { apiKey?: boolean }) => {
    interactive();
    const { login } = await import("./senpi.ts");
    const result = await login(
      provider ?? (opts.apiKey ? "openai" : "chatgpt-subscription"),
      !!opts.apiKey,
      signal,
    );
    print(result, `Signed in to ${result.provider}. Choose a model with ata models and ata model.`);
  });
command
  .command("models [provider]")
  .description("List available Senpi provider/model IDs")
  .action(async (provider?: string) => {
    const { models } = await import("./senpi.ts");
    const list = await models(provider, signal);
    print(
      list,
      list.length
        ? list.map(redact)
        : "No matching models. Use ata login or configure Senpi models.json.",
    );
  });
command
  .command("model [id]")
  .description("Show the selected model, choose provider/model, or disable with off")
  .action(async (id?: string) => {
    const { home, config } = await settings(flags());
    if (id) await updateSetting(home, "model", id === "off" ? undefined : id);
    const model = id ?? config.model ?? "off";
    print({ model }, `Model · ${model}`);
  });

command
  .command("interview")
  .description("Review and approve changes to explicit preferences")
  .action(async () => {
    interactive();
    const ws = await selected();
    const { input, confirm } = await import("@inquirer/prompts");
    const answers: string[] = [];
    for (const q of interview)
      answers.push(await input({ message: `${q.question} (${q.hint})` }, { signal }));
    if (!answers.some((a) => a.trim())) return print({ changed: false }, "No changes.");
    const addition = interviewText(answers);
    process.stdout.write(`\n${addition}\n\n`);
    const save = await confirm(
      { message: "Append these preferences to USER.md?", default: false },
      { signal },
    );
    if (save) await revise(ws, "USER.md", addition);
    print({ changed: save }, save ? "Saved. Undo with ata preferences --undo." : "No changes.");
  });
command
  .command("preferences")
  .description("Show or undo an approved USER.md addition")
  .option("--undo")
  .action(async (opts: { undo?: boolean }) => {
    const ws = await selected();
    const content = opts.undo ? await revise(ws, "USER.md") : await profileText(ws, "USER.md");
    print({ content }, redact(content));
  });
command
  .command("memory [action] [value...]")
  .description("show, list, propose <text>, approve <id>, reject <id> or undo")
  .action(async (action = "show", parts: string[] = []) => {
    const ws = await selected();
    const value = parts.join(" ");
    if (action === "propose") {
      const id = await propose(ws, value);
      return print({ id }, `Pending · ${id}\nReview with ata memory list.`);
    }
    if (action === "list") {
      const rows = await pending(ws);
      return print(
        rows,
        rows.length ? rows.map((p) => `${p.id}  ${redact(p.text ?? "")}`) : "No pending proposals.",
      );
    }
    if (action === "approve" || action === "reject") {
      await decide(ws, value, action === "approve");
      return print(
        { action, id: value },
        action === "approve" ? "Approved. Undo with ata memory undo." : "Rejected.",
      );
    }
    if (!["show", "undo"].includes(action))
      throw new UserError("Use ata memory --help to see available actions.");
    const content =
      action === "undo" ? await revise(ws, "MEMORY.md") : await profileText(ws, "MEMORY.md");
    print({ content }, redact(content));
  });

command
  .command("mcp")
  .description("Serve read-only search and read on MCP stdio")
  .option("--allow-research", "allow explicit public lookups")
  .option("--allow-capture <draft.json>", "allow capture of one pre-approved draft")
  .action(async (opts: { allowResearch?: boolean; allowCapture?: string }) => {
    const { serveMcp } = await import("./mcp.ts");
    await serveMcp(await selected(), opts, signal);
  });

command
  .command("update")
  .description("Install the latest verified stable release into this global npm prefix")
  .option("--check", "check for a stable release without installing")
  .option("--status", "show the local automatic update preference")
  .option("--enable", "opt into automatic stable updates on terminal launch")
  .option("--disable", "disable automatic updates")
  .action(async (opts: Record<string, boolean>) => {
    const { update } = await import("./update.ts");
    const modes = (["enable", "disable", "check", "status"] as const).filter((k) => opts[k]);
    if (modes.length > 1) throw new UserError("Choose one update option.");
    const result = await update(homePath(flags()), modes[0] ?? "install", signal, (v) => {
      if (!flags().json) process.stderr.write(`Installing Ata ${v} with npm…\n`);
    });
    print(result, result.message);
  });

async function openTerminal(demo = false) {
  interactive();
  if (!demo && !flags().local) {
    const { automaticUpdate } = await import("./update.ts");
    try {
      const message = await automaticUpdate(homePath(flags()), signal);
      if (message) return print({ message }, message);
    } catch (error) {
      if (signal.aborted) throw error;
      process.stderr.write(`Update skipped · ${explain(error)}\n`);
    }
  }
  const { terminal } = await import("./terminal/app.ts");
  await terminal({ ...flags(), demo }, signal);
}
command
  .command("demo")
  .description("Explore a disposable bilingual sample vault")
  .action(() => openTerminal(true));
command.action(async () => {
  if (!process.stdin.isTTY || !process.stdout.isTTY || flags().json) return command.outputHelp();
  await openTerminal();
});

process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") cancel();
  else process.exitCode = 1;
});
try {
  if (process.versions.bun || Number(process.versions.node.split(".")[0]) < 24)
    throw new UserError("Run Ata with Node.js 24.15+.");
  await command.parseAsync();
} catch (error) {
  if (!(error instanceof CommanderError && !error.exitCode)) {
    const message =
      error instanceof CommanderError ? "Invalid arguments. Run ata --help for usage." : explain(error);
    process.stderr.write(`${flags().json ? json({ error: message }) : chalk.red(message)}\n`);
    process.exitCode = signal.aborted ? 130 : 1;
  }
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
}
