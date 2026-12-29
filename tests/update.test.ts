import assert from "node:assert/strict";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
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
test("Bun prefix detection requires both global links and rejects ambiguous PATH installs", async (t) => {
  const { root } = await fixture(t);
  const bun = join(root, ".bun");
  const packageRoot = join(bun, "install/global/node_modules/@goberomsu/ata");
  const bin = join(bun, "bin");
  const cli = "../install/global/node_modules/@goberomsu/ata/dist/cli.js";
  await mkdir(join(packageRoot, "dist"), { recursive: true });
  await mkdir(bin);
  await writeFile(join(packageRoot, "dist/cli.js"), "", { mode: 0o755 });
  await symlink(cli, join(bin, "ata"));
  await symlink(cli, join(bin, "ataraxia"));

  const installation = await managedPrefix(packageRoot, `${bin}${delimiter}${bin}`);
  assert.deepEqual(
    { manager: installation?.manager, prefix: installation?.prefix },
    { manager: "bun", prefix: root },
  );
  const linkedPackage = join(root, "linked-ata");
  await symlink(packageRoot, linkedPackage, "dir");
  assert.equal(await managedPrefix(linkedPackage, bin), undefined);

  const otherBin = join(root, "other/bin");
  const otherPackage = join(root, "other/install/global/node_modules/@goberomsu/ata");
  await mkdir(join(otherPackage, "dist"), { recursive: true });
  await mkdir(otherBin, { recursive: true });
  await writeFile(join(otherPackage, "dist/cli.js"), "", { mode: 0o755 });
  await symlink(join(otherPackage, "dist/cli.js"), join(otherBin, "ata"));
  await symlink(join(otherPackage, "dist/cli.js"), join(otherBin, "ataraxia"));
  await assert.rejects(managedPrefix(packageRoot, `${bin}${delimiter}${otherBin}`), /ambiguous PATH/);

  await rm(join(bin, "ataraxia"));
  assert.equal(await managedPrefix(packageRoot, bin), undefined);
});
test("npm prefix detection requires the actual global commands pointing at its package", async (t) => {
  const { root } = await fixture(t);
  assert.equal(await managedPrefix(), undefined);
  const folder = join(root, "lib/node_modules/@goberomsu/ata");
  const bin = join(root, "bin");
  await mkdir(bin);
  await mkdir(join(folder, "dist"), { recursive: true });
  await writeFile(join(folder, "dist/cli.js"), "", { mode: 0o755 });
  await symlink("../lib/node_modules/@goberomsu/ata/dist/cli.js", join(bin, "ata"));
  await symlink("../lib/node_modules/@goberomsu/ata/dist/cli.js", join(bin, "ataraxia"));
  const installation = await managedPrefix(folder, bin);
  assert.deepEqual(
    { manager: installation?.manager, prefix: installation?.prefix },
    { manager: "npm", prefix: root },
  );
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
