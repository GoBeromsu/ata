import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { hash } from "../src/safety.ts";
import {
  automaticUpdate,
  managedPrefix,
  parseRelease,
  update,
  updatePreferences,
  verifyAsset,
} from "../src/update.ts";
import { fixture } from "./fixture.ts";

const payload = Buffer.from("archive fixture");
const asset = {
  name: "ata.tgz",
  size: payload.length,
  state: "uploaded",
  digest: `sha256:${hash(payload)}`,
  browser_download_url: "https://github.com/GoBeromsu/ata/releases/download/v1.2.3/ata.tgz",
};
const valid = { draft: false, prerelease: false, tag_name: "v1.2.3", assets: [asset] };
test("Update accepts only a verified, correctly sized asset on the expected repository and stable tag", () => {
  const release = parseRelease(valid, "1.2.2");
  assert.ok(release.available);
  assert.equal(parseRelease(valid, "1.2.3").available, false);
  assert.equal(parseRelease(valid, "1.3.0").available, false);
  verifyAsset(release, payload);
  assert.throws(() => verifyAsset(release, Buffer.from("archive fixturE")), /SHA-256/);
  assert.throws(() => verifyAsset(release, Buffer.from("short")), /size/);
  for (const change of [
    { draft: true },
    { prerelease: true },
    { tag_name: "v1.2.3-rc.1" },
    { tag_name: "v1.02.3" },
    { tag_name: "v1.2.4" },
    { assets: [] },
  ]) {
    assert.throws(() => parseRelease({ ...valid, ...change }));
  }
  for (const change of [
    { name: "evil.tgz" },
    { browser_download_url: "https://example.org/ata.tgz" },
    { state: "open" },
    { digest: null },
    { size: 100_000_000 },
  ]) {
    assert.throws(() => parseRelease({ ...valid, assets: [{ ...asset, ...change }] }));
  }
});
test("Prefix detection requires the actual global command pointing at its package", async (t) => {
  const { root } = await fixture(t);
  assert.equal(await managedPrefix(), undefined);
  const folder = join(root, "lib/node_modules/@goberomsu/ata");
  await mkdir(join(root, "bin"));
  await mkdir(join(folder, "dist"), { recursive: true });
  await writeFile(join(folder, "dist/cli.js"), "");
  assert.equal(await managedPrefix(folder), undefined);
  await symlink("../lib/node_modules/@goberomsu/ata/dist/cli.js", join(root, "bin/ata"));
  assert.equal(await managedPrefix(folder), root);
  assert.equal(await managedPrefix(join(root, "node_modules/@goberomsu/ata")), undefined);
});
test("Update policy defaults off, refuses checkout writes and can recover damaged preferences", async (t) => {
  const { ws } = await fixture(t);
  const signal = AbortSignal.timeout(2000);
  assert.deepEqual(await updatePreferences(ws.home), { enabled: false });
  assert.equal(await automaticUpdate(ws.home, signal), undefined);
  await assert.rejects(update(ws.home, "enable", signal), /global npm/);
  await assert.rejects(update(ws.home, "install", signal), /global npm/);
  const file = join(ws.home, "updates.json");
  await writeFile(file, "broken");
  await assert.rejects(updatePreferences(ws.home), /updates.json/);
  await update(ws.home, "disable", signal);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { enabled: false });
  assert.equal((await update(ws.home, "status", signal)).enabled, false);
});
