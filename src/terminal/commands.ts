import { decodeKittyPrintable, type SlashCommand } from "@earendil-works/pi-tui";
import type { Translate } from "./design.ts";

// Compare one command token, never its (possibly sensitive) arguments.
function distance(token: string, name: string, prefix = false) {
  let costs = Array.from({ length: name.length + 1 }, (_, i) => i);
  for (const letter of token) {
    const next = [(costs[0] ?? 0) + 1];
    for (const [i, other] of Array.from(name).entries()) {
      next.push(
        Math.min(
          (next[i] ?? Infinity) + 1,
          (costs[i + 1] ?? Infinity) + 1,
          (costs[i] ?? Infinity) + Number(letter !== other),
        ),
      );
    }
    costs = next;
  }
  return prefix ? Math.min(...costs) : (costs[name.length] ?? Infinity);
}

export function closestProvider(word: string, names: readonly string[]) {
  if (word.length > 66) return;
  return names
    .map((name) => ({ name, cost: distance(word.toLowerCase(), name) }))
    .sort((a, b) => a.cost - b.cost)[0];
}
export function privateLogin(text: string, names: readonly string[]) {
  const rest = /^\s*\/(?:login|logi|log|lo|l)[ \t]+([\s\S]*)$/i.exec(text)?.[1];
  if (!rest) return false;
  const words = rest.trim().split(/\s+/);
  const provider = words[0]?.toLowerCase();
  if (provider && words.length > 1 && (!names.length || names.includes(provider))) {
    // A provider can only be followed by the flag. Allow its prefixes
    // while typing, never a value (even one character or split pieces).
    return words.length > 2 || !"--api-key".startsWith(words[1] ?? "");
  }
  return words.some((word, index) => {
    if (word.length < 16) return false;
    if (index >= 2 && /^https?:\/\/[^@?#\s]+$/i.test(word)) return false;
    if (!names.length && index === 0) return false;
    // Allow an incomplete provider with a typo while the user is still typing.
    const token = word.toLowerCase();
    return !names.some(
      (name) => token.length <= name.length + 2 && distance(token, name, index === 0) <= 2,
    );
  });
}
const aliases = new Set(["session", "clear", "side", "lint"]);
export function resolveCommand(text: string, catalog: readonly SlashCommand[], t: Translate) {
  const word = /^\/(\S+)/.exec(text)?.[1];
  if (!word)
    return text.startsWith("/")
      ? { error: t("명령을 입력하세요. /help", "Type a command. Try /help.") }
      : { text };
  const token = word.toLowerCase();
  const names = catalog.map((c) => c.name);
  if (names.includes(token) || aliases.has(token)) return { text };
  const matches = names.filter((name) => name.startsWith(token));
  const first = matches[0];
  if (first && matches.length === 1)
    return { text: `/${first}${text.slice(word.length + 1)}`, expansion: `/${word} → /${first}` };
  if (first) {
    const choices = matches.map((name) => `/${name}`).join(", ");
    return { error: t(`/${word} 명령을 더 입력하세요: ${choices}`, `Ambiguous /${word}: ${choices}`) };
  }
  if (!/^[a-z-]{1,40}$/i.test(word))
    return { error: t("알 수 없는 명령입니다. /help", "Unknown command. Try /help.") };
  const closest = names
    .map((name) => ({ name, cost: distance(token, name) }))
    .sort((a, b) => a.cost - b.cost)[0]?.name;
  return {
    error: t(
      `알 수 없는 명령 /${word}. /${closest} 명령을 찾으셨나요?`,
      `Unknown command /${word}. Did you mean /${closest}?`,
    ),
  };
}

export function startsText(data: string) {
  return (
    data.startsWith("\x1b[200~") ||
    (data.charCodeAt(0) >= 32 && data !== "\x7f") ||
    decodeKittyPrintable(data) !== undefined
  );
}
