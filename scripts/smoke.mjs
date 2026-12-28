import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const file = resolve(process.argv[2] ?? "ata.tgz");
const root = realpathSync(mkdtempSync(join(tmpdir(), "ata-package-")));
const prefix = join(root, "prefix");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(pkg.name, "@goberomsu/ata");
const cache = execFileSync("npm", ["config", "get", "cache"], { encoding: "utf8" }).trim();
const env = {
  PATH: process.env.PATH,
  HOME: root,
  ATA_HOME: join(root, "home"),
  PI_CODING_AGENT_DIR: join(root, "pi"),
  SENPI_CODING_AGENT_DIR: join(root, "senpi"),
  ATA_NO_UPDATE: "1",
  NO_COLOR: "1",
  CI: "true",
};
const run = (command, args, timeout = 30000) =>
  execFileSync(command, args, { cwd: root, env, encoding: "utf8", timeout });
const bin = join(prefix, "bin", "ata");
const cli = (...args) => JSON.parse(run(bin, ["--json", ...args]));
try {
  run(
    "npm",
    [
      "install",
      "--global",
      "--prefix",
      prefix,
      "--cache",
      cache,
      "--prefer-offline",
      "--ignore-scripts",
      "--no-fund",
      "--no-audit",
      file,
    ],
    300000,
  );
  assert.equal(run(bin, ["--version"]).trim(), pkg.version);
  assert.equal(run(join(prefix, "bin", "ataraxia"), ["--version"]).trim(), pkg.version);
  const installed = join(prefix, "lib/node_modules/@goberomsu/ata/node_modules");
  const parsers = readdirSync(installed, { recursive: true }).filter(
    (path) => path === "domutils/package.json" || path.endsWith("/domutils/package.json"),
  );
  assert.ok(parsers.length);
  for (const path of parsers) {
    const { version } = JSON.parse(readFileSync(join(installed, path), "utf8"));
    assert.equal(version, pkg.overrides.htmlparser2.domutils, `Unexpected ${path}`);
  }
  const folder = join(root, "plain");
  mkdirSync(folder);
  writeFileSync(join(folder, "Friday.markdown"), "# Schedule\n\nThe launch review is on Friday.");
  const one = execFileSync(join(prefix, "bin", "ataraxia"), ["-p"], {
    cwd: folder,
    env,
    input: "When is the launch review?",
    encoding: "utf8",
    timeout: 30000,
  });
  assert.match(one, /\[1\] Schedule[\s\S]*Friday/);
  assert.equal(existsSync(join(env.ATA_HOME, "config.yaml")), false);
  const { vault } = cli("init", join(root, "notes"));
  const args = [
    "capture",
    "Study",
    "--text",
    "Recall at seven days",
    "--source",
    "https://example.org/",
  ];
  const receipt = cli(...args);
  assert.ok(receipt.created);
  assert.equal(cli(...args).created, false);
  assert.equal(cli("ask", "recall").items[0].path, receipt.path);
  assert.match(run(join(prefix, "bin", "ataraxia"), ["-p", "recall"]), /Recall at seven days/);
  assert.equal(cli("history")[0].status, "completed");
  assert.equal(cli("provenance", receipt.path).history[0].valid, true);
  assert.equal(readFileSync(join(vault, receipt.snapshot), "utf8"), "Recall at seven days");
  assert.equal(cli("doctor").notes, 1);
  const { extractHtml } = await import(join(prefix, "lib/node_modules/@goberomsu/ata/dist/research.js"));
  const article = await extractHtml(
    {
      url: "https://example.org",
      html: "<html><body><article><p>Exercise the packaged extraction thread using an offline example.</p></article></body></html>",
    },
    AbortSignal.timeout(15000),
  );
  assert.match(article.content, /extraction thread/);
  console.log(
    `Packed ata ${pkg.version} passed on ${process.platform} ${process.arch} ${process.version}`,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
