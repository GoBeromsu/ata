// Run from a clean directory with just ONE candidate installed. No live credential or network needed.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";

const root = await mkdtemp(join(tmpdir(), "ata-probe-"));
process.env.HOME = root;
process.env.PI_CODING_AGENT_DIR = root;
process.env.SENPI_CODING_AGENT_DIR = root;
const pkg = process.argv[2] === "senpi" ? "@code-yeongyu/senpi" : "@earendil-works/pi-coding-agent";
const { ModelRuntime, createAgentSession, SettingsManager, SessionManager, createExtensionRuntime } =
  await import(pkg);
const runtime = await ModelRuntime.create({
  authPath: join(root, "auth.json"),
  modelsPath: null,
  modelsStorePath: join(root, "catalog.json"),
  allowModelNetwork: false,
  refreshOnCreate: false,
});
let session;
try {
  const loader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => "Ata probe",
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources() {},
    async reload() {},
  };
  const sessions = join(root, "sessions");
  const manager = SessionManager.create(root, sessions);
  const model = runtime.getModel("openai", "gpt-4.1");
  assert.ok(model);
  await runtime.setRuntimeApiKey("openai", "fixture-only");
  ({ session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    model,
    modelRuntime: runtime,
    sessionManager: manager,
    settingsManager: SettingsManager.inMemory({ retry: { enabled: false } }),
    resourceLoader: loader,
    tools: ["evidence"],
    customTools: [
      {
        name: "evidence",
        label: "Read",
        description: "Read evidence",
        parameters: { type: "object", properties: {} },
        async execute() {
          return { content: [], details: {} };
        },
      },
    ],
  }));
  assert.deepEqual(session.getActiveToolNames(), ["evidence"]);
  manager.appendCustomEntry("ata-marker", { state: "started" });
  const path = manager.getSessionFile();
  const markerOnly = !!path && existsSync(path);
  manager.appendMessage({ role: "user", content: "Which source?", timestamp: Date.now() });
  await manager.flush?.();
  await manager.persistHeaderNow?.();
  await session.abort();
  const reopened = SessionManager.open(manager.getSessionFile(), sessions);
  const entries = await reopened.getEntries();
  assert.equal(reopened.getSessionId(), manager.getSessionId());
  assert.ok(entries.some((e) => e.type === "custom" && e.customType === "ata-marker"));
  assert.ok(entries.some((e) => e.type === "message" && e.message.role === "user"));
  console.log({
    pkg,
    tools: session.getActiveToolNames(),
    markerOnly,
    restored: true,
    stats: typeof session.getSessionStats,
  });
} finally {
  await session?.dispose();
  await runtime.settleCredentialWrites?.();
  await runtime.dispose?.();
  await rm(root, { recursive: true, force: true });
}
