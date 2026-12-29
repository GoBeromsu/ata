import { chmod, copyFile, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { initialize } from "../src/config.ts";

export async function peerRuntime(root: string) {
  if (!((await stat(process.execPath)).mode & 0o022)) return process.execPath;
  const executable = join(root, "node");
  await copyFile(process.execPath, executable);
  await chmod(executable, 0o700);
  return executable;
}

export async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ata-tests-")));
  const cleanup = new AsyncDisposableStack();
  cleanup.defer(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }));
  t.after(() => cleanup.disposeAsync());
  const env = {
    NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE
      ? resolve(process.env.NODE_COMPILE_CACHE)
      : undefined,
    HOME: root,
    PATH: process.env.PATH,
    ATA_HOME: join(root, "ata-home"),
    PI_CODING_AGENT_DIR: join(root, "pi"),
    SENPI_CODING_AGENT_DIR: join(root, "senpi"),
    ATA_NO_UPDATE: "1",
    NO_COLOR: "1",
    CI: "true",
  };
  for (const [key, value] of Object.entries(env)) if (value) process.env[key] = value;
  const ws = await initialize({ home: env.ATA_HOME, vault: join(root, "vault") });
  return { root, env, ws, cleanup };
}
