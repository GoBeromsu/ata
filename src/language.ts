import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { directory, exclusive, readBounded, replaceOwned, statIfPresent, UserError } from "./safety.ts";

const schema = z.object({
  language: z.enum(["en", "ko"]).optional(),
  theme: z.enum(["system", "dark", "light"]).optional(),
});
export type Appearance = z.infer<typeof schema>;
export function language(input: string) {
  const code = input
    .trim()
    .toLowerCase()
    .replace(/[.@][\w.-]+$/, "");
  if (/^(ko(?:[-_][a-z]{2})?|korean|한국어)$/.test(code)) return "ko";
  if (/^(en(?:[-_][a-z]{2})?|english|영어)$/.test(code)) return "en";
  throw new UserError("Unknown language. Use en or ko. 지원 언어: 한국어(ko), 영어(en).");
}
const warnings = new Set<string>();
function warn(message: string) {
  if (warnings.has(message)) return;
  warnings.add(message);
  process.stderr.write(`${message}\n`);
}
async function readOptions(file: string) {
  if (!(await statIfPresent(file))) return {};
  const raw: unknown = JSON.parse((await readBounded(file, 4096)).toString("utf8"));
  schema.parse(raw);
  if (!raw || typeof raw !== "object") throw new UserError("Invalid appearance.json.");
  return raw;
}
export async function appearance(home: string): Promise<Appearance> {
  const file = join(home, "appearance.json");
  try {
    return schema.parse(await readOptions(file));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    warn(
      `ata: ${file} — check or repair this file; using defaults. 설정을 확인하세요. 기본값을 사용합니다.`,
    );
    return {};
  }
}
export async function saveAppearance(home: string, change: Appearance) {
  await directory(home);
  const file = join(home, "appearance.json");
  await exclusive(file, async () =>
    replaceOwned(file, JSON.stringify({ ...(await readOptions(file)), ...change })),
  );
}
export async function interfaceLanguage(flag: string | undefined, saved: Appearance) {
  if (flag?.trim()) return language(flag);
  const variable = process.env.ATA_LANG?.trim();
  if (variable) {
    try {
      return language(variable);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      warn(
        "ata: unknown ATA_LANG; using the saved or system language. ATA_LANG을 인식하지 못해 저장한 언어나 시스템 언어를 사용합니다.",
      );
    }
  }
  if (saved.language) return saved.language;
  let locale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
  if (!locale && process.platform === "darwin") {
    try {
      const { stdout } = await promisify(execFile)(
        "/usr/bin/defaults",
        ["read", "-g", "AppleLanguages"],
        { timeout: 500 },
      );
      locale = stdout.match(/[a-zA-Z]+/)?.[0];
    } catch (error) {
      if (!(error instanceof Error)) throw error;
    }
  }
  return /^ko(?:$|[_@.-])/i.test(locale ?? "") ? "ko" : "en";
}
