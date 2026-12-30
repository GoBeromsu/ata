import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import lockfile from "proper-lockfile";
import writeAtomic from "write-file-atomic";

export class UserError extends Error {}
export const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

export function clean(value: string): string {
  return stripVTControlCharacters(value.normalize("NFC"))
    .replace(/\r\n?/g, "\n")
    .replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" || c === "\u200d" ? c : ""));
}

const credentialWord =
  /(?:^|[^\p{L}\p{N}])(?:access|refresh|auth|authorization|authentication|bearer|api|secret|password(?: reset)?|passcode|pin|otp|2fa|mfa|login|session|verification|one[- ]time|인증(?:번호|용)?|로그인|보안|비밀번호|액세스|일회용)[\s():]*$/iu;
// Closed endings, not a prefix match: decimals, truncated passages (…) and code suffixes stay hidden.
const tokenCount =
  /^token\s*[:=]\s*\d{1,7}(?:k|개|건|회|번|자|줄|명|장|원|초|분|시간)?(?:은|는|이|가|을|를|의|에|에서|로|으로|와|과|도|만|까지|까지만|부터|당|씩|만큼|보다|정도|가량|쯤|이다|입니다|면|이면|인데|라서|쯤이야)?[.,!?;:。！？、，]*$/i;

function countContext(text: string, start: number) {
  return (
    (!start || /\s/.test(text.charAt(start - 1))) &&
    !credentialWord.test(text.slice(0, start).trimEnd().slice(-40))
  );
}

export function redact(value: string): string {
  return (
    clean(value)
      .replace(
        /(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[\w-]{12,}|AKIA[0-9A-Z]{16})/g,
        "[redacted]",
      )
      // Consume whole number groups, never the start of a following label such as 2FA.
      .replace(
        /(token\s*[:=]\s*)\d+(?:(?:[.,]?[ \t]+|,)\p{N}+(?=$|[\s.,!?;:。！？、，)]))+/giu,
        (match: string, prefix: string, offset: number, text: string) => {
          // A single sentence separator can introduce a second, unrelated count.
          const pair = /^\d{1,7}[.,][ \t]+\p{N}+$/u.test(match.slice(prefix.length));
          if (pair && countContext(text, offset)) return match;
          return `${prefix}[redacted]`;
        },
      )
      .replace(
        /((?:authorization|(?:api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|token))["']?\s*[:=]\s*["']?(?:bearer\s+)?)[^\s&"']+/gi,
        (match: string, prefix: string, offset: number, text: string) => {
          // Only an unquoted, standalone count in prose. Never a URL/key suffix or bearer value.
          const wrapped = text.charAt(offset - 1) === "(" && match.endsWith(")");
          const start = wrapped ? offset - 1 : offset;
          if (
            tokenCount.test(wrapped ? match.slice(0, -1) : match) &&
            countContext(text, start) &&
            (offset + match.length === text.length || /\s/.test(text.charAt(offset + match.length)))
          )
            return match;
          return `${prefix}[redacted]`;
        },
      )
      .replace(/\bBearer\s+[\w.~+/=-]+/gi, "Bearer [redacted]")
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
      .replace(
        /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
        "[redacted]",
      )
  );
}

// A local refusal happens before a request or transcript write. Never put the raw value in errors.
export class RejectedQuestion extends UserError {
  readonly hint?: string;
  readonly limit: number;
  constructor(message: string, query: string, limit: number) {
    super(message);
    this.limit = limit;
    const masked = redact(query);
    const original = clean(query);
    if (masked !== original) {
      let start = 0;
      while (start < masked.length && masked[start] === original[start]) start++;
      // Bearer spelling and whitespace can change before the inserted marker.
      const previous = masked.lastIndexOf("[redacted]", start);
      const at =
        previous >= 0 && start < previous + "[redacted]".length
          ? previous
          : masked.indexOf("[redacted]", start);
      this.hint = masked.slice(Math.max(0, at - 24), at + "[redacted]".length).replace(/\s+/g, " ");
    }
  }
}

export function explain(error: unknown): string {
  if (error instanceof UserError) return redact(error.message);
  if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name))
    return "Stopped. Use ata resume to retry interrupted work.";
  switch ((error as NodeJS.ErrnoException)?.code) {
    case "EACCES":
    case "EPERM":
      return "Permission denied. Check the vault and Ataraxia home permissions.";
    case "ENOENT":
      return "Path not found. Check your vault and file name.";
    case "ELOCKED":
      return "This item is busy. Try again after the current operation finishes.";
    case "ENOSPC":
      return "There is no space left on the device.";
    default:
      return "Operation failed. Run ata doctor to check configuration and permissions.";
  }
}

export function publicUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UserError("Enter a complete HTTP(S) source URL.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    /[\s\p{Cc}]/u.test(value) ||
    value.length > 2048 ||
    redact(value) !== clean(value) ||
    [...url.searchParams.keys()].some((k) =>
      /key|pass(word)?|auth|token|secret|signature|credential|^sig$|^code$/i.test(k),
    )
  ) {
    throw new UserError(
      "Use a public HTTP(S) URL without credentials, signed parameters or custom ports.",
    );
  }
  return url;
}

export function relativeName(value: string): boolean {
  return (
    !!value &&
    value.length <= 512 &&
    !/[\\:\p{Cc}\p{Cf}]/u.test(value) &&
    value
      .split("/")
      .every(
        (part) =>
          !!part &&
          !part.startsWith(".") &&
          part.trim() === part &&
          !part.endsWith(".") &&
          part !== "node_modules",
      )
  );
}

export async function statIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export async function directory(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory())
    throw new UserError("A folder was expected. Symbolic links are not accepted.");
  return realpath(path);
}

export async function subdirectory(root: string, relativePath: string): Promise<string> {
  const base = await realpath(root);
  let current = base;
  for (const part of relativePath.split("/")) {
    if (!part || part === ".." || part === "." || /[\\:]/.test(part))
      throw new UserError("Invalid directory.");
    current = join(current, part);
    const existing = await statIfPresent(current);
    if (existing && !existing.isDirectory())
      throw new UserError("The destination contains a link or a file.");
    const actual = await directory(current);
    if (
      relative(base, actual).split(sep)[0] === ".." ||
      actual.normalize("NFC") !== resolve(current).normalize("NFC")
    )
      throw new UserError("Destination outside the vault.");
  }
  return current;
}

export async function readBounded(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit)
      throw new UserError("Expected a regular file within the size limit.");
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== data.length || (await file.stat()).size !== info.size)
      throw new UserError("The file changed while reading. Retry.");
    return data;
  } finally {
    await file.close();
  }
}

// A same-filesystem link publishes a completely written file and fails if a destination already exists.
export async function publish(
  path: string,
  value: string | Buffer,
  signal?: AbortSignal,
  beforeLink?: () => Promise<void>,
): Promise<boolean> {
  const temporary = join(dirname(path), `.ata-${randomUUID()}.tmp`);
  signal?.throwIfAborted();
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(value);
      await file.sync();
    } finally {
      await file.close();
    }
    if (beforeLink) await beforeLink();
    signal?.throwIfAborted();
    try {
      await link(temporary, path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export async function replaceOwned(path: string, value: string) {
  const info = await statIfPresent(path);
  if (info && !info.isFile()) throw new UserError("Refusing to replace a link or a directory.");
  await writeAtomic(path, value, { mode: 0o600, fsync: true });
}

export async function exclusive<T>(path: string, fn: () => Promise<T>, wait = true): Promise<T> {
  const release = await lockfile.lock(path, {
    realpath: false,
    stale: 30_000,
    retries: wait ? { retries: 8, minTimeout: 35, maxTimeout: 450, factor: 1.7 } : 0,
  });
  try {
    return await fn();
  } finally {
    await release();
  }
}
