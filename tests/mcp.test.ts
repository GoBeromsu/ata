import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fixture } from "./fixture.ts";

async function connect(env: NodeJS.ProcessEnv, args: string[]) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve("src/cli.ts"), "mcp", ...args],
    env: env as Record<string, string>,
    stderr: "pipe",
  });
  const client = new Client({ name: "ata-integration", version: "1" });
  await client.connect(transport);
  const pid = transport.pid;
  assert.ok(pid);
  return {
    client,
    async close() {
      await client.close();
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    },
  };
}
test("A separate MCP client sees only search and read, cannot traverse and leaves a content-free audit", async (t) => {
  const { ws, env } = await fixture(t);
  await writeFile(join(ws.vault, "Fixture.md"), "# Learning\n\nRetrieval practice is a fixture.");
  const { client, close } = await connect(env, []);
  try {
    assert.deepEqual((await client.listTools()).tools.map((m) => m.name).sort(), ["read", "search"]);
    const results = await client.callTool({ name: "search", arguments: { query: "retrieval" } });
    assert.match(JSON.stringify(results.structuredContent), /Fixture.md/);
    const r = await client.callTool({ name: "read", arguments: { path: "Fixture.md", line: 3 } });
    assert.match(JSON.stringify(r.structuredContent), /Retrieval practice/);
    const invalid = await client.callTool({ name: "read", arguments: { path: "../ata-home/USER.md" } });
    assert.equal(invalid.isError, true);
    assert.deepEqual(await readdir(ws.vault), ["Fixture.md"]);
  } finally {
    await close();
  }
  const log = await readFile(join(ws.state, "mcp-audit.jsonl"), "utf8");
  assert.match(log, /"complete"/);
  assert.match(log, /"error"/);
  assert.doesNotMatch(log, /retrieval|Fixture|USER\.md/i);
});
test("Optional research is filtered. Capture binds an exact approved payload at launch", async (t) => {
  const { root, ws, env } = await fixture(t);
  const draft = join(root, "approved.json");
  await writeFile(
    draft,
    JSON.stringify({
      title: "My trial",
      text: "Record exactly this.\n",
      source: "https://example.org/trial",
    }),
  );
  const { client, close } = await connect(env, ["--allow-research", "--allow-capture", draft]);
  try {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
      "capture",
      "read",
      "research",
      "search",
    ]);
    await writeFile(draft, JSON.stringify({ title: "Changed", text: "Unauthorized change." }));
    assert.ok(
      (await client.callTool({ name: "research", arguments: { query: "http://127.0.0.1/" } })).isError,
    );
    for (const args of [{ confirm: false }, { confirm: true, text: "Override" }]) {
      const result = await client.callTool({ name: "capture", arguments: args });
      assert.ok(result.isError);
    }
    assert.deepEqual(await readdir(ws.vault), []);
    for (const created of [true, false]) {
      const result = await client.callTool({ name: "capture", arguments: { confirm: true } });
      const receipt = (result.structuredContent as Record<string, unknown>).receipt as {
        path: string;
        created: boolean;
        snapshot: string;
      };
      assert.equal(receipt.created, created);
      assert.equal(await readFile(join(ws.vault, receipt.snapshot), "utf8"), "Record exactly this.\n");
      assert.doesNotMatch(await readFile(join(ws.vault, receipt.path), "utf8"), /Unauthorized/);
    }
  } finally {
    await close();
  }
});
