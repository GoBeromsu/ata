import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { directory, exclusive, readBounded, replaceOwned, statIfPresent, UserError } from "./safety.ts";

const schema = z.strictObject({
  language: z.enum(["en", "ko"]).optional(),
  theme: z.enum(["system", "dark", "light"]).optional(),
});
export type Appearance = z.infer<typeof schema>;
export function language(input: string) {
  const code = input.trim().toLowerCase();
  if (/^(ko(?:[-_]kr)?|korean|한국어)$/.test(code)) return "ko";
  if (/^(en(?:[-_][a-z]{2})?|english|영어)$/.test(code)) return "en";
  throw new UserError("Unknown language. Use en or ko. 지원 언어: 한국어(ko), 영어(en).");
}
export async function appearance(home: string): Promise<Appearance> {
  const file = join(home, "appearance.json");
  if (!(await statIfPresent(file))) return {};
  const text = (await readBounded(file, 4096)).toString("utf8");
  try {
    return schema.parse(JSON.parse(text));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
    throw new UserError("Invalid appearance.json.");
  }
}
export async function saveAppearance(home: string, change: Appearance) {
  await directory(home);
  const file = join(home, "appearance.json");
  await exclusive(file, async () =>
    replaceOwned(file, JSON.stringify({ ...(await appearance(home)), ...change })),
  );
}
export async function interfaceLanguage(flag: string | undefined, saved: Appearance) {
  const explicit = flag ?? process.env.ATA_LANG ?? saved.language;
  if (explicit !== undefined) return language(explicit);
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
