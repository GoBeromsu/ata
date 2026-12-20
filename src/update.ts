import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import fetch from "node-fetch";
import semver from "semver";
import { z } from "zod";
import { optionalText } from "./config.ts";
import { directory, exclusive, hash, readBounded, replaceOwned, UserError } from "./safety.ts";
import { repository, version } from "./version.ts";

const project = fileURLToPath(new URL("..", import.meta.url));
const api = `https://api.github.com/repos/${repository}/releases/latest`;
const maxBytes = 8 * 1024 * 1024;
const headers = { "user-agent": `ata/${version} (+https://github.com/${repository})` };
const metadata = z.object({
  draft: z.literal(false),
  prerelease: z.literal(false),
  tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/),
  assets: z.array(
    z.object({
      name: z.string(),
      browser_download_url: z.string(),
      size: z.number(),
      digest: z.string().nullish(),
      state: z.string(),
    }),
  ),
});
const preferences = z.strictObject({
  enabled: z.boolean(),
  lastCheck: z.number().int().nonnegative().optional(),
});
type Preferences = z.infer<typeof preferences>;
const preferenceFile = (home: string) => join(home, "updates.json");
const unmanaged =
  "Automatic installation requires a global npm install of Ataraxia on macOS or Linux. No checkout or linked installation will be changed.";

export function parseRelease(data: unknown, current = version) {
  const result = metadata.safeParse(data);
  if (!result.success) throw new UserError("The GitHub release is missing stable release metadata.");
  const { tag_name: tag, assets } = result.data;
  const latest = tag.slice(1);
  const asset = assets.find((a) => a.name === "ata.tgz");
  const url = `https://github.com/${repository}/releases/download/${tag}/ata.tgz`;
  if (
    semver.valid(latest) !== latest ||
    !asset ||
    asset.browser_download_url !== url ||
    asset.state !== "uploaded" ||
    !Number.isSafeInteger(asset.size) ||
    asset.size < 1 ||
    asset.size > maxBytes ||
    !asset.digest ||
    !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
  )
    throw new UserError("No verifiable ata.tgz is available for this release. Nothing was installed.");
  return {
    current,
    latest,
    available: semver.gt(latest, current),
    url,
    digest: asset.digest,
    size: asset.size,
  };
}
type Release = ReturnType<typeof parseRelease>;

export function verifyAsset(release: Release, bytes: Buffer) {
  if (bytes.length !== release.size || `sha256:${hash(bytes)}` !== release.digest)
    throw new UserError("Release size or SHA-256 mismatch. Nothing was installed.");
}

export async function managedPrefix(base = project) {
  if (process.platform === "win32") return;
  const root = await realpath(base).catch(() => undefined);
  if (!root) return;
  const prefix = resolve(root, "../../../..");
  if (join(prefix, "lib/node_modules/@goberomsu/ata") !== root) return;
  const executable = await realpath(join(prefix, "bin", "ata")).catch(() => undefined);
  if (executable !== join(root, "dist/cli.js")) return;
  return prefix;
}

async function latestRelease(signal: AbortSignal, automatic: boolean) {
  try {
    const res = await fetch(api, {
      headers: { ...headers, accept: "application/vnd.github+json" },
      redirect: "error",
      size: 1024 * 1024,
      signal: AbortSignal.any([signal, AbortSignal.timeout(automatic ? 4000 : 15000)]),
    });
    if (!res.ok) throw new UserError(`Unable to check GitHub Releases (HTTP ${res.status}).`);
    return parseRelease(await res.json());
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError("Unable to check GitHub Releases. Try again later.");
  }
}
async function download(release: Release, signal: AbortSignal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
  try {
    const opts = { headers, signal: timeout, size: maxBytes, redirect: "manual" as const };
    let res = await fetch(release.url, opts);
    const target = res.headers.get("location");
    if (res.status === 302 && target) {
      const url = new URL(target);
      if (url.origin !== "https://release-assets.githubusercontent.com" || url.username || url.password)
        throw new Error();
      res = await fetch(url, opts);
    }
    if (res.status !== 200) throw new Error();
    return Buffer.from(await res.arrayBuffer());
  } catch {
    throw new UserError("GitHub could not deliver the stable artifact. Nothing was installed.");
  }
}

async function packageVersion(prefix: string) {
  const manifest = join(prefix, "lib/node_modules/@goberomsu/ata/package.json");
  const data = JSON.parse((await readBounded(manifest, 65536)).toString());
  if (data.name !== "@goberomsu/ata" || typeof data.version !== "string") throw new UserError(unmanaged);
  return data.version;
}

async function install(release: Release, prefix: string, signal: AbortSignal) {
  const bytes = await download(release, signal);
  verifyAsset(release, bytes);
  return exclusive(
    join(prefix, ".ata-update"),
    async () => {
      if ((await managedPrefix()) !== prefix || (await packageVersion(prefix)) !== version)
        throw new UserError(
          "The installed version or prefix changed. Restart Ataraxia before trying again.",
        );
      const temp = await mkdtemp(join(tmpdir(), "ata-update-"));
      try {
        const file = join(temp, "ata.tgz");
        await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
        signal.throwIfAborted();
        // Once npm starts, let its own reification/rollback settle before returning.
        await promisify(execFile)(
          "npm",
          [
            "install",
            "--global",
            "--prefix",
            prefix,
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--prefer-offline",
            file,
          ],
          { cwd: temp, timeout: 300000 },
        );
        if ((await packageVersion(prefix)) !== release.latest || (await managedPrefix()) !== prefix)
          throw new Error();
      } catch {
        throw new UserError(
          "Could not verify an updated npm installation. Inspect ata --version and the prefix permissions. No elevation was attempted.",
        );
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
    false,
  );
}

export async function updatePreferences(home: string): Promise<Preferences> {
  const raw = await optionalText(preferenceFile(home), 4096);
  if (!raw) return { enabled: false };
  try {
    return preferences.parse(JSON.parse(raw));
  } catch {
    throw new UserError("Check updates.json or reset automatic updates with ata update --disable.");
  }
}
async function save(home: string, data: Preferences) {
  await directory(home);
  await replaceOwned(preferenceFile(home), `${JSON.stringify(data)}\n`);
}
export type UpdateMode = "status" | "check" | "enable" | "disable" | "install";

export async function update(
  home: string,
  mode: UpdateMode,
  signal: AbortSignal,
  onInstall?: (v: string) => void,
  automatic = false,
) {
  if (mode === "enable" || mode === "disable") {
    if (mode === "enable" && !(await managedPrefix())) throw new UserError(unmanaged);
    const enabled = mode === "enable";
    await directory(home);
    await exclusive(preferenceFile(home), () => save(home, { enabled }));
    return {
      current: version,
      enabled,
      message: enabled
        ? "Automatic updates enabled for normal terminal launches."
        : "Automatic updates disabled.",
    };
  }
  const pref = await updatePreferences(home);
  const current = { current: version, ...pref };
  if (mode === "status")
    return { ...current, message: `Automatic updates ${pref.enabled ? "on" : "off"} · ata ${version}` };
  const prefix = await managedPrefix();
  if (mode === "install" && !prefix) throw new UserError(unmanaged);
  const release = await latestRelease(signal, automatic);
  if (mode === "check" || !release.available) {
    return {
      ...pref,
      ...release,
      installed: false,
      message: release.available
        ? `Ataraxia ${release.latest} available. Run ata update.`
        : `Ataraxia ${version} is current.`,
    };
  }
  if (!prefix) throw new UserError(unmanaged);
  onInstall?.(release.latest);
  await install(release, prefix, signal);
  return {
    ...pref,
    ...release,
    installed: true,
    message: `Updated Ataraxia ${version} → ${release.latest}. Run ata to open the new version.`,
  };
}

export async function automaticUpdate(home: string, signal: AbortSignal) {
  if (process.env.CI || process.env.ATA_NO_UPDATE === "1") return;
  if (!(await updatePreferences(home)).enabled || !(await managedPrefix())) return;
  const due = await exclusive(
    preferenceFile(home),
    async () => {
      const pref = await updatePreferences(home);
      const elapsed = Date.now() - (pref.lastCheck ?? 0);
      if (!pref.enabled || (elapsed >= 0 && elapsed < 86400000)) return false;
      await save(home, { ...pref, lastCheck: Date.now() });
      return true;
    },
    false,
  );
  if (!due) return;
  const result = await update(
    home,
    "install",
    signal,
    (v) => process.stderr.write(`Installing Ataraxia ${v} with npm…\n`),
    true,
  );
  if ("installed" in result && result.installed) return result.message;
}
