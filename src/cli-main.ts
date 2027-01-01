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
import { cliLabel, cliMessage, selectLanguage, writeHelp } from "./cli-label.ts";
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
import { koreanError } from "./error-language.ts";
import type { Grants } from "./mcp.ts";
import { decide, interview, interviewText, pending, profileText, propose, revise } from "./profile.ts";
import { explain, readBounded, redact, UserError } from "./safety.ts";
import type { Usage } from "./senpi.ts";
import type { Answer } from "./tasks.ts";
import { buildIndex, citation, type Evidence, MAX_NOTE, passage, readNote } from "./vault.ts";
import { version } from "./version.ts";

// Help is constructed before the parser runs its action hook.
const args = process.argv.slice(2);
function helpFlag(name: string) {
  const i = args.findLastIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  return i < 0 ? undefined : args[i] === name ? args[i + 1] : args[i]?.slice(name.length + 1);
}
if (
  args.includes("--help") ||
  args.includes("-h") ||
  args[0] === "help" ||
  ((!process.stdin.isTTY || !process.stdout.isTTY) &&
    !args.includes("-p") &&
    !args.includes("--print") &&
    !args.includes("--json"))
) {
  try {
    await selectLanguage({ home: helpFlag("--home"), lang: helpFlag("--lang") });
  } catch (error) {
    process.stderr.write(`${explain(error)}\n`);
    process.exitCode = 1;
  }
}
const command = new Command()
  .name(basename(process.argv[1] ?? "") === "ataraxia" ? "ataraxia" : "ata")
  .version(version, "-V")
  .version(version, "-v, --version")
  .description(
    cliLabel(
      "Ataraxia · Markdown 노트와 대화하고 조사하고 다시 살펴보세요.",
      "Ataraxia · Talk, research and revisit your Markdown notes.",
    ),
  )
  .option(
    "-p, --print [question]",
    cliLabel("텍스트나 표준 입력으로 한 번 질문", "ask once from text or stdin"),
  )
  .option(
    "-c, --continue",
    cliLabel("이 폴더의 최근 대화 이어가기", "continue the latest conversation in this folder"),
  )
  .option(
    "-r, --resume [id]",
    cliLabel("대화 선택 또는 ID로 이어가기", "choose a conversation or resume one by ID"),
  )
  .option(
    "--home <dir>",
    cliLabel("프로필 및 작업 폴더 (ATA_HOME)", "profile and task directory (ATA_HOME)"),
  )
  .option(
    "-C, --vault <dir>",
    cliLabel(
      "이번 명령에 사용할 Markdown 폴더 (ATA_VAULT)",
      "Markdown folder for this command (ATA_VAULT)",
    ),
  )
  .option(
    "--model <provider/id>",
    cliLabel("이번 세션의 Senpi 모델 지정", "use this Senpi model for one session"),
  )
  .option(
    "--local",
    cliLabel("이번 명령에서 모델 사용 안 함", "disable model synthesis for this command"),
  )
  .option(
    "--project <name>",
    cliLabel("저장된 프로젝트로 범위 제한", "limit this command to a saved project"),
  )
  .option(
    "--no-project",
    cliLabel("이 폴더와 연결된 프로젝트 무시", "ignore the project paired with this folder"),
  )
  .option(
    "--skill <name>",
    cliLabel("승인한 스킬 적용, 반복 가능", "apply an approved skill to this answer, repeatable"),
    collect,
  )
  .option("--json", cliLabel("기계가 읽을 수 있는 출력", "machine-readable output"))
  .option(
    "--lang <locale>",
    cliLabel("화면 언어: 한국어(ko) 또는 영어(en)", "interface language, en or ko (default: system)"),
  )
  .showSuggestionAfterError(false)
  .exitOverride()
  .configureOutput({ writeOut: writeHelp, writeErr: () => {} });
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
const koreanUI = () => cliLabel("ko", "en") === "ko";
command.hook("preAction", async (_, action) => {
  await selectLanguage(flags());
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
      ...notices.map((s) => chalk.yellow(cliMessage(s))),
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
  .commandsGroup(cliLabel("작업 공간", "Workspace"))
  .command("init <folder>")
  .description(
    cliLabel("기본 폴더와 편집 가능한 프로필 저장", "Save a default folder and editable profile"),
  )
  .action(async (folder: string) => {
    const ws = await initialize({ ...flags(), vault: folder });
    print({ vault: ws.vault, home: ws.home, state: ws.state }, [
      chalk.cyan(cliLabel("준비 완료", "Ready")),
      redact(ws.vault),
      cliLabel(`프로필  ${redact(ws.home)}`, `Profile  ${redact(ws.home)}`),
      cliLabel(
        "ata로 여세요. ata interview로 답변을 맞춤 설정하세요.",
        "Open with ata. Personalize with ata interview.",
      ),
    ]);
  });

command
  .command("doctor")
  .description(cliLabel("폴더와 프로필을 로컬에서 점검", "Check the folder and profile locally"))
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
      Object.entries(info).map(
        ([key, value]) =>
          chalk.cyan(key.padEnd(12)) +
          (value === "local excerpts" ? cliLabel("로컬 발췌", value) : redact(String(value))),
      ),
    );
  });

command
  .commandsGroup(cliLabel("근거 검색과 활용", "Find and use evidence"))
  .command("search <query...>")
  .description(cliLabel("관련 구절을 줄 번호와 함께 표시", "Rank local passages with line numbers"))
  .option("-n, --limit <number>", cliLabel("노트 최대 개수, 1~12", "maximum notes, 1–12"))
  .option(
    "--mode <mode>",
    cliLabel(`${searchModes.join(", ")}; 기본값 hybrid`, `${searchModes.join(", ")}; hybrid by default`),
  )
  .option(
    "--embedding",
    cliLabel(
      "통합 검색에 설정된 로컬 임베딩 서버도 사용",
      "let hybrid also use your configured local embedding server",
    ),
  )
  .action(async (words: string[], opts: { limit?: string; mode?: string; embedding?: boolean }) => {
    const mode = searchMode(opts.mode ?? "hybrid");
    const access = await scoped(true);
    const { ws } = access;
    const search = openSearch(access, { embedding: opts.embedding, local: flags().local });
    const limit = integer(opts.limit, ws.config.limits.results, 12);
    const result = await search(words.join(" "), { mode, limit, signal: deadline(ws) });
    const { items, notes, skipped, limited, methods, project } = result;
    print(result, [
      evidence(items) || cliLabel("일치하는 근거가 없습니다.", "No matching evidence."),
      chalk.dim(
        `${notes} notes · ${skipped} skipped${limited ? " · incomplete" : ""} · ${methods.join(" + ")}${project ? ` · ${redact(project)}` : ""}`,
      ),
    ]);
  });
command
  .command("read <path>")
  .description(cliLabel("상대 경로로 Markdown 파일 읽기", "Read a Markdown file by relative path"))
  .option("--line <line>", cliLabel("시작 줄", "start at this line"))
  .option("--count <number>", cliLabel("최대 200줄", "up to 200 lines"))
  .action(async (path: string, opts: { line?: string; count?: string }) => {
    const note = await readNote((await scoped(true)).ws, path);
    const result = passage(note, integer(opts.line, 1, note.lines.length), integer(opts.count, 60, 200));
    print(result, [chalk.cyan(redact(citation(result))), result.text]);
  });

for (const [mode, description] of [
  ["ask", cliLabel("선택한 Markdown 폴더에서 답변 찾기", "Answer from the selected Markdown folder")],
  ["compose", cliLabel("관련 구절로 초안 작성", "Draft from matching passages")],
  ["verify", cliLabel("노트와 주장 대조", "Check a claim against your notes")],
  ["research", cliLabel("저장 없이 공개 출처 검색", "Look up public sources without saving")],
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
withGit(
  command
    .commandsGroup(cliLabel("원문 저장과 확인", "Save and inspect sources"))
    .command("capture <title-or-url>"),
)
  .description(cliLabel("웹 문서 또는 입력한 텍스트 저장", "Save a web article or supplied text"))
  .option("--text <text>", cliLabel("Markdown 또는 일반 텍스트 원문", "original Markdown or plain text"))
  .option("--file <file>", cliLabel("UTF-8 원본 파일", "original UTF-8 file"))
  .option(
    "--stdin",
    cliLabel("표준 입력에서 UTF-8 원문 읽기", "read original UTF-8 bytes from standard input"),
  )
  .option("--source <url>", cliLabel("제공한 텍스트의 원본 URL", "original URL for supplied text"))
  .option("--template <name>", cliLabel("설정한 노트 템플릿", "configured note template"))
  .option(
    "--reflection <text>",
    cliLabel("원문과 구분하여 저장할 개인 해석", "personal interpretation, separate from the source"),
  )
  .option(
    "--fields <json>",
    cliLabel("추가 메타데이터(JSON 객체)", "additional metadata as a JSON object"),
  )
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
      chalk.cyan(
        result.created ? cliLabel("저장됨", "Saved") : cliLabel("이미 저장됨", "Already saved"),
      ),
      redact(result.path),
      chalk.dim(result.snapshot),
    ]);
  });

command
  .command("provenance <path>")
  .description(cliLabel("저장된 원문과 URL 검증", "Verify saved originals and their URLs"))
  .action(async (path: string) => {
    const { ws } = await scoped();
    const info = await provenance(ws, path, deadline(ws));
    print(info, [
      info.title,
      info.source ?? cliLabel("로컬 원문", "Local source"),
      ...(info.history?.map(
        (v) => `${v.valid ? "✓" : "!"} ${v.captured}  ${redact(v.path)}\n  ${v.sha256}`,
      ) ?? [cliLabel(`파일 SHA-256  ${info.sha256}`, `File SHA-256  ${info.sha256}`)]),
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
  .commandsGroup(cliLabel("지난 작업", "Past work"))
  .command("sessions")
  .description(cliLabel("ata -r로 열 수 있는 대화 목록", "List conversations for ata -r"))
  .option("-n, --limit <n>", cliLabel("표시 개수, 최대 100개", "entries, up to 100"))
  .action(async (opts: { limit?: string }) => {
    const { conversations } = await import("./conversations.ts");
    const options = flags();
    const scope = (await resolveWorkspace(options, process.cwd())) ?? (await conversationOnly(options));
    const { ws } = await limited(scope, true);
    const { damageNotice } = await import("./conversation-list.ts");
    const selected = (await conversations(ws, signal)).slice(0, integer(opts.limit, 20, 100));
    const rows = selected.map(({ id, title, modified }) => ({ id, title, modified }));
    print(
      rows,
      rows.length
        ? selected.map(
            (r) => `${r.id}  ${r.title}${r.damage ? ` · ${damageNotice(r.damage, cliLabel)}` : ""}`,
          )
        : cliLabel("저장된 대화가 없습니다.", "No conversations yet."),
    );
  });
command
  .command("history")
  .description(cliLabel("최근 작업과 제공자 사용량 보기", "Inspect recent work and provider metrics"))
  .option("-n, --limit <n>", cliLabel("표시 개수, 최대 100개", "entries, up to 100"))
  .action(async (opts: { limit?: string }) => {
    const { history } = await import("./tasks.ts");
    const rows = await history(await selected(), integer(opts.limit, 20, 100), signal);
    print(
      rows,
      rows.length
        ? rows.map(
            (row) => `${row.id}  ${row.status} · ${row.mode} · ${redact(row.query)} ${usage(row.usage)}`,
          )
        : cliLabel("기록한 작업이 없습니다.", "No work recorded yet."),
    );
  });
command
  .command("resume [id]")
  .description(cliLabel("중단된 작업 재시도(토큰 사용 가능)", "Retry an interruption (may cost tokens)"))
  .action(async (id?: string) => {
    const { resume } = await import("./tasks.ts");
    const ws = await selected();
    answer(await resume(ws, id, { signal, thinking: ws.config.effort }));
  });

command
  .commandsGroup(cliLabel("모델과 환경설정", "Models and preferences"))
  .command("login [provider]")
  .description(cliLabel("Senpi로 로그인", "Sign in through Senpi"))
  .option(
    "--api-key",
    cliLabel("OAuth 대신 가려진 API 키 입력", "prompt for a masked API key instead of OAuth"),
  )
  .action(async (provider: string | undefined, opts: { apiKey?: boolean }) => {
    interactive();
    const { model } = (await conversationOnly({ home: flags().home })).config;
    const { login, runtime } = await import("./senpi.ts");
    const ko = koreanUI();
    const { inventory, activeRow } = await import("./accounts.ts");
    const id = provider ?? (opts.apiKey ? "openai" : "chatgpt-subscription");
    const home = homePath(flags());
    const { repairAccounts } = await import("./auth.ts");
    if (await repairAccounts(home))
      process.stderr.write(
        ko
          ? "손상된 accounts.json을 따로 보관하고 새로 만들었습니다.\n"
          : "Damaged accounts.json was set aside and replaced.\n",
      );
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
      ? cliLabel(`모델 · ${model}`, `Model · ${model}`)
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
  .description(cliLabel("연결 없이 저장된 계정 표시", "List saved accounts without connecting"))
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
  .description(cliLabel("저장한 계정 하나의 로그아웃 확인", "Confirm sign-out of one saved account"))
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
  .description(
    cliLabel("사용 가능한 Senpi 제공자/모델 ID 목록", "List available Senpi provider/model IDs"),
  )
  .action(async (provider?: string) => {
    const { models } = await import("./senpi.ts");
    const list = await models(provider, signal);
    print(
      list,
      list.length
        ? list.map(redact)
        : cliLabel(
            "일치하는 모델이 없습니다. ata login 또는 Senpi models.json을 확인하세요.",
            "No matching models. Use ata login or configure Senpi models.json.",
          ),
    );
  });
command
  .command("model [id]")
  .description(cliLabel("저장된 모델 표시·선택·해제", "Show, select or turn off a saved model"))
  .action(async (id?: string) => {
    if (id) await updateSetting(homePath(flags()), { model: id === "off" ? undefined : id });
    const scope = async () =>
      (await resolveWorkspace(flags(), process.cwd())) ?? (await conversationOnly(flags()));
    const model = id ?? (flags().local ? "off" : ((await scope()).config.model ?? "off"));
    print({ model }, cliLabel(`모델 · ${model}`, `Model · ${model}`));
  });

command
  .command("interview")
  .description(cliLabel("답변 맞춤 설정", "Personalize answers"))
  .action(async () => {
    interactive();
    const ws = await selected();
    const { input, confirm } = await import("@inquirer/prompts");
    const answers: string[] = [];
    const ko = koreanUI();
    for (const q of interview)
      answers.push(
        await input(
          { message: ko ? `${q.question} (${q.hint})` : `${q.en} (${q.example})` },
          { signal },
        ),
      );
    if (!answers.some((a) => a.trim()))
      return print({ changed: false }, cliLabel("변경 사항이 없습니다.", "No changes."));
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
    print(
      { changed: save },
      save
        ? cliLabel(
            "저장했습니다. ata preferences --undo로 되돌리세요.",
            "Saved. Undo with ata preferences --undo.",
          )
        : cliLabel("변경 사항이 없습니다.", "No changes."),
    );
  });
command
  .command("preferences")
  .description(
    cliLabel(
      "승인한 USER.md 추가 내용 표시 또는 실행 취소",
      "Show or undo an approved USER.md addition",
    ),
  )
  .option("--undo")
  .action(async (opts: { undo?: boolean }) => {
    const ws = await selected();
    const content = opts.undo ? await revise(ws, "USER.md") : await profileText(ws, "USER.md");
    print({ content }, redact(content));
  });
command
  .command("memory [action] [value...]")
  .description(cliLabel("기억 검토·제안·승인·실행 취소", "Review, propose, approve or undo memory"))
  .action(async (action = "show", parts: string[] = []) => {
    const ws = await selected();
    const value = parts.join(" ");
    if (action === "propose") {
      const id = await propose(ws, value);
      return print(
        { id },
        cliLabel(
          `검토 대기 · ${id}\nata memory list로 검토하세요.`,
          `Pending · ${id}\nReview with ata memory list.`,
        ),
      );
    }
    if (action === "list") {
      const rows = await pending(ws);
      return print(
        rows,
        rows.length
          ? rows.map((p) => `${p.id}  ${redact(p.text ?? "")}`)
          : cliLabel("검토할 제안이 없습니다.", "No pending proposals."),
      );
    }
    if (action === "approve" || action === "reject") {
      await decide(ws, value, action === "approve");
      return print(
        { action, id: value },
        action === "approve"
          ? cliLabel(
              "승인했습니다. ata memory undo로 되돌리세요.",
              "Approved. Undo with ata memory undo.",
            )
          : cliLabel("거절했습니다.", "Rejected."),
      );
    }
    if (!["show", "undo"].includes(action))
      throw new UserError("Use ata memory --help to see available actions.");
    const content =
      action === "undo" ? await revise(ws, "MEMORY.md") : await profileText(ws, "MEMORY.md");
    print(
      { content },
      redact(content).replace(/^# Approved memory$/m, cliLabel("# 승인한 기억", "# Approved memory")),
    );
  });

command
  .commandsGroup(cliLabel("도구", "Tools"))
  .command("mcp")
  .description(
    cliLabel(
      "MCP 표준 입출력으로 읽기 전용 검색과 열람 제공",
      "Serve read-only search and read on MCP stdio",
    ),
  )
  .option("--allow-research", cliLabel("명시적인 공개 자료 검색 허용", "allow explicit public lookups"))
  .option(
    "--allow-capture <draft.json>",
    cliLabel("미리 승인한 초안 하나의 저장 허용", "allow capture of one pre-approved draft"),
  )
  .option(
    "--host <name>",
    cliLabel("ata host grant로 승인한 호스트로 제한", "limit this server to a host from ata host grant"),
  )
  .option(
    "--allow-embedding",
    cliLabel(
      "의미·통합 검색에 로컬 임베딩 서버 허용",
      "let semantic and hybrid use your local embedding server",
    ),
  )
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
  .description(cliLabel("안정 버전 확인 또는 설치", "Check or install a stable release"))
  .option(
    "--check",
    cliLabel("설치하지 않고 안정 버전 확인", "check for a stable release without installing"),
  )
  .option("--status", cliLabel("자동 업데이트 설정 표시", "show the local automatic update preference"))
  .option(
    "--enable",
    cliLabel(
      "터미널 시작 시 안정 버전 자동 업데이트 허용",
      "opt into automatic stable updates on terminal launch",
    ),
  )
  .option("--disable", cliLabel("자동 업데이트 끄기", "disable automatic updates"))
  .action(async (opts: Record<string, boolean>) => {
    const { update } = await import("./update.ts");
    const modes = (["enable", "disable", "check", "status"] as const).filter((k) => opts[k]);
    if (modes.length > 1) throw new UserError("Choose one update option.");
    const result = await update(homePath(flags()), modes[0] ?? "install", signal, (v) => {
      if (!flags().json)
        process.stderr.write(
          cliLabel(`npm으로 Ataraxia ${v} 설치 중…\n`, `Installing Ataraxia ${v} with npm…\n`),
        );
    });
    print(result, cliMessage(result.message));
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
      if (message) return print({ message }, cliMessage(message));
    } catch (error) {
      if (signal.aborted) throw error;
      process.stderr.write(
        `${cliLabel("업데이트 건너뜀", "Update skipped")} · ${cliMessage(explain(error))}\n`,
      );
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
  .argument(
    "[input...]",
    cliLabel("Markdown 폴더 또는 -p 뒤의 질문", "Markdown folder, or text after -p"),
  )
  .addHelpText(
    "after",
    cliLabel(
      `
예시
  ata .                        현재 폴더 열기
  ata -p "왜 멈췄나요?"         셸에서 한 번 질문
  ata -r                       대화 선택
  ata edit Note.md --file new.md          편집 미리보기, --confirm으로 적용
  ata search "항구" --project alpha       프로젝트 검색

Ataraxia에서 /로 명령을 보고 Ctrl+D로 종료합니다.`,
      `
Examples
  ata .                        Open the current folder
  ata -p "Why did we pause?"   Ask once from the shell
  ata -r                       Pick a conversation
  ata edit Note.md --file new.md          Preview an edit; add --confirm to apply
  ata search "harbor" --project alpha     Search one project

Inside Ataraxia, press / for commands or Ctrl+D to exit.`,
    ),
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
        const { replyText } = await import("./senpi.ts");
        const { reason } = await import("./reply-flow.ts");
        const korean = koreanUI();
        const chat: Chat = { turns: [] };
        const { ws, project } = await limited(scope, true);
        let announced = 0;
        const { reply, sources, usage, partial } = await converse(skilled(ws), chat, query, {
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
        });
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
  const { accountView } = await import("./account-display.ts");
  await accountView.run({ print: (text) => process.stderr.write(text) }, () => command.parseAsync());
} catch (error) {
  if (!(error instanceof CommanderError && !error.exitCode)) {
    if (error instanceof CommanderError) await selectLanguage({ home: flags().home });
    const result =
      error instanceof CommanderError
        ? { error: "Invalid arguments. Run ata --help for usage." }
        : failure(error);
    const hint = result.draftId
      ? cliLabel(
          `\nata drafts show ${result.draftId} 명령으로 검토하세요.`,
          `\nReview it with ata drafts show ${result.draftId}`,
        )
      : "";
    process.stderr.write(
      `${flags().json ? json(result) : chalk.red(cliLabel(koreanError(result.error), result.error) + hint)}\n`,
    );
    process.exitCode = signal.aborted ? 130 : 1;
  }
} finally {
  process.off("SIGINT", cancel);
  process.off("SIGTERM", cancel);
  process.off("SIGHUP", ignoreHangup);
}
