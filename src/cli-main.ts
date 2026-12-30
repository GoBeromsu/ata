import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import { addAbortSignal } from "node:stream";
import chalk from "chalk";
import { Command, CommanderError } from "commander";
import { capture, provenance, type Source, textSource } from "./capture.ts";
import type { Chat } from "./chat.ts";
import {
  collect,
  commandPath,
  type GitFlags,
  git,
  jsonObject,
  projectCommands,
  registerKnowledge,
  type SuppliedText,
  skillCommands,
  withGit,
} from "./cli-knowledge.ts";
import { failure, openKnowledge, openSearch, searchMode, searchModes, withSkills } from "./commands.ts";
import {
  conversationOnly,
  homePath,
  initialize,
  type Location,
  resolveWorkspace,
  updateSetting,
  type Workspace,
  workspace,
} from "./config.ts";
import type { Grants } from "./mcp.ts";
import { decide, interview, interviewText, pending, profileText, propose, revise } from "./profile.ts";
import { explain, readBounded, redact, UserError } from "./safety.ts";
import type { Usage } from "./senpi.ts";
import type { Answer } from "./tasks.ts";
import { buildIndex, citation, type Evidence, MAX_NOTE, passage, readNote } from "./vault.ts";
import { version } from "./version.ts";

const command = new Command()
  .name(basename(process.argv[1] ?? "") === "ataraxia" ? "ataraxia" : "ata")
  .version(version, "-V")
  .version(version, "-v, --version")
  .description("Ataraxia · Talk, research and revisit your Markdown notes.")
  .option("-p, --print [question]", "ask once from text or stdin")
  .option("-c, --continue", "continue the latest conversation in this folder")
  .option("-r, --resume [id]", "choose a conversation or resume one by ID")
  .option("--home <dir>", "profile and task directory (ATA_HOME)")
  .option("--vault <dir>", "Markdown folder for this command (ATA_VAULT)")
  .option("--model <provider/id>", "use this Senpi model for one session")
  .option("--local", "disable model synthesis for this command")
  .option("--project <name>", "limit this command to a saved project")
  .option("--no-project", "ignore the project paired with this folder")
  .option("--skill <name>", "apply an approved skill to this answer, repeatable", collect)
  .option("--json", "machine-readable output")
  .option("--lang <locale>", "interface language, en (default) or ko")
  .showSuggestionAfterError(false)
  .exitOverride()
  .configureOutput({ writeErr: () => {} });
command.options.find(({ short }) => short === "-V")?.hideHelp();
type Flags = Location & {
  json?: boolean;
  local?: boolean;
  project?: string | boolean;
  skill?: string[];
  lang?: string;
  print?: string | boolean;
  continue?: boolean;
  resume?: string | boolean;
};
const flags = () => command.opts<Flags>();
const koreanUI = () => (flags().lang ?? process.env.ATA_LANG ?? "en").toLowerCase().startsWith("ko");
command.hook("preAction", (_, action) => {
  const { print, continue: again, resume } = flags();
  const count = [print, again, resume].filter((v) => v !== undefined).length;
  if (count > 1 || (count && action !== command))
    throw new UserError("Use -p, -c or -r on its own, without a subcommand.");
  const { project, skill } = flags();
  const name = commandPath(action, command);
  const asks = action === command && print !== undefined;
  if (typeof project === "string" && action !== command && !projectCommands.has(name))
    throw new UserError("--project does not apply to this command.");
  if (skill && !asks && !skillCommands.has(name))
    throw new UserError("--skill applies to -p, ask, compose, verify and research.");
});
const controller = new AbortController();
const { signal } = controller;
const cancel = () => controller.abort();
// The lock library's exit hook re-raises an unobserved HUP, overriding nohup's
// inherited ignore. A redirected one-shot answer must not cancel on hangup.
const ignoreHangup = () => {};

async function selected(): Promise<Workspace> {
  const ws = await workspace(flags(), process.cwd());
  if (flags().local) delete ws.config.model;
  return ws;
}
// follow also accepts the project paired with the current folder. Commands that write do not.
function limited(ws: Workspace, follow = false) {
  const { project } = flags();
  return openKnowledge(ws, {
    project: typeof project === "string" ? project : undefined,
    folder: follow && project !== false ? process.cwd() : undefined,
  });
}
const scoped = async (follow = false) => limited(await selected(), follow);
function skilled(ws: Workspace) {
  const names = flags().skill;
  if (!names) return ws;
  if (!ws.config.model)
    throw new UserError("Skills guide a model. Choose one with --model and omit --local.");
  return withSkills(ws, names);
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
function answer({ job, summary, items, notices, claims }: Answer) {
  if (flags().print !== undefined && !flags().json) {
    const sources = (summary ? items : items.slice(0, 1)).map(
      (item, i) => `[${i + 1}] ${redact(item.title)}`,
    );
    const excerpt = !summary && items[0] ? redact(items[0].text) : "";
    return print(
      undefined,
      [
        summary ? redact(summary) : "",
        ...sources,
        excerpt,
        ...notices.filter((n) => !n.startsWith("Source excerpts")),
      ].filter(Boolean),
    );
  }
  print(
    { job, summary, items, notices, claims },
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
  .commandsGroup("Workspace")
  .command("init <folder>")
  .description("Save a default folder and editable profile")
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
  .description("Check the folder and profile locally")
  .action(async () => {
    const { ws } = await scoped();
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
  .commandsGroup("Find and use evidence")
  .command("search <query...>")
  .description("Rank local passages with line numbers")
  .option("-n, --limit <number>", "maximum notes, 1–12")
  .option("--mode <mode>", `${searchModes.join(", ")}; hybrid by default`)
  .option("--embedding", "let hybrid also use your configured local embedding server")
  .action(async (words: string[], opts: { limit?: string; mode?: string; embedding?: boolean }) => {
    const mode = searchMode(opts.mode ?? "hybrid");
    const access = await scoped(true);
    const { ws } = access;
    const search = openSearch(access, { embedding: opts.embedding, local: flags().local });
    const limit = integer(opts.limit, ws.config.limits.results, 12);
    const result = await search(words.join(" "), { mode, limit, signal: deadline(ws) });
    const { items, notes, skipped, limited, methods, project } = result;
    print(result, [
      evidence(items) || "No matching evidence.",
      chalk.dim(
        `${notes} notes · ${skipped} skipped${limited ? " · incomplete" : ""} · ${methods.join(" + ")}${project ? ` · ${redact(project)}` : ""}`,
      ),
    ]);
  });
command
  .command("read <path>")
  .description("Read a Markdown file by relative path")
  .option("--line <line>", "start at this line")
  .option("--count <number>", "up to 200 lines")
  .action(async (path: string, opts: { line?: string; count?: string }) => {
    const note = await readNote((await scoped(true)).ws, path);
    const result = passage(note, integer(opts.line, 1, note.lines.length), integer(opts.count, 60, 200));
    print(result, [chalk.cyan(redact(citation(result))), result.text]);
  });

for (const [mode, description] of [
  ["ask", "Answer from the selected Markdown folder"],
  ["compose", "Draft from matching passages"],
  ["verify", "Check a claim against your notes"],
  ["research", "Look up public sources without saving"],
] as const) {
  command
    .command(`${mode} <query...>`)
    .description(description)
    .action(async (words: string[]) => {
      const { runTask } = await import("./tasks.ts");
      const ws = await selected();
      const { project } = await limited(ws, true);
      answer(
        await runTask(skilled(ws), mode, words.join(" "), {
          signal,
          project: project?.project.name,
          thinking: ws.config.effort,
        }),
      );
    });
}

async function fromStdin(limit = MAX_NOTE) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of addAbortSignal(signal, process.stdin)) {
    bytes += chunk.length;
    if (bytes > limit)
      throw new UserError(
        limit === MAX_NOTE ? "Keep the source under 2 MiB." : "Keep the question under 4000 characters.",
      );
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function supplied({ text, file, stdin }: SuppliedText) {
  if ([text, file, stdin].filter((v) => v !== undefined).length > 1)
    throw new UserError("Choose one of --stdin, --file and --text.");
  if (text !== undefined) return Buffer.from(text);
  if (file !== undefined) return readBounded(file, MAX_NOTE);
  return stdin ? fromStdin() : undefined;
}

type CaptureFlags = SuppliedText &
  GitFlags & {
    source?: string;
    template?: string;
    reflection?: string;
    fields?: string;
  };
withGit(command.commandsGroup("Save and inspect sources").command("capture <title-or-url>"))
  .description("Save a web article or supplied text")
  .option("--text <text>", "original Markdown or plain text")
  .option("--file <file>", "original UTF-8 file")
  .option("--stdin", "read original UTF-8 bytes from standard input")
  .option("--source <url>", "original URL for supplied text")
  .option("--template <name>", "configured note template")
  .option("--reflection <text>", "personal interpretation, separate from the source")
  .option("--fields <json>", "additional metadata as a JSON object")
  .action(async (title: string, opts: CaptureFlags) => {
    const { ws } = await scoped();
    const approval = await git(ws, opts);
    const budget = deadline(ws);
    const bytes = await supplied(opts);
    let src: Source;
    if (opts.text !== undefined) src = textSource(title, opts.text, opts.source);
    else if (bytes) {
      try {
        const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        src = { ...textSource(title, content, opts.source), raw: bytes };
      } catch {
        throw new UserError("Provide a UTF-8 text source.");
      }
    } else if (!opts.source && /^https?:\/\//i.test(title)) {
      const { article } = await import("./research.ts");
      src = await article(title, budget);
    } else
      throw new UserError("Choose an article URL, or a title and one of --stdin, --file and --text.");
    const fields = jsonObject(opts.fields, "--fields");
    const result = await capture(
      ws,
      src,
      { template: opts.template, reflection: opts.reflection, fields, git: approval },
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
  .description("Verify saved originals and their URLs")
  .action(async (path: string) => {
    const { ws } = await scoped();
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

registerKnowledge({
  command,
  signal,
  base: selected,
  scoped,
  flags,
  deadline,
  supplied,
  print,
});

command
  .commandsGroup("Past work")
  .command("sessions")
  .description("List conversations for ata -r")
  .option("-n, --limit <n>", "entries, up to 100")
  .action(async (opts: { limit?: string }) => {
    const { sessions } = await import("./chat.ts");
    const scope = (await resolveWorkspace(flags(), process.cwd())) ?? (await conversationOnly(flags()));
    const rows = (await sessions(scope, signal))
      .slice(0, integer(opts.limit, 20, 100))
      .map(({ id, name, modified }) => ({ id, title: redact(name ?? "Untitled"), modified }));
    print(rows, rows.length ? rows.map((r) => `${r.id}  ${r.title}`) : "No conversations yet.");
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
  .description("Retry an interruption (may cost tokens)")
  .action(async (id?: string) => {
    const { resume } = await import("./tasks.ts");
    const ws = await selected();
    answer(await resume(ws, id, { signal, thinking: ws.config.effort }));
  });

command
  .commandsGroup("Models and preferences")
  .command("login [provider]")
  .description("Sign in through Senpi")
  .option("--api-key", "prompt for a masked API key instead of OAuth")
  .action(async (provider: string | undefined, opts: { apiKey?: boolean }) => {
    interactive();
    const { model } = (await conversationOnly({ home: flags().home })).config;
    const { login, runtime } = await import("./senpi.ts");
    const ko = koreanUI();
    const { inventory, activeRow } = await import("./accounts.ts");
    const id = provider ?? (opts.apiKey ? "openai" : "chatgpt-subscription");
    const home = homePath(flags());
    const existing = await inventory(await runtime(signal), {
      home,
      provider: id,
      signal,
      interactive: true,
    });
    if (existing.rows.length || existing.external) {
      const { select } = await import("@inquirer/prompts");
      const current =
        activeRow(existing)?.label ?? existing.external ?? (ko ? "저장 계정" : "Saved accounts");
      const action = await select(
        {
          message: `${existing.title} · ${current}`,
          choices: [
            { value: "keep", name: ko ? "이 계정 계속 사용" : "Keep using this account" },
            { value: "add", name: ko ? "다른 계정 추가" : "Add another account" },
            { value: "logout", name: ko ? "로그아웃" : "Sign out" },
          ],
        },
        { signal },
      );
      if (action === "keep") return print({}, ko ? "유지했습니다." : "Kept.");
      if (action === "logout") {
        const { signOut } = await import("./cli-accounts.ts");
        return print({}, await signOut({ home, provider: id, signal }, ko));
      }
    }
    const result = await login(
      id,
      !!opts.apiKey,
      AbortSignal.any([signal, AbortSignal.timeout(600000)]),
      homePath(flags()),
      undefined,
      ko,
    );
    const next = model?.startsWith(`${result.provider}/`)
      ? `Model · ${model}`
      : ko
        ? "ata models 와 ata model 로 모델을 선택하세요."
        : "Choose a model with ata models and ata model.";
    const list = await inventory(await runtime(signal), {
      home: homePath(flags()),
      provider: result.provider,
      signal,
      interactive: true,
    });
    const label = activeRow(list)?.label;
    const signed = opts.apiKey
      ? ko
        ? `${list.title} · ${label ?? ""} 키 저장됨 (모델 목록 조회 성공)`
        : `Key saved for ${list.title} · ${label ?? ""} (model list retrieved).`
      : ko
        ? `${list.title}${label ? ` · ${label.replace(/^Account /, "계정 ")}` : ""} 로그인 완료`
        : `Signed in to ${list.title}${label ? ` as ${label}` : ""}.`;
    print(
      result,
      `${result.authenticated ? signed : ko ? "키 저장됨 (확인하지 못함)" : "Key saved (not checked)."} ${next}`,
    );
  });
command
  .command("account [provider]")
  .description("List saved accounts without connecting")
  .action(async (provider?: string) => {
    const { listAccounts } = await import("./cli-accounts.ts");
    const result = await listAccounts(
      { home: homePath(flags()), provider, signal },
      !!process.stdout.isTTY && !flags().json,
      koreanUI(),
    );
    print(result.rows, result.lines);
  });
command
  .command("logout [provider]")
  .description("Confirm sign-out of one saved account")
  .action(async (provider?: string) => {
    interactive();
    const { signOut } = await import("./cli-accounts.ts");
    const current = (await conversationOnly(flags())).config.model?.split("/")[0];
    const message = await signOut(
      { home: homePath(flags()), provider: provider ?? current, signal },
      koreanUI(),
    );
    print({}, message);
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
  .description("Show, select or turn off a saved model")
  .action(async (id?: string) => {
    if (id) await updateSetting(homePath(flags()), { model: id === "off" ? undefined : id });
    const scope = async () =>
      (await resolveWorkspace(flags(), process.cwd())) ?? (await conversationOnly(flags()));
    const model = id ?? (flags().local ? "off" : ((await scope()).config.model ?? "off"));
    print({ model }, `Model · ${model}`);
  });

command
  .command("interview")
  .description("Personalize answers")
  .action(async () => {
    interactive();
    const ws = await selected();
    const { input, confirm } = await import("@inquirer/prompts");
    const answers: string[] = [];
    const ko = (flags().lang ?? process.env.ATA_LANG ?? "en").toLowerCase().startsWith("ko");
    for (const q of interview)
      answers.push(
        await input(
          { message: ko ? `${q.question} (${q.hint})` : `${q.en} (${q.example})` },
          { signal },
        ),
      );
    if (!answers.some((a) => a.trim())) return print({ changed: false }, "No changes.");
    const addition = interviewText(answers);
    process.stdout.write(`\n${addition}\n\n`);
    const save = await confirm(
      {
        message: ko ? "위 내용을 USER.md에 추가할까요?" : "Append these preferences to USER.md?",
        default: false,
      },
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
  .description("Review, propose, approve or undo memory")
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
  .commandsGroup("Tools")
  .command("mcp")
  .description("Serve read-only search and read on MCP stdio")
  .option("--allow-research", "allow explicit public lookups")
  .option("--allow-capture <draft.json>", "allow capture of one pre-approved draft")
  .option("--host <name>", "limit this server to a host from ata host grant")
  .option("--allow-embedding", "let semantic and hybrid use your local embedding server")
  .action(async (opts: Omit<Grants, "project">) => {
    const { project, local } = flags();
    if (local && opts.allowEmbedding) throw new UserError("Choose --local or --allow-embedding.");
    const { serveMcp } = await import("./mcp.ts");
    await serveMcp(
      await workspace(flags()),
      { ...opts, project: typeof project === "string" ? project : undefined },
      signal,
    );
  });

command
  .command("update")
  .description("Check or install a stable release")
  .option("--check", "check for a stable release without installing")
  .option("--status", "show the local automatic update preference")
  .option("--enable", "opt into automatic stable updates on terminal launch")
  .option("--disable", "disable automatic updates")
  .action(async (opts: Record<string, boolean>) => {
    const { update } = await import("./update.ts");
    const modes = (["enable", "disable", "check", "status"] as const).filter((k) => opts[k]);
    if (modes.length > 1) throw new UserError("Choose one update option.");
    const result = await update(homePath(flags()), modes[0] ?? "install", signal, (v) => {
      if (!flags().json) process.stderr.write(`Installing Ataraxia ${v} with npm…\n`);
    });
    print(result, result.message);
  });

async function openTerminal(folder?: string) {
  interactive();
  const options = { ...flags(), vault: folder ?? flags().vault };
  await limited(
    (await resolveWorkspace(options, process.cwd())) ?? (await conversationOnly(options)),
    true,
  );
  if (!flags().local) {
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
  process.on("SIGHUP", cancel);
  try {
    await terminal(options, signal);
  } finally {
    process.off("SIGHUP", cancel);
  }
}
command
  .argument("[input...]", "Markdown folder, or text after -p")
  .addHelpText(
    "after",
    `
Examples
  ata .                        Open the current folder
  ata -p "Why did we pause?"   Ask once from the shell
  ata -r                       Pick a conversation
  ata edit Note.md --file new.md          Preview an edit; add --confirm to apply
  ata search "harbor" --project alpha     Search one project

Inside Ataraxia, press / for commands or Ctrl+D to exit.`,
  )
  .action(async (parts: string[]) => {
    const f = flags();
    if (f.print !== undefined) {
      if (!process.stdout.isTTY) process.on("SIGHUP", ignoreHangup);
      let query = [typeof f.print === "string" ? f.print : "", ...parts].join(" ").trim();
      if (!query && f.print === true && !process.stdin.isTTY) {
        const bytes = await fromStdin(16000);
        try {
          query = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
        } catch {
          throw new UserError("Pipe a UTF-8 question to ata -p.");
        }
      }
      if (!query) throw new UserError('Use ata -p "your question" or pipe a question to ata -p.');
      const scope = (await resolveWorkspace(f, process.cwd())) ?? (await conversationOnly(f));
      if (!f.local && scope.config.model) {
        const { converse } = await import("./chat.ts");
        const { accountView } = await import("./account-display.ts");
        const { replyText } = await import("./senpi.ts");
        const { reason } = await import("./reply-flow.ts");
        const korean = (f.lang ?? process.env.ATA_LANG ?? "en").startsWith("ko");
        const chat: Chat = { turns: [] };
        const { ws, project } = await limited(scope, true);
        let announced = 0;
        const { reply, sources, usage, partial } = await accountView.run(
          { print: (text) => process.stderr.write(text) },
          () =>
            converse(skilled(ws), chat, query, {
              signal,
              onRetry(wait) {
                if (!wait || wait.attempt === announced) return;
                announced = wait.attempt;
                const cause =
                  reason(wait.cause, (k, e) => (korean ? k : e)) +
                  (wait.cause === "timeout" ? ` (${wait.elapsed}s)` : "");
                process.stderr.write(
                  korean
                    ? `${cause} · ${wait.seconds}초 후 재시도 (${wait.attempt}/3)\n`
                    : `${cause}. Trying again in ${wait.seconds}s (${wait.attempt} of 3)\n`,
                );
              },
              thinking: ws.config.effort,
            }),
        );
        const summary = replyText(reply);
        const refs = sources.flatMap((ref, i) =>
          summary.includes(`[${i + 1}]`) ? [`[${i + 1}] ${redact(ref.title)}`] : [],
        );
        const name = project?.project.name;
        return print(
          { id: chat.id, model: chat.model, project: name, summary, sources, usage, partial },
          [summary, ...refs, ...(partial ? ["Search covered only part of this folder."] : [])],
        );
      }
      if (!scope.vault) throw new UserError("Choose a folder or use --model for a conversation.");
      const { runTask } = await import("./tasks.ts");
      if (f.local) delete scope.config.model;
      const { project } = await limited(scope, true);
      return answer(
        await runTask(skilled(scope), "ask", query, { signal, project: project?.project.name }),
      );
    }
    if (parts.length > 1 || (parts.length && f.vault))
      throw new UserError("Choose one folder. Use ata -p to ask from the shell.");
    if (f.resume === "") throw new UserError("Provide an ID or use ata -r to pick a session.");
    if (
      !parts.length &&
      !f.continue &&
      !f.resume &&
      typeof f.project !== "string" &&
      (!process.stdin.isTTY || !process.stdout.isTTY || f.json)
    )
      return command.outputHelp();
    await openTerminal(parts[0]);
  });

process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") cancel();
  else process.exitCode = 1;
});
try {
  if (process.versions.bun || Number(process.versions.node.split(".")[0]) < 24)
    throw new UserError("Run Ataraxia with Node.js 24.15+.");
  await command.parseAsync();
} catch (error) {
  if (!(error instanceof CommanderError && !error.exitCode)) {
    const result =
      error instanceof CommanderError
        ? { error: "Invalid arguments. Run ata --help for usage." }
        : failure(error);
    const hint = result.draftId ? `\nReview it with ata drafts show ${result.draftId}` : "";
    process.stderr.write(`${flags().json ? json(result) : chalk.red(result.error + hint)}\n`);
    process.exitCode = signal.aborted ? 130 : 1;
  }
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
  process.off("SIGHUP", ignoreHangup);
}
