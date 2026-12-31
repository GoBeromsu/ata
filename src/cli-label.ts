import { homePath, type Location } from "./config.ts";
import { koreanError } from "./error-language.ts";
import { appearance, interfaceLanguage } from "./language.ts";

let korean = false;
export const cliLabel = (ko: string, en: string) => (korean ? ko : en);
export async function selectLanguage(opts: Location & { lang?: string }) {
  const saved = opts.lang?.trim() ? {} : await appearance(homePath(opts));
  korean = (await interfaceLanguage(opts.lang, saved)) === "ko";
}
export const cliMessage = (message: string) => (korean ? koreanError(message) : message);
// Commander writes help through writeOut. Answers and --json bypass it.
export function writeHelp(text: string) {
  const translated = korean
    ? text
        .replace(/^Usage:/gm, "사용법:")
        .replace(/^Options:/gm, "옵션:")
        .replace(/^Arguments:/gm, "인수:")
        .replace(/^Commands:/gm, "명령어:")
        .replaceAll("[options]", "[옵션]")
        .replaceAll("[command]", "[명령어]")
        .replaceAll("display help for command", "명령어 도움말 표시")
        .replaceAll("output the version number", "버전 표시")
        .replaceAll("display help for [command]", "명령어 도움말 표시")
    : text;
  process.stdout.write(translated);
}
