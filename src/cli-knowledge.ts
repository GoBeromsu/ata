import chalk from "chalk";
import type { Command } from "commander";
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
    .option("--confirm", "apply this change; without it only a preview is shown")
    .option("--expect <digest>", `${what} from the preview, required with --confirm`);
export const withGit = (command: Command) =>
  command
    .option("--git <path...>", "also commit the note, only under these vault paths")
    .option("--git-push-risk", "accept that another tool may push that commit")
    .option("--git-hooks", "allow this repository's own hooks to run");

const lines = (diff: Difference) => [
  chalk.dim(`Line ${diff.line} · ${diff.removedLines} removed · ${diff.addedLines} added`),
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
        chalk.cyan(`Preview · ${preview.deletes ? "delete" : preview.kind} · nothing was written`),
        redact(path),
        ...lines(diff),
        `Apply with the same command and --confirm${flag} --expect ${preview.expectedDigest ?? "absent"}`,
      ]);
    }
    const entry = await proposal.apply({ expect, confirmDelete: options.confirmDelete });
    print(entry, [
      chalk.cyan(`Applied · ${entry.kind}`),
      redact(entry.path),
      `Undo with ata restore ${entry.id}`,
      ...(entry.commit ? [chalk.dim(`Commit ${entry.commit}`)] : []),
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
    print(project, [chalk.cyan(`${project.name} · updated`), chalk.dim(project.revision)]);
  }

  const project = command
    .commandsGroup("Projects and style")
    .command("project")
    .description("List projects, or create, pair and review one")
    .action(async () => {
      const rows = await projects(await base());
      print(
        rows,
        rows.length ? rows.map((p) => redact(p.name)) : "No projects yet. Use ata project create.",
      );
    });
  project
    .command("show <name>")
    .description("Show folders, pins, exclusions, style and the revision")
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
    .description("Show the project paired with this folder")
    .action(async () => {
      const found = await projectFor(await base(), process.cwd());
      print({ project: found?.name ?? null }, redact(found?.name ?? "No project is paired here."));
    });
  project
    .command("create <name>")
    .description("Create a project, optionally limited to vault folders")
    .option("--folder <path...>", "vault-relative folders; omit for the whole vault")
    .action(async (name: string, opts: { folder?: string[] }) => {
      const created = await createProject(await base(), name, opts.folder);
      print(created, [chalk.cyan(`Created · ${created.name}`), chalk.dim(created.revision)]);
    });
  project
    .command("folders <name>")
    .description("Replace the project folders")
    .option("--folder <path...>", "vault-relative folders")
    .option("--all", "use the whole vault")
    .requiredOption("--expect <revision>", "revision from ata project show")
    .action(async (name: string, opts: { folder?: string[]; all?: boolean; expect: string }) => {
      if (!opts.folder === !opts.all) throw new UserError("Choose --folder or --all.");
      await curate(name, { action: "folders", folders: opts.folder }, opts.expect);
    });
  for (const [action, description] of [
    ["pair", "Use this project when asking from a code folder"],
    ["unpair", "Stop using this project from a code folder"],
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
    ["pin", "pin", "Always include a note as evidence", "unpin"],
    ["exclude", "exclude", "Hide a note or folder from a project", "include"],
    ["style", "style", "Approve a passage you wrote as a style example", "unstyle"],
  ] as const) {
    const item = command
      .command(`${name} [path]`)
      .description(`${description}; no path lists them`)
      .option("--remove", "remove this entry")
      .option("--reason <text>", "why you chose it, stored locally")
      .option("--expect <revision>", "refuse if the project changed since this revision");
    if (name !== "exclude") item.option("--line <line>", "start at this line");
    if (name === "style") item.option("--end <line>", "end at this line");
    item.action(async (path: string | undefined, opts: Curation) => {
      const ws = await base();
      const target = await chosen(ws);
      if (path === undefined) {
        const rows = (await loadProject(ws, target))[key];
        return print(rows, rows.length ? rows.map((r) => redact(r.path)) : "Nothing here yet.");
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
    .description("Rank a public source first in research; no source lists them")
    .option("--remove", "remove this source")
    .option("--reason <text>", "why you prefer it, stored locally")
    .option("--expect <revision>", "refuse if the project changed since this revision")
    .action(async (source: string | undefined, { remove, reason, expect }: Curation) => {
      const ws = await base();
      const target = await chosen(ws);
      if (source === undefined) {
        const rows = (await loadProject(ws, target)).prefer;
        return print(rows, rows.length ? rows.map((r) => r.source) : "Nothing here yet.");
      }
      await curate(
        target,
        remove ? { action: "unprefer", source } : { action: "prefer", source, reason },
        expect,
      );
    });

  const drafts = command
    .commandsGroup("Edit and restore notes")
    .command("drafts")
    .description("List captures and edits held on this computer")
    .action(async () => {
      const rows = await draftList((await scoped()).ws);
      print(
        rows,
        rows.length
          ? rows.map((r) => `${r.id}  ${r.kind} · ${redact(r.title ?? r.path)}`)
          : "No held drafts.",
      );
    });
  drafts
    .command("show <id>")
    .description("Show a held draft and its revision")
    .action(async (id: string) => {
      const draft = await describeDraft((await scoped()).ws, id);
      print(draft, [
        chalk.cyan(`${draft.kind} · ${redact(draft.path)}`),
        ...(draft.kind === "edit"
          ? [
              ...(draft.stale ? ["The note changed after this edit was held."] : []),
              ...lines(draft.diff),
            ]
          : [
              redact(draft.title),
              ...(draft.target ? [`Already saved as ${redact(draft.target)}`] : []),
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
        .description("Complete and publish a held draft")
        .option("--template <name>", "configured note template")
        .option("--reflection <text>", "replace the held reflection")
        .option("--fields <json>", "add or replace metadata as a JSON object")
        .option("--allow-body", "for a held edit, allow body text to change"),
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
        chalk.cyan("Preview · nothing was published"),
        `${draft.kind} · ${redact(draft.path)}`,
        ...(draft.kind === "edit" ? lines(draft.diff) : [redact(draft.title)]),
        `Publish with the same command and --confirm --expect ${draft.revision}`,
      ]);
    }
    const approval = await git(ws, opts);
    const changes = { template, reflection, fields, allowBody, git: approval };
    const result = await recoverDraft(ws, id, expect, changes, deadline(ws));
    print(result, [
      chalk.cyan(result.status === "duplicate" ? "Already saved" : "Recovered"),
      redact("entry" in result ? result.entry.path : result.receipt.path),
    ]);
  });

  type Edit = SuppliedText & Confirm & GitFlags & { allowBody?: boolean };
  withGit(
    confirmable(
      command
        .command("edit <path>")
        .description("Preview or apply a new full text for one note")
        .option("--text <text>", "complete new note text")
        .option("--file <file>", "complete new note as a UTF-8 file")
        .option("--stdin", "read the complete new note from standard input")
        .option("--allow-body", "allow body text to change, not only properties"),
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
    .description("List changes ata made to notes, newest first")
    .action(async (path?: string) => {
      const rows = await listVersions((await scoped()).ws, path);
      print(
        rows,
        rows.length
          ? rows.map((r) => `${r.id}  ${r.time} · ${r.kind} · ${r.status} · ${redact(r.path)}`)
          : "No changes recorded.",
      );
    });
  withGit(
    confirmable(
      command
        .command("restore <version>")
        .description("Preview or undo one change from ata versions")
        .option("--confirm-delete", "allow removing a note that ata created"),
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
    .description("Report notes changed outside ata, without fixing them")
    .action(async () => {
      const access = await scoped();
      const report = await auditNotes(access, deadline(access.ws));
      const notable = report.items.filter(
        (i) => i.change === "external" || i.status !== "ok" || i.findings?.length,
      );
      print({ ...report, project: access.project?.project.name }, [
        ...(report.policyError ? [redact(report.policyError)] : []),
        ...notable.map(
          (i) =>
            `${i.change} · ${i.status} · ${redact(i.path)}${i.findings?.map((f) => ` · ${f.property}: ${f.reason}`).join("") ?? ""}`,
        ),
        chalk.dim(
          `${report.items.length} checked · ${report.excluded} excluded · ${report.incomplete} incomplete`,
        ),
      ]);
    });

  // Grants come only from someone typing them here, and every grant is shown before it is stored.
  const grant = async (granted: unknown, confirm: boolean | undefined, store: () => Promise<void>) => {
    if (confirm) await store();
    const data = JSON.stringify(granted, null, 2);
    print({ status: confirm ? "granted" : "preview", grant: granted }, [
      chalk.cyan(confirm ? "Granted" : "Preview · nothing was granted. Repeat with --confirm."),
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
    .commandsGroup("Access")
    .command("host")
    .description("List or change what a named MCP host may read")
    .action(async () => {
      const { hosts } = await readPermissions(await base());
      print(hosts, names(hosts, "No hosts granted."));
    });
  host
    .command("grant <name>")
    .description("Limit ata mcp --host <name> to folders or --project")
    .option("--allow <path...>", "vault folders or notes it may read")
    .option("--exclude <path...>", "folders or notes to hide, even if allowed")
    .option("--confirm", "store this grant")
    .action(async (name: string, opts: { allow?: string[]; exclude?: string[]; confirm?: boolean }) => {
      const input = { allow: opts.allow, exclude: opts.exclude, project: projectName() };
      if (!input.allow && !input.project)
        throw new UserError("Name what this host may read with --allow or --project.");
      const ws = await base();
      await grant({ name, ...input }, opts.confirm, () => grantHost(ws, name, input));
    });
  host
    .command("revoke <name>")
    .description("Remove a host grant; open connections lose access")
    .action(async (name: string) => {
      await revokeHost(await base(), name);
      print({ status: "revoked", name }, `Revoked · ${name}`);
    });

  const client = command
    .command("client")
    .description("List or use approved external MCP programs")
    .action(async () => {
      const { clients } = await readPermissions(await base());
      print(clients, names(clients, "No programs approved."));
    });
  client
    .command("grant <name>")
    .description("Approve one program and its named read-only tools")
    .requiredOption("--command <path>", "absolute path; it runs with your file and network access")
    .option("--arg <value>", "program argument, repeatable; write --arg=--flag for flags", collect)
    .option("--tool <name>", "read-only tool it may offer, repeatable", collect)
    .option("--confirm", "store this grant")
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
    .description("Remove an approved program")
    .action(async (name: string) => {
      await revokeClient(await base(), name);
      print({ status: "revoked", name }, `Revoked · ${name}`);
    });
  const external = () => {
    if (flags().local) throw new UserError("--local does not start external programs.");
    return { signal, project: projectName() };
  };
  client
    .command("tools <name>")
    .description("Start the program and list its approved tools")
    .action(async (name: string) => {
      const rows = await withClient(await base(), name, external(), (c) => c.tools());
      print(rows, rows.length ? rows.map((r) => `${r.name}  ${r.description}`) : "No approved tools.");
    });
  client
    .command("call <name> <tool>")
    .description("Call one approved tool and print its untrusted output")
    .option("--input <json>", "tool arguments as a JSON object")
    .action(async (name: string, tool: string, opts: { input?: string }) => {
      const input = jsonObject(opts.input, "--input");
      const result = await withClient(await base(), name, external(), (c) => c.call(tool, input));
      print({ ...result, untrusted: true }, [
        chalk.yellow(`Untrusted output from ${name} · ${redact(tool)}`),
        result.text,
      ]);
      if (result.failed) process.exitCode = 1;
    });

  const skill = command
    .command("skill")
    .description("List or approve skills from your profile")
    .action(async () => {
      const rows = await listSkills(await base());
      print(rows, rows.length ? rows.map((r) => `${r.name}  ${r.state}`) : "No skills found.");
    });
  skill
    .command("show <name>")
    .description("Read a skill and its digest before approving it")
    .action(async (name: string) => {
      const found = await readSkill(await base(), name);
      print(found, [redact(found.text), chalk.dim(found.digest)]);
    });
  skill
    .command("approve <name>")
    .description("Approve the exact text you reviewed; use it with --skill")
    .requiredOption("--expect <digest>", "digest from ata skill show")
    .option("--confirm", "store this approval")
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
    .description("Withdraw an approval")
    .action(async (name: string) => {
      await revokeSkill(await base(), name);
      print({ status: "revoked", name }, `Revoked · ${name}`);
    });
}
