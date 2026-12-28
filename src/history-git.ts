import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdtempDisposable,
  readdir,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Workspace } from "./config.ts";
import type { Original } from "./history-store.ts";
import { Unconfirmed } from "./policy.ts";
import { hash, readBounded, statIfPresent, UserError } from "./safety.ts";

// Trusted, operation-local approval, never supplied by a remote client.
export type GitApproval = Readonly<{
  repository: string;
  paths: readonly string[];
  hooks: boolean;
  acknowledgeRemotePushRisk: true;
}>;

function runner(vault: string, gitDir: string, index: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  return (...args: string[]) => {
    try {
      return execFileSync("git", args, {
        cwd: vault,
        env: {
          ...env,
          GIT_DIR: gitDir,
          GIT_WORK_TREE: vault,
          GIT_INDEX_FILE: index,
          GIT_LITERAL_PATHSPECS: "1",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          GIT_CEILING_DIRECTORIES: vault,
          GIT_NO_LAZY_FETCH: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30000,
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch {
      throw new Unconfirmed("Git operation refused or failed.");
    }
  };
}

function requireClean(ok: boolean) {
  if (!ok) throw new Unconfirmed("Check Git approval, staging, HEAD and working copy.");
}

async function hooks(vault: string, git: ReturnType<typeof runner>, path: string) {
  const config = git("config", "--list", "-z").toString().split("\0");
  requireClean(
    !config.some((key) => /^(core\.(hookspath|fsmonitor)|hook\.|extensions\.worktreeconfig)/i.test(key)),
  );
  for (const flags of [[], ["--cached"]]) {
    const attributes = git("check-attr", "-z", ...flags, "--all", "--", path)
      .toString()
      .split("\0");
    for (let i = 1; i < attributes.length; i += 3) requireClean(attributes[i] !== "filter");
  }
  const dir = join(vault, ".git", "hooks");
  if (!(await statIfPresent(dir))) return;
  requireClean((await lstat(dir)).isDirectory());
  for (const name of await readdir(dir)) {
    if (name.endsWith(".sample")) continue;
    const file = await lstat(join(dir, name));
    requireClean(file.isFile() && !(file.mode & 0o111));
  }
}

export async function prepareGit(
  ws: Workspace,
  change: {
    path: string;
    original: Original;
    next: Buffer | null;
  },
  approval?: GitApproval,
) {
  if (!approval) return;
  const { vault } = ws;
  const { path, original, next } = change;
  const dir = join(vault, ".git");
  const index = join(dir, "index");
  const git = runner(vault, dir, index);
  const text = (...args: string[]) =>
    git(...args)
      .toString()
      .trim();
  const permit = async () => {
    requireClean(
      approval.repository === vault &&
        approval.acknowledgeRemotePushRisk === true &&
        approval.paths.some((root) => path === root || path.startsWith(`${root}/`)),
    );
    requireClean(!!(await statIfPresent(dir))?.isDirectory() && (await realpath(dir)) === dir);
    for (const name of ["HEAD", "index", "config"]) {
      const file = await statIfPresent(join(dir, name));
      requireClean(!!file?.isFile() && file.nlink === 1);
    }
    for (const name of [
      "commondir",
      "index.lock",
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-apply",
      "rebase-merge",
      "sequencer",
      "objects/info/alternates",
    ])
      requireClean(!(await statIfPresent(join(dir, name))));
    let parent = vault;
    for (const part of path.split("/").slice(0, -1)) {
      parent = join(parent, part);
      requireClean(!(await statIfPresent(join(parent, ".git"))));
    }
    if (approval.hooks !== true) await hooks(vault, git, path);
    requireClean(resolve(text("rev-parse", "--show-toplevel")) === vault);
  };
  await permit();
  const head = text("rev-parse", "--verify", "HEAD");
  const branch = text("symbolic-ref", "HEAD");
  const target = () => text("ls-files", "--stage", "-z", "--", path);
  const initial = target();
  const base = text("ls-tree", "-z", head, "--", path);
  const blob = base.match(/^100644 blob ([0-9a-f]+)\t/)?.[1];
  if (original) {
    requireClean(
      !((await lstat(join(vault, path))).mode & 0o111) &&
        !!blob &&
        initial === `100644 ${blob} 0\t${path}\0` &&
        git("cat-file", "blob", `${head}:${path}`).equals(original.bytes),
    );
  } else requireClean(!initial && !base);
  const stable = () =>
    requireClean(
      text("rev-parse", "HEAD") === head &&
        text("symbolic-ref", "HEAD") === branch &&
        target() === initial,
    );
  const check = async () => {
    await permit();
    stable();
  };
  await check();
  return {
    head,
    check,
    async commit(root: string, id: string, verify: () => Promise<void>) {
      // Use a private detached HEAD so a race cannot rebase a stale index onto
      // another writer's commit. Only promote a verified tree by compare-and-swap.
      await using scratch = await mkdtempDisposable(join(root, "git-"));
      const work = scratch.path;
      await writeFile(join(work, "commondir"), `${dir}\n`, { mode: 0o600, flag: "wx" });
      await writeFile(join(work, "HEAD"), `${head}\n`, { mode: 0o600, flag: "wx" });
      const isolated = runner(vault, work, join(work, "index"));
      await check();
      isolated("read-tree", head);
      isolated("add", "-A", "--", path);
      const tree = isolated("write-tree").toString().trim();
      requireClean(
        git("diff-tree", "--no-renames", "-r", "--name-only", "-z", head, tree).toString() ===
          `${path}\0`,
      );
      if (next) requireClean(git("cat-file", "blob", `${tree}:${path}`).equals(next));
      await verify();
      await check();
      isolated("commit", "-m", `ata: ${id}`);
      const oid = isolated("rev-parse", "HEAD").toString().trim();
      requireClean(text("show", "-s", "--format=%P:%T", oid) === `${head}:${tree}`);
      await verify();
      await check();
      const lock = `${index}.lock`;
      await copyFile(index, lock, constants.COPYFILE_EXCL);
      let installed = false;
      try {
        const prior = hash(await readBounded(lock, 64 * 1024 * 1024));
        const update = runner(vault, dir, lock);
        if (next)
          update(
            "update-index",
            "--add",
            "--cacheinfo",
            "100644",
            text("rev-parse", `${tree}:${path}`),
            path,
          );
        else update("update-index", "--force-remove", "--", path);
        await verify();
        stable();
        git("update-ref", branch, oid, head);
        requireClean(
          text("rev-parse", "HEAD") === oid &&
            text("symbolic-ref", "HEAD") === branch &&
            hash(await readBounded(index, 64 * 1024 * 1024)) === prior,
        );
        await rename(lock, index);
        installed = true;
        requireClean(
          text("rev-parse", "HEAD") === oid &&
            !git("diff", "--cached", "--name-only", oid, "--", path).length,
        );
        return oid;
      } catch {
        throw new UserError("Git publication interrupted.");
      } finally {
        if (!installed) await unlink(lock);
      }
    },
  };
}
