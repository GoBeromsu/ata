import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { type Chat, converse, restoreChat } from "../src/chat.ts";
import { noteStamp, withScope } from "../src/scope.ts";
import { palette } from "../src/terminal/design.ts";
import { conversation } from "../src/terminal/views.ts";
import { provider } from "./provider.ts";

for (const scenario of ["search", "read_passage", "route", "two versions", "withdrawal"]) {
  test(`Answer provenance during ${scenario} keeps the first version or refuses lost access`, async (t) => {
    const options: { replyGate?: Promise<void> } = {};
    const f = await provider(t, options);
    let exclude: string[] = [];
    const ws = withScope(f.ws, () => ({ project: { exclude } }));
    const chat: Chat = { turns: [] };
    const signal = AbortSignal.timeout(12000);
    const path = scenario === "route" ? "Bridge.md" : "Evidence.md";
    if (scenario === "route") {
      await writeFile(join(ws.vault, path), "[[Evidence]] and [[Destination]]");
      await writeFile(join(ws.vault, "Destination.md"), "ROUTE_TARGET");
    }
    const before = noteStamp(ws, path);
    assert.ok(before);
    f.behavior.mode = ["read_passage", "two versions"].includes(scenario) ? "search-read" : "search";
    f.behavior.answer = "OLDER_RESULT [1]";
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    f.behavior.onStart = () => {
      if (f.requests.length === (scenario === "read_passage" ? 3 : 2)) {
        options.replyGate = gate.promise;
        started.resolve();
      }
    };
    const reply = converse(ws, chat, "Find retrieval", { signal });
    try {
      await Promise.race([started.promise, reply.then(() => assert.fail("No search"))]);
      const packet = JSON.stringify(f.requests.at(-1));
      assert.match(packet, /PRIVATE_PASSAGE/);
      if (scenario === "route") assert.match(packet, /ROUTE_TARGET/);
      if (scenario === "withdrawal") exclude = [path];
      else await writeFile(join(ws.vault, path), "SECOND_VERSION");
    } finally {
      gate.resolve();
    }
    if (scenario === "withdrawal") {
      await assert.rejects(reply, /access changed/i);
      assert.equal(chat.turns.length, 0);
      return;
    }
    const turn = await reply;
    if (scenario === "two versions") assert.match(JSON.stringify(f.requests.at(-1)), /SECOND_VERSION/);
    assert.equal(turn.origin?.notes.find((n) => n.path === path)?.stamp, before);
    assert.ok(chat.id);
    const restored = await restoreChat(ws, chat.id, signal);
    f.behavior.answer = "Fresh answer";
    await converse(ws, restored, "Next", { signal });
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /OLDER_RESULT|PRIVATE_PASSAGE/);
    const rows = conversation(restored, "", "", false, 100, palette(false, 0), (_, en) => en);
    assert.match(rows.join("\n"), /OLDER_RESULT[\s\S]*earlier version/);
  });
}
