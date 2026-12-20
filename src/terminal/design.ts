import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import chalk, { Chalk, type ColorSupportLevel } from "chalk";
import { redact } from "../safety.ts";
import type { Usage } from "../senpi.ts";
import { citation, type Evidence } from "../vault.ts";
import { version } from "../version.ts";
import type { Shelf } from "./library.ts";

export function palette(light: boolean, level: ColorSupportLevel = chalk.level) {
  const paint = new Chalk({ level });
  const c = (dark: string, pale: string) => paint.hex(light ? pale : dark);
  const gradient = light
    ? ["#9c4200", "#b44532", "#bc385e", "#b13b80", "#9146a9", "#754eb7", "#564fba"]
    : ["#ffdc95", "#ffbf87", "#ffa18b", "#ff90a8", "#ed95d2", "#c79af6", "#a4a1ff"];
  return {
    paint,
    gradient,
    ink: c("#e8e6fa", "#302c47"),
    quiet: c("#9d9ebc", "#605f79"),
    line: c("#494966", "#b3adc6"),
    apricot: c("#ffbd87", "#964213"),
    violet: c("#b9a2ff", "#6531af"),
    rose: c("#ff92ac", "#b52751"),
    mint: c("#75dfce", "#007363"),
    sky: c("#92caff", "#225aa1"),
  };
}
export type Colors = ReturnType<typeof palette>;
export type Translate = (ko: string, en: string) => string;
export const clipped = (value: string, width: number) => truncateToWidth(value, Math.max(0, width), "…");
export const spaces = (n: number) => " ".repeat(Math.max(0, n));
const pad = (s: string, w: number) => clipped(s, w) + spaces(w - visibleWidth(s));
export function ends(left: string, right: string, width: number) {
  const other = visibleWidth(right);
  if (other >= width - 8) return clipped(left, width);
  return `${pad(left, width - other - 1)} ${right}`;
}
export const between = (value: string, w: number) =>
  spaces(Math.floor((w - visibleWidth(value)) / 2)) + clipped(value, w);
export const margin = (width: number) =>
  Math.max(width >= 76 ? 4 : width >= 50 ? 2 : 1, Math.floor((width - 102) / 2));
export function inset(width: number, content: (inner: number) => string[]) {
  const x = margin(width);
  const w = Math.max(1, width - 2 * x);
  return content(w).map((line) => (line ? spaces(x) + clipped(line, w) : ""));
}
export function header(
  width: number,
  rows: number,
  folder: string,
  info: Shelf,
  model: string | undefined,
  demo: boolean,
  p: Colors,
  t: Translate,
) {
  return inset(width, (w) => {
    const count = `${info.count}${info.limited ? "+" : ""}`;
    const vault =
      p.ink.bold(redact(folder)) + (w >= 50 ? p.quiet(`   ${t("노트", "notes")} ${count}`) : "");
    const left = p.apricot("✦ ") + p.apricot.bold("ata") + p.line("  /  ") + vault;
    const mode = model ? redact(model) : t("로컬 검색", "Local search");
    const right =
      (demo && w >= 36 ? p.apricot("DEMO") + p.line("  ·  ") : "") +
      p.mint("● ") +
      p.quiet(clipped(mode, Math.max(12, Math.floor(w / 3))));
    return [
      ...(rows >= 22 ? [""] : []),
      ends(left, right, w),
      ...(rows >= 12 ? [p.line("─".repeat(w))] : []),
    ];
  });
}

// Original six-row wordmark. Keep each row readable in an unstyled terminal.
function signature(p: Colors, stars = true) {
  const rows = [
    "              ▄██                  ",
    "   ▄█████▄  ▄▄███▄▄  ▄█████▄        ",
    "   ▀▀  ▀██  ▀▀███▀▀  ▀▀  ▀██        ",
    "   ▄██████    ███    ▄██████        ",
    "   ███ ▄██    ███ ▄  ███ ▄██        ",
    "   ▀████▀█    ▀████  ▀████▀█        ",
  ];
  return rows.map((s, i) => {
    const star = !stars
      ? ""
      : i === 0
        ? p.apricot("     ✦")
        : i === 1
          ? p.violet("   ·    ˚")
          : i === 2
            ? p.mint("      ⁺")
            : "";
    return p.paint.hex(p.gradient[i] ?? "#baa2ff")(s.trimEnd()) + star;
  });
}

function shortcut(label: string, description: string, p: Colors) {
  return p.violet.bold(label) + p.quiet(`  ${description}`);
}

export function cover(width: number, rows: number, info: Shelf, demo: boolean, p: Colors, t: Translate) {
  return inset(width, (w) => {
    const out: string[] = [];
    const wide = w >= 66 && rows >= 19;
    const height = rows - (rows >= 22 ? 3 : 2) - (rows >= 23 ? 5 : 4);
    const extra = height - 9 - (demo && rows >= 23 ? 2 : 0);
    const left = wide ? Math.min(44, Math.max(33, Math.floor(w * 0.48))) : w;
    const art = signature(p, !wide || left >= 37);
    const right = wide ? w - left - 3 : w;
    const recent = [
      ends(p.ink.bold(t("최근 노트", "Recent notes")), p.quiet(t("번호 ↵", "No. ↵")), right),
      "",
    ];
    for (let i = 0; i < 3; i++) {
      const item = info.latest[i];
      if (item)
        recent.push(p.apricot(`0${i + 1}`) + p.line("  ╱  ") + p.ink(clipped(item.title, right - 7)));
      else if (i === 0) recent.push(p.quiet(t("첫 노트를 추가해 보세요.", "Add your first note.")));
    }
    if (!info.latest.length) recent.push("", shortcut("/note", t("제목 | 원문", "Title | original"), p));
    const motto = t("개인 연구 도우미", "Personal research agent");
    const mark = p.quiet(`   ${motto}`) + p.quiet(`  ·  v${version}`);
    if (wide) {
      const gap = Math.max(0, Math.floor(extra * 0.4));
      out.push(...Array<string>(gap).fill(""));
      for (let i = 0; i < 8; i++) {
        const logo = art[i] ?? "";
        const a = i === 7 ? mark : logo;
        const b = i >= 1 ? (recent[i - 1] ?? "") : "";
        out.push(`${pad(a, left - 1) + (i > 0 && i < 7 ? p.line("│") : " ")}   ${b}`);
      }
    } else {
      if (rows >= 28 && w >= 36) {
        out.push(
          "",
          ...art.map((line) => spaces(Math.floor((w - 34) / 2)) + line),
          between(mark, w),
          "",
        );
      } else if (rows >= 19 && w >= 23) {
        const compact = [" ▄▄▄▄   ▄█▄   ▄▄▄▄ ", " ▄▄▄█    █    ▄▄▄█ ", " █▄▄█    █▄   █▄▄█ "];
        out.push(
          "",
          ...compact.map((row, i) => between(p.paint.hex(p.gradient[i * 2] ?? "#ffab98")(row), w)),
          "",
        );
      } else if (rows >= 14) out.push("");
      if (rows >= 15) out.push(...recent);
    }
    if (rows >= 20) {
      if (wide) out.push(...Array<string>(Math.max(1, Math.floor(extra * 0.23))).fill(""));
      else if (height - out.length > 1) out.push("");
      if (w >= 69) {
        const cols = [
          shortcut("/search", t("노트 찾기", "Find notes"), p),
          shortcut("/research", t("웹 조사", "Look up sources"), p),
          shortcut("/capture", t("원문 저장", "Save source"), p),
        ];
        const gap = spaces(Math.floor((w - cols.reduce((n, s) => n + visibleWidth(s), 0)) / 2));
        out.push(cols.join(gap));
      } else
        out.push(
          p.violet("/search") +
            p.line("  ·  ") +
            p.violet("/research") +
            p.line("  ·  ") +
            p.violet("/capture"),
        );
    }
    if (demo && rows >= 23 && height - out.length >= 2) {
      const hint =
        w < 60
          ? t("임시 보관함  ·  ", "Demo  ·  ")
          : t(
              "임시 보관함입니다. 내 폴더 연결은 ",
              "Demo notes are temporary. Connect your vault with ",
            );
      out.push("", p.quiet(hint) + p.mint(`/init ${t("경로", "<folder>")}`));
    }
    return out;
  });
}

export function formatUsage(u: Usage, p: Colors) {
  return (
    p.mint(`↑ ${u.input}  ↓ ${u.output}`) +
    p.quiet(
      `   cache ${u.cacheRead} read · ${u.cacheWrite} write  ${u.cost === undefined ? "" : `$${u.cost.toFixed(5)}`}`,
    )
  );
}

export function resultLines(items: Evidence[], w: number, p: Colors) {
  const rows: string[] = [];
  const width = Math.max(6, w - 5);
  for (const [i, item] of items.entries()) {
    const n = `[${i + 1}]`;
    rows.push(p.apricot.bold(n.padEnd(5)) + p.ink.bold(clipped(redact(item.title), width)));
    const quote = redact(item.text).replace(/\s+/g, " ").trim();
    const lines = wrapTextWithAnsi(quote, width);
    for (const [index, line] of lines.slice(0, 4).entries()) {
      rows.push(
        p.line("  │  ") + p.ink(index === 3 && lines.length > 4 ? clipped(`${line}…`, width) : line),
      );
    }
    const address = redact(citation(item));
    for (const line of wrapTextWithAnsi(address, width).slice(0, 3)) rows.push(`     ${p.sky(line)}`);
    rows.push("");
  }
  return rows;
}
