// Disposable SDK login with a synthetic key, without a provider request.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "ata-storage-"));
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = root;
process.env.SENPI_CODING_AGENT_DIR = root;
const senpi = process.argv[2] === "senpi";
const { ModelRuntime, SessionManager } = await import(
  senpi ? "@code-yeongyu/senpi" : "@earendil-works/pi-coding-agent"
);
const authPath = join(root, "auth.json");
const options = { agentDir: root, authPath, modelsPath: null, allowModelNetwork: false };
try {
  const first = await ModelRuntime.create(options);
  const key = randomUUID();
  let count = 0;
  await first.login("openai", "api_key", {
    prompt: async (p) => {
      count++;
      assert.ok(p.type === "secret" || p.type === "text");
      return key;
    },
    notify() {},
  });
  await first.settleCredentialWrites?.();
  assert.equal(count, 1);
  const reopened = await ModelRuntime.create(options);
  assert.ok((await reopened.getAvailable("openai")).length);
  assert.equal((await stat(authPath)).mode & 0o077, 0);
  const dir = join(root, "sessions");
  const manager = SessionManager.create(root, dir);
  await manager.persistHeaderNow?.();
  manager.appendCustomEntry("ata-run", { status: "pending" });
  let marker = false;
  try {
    marker = (await readFile(manager.getSessionFile(), "utf8")).includes("ata-run");
  } catch {}
  manager.appendMessage({ role: "user", content: "Probe", timestamp: Date.now() });
  const file = manager.getSessionFile();
  assert.ok(!(await readFile(file, "utf8")).includes(key));
  assert.ok((await SessionManager.open(file, dir).getEntries()).some((e) => e.customType === "ata-run"));
  console.log({
    loginPrompts: count,
    authReused: true,
    explicitHeader: !!manager.persistHeaderNow,
    markerBeforePrompt: marker,
  });
} finally {
  await rm(root, { recursive: true, force: true });
}
