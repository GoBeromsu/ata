import { homePath, type Location } from "./config.ts";
import { appearance, interfaceLanguage } from "./language.ts";

let korean = false;
export const cliLabel = (ko: string, en: string) => (korean ? ko : en);
export async function selectLanguage(opts: Location & { lang?: string }) {
  const saved =
    opts.lang !== undefined || process.env.ATA_LANG !== undefined
      ? {}
      : await appearance(homePath(opts));
  korean = (await interfaceLanguage(opts.lang, saved)) === "ko";
}
