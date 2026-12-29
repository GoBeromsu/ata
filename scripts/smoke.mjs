import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const file = resolve(process.argv[2] ?? "ata.tgz");
const root = realpathSync(mkdtempSync(join(tmpdir(), "ata-package-")));
const prefix = join(root, "prefix");
const bunHome = join(root, ".bun");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
assert.equal(pkg.name, "@goberomsu/ata");
const version = process.argv[3] ?? pkg.version;
const cache = execFileSync("npm", ["config", "get", "cache"], { encoding: "utf8" }).trim();
const env = {
  PATH: process.env.PATH ?? "",
  HOME: root,
  ATA_HOME: join(root, "home"),
  PI_CODING_AGENT_DIR: join(root, "pi"),
  SENPI_CODING_AGENT_DIR: join(root, "senpi"),
  ATA_NO_UPDATE: "1",
  NO_COLOR: "1",
  CI: "true",
};
const run = (command, args, timeout = 30000, runEnv = env) =>
  execFileSync(command, args, { cwd: root, env: runEnv, encoding: "utf8", timeout });
const bin = join(prefix, "bin", "ata");
const cli = (...args) => JSON.parse(run(bin, ["--json", ...args]));
const fileHashes = (...directories) => {
  const hashes = {};
  const visit = (directory) => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile())
        hashes[resolve(path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  for (const directory of directories) visit(directory);
  return hashes;
};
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
  assert.equal(run(bin, ["--version"]).trim(), version);
  assert.equal(run(join(prefix, "bin", "ataraxia"), ["--version"]).trim(), version);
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
  const userData = fileHashes(folder, vault, env.ATA_HOME);

  const bunCommand = (process.env.PATH ?? "")
    .split(delimiter)
    .map((directory) => join(directory || process.cwd(), "bun"))
    .find((path) => existsSync(path));
  assert.ok(bunCommand, "Bun is required for the isolated global-install smoke test");
  const bunBin = join(bunHome, "bin");
  const isolatedPath = [
    bunBin,
    ...(process.env.PATH ?? "")
      .split(delimiter)
      .filter(
        (directory) =>
          directory && !existsSync(join(directory, "ata")) && !existsSync(join(directory, "ataraxia")),
      ),
  ].join(delimiter);
  const bunEnv = {
    ...env,
    BUN_INSTALL: bunHome,
    BUN_INSTALL_GLOBAL_DIR: join(bunHome, "install/global"),
    BUN_INSTALL_CACHE_DIR: join(bunHome, "install/cache"),
    BUN_INSTALL_BIN: bunBin,
    PATH: isolatedPath,
  };
  run(bunCommand, ["add", "--global", "--ignore-scripts", "--no-progress", file], 300000, bunEnv);
  const bunAta = join(bunBin, "ata");
  const bunAtaraxia = join(bunBin, "ataraxia");
  assert.equal(run(bunAta, ["--version"], 30000, bunEnv).trim(), version);
  assert.equal(run(bunAtaraxia, ["--version"], 30000, bunEnv).trim(), version);
  if (!existsSync(join(bunBin, "bun"))) symlinkSync(bunCommand, join(bunBin, "bun"));

  // Mock only GitHub transport. Both the installer and the package manager run for real.
  const packageRoot = join(bunHome, "install/global/node_modules/@goberomsu/ata");
  assert.equal(realpathSync(packageRoot), packageRoot);
  const manifest = join(packageRoot, "package.json");
  const installedPackage = JSON.parse(readFileSync(manifest, "utf8"));
  const times = [];
  // The updater only accepts stable releases, so a nightly package cannot be its own update target.
  const trials = version.includes("-") ? 0 : Number(process.env.ATA_UPDATE_RUNS ?? 1);
  assert.ok(Number.isSafeInteger(trials) && (trials > 0 || version.includes("-")));
  for (let trial = 0; trial < trials; trial++) {
    // Replace rather than truncate: Bun may hardlink files to its cache.
    rmSync(manifest);
    writeFileSync(manifest, JSON.stringify({ ...installedPackage, version: "0.0.0" }));
    const probe = join(packageRoot, "probe.mjs");
    writeFileSync(
      probe,
      `
    import {mock} from "node:test";
    import {readFileSync} from "node:fs";
    import {createHash} from "node:crypto";
    const bytes=readFileSync(process.argv[2]);
    const tag="v"+process.argv[3];
    const url="https://github.com/GoBeromsu/ata/releases/download/"+tag+"/ata.tgz";
    mock.module("node-fetch",{exports:{default:async endpoint=>{
      if(endpoint===url){
        if(process.argv[4]==="cancel")throw new DOMException("Cancelled","AbortError");
        return new Response(process.argv[4]==="corrupt"?bytes.subarray(1):bytes);
      }
      if(endpoint!=="https://api.github.com/repos/GoBeromsu/ata/releases/latest")throw Error("Unexpected URL");
      return Response.json({draft:false,prerelease:false,tag_name:tag,assets:[{name:"ata.tgz",state:"uploaded",browser_download_url:url,size:bytes.length,digest:"sha256:"+createHash("sha256").update(bytes).digest("hex")}]});
    }}});
    const {update}=await import("./dist/update.js");
    try{
      console.log(JSON.stringify(await update(process.env.ATA_HOME,"install",AbortSignal.timeout(300000))));
    } catch(error){
      if(!process.argv[4])throw error;
      console.log(JSON.stringify({error:error.message}));
    }
  `,
    );
    assert.equal(run(bunAta, ["--version"], 30000, bunEnv).trim(), "0.0.0");
    if (trial === 0) {
      for (const [failure, expected] of [
        ["cancel", /could not deliver/],
        ["corrupt", /mismatch/],
        ["permission", /prefix permissions/],
      ]) {
        const blocked = join(root, "blocked");
        if (failure === "permission") {
          mkdirSync(blocked);
          writeFileSync(join(blocked, "bun"), "#!/bin/sh\nexit 13\n", { mode: 0o700 });
        }
        const outcome = JSON.parse(
          run(
            process.execPath,
            ["--experimental-test-module-mocks", probe, file, version, failure],
            30000,
            {
              ...bunEnv,
              PATH: failure === "permission" ? blocked + delimiter + isolatedPath : isolatedPath,
            },
          ),
        );
        assert.match(outcome.error, expected);
        assert.equal(run(bunAta, ["--version"], 30000, bunEnv).trim(), "0.0.0");
        assert.deepEqual(fileHashes(folder, vault, env.ATA_HOME), userData);
      }
    }
    const start = performance.now();
    const result = JSON.parse(
      run(process.execPath, ["--experimental-test-module-mocks", probe, file, version], 330000, bunEnv),
    );
    assert.equal(result.installed, true);
    times.push(performance.now() - start);
    for (const command of [bunAta, bunAtaraxia])
      assert.equal(run(command, ["--version"], 30000, bunEnv).trim(), version);
    assert.deepEqual(fileHashes(folder, vault, env.ATA_HOME), userData);
  }
  const [first, ...repeat] = times;
  const ordered = repeat.toSorted((a, b) => a - b);
  const mean = repeat.reduce((s, x) => s + x, 0) / repeat.length;
  console.log(
    "METRIC",
    JSON.stringify({
      name: "bunUpdateMs",
      first,
      repeat,
      median: repeat.length
        ? (ordered[Math.floor((repeat.length - 1) / 2)] + ordered[Math.floor(repeat.length / 2)]) / 2
        : null,
      variance: repeat.length ? repeat.reduce((s, x) => s + (x - mean) ** 2, 0) / repeat.length : null,
      spread: repeat.length ? Math.max(...repeat) - Math.min(...repeat) : null,
    }),
  );
  console.log(
    `Packed ata ${version} passed on ${process.platform} ${process.arch} ${process.version}; npm and Bun global installs preserved user files`,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
