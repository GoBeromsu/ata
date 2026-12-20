import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { initialize } from "../src/config.ts";
export async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ata-tests-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = {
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
  return { root, env, ws };
}
