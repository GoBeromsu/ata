// Terminal commands for projects, held drafts and note changes. A write runs only after its
// proposal was shown and the person at the keyboard confirmed that exact proposal.
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AuditItem } from "../audit.ts";
import { jsonObject } from "../cli-knowledge.ts";
import {
  auditNotes,
  createProject,
  describeDraft,
  describeProject,
  draftList,
  editProject,
  gitConsent,
  listVersions,
  loadProject,
  type ProjectChange,
  type Proposal,
  projects,
  proposeEdit,
  proposeRestore,
  recoverDraft,
} from "../commands.ts";
import type { Workspace } from "../config.ts";
import type { Access } from "../permissions.ts";
import { readBounded, UserError } from "../safety.ts";
import type { SaveSelection } from "../save-turn.ts";
import { MAX_NOTE } from "../vault.ts";
import type { Select } from "./choose.ts";
import type { Translate } from "./design.ts";
import {
  appliedPage,
  auditPage,
  changePage,
  draftPage,
  draftsPage,
  entriesPage,
  type Page,
  projectPage,
  savedPage,
  savePage,
  versionsPage,
} from "./views.ts";

export type Target = { path: string; line?: number; end?: number };
export type Desk = {
  t: Translate;
  // The folder without project limits. Projects are curated and compositions were made through it.
  base: Workspace;
  // The selected project. Use access.ws for notes, drafts, history and the conversation.
  access: Access;
  page?: Page;
  signal: AbortSignal;
  // A new time limit for one write, taken after the person confirmed.
  budget: () => AbortSignal;
  show: (page: Page, remember?: boolean) => void;
  // Back to the view before a preview, with one status line.
  dismiss: (message: string) => void;
  // The second choice confirms. Cancelling in any way answers false.
  confirm: (title: string, accept: string) => Promise<boolean>;
  choose: Select;
  note: (ref: string) => Target;
  // Switch project and start a new conversation.
  select: (name?: string) => Promise<void>;
  // Open the same project again after its rules changed.
  reopen: () => Promise<void>;
  // What /save means now: the visible answer, or one turn of the main conversation by ID.
  answer: (turnId?: string) => { ws: Workspace; selection: SaveSelection };
  // Outside edits reported since the last /audit. Reading them clears them.
  observed: () => AuditItem[];
};

type Kind = "flag" | "word" | "text";
// Options use the CLI names. A word takes one token, text runs to the next option.
export function options(input: string, spec: Record<string, Kind>, t: Translate, strict = true) {
  const values = new Map<string, string[]>();
  const rest: string[] = [];
  let name: string | undefined;
  let from = 0;
  const take = (to: number) => {
    const piece = input.slice(from, to).trim();
    if (name === undefined) {
      if (piece) rest.push(piece);
      return;
    }
    const kind = spec[name];
    const value = kind === "flag" ? "" : kind === "word" ? (piece.split(/\s/, 1)[0] ?? "") : piece;
    if (kind !== "flag" && !value)
      throw new UserError(t(`--${name} 뒤에 값을 적으세요.`, `Add a value after --${name}.`));
    values.set(name, [...(values.get(name) ?? []), value]);
    const after = piece.slice(value.length).trim();
    if (after) rest.push(after);
  };
  for (const match of input.matchAll(/(?:^|\s)--([a-z][a-z-]*)(?=\s|$)/g)) {
    const flag = match[1] ?? "";
    if (!Object.hasOwn(spec, flag)) {
      if (strict) throw new UserError(t(`알 수 없는 옵션 --${flag}`, `Unknown option --${flag}.`));
      continue;
    }
    take(match.index);
    name = flag;
    from = match.index + match[0].length;
  }
  take(input.length);
  return {
    rest: rest.join(" "),
    has: (flag: string) => values.has(flag),
    all: (flag: string) => values.get(flag) ?? [],
    one(flag: string) {
      const found = values.get(flag);
      if (found && found.length > 1)
        throw new UserError(t(`--${flag} 는 한 번만 쓰세요.`, `Use --${flag} once.`));
      return found?.[0];
    },
  };
}
type Options = ReturnType<typeof options>;

// The text after the first bar, exactly as typed. Only the bar and one space or line break go.
export const inline = (raw: string) => raw.slice(raw.indexOf("|") + 1).replace(/^[ \n]/, "");

function whole(raw: string | undefined, t: Translate) {
  if (raw === undefined) return;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1)
    throw new UserError(t("줄 번호는 1 이상의 숫자입니다.", "Use a line number from 1."));
  return n;
}

// A number means the row on the visible list, never a position the person cannot see.
async function listed(desk: Desk, ref: string, row: RegExp, ids: () => Promise<string[]>) {
  if (/^\d{1,2}$/.test(ref)) {
    const id = row.exec(desk.page?.select?.[Number(ref) - 1] ?? "")?.[1];
    if (id) return id;
    throw new UserError(
      desk.t("화면의 목록에 있는 번호를 입력하세요.", "Enter a number from the list on screen."),
    );
  }
  const found = ref.length >= 8 ? (await ids()).filter((id) => id.startsWith(ref)) : [];
  if (found.length !== 1 || !found[0])
    throw new UserError(
      desk.t(
        "목록의 번호나 ID 앞 8자 이상을 입력하세요.",
        "Use a number from the list or at least 8 characters of the ID.",
      ),
    );
  return found[0];
}

const gitFlags = { git: "text", "git-push-risk": "flag", "git-hooks": "flag" } as const;
// Typed here by the person, like the CLI flags. Without the risk flag the refusal names the remotes.
async function consent(desk: Desk, o: Options) {
  const paths = o.all("git");
  if (!paths.length) {
    if (o.has("git-push-risk") || o.has("git-hooks"))
      throw new UserError(
        desk.t("--git 뒤에 허용할 볼트 경로를 적으세요.", "Name the approved paths with --git."),
      );
    return;
  }
  return gitConsent(desk.access.ws, {
    paths,
    hooks: o.has("git-hooks"),
    acknowledgedPushRisk: o.has("git-push-risk"),
  });
}

export async function saveOptions(desk: Desk, arg: string) {
  const o = options(arg, gitFlags, desk.t, false);
  return { value: o.rest, git: await consent(desk, o) };
}

async function project(desk: Desk, arg: string) {
  const { t, base } = desk;
  const current = desk.access.project?.project.name;
  const everything = t("폴더 전체", "whole folder");
  if (!arg) {
    const rows = await projects(base);
    if (!rows.length)
      return desk.show({
        title: t("프로젝트", "Projects"),
        caption: t("아직 프로젝트가 없습니다.", "No projects yet."),
        notes: [t("/project create 이름 | 폴더", "/project create name | folder")],
      });
    const tick = (on: boolean) => (on ? "✓  " : "");
    const { value } = await desk.choose(
      {
        title: t("프로젝트 선택", "Choose a project"),
        choices: [
          {
            value: "0",
            label: t("프로젝트 없음", "No project"),
            description: tick(!current) + everything,
          },
          ...rows.map((row, i) => ({
            value: String(i + 1),
            label: row.name,
            description: tick(row.name === current) + (row.folders?.join(", ") ?? everything),
          })),
        ],
      },
      desk.signal,
    );
    return desk.select(rows[Number(value) - 1]?.name);
  }
  const verb = arg.split(/\s/, 1)[0] ?? "";
  const value = arg.slice(verb.length).trim();
  if (arg === "off") return desk.select(undefined);
  if (verb === "show") {
    const name = value || current;
    if (!name) throw new UserError(t("/project show 이름", "Name a project: /project show <name>."));
    return desk.show(projectPage(await describeProject(base, name), t));
  }
  if (verb === "create") {
    const [name = "", ...folders] = value.split("|").map((part) => part.trim());
    const chosen = folders.filter(Boolean);
    if (!name) throw new UserError(t("/project create 이름 | 폴더", "/project create name | folder"));
    const created = await createProject(base, name, chosen.length ? chosen : undefined);
    return desk.show({
      ...projectPage(await describeProject(base, created.name), t),
      caption: t("프로젝트를 만들었습니다.", "Project created"),
      notes: [`/project ${created.name}`],
    });
  }
  await desk.select(arg);
}

const curated = {
  pin: { remove: "unpin", flags: { line: "word" }, ko: "고정한 근거", en: "Pinned evidence" },
  exclude: { remove: "include", flags: {}, ko: "제외한 노트와 폴더", en: "Excluded notes" },
  style: {
    remove: "unstyle",
    flags: { line: "word", end: "word" },
    ko: "문체 예문",
    en: "Style examples",
  },
} as const;

async function curate(desk: Desk, cmd: keyof typeof curated, arg: string) {
  const { t, base } = desk;
  const name = desk.access.project?.project.name;
  if (!name)
    throw new UserError(
      t("먼저 /project 로 프로젝트를 고르세요.", "Choose a project with /project first."),
    );
  const { remove, flags, ko, en } = curated[cmd];
  const o = options(arg, { remove: "flag", reason: "text", ...flags }, t);
  if (!o.rest) return desk.show(entriesPage(t(ko, en), name, (await loadProject(base, name))[cmd], t));
  const target = desk.note(o.rest);
  const { path } = target;
  const reason = o.one("reason");
  const line = whole(o.one("line"), t) ?? target.line;
  const change: ProjectChange = o.has("remove")
    ? { action: remove, path }
    : cmd === "style"
      ? { action: cmd, path, line, end: whole(o.one("end"), t) ?? target.end, reason }
      : cmd === "pin"
        ? { action: cmd, path, line, reason }
        : { action: cmd, path, reason };
  await editProject(base, name, change);
  // A pin or a lifted exclusion widens the project, which only a newly opened project sees.
  await desk.reopen();
  desk.show(projectPage(await describeProject(base, name), t), false);
}

// Shows one proposal, asks, and applies only that proposal. Removing a note asks a second time.
async function review(desk: Desk, proposal: Proposal) {
  const { t } = desk;
  const { preview, diff } = proposal;
  desk.show(changePage(preview, diff, t));
  const restore = preview.kind === "restore";
  const agreed =
    (await desk.confirm(
      restore
        ? t("이 변경을 되돌릴까요?", "Undo this change?")
        : t("이 수정을 적용할까요?", "Apply this edit?"),
      restore ? t("되돌리기", "Restore") : t("적용", "Apply"),
    )) &&
    (!preview.deletes ||
      (await desk.confirm(
        t("노트 파일이 삭제됩니다. 삭제할까요?", "This deletes the note file. Delete it?"),
        t("삭제", "Delete"),
      )));
  if (!agreed)
    return desk.dismiss(t("취소했습니다. 노트는 그대로입니다.", "Cancelled. The note is unchanged."));
  const entry = await proposal.apply({
    expect: preview.expectedDigest,
    confirmDelete: preview.deletes,
  });
  desk.show(appliedPage(entry, t), false);
}

async function fileText(file: string, t: Translate) {
  const path = file.startsWith("~/") ? join(homedir(), file.slice(2)) : resolve(file);
  const bytes = await readBounded(path, MAX_NOTE);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new UserError(t("UTF-8 텍스트 파일을 지정하세요.", "Provide a UTF-8 text file."));
  }
}

async function edit(desk: Desk, arg: string, raw: string) {
  const { t } = desk;
  const bar = arg.indexOf("|");
  const o = options(
    bar < 0 ? arg : arg.slice(0, bar),
    { file: "text", "allow-body": "flag", ...gitFlags },
    t,
  );
  const file = o.one("file");
  if (!o.rest || bar < 0 === (file === undefined))
    throw new UserError(
      t(
        "/edit 노트 --file 새파일  또는  /edit 노트 | 새 전체 내용",
        "/edit note --file new-file  or  /edit note | complete new text",
      ),
    );
  const { path } = desk.note(o.rest);
  const after = file === undefined ? inline(raw) : await fileText(file, t);
  const git = await consent(desk, o);
  await review(
    desk,
    await proposeEdit(desk.access.ws, path, after, { allowBody: o.has("allow-body"), git }),
  );
}

async function versions(desk: Desk, arg: string) {
  const path = arg ? desk.note(arg).path : undefined;
  desk.show(versionsPage(await listVersions(desk.access.ws, path), desk.t, path));
}

async function restore(desk: Desk, arg: string) {
  const o = options(arg, gitFlags, desk.t);
  const { ws } = desk.access;
  const id = await listed(desk, o.rest, /^\/restore (\S+)$/, async () =>
    (await listVersions(ws)).map((row) => row.id),
  );
  await review(desk, await proposeRestore(ws, id, await consent(desk, o)));
}

async function drafts(desk: Desk, arg: string) {
  const { t } = desk;
  const { ws } = desk.access;
  if (!arg) return desk.show(draftsPage(await draftList(ws), t));
  const verb = /^\d{1,2}$/.test(arg) ? "show" : (arg.split(/\s/, 1)[0] ?? "");
  const value = verb === arg.split(/\s/, 1)[0] ? arg.slice(verb.length).trim() : arg;
  const find = (ref: string) =>
    listed(desk, ref, /^\/drafts (?:show|recover) (\S+)$/, async () =>
      (await draftList(ws)).map((row) => row.id),
    );
  if (verb === "show") return desk.show(draftPage(await describeDraft(ws, await find(value)), t));
  if (verb !== "recover")
    throw new UserError(
      t(
        "/drafts · /drafts show 번호 · /drafts recover 번호",
        "/drafts · /drafts show <n> · /drafts recover <n>",
      ),
    );
  const o = options(
    value,
    {
      fields: "text",
      template: "word",
      reflection: "text",
      "allow-body": "flag",
      ...gitFlags,
    },
    t,
  );
  const id = await find(o.rest);
  const draft = await describeDraft(ws, id);
  const added = {
    template: o.one("template"),
    reflection: o.one("reflection"),
    fields: jsonObject(o.one("fields"), "--fields"),
  };
  const git = await consent(desk, o);
  desk.show(draftPage(draft, t, added));
  if (!(await desk.confirm(t("이 초안을 발행할까요?", "Publish this draft?"), t("발행", "Publish"))))
    return desk.dismiss(t("발행하지 않았습니다.", "Not published."));
  const result = await recoverDraft(
    ws,
    id,
    draft.revision,
    { ...added, allowBody: o.has("allow-body"), git },
    desk.budget(),
  );
  desk.show(
    "entry" in result
      ? appliedPage(result.entry, t)
      : savedPage(result.receipt, t, t("초안을 노트로 발행했습니다.", "Draft published")),
    false,
  );
}

async function audit(desk: Desk) {
  const report = await auditNotes(desk.access, desk.signal);
  desk.show(auditPage(report, desk.observed(), desk.t));
}

// Reached only from text the person entered. Model output, quoted text and notes never call this.
async function save(desk: Desk, arg: string) {
  const { t } = desk;
  const { value, git } = await saveOptions(desk, arg);
  const { ws, selection } = desk.answer(value || undefined);
  const project = desk.access.project?.project.name;
  const { previewSaveTurn, confirmSaveTurn, cancelSaveTurn } = await import("../save-turn.ts");
  const preview = await previewSaveTurn(ws, selection, { project, signal: desk.signal });
  try {
    desk.show(savePage(preview, t));
    if (preview.status !== "ready") return;
    if (
      !(await desk.confirm(
        git
          ? t("새 노트로 저장하고 Git에 기록할까요?", "Save and commit this note?")
          : t("이 내용을 새 노트로 저장할까요?", "Save this as a new note?"),
        t("저장", "Save"),
      ))
    )
      return desk.dismiss(t("저장하지 않았습니다.", "Not saved."));
    const receipt = await confirmSaveTurn(ws, selection, {
      project,
      git,
      signal: desk.budget(),
      preview,
      expectedDigest: preview.digest,
      interactive: true,
    });
    desk.show(savedPage(receipt, t, t("대화를 새 노트로 저장했습니다.", "Saved as a new note")), false);
  } finally {
    // One preview authorizes at most one save. Anything else leaves it unusable.
    cancelSaveTurn(preview);
  }
}

const handlers: Record<string, (desk: Desk, arg: string, raw: string) => Promise<void>> = {
  project,
  pin: (desk, arg) => curate(desk, "pin", arg),
  exclude: (desk, arg) => curate(desk, "exclude", arg),
  style: (desk, arg) => curate(desk, "style", arg),
  drafts,
  edit,
  versions,
  restore,
  audit,
  lint: audit,
  save,
};
export const knowledge = (cmd: string) => (Object.hasOwn(handlers, cmd) ? handlers[cmd] : undefined);
