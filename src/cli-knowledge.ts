import chalk from "chalk";
import type { Command } from "commander";
import { formatFindings } from "./audit.ts";
import { cliLabel } from "./cli-label.ts";
import {
  approveSkill,
  auditNotes,
  createProject,
  type Difference,
  describeDraft,
  describeProject,
  draftList,
  editProject,
  gitConsent,
  grantClient,
  grantHost,
  listSkills,
  listVersions,
  loadProject,
  type ProjectChange,
  type Proposal,
  projects,
  proposeEdit,
  proposeRestore,
  readPermissions,
  readSkill,
  recoverDraft,
  revokeClient,
  revokeHost,
  revokeSkill,
  withClient,
} from "./commands.ts";
import type { Workspace } from "./config.ts";
import type { Access } from "./permissions.ts";
import { projectFor } from "./project.ts";
import { redact, UserError } from "./safety.ts";

export type SuppliedText = { text?: string; file?: string; stdin?: boolean };
export type CliContext = {
  command: Command;
  signal: AbortSignal;
  // The folder without project limits, for curating projects and grants.
  base: () => Promise<Workspace>;
  // The folder limited to --project.
  scoped: () => Promise<Access>;
  flags: () => { project?: string | boolean; local?: boolean };
  deadline: (ws: Workspace) => AbortSignal;
  supplied: (options: SuppliedText) => Promise<Buffer | undefined>;
  print: (data: unknown, lines: string | string[]) => void;
};

// Commands that honor --project. Any other command refuses it instead of ignoring it.
export const projectCommands = new Set([
  "sessions",
  "search",
  "read",
  "ask",
  "compose",
  "verify",
  "research",
  "doctor",
  "capture",
  "provenance",
  "pin",
  "exclude",
  "style",
  "prefer",
  "drafts",
  "drafts show",
  "drafts recover",
  "edit",
  "versions",
  "restore",
  "audit",
  "host grant",
  "client grant",
  "client tools",
  "client call",
  "mcp",
]);
export const skillCommands = new Set(["ask", "compose", "verify", "research"]);

export function commandPath(action: Command, root: Command) {
  const names: string[] = [];
  for (let c: Command | null = action; c && c !== root; c = c.parent) names.unshift(c.name());
  return names.join(" ");
}

export const collect = (value: string, rows: string[] = []) => [...rows, value];

function whole(raw?: string) {
  if (raw === undefined) return;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) throw new UserError("Use a line number from 1.");
  return n;
}

export function jsonObject(raw: string | undefined, option: string) {
  if (raw === undefined) return;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new UserError(`Use a JSON object for ${option}.`);
  return value as Record<string, unknown>;
}

type Confirm = { confirm?: boolean; expect?: string };
function expected({ confirm, expect }: Confirm) {
  if (!confirm) return;
  if (!expect) throw new UserError("Add --expect with the digest from the preview.");
  return expect;
}
function digest({ confirm, expect }: Confirm) {
  const value = expected({ confirm, expect });
  if (value === undefined || value === "absent") return value && null;
  if (!/^[a-f0-9]{64}$/.test(value)) throw new UserError("Use the full digest from the preview.");
  return value;
}

export type GitFlags = { git?: string[]; gitHooks?: boolean; gitPushRisk?: boolean };
export async function git(ws: Workspace, { git: paths, gitHooks, gitPushRisk }: GitFlags) {
  if (!paths) {
    if (gitHooks || gitPushRisk) throw new UserError("Name the approved paths with --git.");
    return;
  }
  return gitConsent(ws, { paths, hooks: gitHooks, acknowledgedPushRisk: gitPushRisk });
}

const confirmable = (command: Command, what: string) =>
  command
    .option(
      "--confirm",
      cliLabel(
        "변경 적용(생략하면 미리보기만 표시)",
        "apply this change; without it only a preview is shown",
      ),
    )
    .option(
      "--expect <digest>",
      cliLabel(
        `미리보기의 ${what === "revision" ? "버전" : what.includes("absent") ? "현재 노트 다이제스트(노트가 없으면 absent)" : "현재 노트 다이제스트"} · --confirm에 필요`,
        `${what} from the preview, required with --confirm`,
      ),
    );
export const withGit = (command: Command) =>
  command
    .option(
      "--git <path...>",
      cliLabel("이 경로에 있는 노트만 함께 커밋", "also commit the note, only under these vault paths"),
    )
    .option(
      "--git-push-risk",
      cliLabel(
        "다른 도구가 이 커밋을 푸시할 수 있음에 동의",
        "accept that another tool may push that commit",
      ),
    )
    .option(
      "--git-hooks",
      cliLabel("저장소의 훅 실행 허용", "allow this repository's own hooks to run"),
    );

const lines = (diff: Difference) => [
  chalk.dim(
    cliLabel(
      `${diff.line}행 · ${diff.removedLines}줄 삭제 · ${diff.addedLines}줄 추가`,
      `Line ${diff.line} · ${diff.removedLines} removed · ${diff.addedLines} added`,
    ),
  ),
  ...diff.removed.map((l) => chalk.red(`- ${redact(l)}`)),
  ...diff.added.map((l) => chalk.green(`+ ${redact(l)}`)),
];

export function registerKnowledge(context: CliContext) {
  const { command, base, scoped, print, signal, deadline, supplied, flags } = context;

  async function finish(
    proposal: Proposal,
    options: Confirm & { confirmDelete?: boolean },
    path: string,
  ) {
    const { preview, diff } = proposal;
    const expect = digest(options);
    if (expect === undefined) {
      const flag = preview.deletes ? " --confirm-delete" : "";
      return print({ status: "preview", ...preview, diff }, [
        chalk.cyan(
          cliLabel(
            `미리보기 · ${preview.deletes ? "삭제" : preview.kind} · 아직 저장하지 않았습니다.`,
            `Preview · ${preview.deletes ? "delete" : preview.kind} · nothing was written`,
          ),
        ),
        redact(path),
        ...lines(diff),
        cliLabel(
          `같은 명령에 --confirm${flag} --expect ${preview.expectedDigest ?? "absent"}를 추가하여 적용하세요.`,
          `Apply with the same command and --confirm${flag} --expect ${preview.expectedDigest ?? "absent"}`,
        ),
      ]);
    }
    const entry = await proposal.apply({ expect, confirmDelete: options.confirmDelete });
    print(entry, [
      chalk.cyan(cliLabel(`적용됨 · ${entry.kind}`, `Applied · ${entry.kind}`)),
      redact(entry.path),
      cliLabel(`ata restore ${entry.id} 명령으로 되돌리세요.`, `Undo with ata restore ${entry.id}`),
      ...(entry.commit ? [chalk.dim(cliLabel(`커밋 ${entry.commit}`, `Commit ${entry.commit}`))] : []),
    ]);
  }

  // --project, or the project paired with the current folder.
  async function chosen(ws: Workspace) {
    const { project } = flags();
    if (typeof project === "string") return project;
    const paired = project === false ? undefined : await projectFor(ws, process.cwd());
    if (!paired) throw new UserError("Name a project with --project <name>.");
    return paired.name;
  }
  async function curate(name: string, change: ProjectChange, revision?: string) {
    const project = await editProject(await base(), name, change, revision);
    print(project, [
      chalk.cyan(cliLabel(`${project.name} · 변경됨`, `${project.name} · updated`)),
      chalk.dim(project.revision),
    ]);
  }

  const project = command
    .commandsGroup(cliLabel("프로젝트와 문체", "Projects and style"))
    .command("project")
    .description(
      cliLabel("프로젝트 목록·생성·연결·검토", "List projects, or create, pair and review one"),
    )
    .action(async () => {
      const rows = await projects(await base());
      print(
        rows,
        rows.length
          ? rows.map((p) => redact(p.name))
          : cliLabel(
              "프로젝트가 없습니다. ata project create로 만드세요.",
              "No projects yet. Use ata project create.",
            ),
      );
    });
  project
    .command("show <name>")
    .description(
      cliLabel(
        "폴더·고정 항목·제외 항목·문체·버전 표시",
        "Show folders, pins, exclusions, style and the revision",
      ),
    )
    .action(async (name: string) => {
      const info = await describeProject(await base(), name);
      const paths = (rows: { path: string }[]) => rows.map((r) => r.path).join(", ") || "none";
      print(
        info,
        [
          chalk.bold(info.name),
          `Folders   ${info.folders?.join(", ") ?? "whole vault"}`,
          `Code      ${info.code.join(", ") || "none"}`,
          `Pinned    ${paths(info.pin)}`,
          `Excluded  ${paths(info.exclude)}`,
          `Style     ${paths(info.style)}`,
          `Preferred ${info.prefer.map((p) => p.source).join(", ") || "none"}`,
          ...(info.unavailablePins ? [`${info.unavailablePins} pinned notes cannot be read.`] : []),
          ...(info.changedStyles ? [`${info.changedStyles} style examples need approval again.`] : []),
          chalk.dim(info.revision),
        ].map(redact),
      );
    });
  project
    .command("current")
    .description(cliLabel("이 폴더에 연결한 프로젝트 표시", "Show the project paired with this folder"))
    .action(async () => {
      const found = await projectFor(await base(), process.cwd());
      print(
        { project: found?.name ?? null },
        redact(
          found?.name ?? cliLabel("여기에 연결된 프로젝트가 없습니다.", "No project is paired here."),
        ),
      );
    });
  project
    .command("create <name>")
    .description(
      cliLabel(
        "프로젝트 생성 및 선택적 폴더 제한",
        "Create a project, optionally limited to vault folders",
      ),
    )
    .option(
      "--folder <path...>",
      cliLabel("보관함 상대 경로(생략하면 전체)", "vault-relative folders; omit for the whole vault"),
    )
    .action(async (name: string, opts: { folder?: string[] }) => {
      const created = await createProject(await base(), name, opts.folder);
      print(created, [
        chalk.cyan(cliLabel(`생성됨 · ${created.name}`, `Created · ${created.name}`)),
        chalk.dim(created.revision),
      ]);
    });
  project
    .command("folders <name>")
    .description(cliLabel("프로젝트 폴더 교체", "Replace the project folders"))
    .option("--folder <path...>", cliLabel("보관함 상대 경로", "vault-relative folders"))
    .option("--all", cliLabel("보관함 전체 사용", "use the whole vault"))
    .requiredOption(
      "--expect <revision>",
      cliLabel("ata project show의 버전", "revision from ata project show"),
    )
    .action(async (name: string, opts: { folder?: string[]; all?: boolean; expect: string }) => {
      if (!opts.folder === !opts.all) throw new UserError("Choose --folder or --all.");
      await curate(name, { action: "folders", folders: opts.folder }, opts.expect);
    });
  for (const [action, description] of [
    [
      "pair",
      cliLabel(
        "코드 폴더에서 질문할 때 이 프로젝트 사용",
        "Use this project when asking from a code folder",
      ),
    ],
    ["unpair", cliLabel("코드 폴더와 프로젝트 연결 해제", "Stop using this project from a code folder")],
  ] as const)
    project
      .command(`${action} <name> [folder]`)
      .description(description)
      .action((name: string, folder = process.cwd()) => curate(name, { action, folder }));

  type Curation = {
    line?: string;
    end?: string;
    reason?: string;
    remove?: boolean;
    expect?: string;
  };
  for (const [name, key, description, removal] of [
    ["pin", "pin", cliLabel("노트를 항상 근거로 포함", "Always include a note as evidence"), "unpin"],
    [
      "exclude",
      "exclude",
      cliLabel("프로젝트에서 노트나 폴더 제외", "Hide a note or folder from a project"),
      "include",
    ],
    [
      "style",
      "style",
      cliLabel(
        "직접 작성한 구절을 문체 예문으로 승인",
        "Approve a passage you wrote as a style example",
      ),
      "unstyle",
    ],
  ] as const) {
    const item = command
      .command(`${name} [path]`)
      .description(cliLabel(`${description} (경로 생략 시 목록)`, `${description}; no path lists them`))
      .option("--remove", cliLabel("항목 삭제", "remove this entry"))
      .option("--reason <text>", cliLabel("선택 이유(로컬 저장)", "why you chose it, stored locally"))
      .option(
        "--expect <revision>",
        cliLabel(
          "이 버전 이후 변경된 프로젝트 거절",
          "refuse if the project changed since this revision",
        ),
      );
    if (name !== "exclude") item.option("--line <line>", cliLabel("시작 줄", "start at this line"));
    if (name === "style") item.option("--end <line>", cliLabel("마지막 줄", "end at this line"));
    item.action(async (path: string | undefined, opts: Curation) => {
      const ws = await base();
      const target = await chosen(ws);
      if (path === undefined) {
        const rows = (await loadProject(ws, target))[key];
        return print(
          rows,
          rows.length
            ? rows.map((r) => redact(r.path))
            : cliLabel("아직 항목이 없습니다.", "Nothing here yet."),
        );
      }
      const { reason } = opts;
      const line = whole(opts.line);
      const change: ProjectChange = opts.remove
        ? { action: removal, path }
        : name === "style"
          ? { action: name, path, line, end: whole(opts.end), reason }
          : name === "pin"
            ? { action: name, path, line, reason }
            : { action: name, path, reason };
      await curate(target, change, opts.expect);
    });
  }
  command
    .command("prefer [source]")
    .description(
      cliLabel(
        "조사할 때 이 공개 출처를 우선 사용(생략하면 목록)",
        "Rank a public source first in research; no source lists them",
      ),
    )
    .option("--remove", cliLabel("출처 삭제", "remove this source"))
    .option("--reason <text>", cliLabel("선호 이유(로컬 저장)", "why you prefer it, stored locally"))
    .option(
      "--expect <revision>",
      cliLabel("이 버전 이후 변경된 프로젝트 거절", "refuse if the project changed since this revision"),
    )
    .action(async (source: string | undefined, { remove, reason, expect }: Curation) => {
      const ws = await base();
      const target = await chosen(ws);
      if (source === undefined) {
        const rows = (await loadProject(ws, target)).prefer;
        return print(
          rows,
          rows.length
            ? rows.map((r) => r.source)
            : cliLabel("아직 항목이 없습니다.", "Nothing here yet."),
        );
      }
      await curate(
        target,
        remove ? { action: "unprefer", source } : { action: "prefer", source, reason },
        expect,
      );
    });

  const drafts = command
    .commandsGroup(cliLabel("노트 편집과 복원", "Edit and restore notes"))
    .command("drafts")
    .description(
      cliLabel("이 컴퓨터에서 보류한 저장·편집 목록", "List captures and edits held on this computer"),
    )
    .action(async () => {
      const rows = await draftList((await scoped()).ws);
      print(
        rows,
        rows.length
          ? rows.map((r) => `${r.id}  ${r.kind} · ${redact(r.title ?? r.path)}`)
          : cliLabel("보류된 초안이 없습니다.", "No held drafts."),
      );
    });
  drafts
    .command("show <id>")
    .description(cliLabel("보류된 초안과 버전 표시", "Show a held draft and its revision"))
    .action(async (id: string) => {
      const draft = await describeDraft((await scoped()).ws, id);
      print(draft, [
        chalk.cyan(`${draft.kind} · ${redact(draft.path)}`),
        ...(draft.kind === "edit"
          ? [
              ...(draft.stale
                ? [
                    cliLabel(
                      "편집을 보류한 뒤 노트가 변경되었습니다.",
                      "The note changed after this edit was held.",
                    ),
                  ]
                : []),
              ...lines(draft.diff),
            ]
          : [
              redact(draft.title),
              ...(draft.target
                ? [
                    cliLabel(
                      `${redact(draft.target)}에 이미 저장했습니다.`,
                      `Already saved as ${redact(draft.target)}`,
                    ),
                  ]
                : []),
              redact(draft.content),
              ...(draft.reflection ? [`Reflection\n${redact(draft.reflection)}`] : []),
            ]),
        chalk.dim(draft.revision),
      ]);
    });
  type Recover = Confirm &
    GitFlags & { template?: string; reflection?: string; fields?: string; allowBody?: boolean };
  withGit(
    confirmable(
      drafts
        .command("recover <id>")
        .description(cliLabel("보류된 초안 완성 및 게시", "Complete and publish a held draft"))
        .option("--template <name>", cliLabel("설정한 노트 템플릿", "configured note template"))
        .option("--reflection <text>", cliLabel("보류된 해석 교체", "replace the held reflection"))
        .option(
          "--fields <json>",
          cliLabel("JSON 객체로 메타데이터 추가 또는 교체", "add or replace metadata as a JSON object"),
        )
        .option(
          "--allow-body",
          cliLabel("보류한 편집에서 본문 변경 허용", "for a held edit, allow body text to change"),
        ),
      "revision",
    ),
  ).action(async (id: string, opts: Recover) => {
    const { ws } = await scoped();
    const expect = expected(opts);
    const { template, reflection, allowBody } = opts;
    const fields = jsonObject(opts.fields, "--fields");
    if (expect === undefined) {
      const draft = await describeDraft(ws, id);
      return print({ status: "preview", draft, changes: { template, reflection, fields } }, [
        chalk.cyan(cliLabel("미리보기 · 게시하지 않았습니다.", "Preview · nothing was published")),
        `${draft.kind} · ${redact(draft.path)}`,
        ...(draft.kind === "edit" ? lines(draft.diff) : [redact(draft.title)]),
        cliLabel(
          `같은 명령에 --confirm --expect ${draft.revision}을 추가하여 게시하세요.`,
          `Publish with the same command and --confirm --expect ${draft.revision}`,
        ),
      ]);
    }
    const approval = await git(ws, opts);
    const changes = { template, reflection, fields, allowBody, git: approval };
    const result = await recoverDraft(ws, id, expect, changes, deadline(ws));
    print(result, [
      chalk.cyan(
        result.status === "duplicate"
          ? cliLabel("이미 저장됨", "Already saved")
          : cliLabel("복구됨", "Recovered"),
      ),
      redact("entry" in result ? result.entry.path : result.receipt.path),
    ]);
  });

  type Edit = SuppliedText & Confirm & GitFlags & { allowBody?: boolean };
  withGit(
    confirmable(
      command
        .command("edit <path>")
        .description(
          cliLabel("노트 전체 교체 미리보기 또는 적용", "Preview or apply a new full text for one note"),
        )
        .option("--text <text>", cliLabel("새 노트 전문", "complete new note text"))
        .option("--file <file>", cliLabel("새 노트의 UTF-8 파일", "complete new note as a UTF-8 file"))
        .option(
          "--stdin",
          cliLabel("표준 입력에서 새 노트 전문 읽기", "read the complete new note from standard input"),
        )
        .option(
          "--allow-body",
          cliLabel("속성뿐 아니라 본문 변경도 허용", "allow body text to change, not only properties"),
        ),
      "current note digest",
    ),
  ).action(async (path: string, opts: Edit) => {
    const bytes = await supplied(opts);
    if (!bytes) throw new UserError("Provide the complete new note with --file, --stdin or --text.");
    let after: string;
    try {
      after = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new UserError("Provide a UTF-8 text source.");
    }
    digest(opts);
    const { ws } = await scoped();
    const { allowBody } = opts;
    await finish(
      await proposeEdit(ws, path, after, { allowBody, git: await git(ws, opts) }),
      opts,
      path,
    );
  });
  command
    .command("versions [path]")
    .description(
      cliLabel("ata의 노트 변경 이력(최신순)", "List changes ata made to notes, newest first"),
    )
    .action(async (path?: string) => {
      const rows = await listVersions((await scoped()).ws, path);
      print(
        rows,
        rows.length
          ? rows.map((r) => `${r.id}  ${r.time} · ${r.kind} · ${r.status} · ${redact(r.path)}`)
          : cliLabel("기록된 변경이 없습니다.", "No changes recorded."),
      );
    });
  withGit(
    confirmable(
      command
        .command("restore <version>")
        .description(
          cliLabel(
            "ata versions의 변경 한 건 미리보기 또는 되돌리기",
            "Preview or undo one change from ata versions",
          ),
        )
        .option(
          "--confirm-delete",
          cliLabel("ata가 만든 노트 삭제 허용", "allow removing a note that ata created"),
        ),
      "current note digest (absent if there is no note)",
    ),
  ).action(async (id: string, opts: Confirm & GitFlags & { confirmDelete?: boolean }) => {
    digest(opts);
    const { ws } = await scoped();
    const proposal = await proposeRestore(ws, id, await git(ws, opts));
    await finish(proposal, opts, proposal.preview.path);
  });
  command
    .command("audit")
    .alias("lint")
    .description(
      cliLabel(
        "ata 밖에서 변경된 노트를 수정 없이 보고",
        "Report notes changed outside ata, without fixing them",
      ),
    )
    .action(async () => {
      const access = await scoped();
      const report = await auditNotes(access, deadline(access.ws));
      const notable = report.items.filter(
        (i) => i.change === "external" || i.status !== "ok" || i.findings?.length,
      );
      print({ ...report, project: access.project?.project.name }, [
        ...(report.policyError ? [redact(report.policyError)] : []),
        ...notable.map((i) => `${i.change} · ${i.status} · ${redact(i.path)}${formatFindings(i)}`),
        chalk.dim(
          cliLabel(
            `${report.items.length}개 검사 · ${report.excluded}개 제외 · ${report.incomplete}개 미완료`,
            `${report.items.length} checked · ${report.excluded} excluded · ${report.incomplete} incomplete`,
          ),
        ),
      ]);
    });

  // Grants come only from someone typing them here, and every grant is shown before it is stored.
  const grant = async (granted: unknown, confirm: boolean | undefined, store: () => Promise<void>) => {
    if (confirm) await store();
    const data = JSON.stringify(granted, null, 2);
    print({ status: confirm ? "granted" : "preview", grant: granted }, [
      chalk.cyan(
        confirm
          ? cliLabel("승인됨", "Granted")
          : cliLabel(
              "미리보기 · 아직 승인하지 않았습니다. --confirm으로 다시 실행하세요.",
              "Preview · nothing was granted. Repeat with --confirm.",
            ),
      ),
      redact(data),
    ]);
  };
  const projectName = () => {
    const { project: name } = flags();
    return typeof name === "string" ? name : undefined;
  };
  const names = (rows: Record<string, unknown>, empty: string) =>
    Object.keys(rows).length ? Object.keys(rows) : empty;

  const host = command
    .commandsGroup(cliLabel("접근 권한", "Access"))
    .command("host")
    .description(
      cliLabel("MCP 호스트의 읽기 권한 확인 또는 변경", "List or change what a named MCP host may read"),
    )
    .action(async () => {
      const { hosts } = await readPermissions(await base());
      print(hosts, names(hosts, cliLabel("승인된 호스트가 없습니다.", "No hosts granted.")));
    });
  host
    .command("grant <name>")
    .description(
      cliLabel(
        "ata mcp --host <name> 범위를 폴더나 --project로 제한",
        "Limit ata mcp --host <name> to folders or --project",
      ),
    )
    .option(
      "--allow <path...>",
      cliLabel("읽을 수 있는 보관함 폴더나 노트", "vault folders or notes it may read"),
    )
    .option(
      "--exclude <path...>",
      cliLabel("허용된 범위에서도 숨길 폴더나 노트", "folders or notes to hide, even if allowed"),
    )
    .option("--confirm", cliLabel("권한 저장", "store this grant"))
    .action(async (name: string, opts: { allow?: string[]; exclude?: string[]; confirm?: boolean }) => {
      const input = { allow: opts.allow, exclude: opts.exclude, project: projectName() };
      if (!input.allow && !input.project)
        throw new UserError("Name what this host may read with --allow or --project.");
      const ws = await base();
      await grant({ name, ...input }, opts.confirm, () => grantHost(ws, name, input));
    });
  host
    .command("revoke <name>")
    .description(
      cliLabel(
        "호스트 권한 회수(열린 연결에도 적용)",
        "Remove a host grant; open connections lose access",
      ),
    )
    .action(async (name: string) => {
      await revokeHost(await base(), name);
      print({ status: "revoked", name }, cliLabel(`승인 취소 · ${name}`, `Revoked · ${name}`));
    });

  const client = command
    .command("client")
    .description(
      cliLabel("승인된 외부 MCP 프로그램 목록 또는 실행", "List or use approved external MCP programs"),
    )
    .action(async () => {
      const { clients } = await readPermissions(await base());
      print(clients, names(clients, cliLabel("승인된 프로그램이 없습니다.", "No programs approved.")));
    });
  client
    .command("grant <name>")
    .description(
      cliLabel(
        "프로그램 하나와 지정한 읽기 전용 도구 승인",
        "Approve one program and its named read-only tools",
      ),
    )
    .requiredOption(
      "--command <path>",
      cliLabel(
        "절대 경로(내 파일 및 네트워크 권한으로 실행됨)",
        "absolute path; it runs with your file and network access",
      ),
    )
    .option(
      "--arg <value>",
      cliLabel(
        "프로그램 인수, 반복 가능(플래그는 --arg=--flag)",
        "program argument, repeatable; write --arg=--flag for flags",
      ),
      collect,
    )
    .option(
      "--tool <name>",
      cliLabel("제공 가능한 읽기 전용 도구, 반복 가능", "read-only tool it may offer, repeatable"),
      collect,
    )
    .option("--confirm", cliLabel("권한 저장", "store this grant"))
    .action(
      async (
        name: string,
        opts: { command: string; arg?: string[]; tool?: string[]; confirm?: boolean },
      ) => {
        const input = {
          command: opts.command,
          args: opts.arg ?? [],
          tools: opts.tool ?? [],
          project: projectName(),
        };
        const ws = await base();
        await grant({ name, ...input }, opts.confirm, () => grantClient(ws, name, input));
      },
    );
  client
    .command("revoke <name>")
    .description(cliLabel("승인한 프로그램 제거", "Remove an approved program"))
    .action(async (name: string) => {
      await revokeClient(await base(), name);
      print({ status: "revoked", name }, cliLabel(`승인 취소 · ${name}`, `Revoked · ${name}`));
    });
  const external = () => {
    if (flags().local) throw new UserError("--local does not start external programs.");
    return { signal, project: projectName() };
  };
  client
    .command("tools <name>")
    .description(
      cliLabel("프로그램을 실행해 승인된 도구 표시", "Start the program and list its approved tools"),
    )
    .action(async (name: string) => {
      const rows = await withClient(await base(), name, external(), (c) => c.tools());
      print(rows, rows.length ? rows.map((r) => `${r.name}  ${r.description}`) : "No approved tools.");
    });
  client
    .command("call <name> <tool>")
    .description(
      cliLabel(
        "승인된 도구를 호출하고 신뢰할 수 없는 출력 표시",
        "Call one approved tool and print its untrusted output",
      ),
    )
    .option("--input <json>", cliLabel("도구 인수(JSON 객체)", "tool arguments as a JSON object"))
    .action(async (name: string, tool: string, opts: { input?: string }) => {
      const input = jsonObject(opts.input, "--input");
      const result = await withClient(await base(), name, external(), (c) => c.call(tool, input));
      print({ ...result, untrusted: true }, [
        chalk.yellow(
          cliLabel(
            `검증되지 않은 출력: ${name} · ${redact(tool)}`,
            `Untrusted output from ${name} · ${redact(tool)}`,
          ),
        ),
        result.text,
      ]);
      if (result.failed) process.exitCode = 1;
    });

  const skill = command
    .command("skill")
    .description(cliLabel("프로필의 스킬 목록 또는 승인", "List or approve skills from your profile"))
    .action(async () => {
      const rows = await listSkills(await base());
      print(
        rows,
        rows.length
          ? rows.map((r) => `${r.name}  ${r.state}`)
          : cliLabel("스킬을 찾을 수 없습니다.", "No skills found."),
      );
    });
  skill
    .command("show <name>")
    .description(
      cliLabel("승인 전 스킬과 다이제스트 읽기", "Read a skill and its digest before approving it"),
    )
    .action(async (name: string) => {
      const found = await readSkill(await base(), name);
      print(found, [redact(found.text), chalk.dim(found.digest)]);
    });
  skill
    .command("approve <name>")
    .description(
      cliLabel(
        "검토한 원문을 승인하고 --skill로 사용",
        "Approve the exact text you reviewed; use it with --skill",
      ),
    )
    .requiredOption(
      "--expect <digest>",
      cliLabel("ata skill show의 다이제스트", "digest from ata skill show"),
    )
    .option("--confirm", cliLabel("승인 저장", "store this approval"))
    .action(async (name: string, opts: { expect: string; confirm?: boolean }) => {
      const ws = await base();
      const found = await readSkill(ws, name);
      if (found.digest !== opts.expect) throw new UserError("The skill changed. Review it again.");
      await grant({ skill: found.name, digest: found.digest }, opts.confirm, () =>
        approveSkill(ws, name, opts.expect),
      );
    });
  skill
    .command("revoke <name>")
    .description(cliLabel("승인 철회", "Withdraw an approval"))
    .action(async (name: string) => {
      await revokeSkill(await base(), name);
      print({ status: "revoked", name }, cliLabel(`승인 취소 · ${name}`, `Revoked · ${name}`));
    });
}
