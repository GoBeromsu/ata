import assert from "node:assert/strict";
import { lstat, mkdir, readdir, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { withScope } from "../src/scope.ts";
import type { LocalEmbedding } from "../src/search-embedding.ts";
import { buildIndex, MAX_NOTE, markdownPaths, readNote } from "../src/vault.ts";
import { fixture } from "./fixture.ts";

const embedding: LocalEmbedding = {
  kind: "local",
  provider: "fixture",
  model: "first",
  dimensions: 2,
  embed: (text) => (/ocean|water/.test(text) ? [1, 0] : [0, 1]),
};

test("loopback batches only allowed sections, reorders responses and invalidates on model change", async (t) => {
  const { ws } = await fixture(t);
  const file = join(ws.state, "embedding.json");
  const exclude = ["hidden.md"];
  const scoped = withScope(ws, () => ({ host: { exclude } }));
  const build = (signal?: AbortSignal) => buildIndex(scoped, signal, { embedding: "loopback" });
  const calls: string[][] = [];
  let cancel: AbortController | undefined;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { model, input }: { model: string; input: string[] } = JSON.parse(body);
    calls.push(input);
    if (cancel) {
      cancel.abort();
      return;
    }
    if (input[0] === "redirect") {
      res.writeHead(307, { location: "/other" }).end();
      return;
    }
    if (input[0] === "revoke") exclude.push("a.md");
    const data = input.map((text, index) => ({
      index,
      embedding: text === "bad" ? [1] : embedding.embed(text),
    }));
    res.end(JSON.stringify({ model, data: data.reverse() }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/v1/embeddings`;
  const config = { version: 1, endpoint, model: "fixture", dimensions: 2 };
  const configure = (settings: typeof config) =>
    writeFile(file, JSON.stringify(settings), { mode: 0o600 });
  await writeFile(join(ws.vault, "a.md"), "land\n\nocean");
  await writeFile(join(ws.vault, "hidden.md"), "private");
  await writeFile(join(ws.vault, "embedding.json"), JSON.stringify(config));
  await assert.rejects(build(), /private workspace/);
  await symlink(join(ws.vault, "embedding.json"), file);
  await assert.rejects(build(), /private workspace/);
  await unlink(file);
  await configure({ ...config, endpoint: endpoint.replace("127.0.0.1", "example.invalid") });
  await assert.rejects(build(), /configuration/);
  await configure(config);
  assert.equal((await buildIndex(scoped)).search("land")[0]?.path, "a.md");
  assert.deepEqual(calls, []);
  const index = await build();
  assert.equal((await build()).reused, 1);
  assert.deepEqual(calls, [["land", "ocean"]]);
  assert.throws(() => index.retrieve("water", "hybrid"), /retrieveAsync/);
  assert.equal(index.search("land")[0]?.line, 1);
  const result = await index.retrieveAsync("water", "semantic");
  assert.deepEqual(
    result.items.map((item) => item.line),
    [3],
  );
  assert.deepEqual((await index.retrieveAsync("water")).methods, ["lexical", "graph", "semantic"]);
  await assert.rejects(index.retrieveAsync("bad"), /Invalid local embedding/);
  await assert.rejects(index.retrieveAsync("redirect"), /HTTP 307/);
  await configure({ ...config, model: "second" });
  await assert.rejects(index.retrieveAsync("stale"), /changed/);
  const next = await build();
  assert.equal(next.reused, 0);
  assert.deepEqual(calls.slice(-2), [["redirect"], ["land", "ocean"]]);
  cancel = new AbortController();
  await assert.rejects(next.retrieveAsync("water", "semantic", 1, cancel.signal), {
    name: "AbortError",
  });
  cancel = new AbortController();
  await writeFile(join(ws.vault, "a.md"), "earth");
  await assert.rejects(build(cancel.signal), { name: "AbortError" });
  cancel = undefined;
  const changed = await build();
  assert.equal(changed.reused, 0);
  assert.deepEqual((await changed.retrieveAsync("revoke", "semantic")).items, []);
});

test("project and host intersect; live exclusions remove graph intermediates, vectors and cached hits", async (t) => {
  const { ws } = await fixture(t);
  const files = {
    "team/start.md": "anchor\n\n[[bridge]]",
    "team/bridge.md": "---\nrelated: [end]\n---\nocean",
    "team/end.md": "[[bridge]]\n\n[[extra]]",
    "team/extra.md": "third hop",
    "team/hidden.md": "ocean",
    "other.md": "ocean",
    "team2.md": "ocean",
  };
  await mkdir(join(ws.vault, "team"));
  for (const [path, text] of Object.entries(files)) await writeFile(join(ws.vault, path), text);
  const exclude = ["team/hidden.md"];
  const scoped = withScope(ws, () => ({
    policy: { exclude },
    project: { allow: ["team", "other.md"] },
    host: { allow: ["team", "team2.md"] },
  }));
  const index = await buildIndex(scoped, undefined, { embedding });
  assert.deepEqual([index.total, index.indexed, index.excluded, index.failed], [7, 4, 3, 0]);
  const graph = index.retrieve("anchor", "graph");
  assert.deepEqual(
    graph.items.map((e) => e.route),
    [
      ["team/start.md", "team/bridge.md"],
      ["team/start.md", "team/bridge.md", "team/end.md"],
    ],
  );
  assert.deepEqual(
    index.retrieve("water", "semantic").items.map((e) => e.path),
    ["team/bridge.md"],
  );
  assert.equal(index.search("ocean")[0]?.path, "team/bridge.md");
  exclude.push("team/bridge.md");
  assert.deepEqual(index.search("ocean"), []);
  assert.deepEqual(index.retrieve("water", "semantic").items, []);
  assert.deepEqual(index.retrieve("anchor", "graph").items, []);
  const paths = [];
  for await (const path of markdownPaths(scoped)) paths.push(path);
  assert.deepEqual(paths.sort(), ["team/end.md", "team/extra.md", "team/start.md"]);
  await assert.rejects(readNote(withScope(scoped, { host: { allow: ["team"] } }), "team/bridge.md"));
  const rebuilt = await buildIndex(scoped, undefined, { embedding });
  assert.equal(rebuilt.reused, 3);
  assert.deepEqual(rebuilt.retrieve("water", "semantic").items, []);
});

test("local cache reuses sections only for identical file, model, dimensions and chunk policy", async (t) => {
  const { ws } = await fixture(t);
  const path = join(ws.vault, "a.md");
  await writeFile(path, "ocean");
  await writeFile(join(ws.vault, "b.md"), "land");
  const build = (adapter: LocalEmbedding, chunkSize = 780) =>
    buildIndex(ws, undefined, { embedding: adapter, chunkSize });
  const initial = await build(embedding);
  const dir = join(ws.state, "search");
  assert.equal((await lstat(dir)).mode & 0o777, 0o700);
  for (const file of await readdir(dir))
    assert.equal((await lstat(join(dir, file))).mode & 0o777, 0o600);
  assert.equal((await build(embedding)).reused, 2);
  const swapped = {
    ...embedding,
    model: "second",
    embed: (s: string) => (s === "land" || s === "water" ? [1, 0] : [0, 1]),
  };
  assert.equal((await build(swapped)).retrieve("water", "semantic").items[0]?.path, "b.md");
  const larger = { ...swapped, dimensions: 3, embed: (s: string) => [...swapped.embed(s), 1] };
  assert.equal((await build(larger)).reused, 0);
  assert.equal((await build(larger, 90)).reused, 0);
  await writeFile(path, "earth");
  assert.deepEqual(initial.retrieve("water", "semantic").items, []);
  assert.equal((await build(larger, 90)).reused, 1);
  await assert.rejects(build({ ...embedding, dimensions: 3 }));
});

test("hybrid adds reciprocal ranks across channels, with deterministic path ties", async (t) => {
  const { ws } = await fixture(t);
  await writeFile(join(ws.vault, "a.md"), "water north");
  await writeFile(join(ws.vault, "b.md"), "water south");
  await writeFile(join(ws.vault, "c.md"), "water coast");
  const index = await buildIndex(ws, undefined, {
    embedding: { ...embedding, embed: (s) => (s.includes("north") ? [0, 1] : [1, 0]) },
  });
  assert.deepEqual(
    index.search("water").map((e) => e.path),
    ["a.md", "b.md", "c.md"],
  );
  assert.deepEqual(
    index.retrieve("water").items.map((e) => e.path),
    ["b.md", "c.md", "a.md"],
  );
  assert.deepEqual(index.retrieve("water").methods, ["lexical", "graph", "semantic"]);
});

test("renamed, deleted, recreated and linked files cannot serve stale passages or routes", async (t) => {
  const { ws } = await fixture(t);
  const a = join(ws.vault, "a.md");
  const b = join(ws.vault, "b.md");
  await writeFile(a, "former");
  await writeFile(join(ws.vault, "seed.md"), "start [[a]]");
  const old = await buildIndex(ws);
  assert.equal(old.retrieve("start", "graph").items[0]?.path, "a.md");
  await rename(a, b);
  assert.deepEqual(old.search("former"), []);
  assert.deepEqual(old.retrieve("start", "graph").items, []);
  const moved = await buildIndex(ws);
  assert.equal(moved.search("former")[0]?.path, "b.md");
  await unlink(b);
  assert.deepEqual(moved.search("former"), []);
  await writeFile(a, "newborn");
  assert.deepEqual(old.search("former"), []);
  const fresh = await buildIndex(ws);
  assert.equal(fresh.retrieve("start", "graph").items[0]?.text, "newborn");
  await rename(a, b);
  await symlink(b, a);
  assert.deepEqual(fresh.search("newborn"), []);
  assert.throws(() => fresh.retrieve("start", "semantic"));
  assert.throws(() => Reflect.apply(fresh.retrieve, null, ["start", { allow: ["a.md"] }]));
});

test("unsafe storage is rejected before a vault write", async (t) => {
  const { ws } = await fixture(t);
  await symlink(ws.vault, join(ws.state, "search"));
  await assert.rejects(buildIndex(ws), /storage/);
  assert.deepEqual(await readdir(ws.vault), []);
});

for (const kind of ["bytes", "sections"]) {
  test(`${kind} alone exceeds the old ceiling without dropping the last note`, async (t) => {
    const { ws } = await fixture(t);
    const count = kind === "bytes" ? 25 : 4;
    const body = kind === "bytes" ? `${" ".repeat(MAX_NOTE - 8)}record` : "entry\n\n".repeat(20001);
    for (let i = 0; i < count; i++) await writeFile(join(ws.vault, `${i}.md`), body);
    await writeFile(join(ws.vault, "oversize.md"), Buffer.alloc(MAX_NOTE + 1));
    await writeFile(join(ws.vault, "z.md"), "tailmarker");
    const start = performance.now();
    const index = await buildIndex(ws);
    assert.deepEqual(
      [index.total, index.indexed, index.excluded, index.failed, index.incomplete],
      [count + 2, count + 1, 0, 1, 0],
    );
    assert.equal(index.limited, false);
    assert.equal(index.search("tailmarker")[0]?.path, "z.md");
    t.diagnostic(
      JSON.stringify({
        kind,
        ms: performance.now() - start,
        peakKiB: process.resourceUsage().maxRSS,
        indexed: index.indexed,
      }),
    );
  });
}
