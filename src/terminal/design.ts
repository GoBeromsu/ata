import { sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import chalk, { Chalk, type ColorSupportLevel } from "chalk";
import wrap from "wrap-ansi";
import { redact } from "../safety.ts";
import type { Usage } from "../senpi.ts";
import { citation, type Evidence } from "../vault.ts";

export function palette(
  light: boolean,
  level: ColorSupportLevel = process.env.NO_COLOR ? 0 : chalk.level,
) {
  const paint = new Chalk({ level });
  const c = (dark: string, pale: string) => paint.hex(light ? pale : dark);
  return {
    paint,
    ink: c("#e4e4e2", "#1e1d1e"),
    quiet: c("#a0a0a0", "#636364"),
    mist: c("#77797b", "#76777a"),
    line: c("#595c5f", "#b8b9ba"),
    shade: c("#3e4143", "#d8d8d8"),
    accent: c("#eb6275", "#a32142"),
    sail: c("#e5334a", "#bc173b"),
    reflection: paint.hex("#a32142"),
  };
}
export type Colors = ReturnType<typeof palette>;
export type Translate = (ko: string, en: string) => string;
export const clipped = (value: string, width: number) => truncateToWidth(value, Math.max(0, width), "…");
export const spaces = (n: number) => " ".repeat(Math.max(0, n));
export function ends(left: string, right: string, width: number) {
  const gap = width - visibleWidth(left) - visibleWidth(right);
  return gap > 1 ? left + spaces(gap) + right : clipped(left, width);
}
const centered = (s: string, w: number) => spaces(Math.floor((w - visibleWidth(s)) / 2)) + clipped(s, w);
export function inset(width: number, content: (inner: number) => string[]) {
  const x = Math.max(width >= 80 ? 4 : width >= 48 ? 2 : 1, Math.floor((width - 74) / 2));
  const w = Math.max(1, width - 2 * x);
  return content(w).map((line) => (line ? spaces(x) + clipped(line, w) : ""));
}

// An original fixed-width vignette. Crop the outer water first on small screens.
function tide(p: Colors) {
  const { shade: g, line: l, mist: m, quiet: s, sail: r, reflection: b } = p;
  return [
    l("            ·                                         ⠂"),
    m("                                                            ·"),
    l("                     ⠂             ") + r("⢀⡄"),
    spaces(34) + r("⢀⣾⡇") + b("⢀") + l("                         ⢀⡀   ⢀⣀"),
    g("       ⡀   ⠄") + spaces(21) + r("⢠⣿⣿⡇") + b("⠘⣆") + spaces(20) + m(" ⣀⡠⠔⠊⡩⠒⠒⠤⣀⠑⠢⣄"),
    m("  ⢀⡠⠒⠊⠉⠙⠲⢄⡀") +
      l("⠈⠑⠤⢄⣀⡀") +
      spaces(15) +
      r("⢠⣿⣿⣿⡇") +
      b("⠈⢿⣆") +
      spaces(12) +
      l("⢀⣀⡠⠤⠤⠒⠉") +
      s("⠁⢀⠔⢋⠥⠊⣀⣀⠈⠑⠦⣀⡀⠢⡀"),
    l("⠴⠊⢁⡠⠒⠉⠉⠑⠒⠤⣀⣉⠒⠒⢤⣀⡀") +
      g("⠉⠉⠉⠒⠒⠤⢄⣀⣀⣀⣀⠤⠄ ") +
      s(" ⠈⠳⠶⠶⠶⠶⠶⠶⠚⠁") +
      l(" ⠠⠤⠒⠒⠒⠒⠒⠊⠉⢁⣀⠤⠔⠊⠉⠁⢀⠤⠒⢋⡡⠔⠊⠁⠒⠤⣀⡀⠙⠦⣀"),
    g("   ⠒⠂⠈⠉⠉⠉⠉⠒") +
      m("⠒⠒⠤⠤⠤⣀⣀⣀⣀⣀⣀⣀⣀⠤⠤⠒⠒⠒⠒⠒⠒⠂ ") +
      r("⠠⠶⠭⠄") +
      g("   ⣀⠄⢀⡠⠤⠤⢀⡀") +
      l("⠉⠉⠒⠒⠒⠤⠤⢄⣀⣀⣀⣀⠤⠒⠒⠒⠉⠉⠉⠉⠉⠉⠉"),
    l("  ⣀⠤⠤⠔⠒⠊⠁   ⢀⣀⠠⠤⠤⠤⠤⠤⣀⣀⣀  ⠈⠉⠒⠒⠤⠤⠤⠄ ") + b("⠈⠙⠓⠂") + m(" ⢀⣀⠤⠤⠒⠒⠉⠉⠉⠉⠉⠓⠢⠤⣀⣀⣀⣀") + g("⣀⣀⣀⣀⣀⣀⠤⠤⠔⠒"),
    g("      ⣀⣀⠤⠤⠤⠤⠤⠒⠒⠒⠒⠒⠂   ⠉⠉⠉⠒⠒⠒⠤⠤⠤⣀⣀⣀ ") + b("⠈⠥⠂") + l("⠐⠒⠒⠒⠒⠊⠁") + g("   ⢀⣀⡠⠤⠤⠤⠔⠒⠒⠂   ⠈⠉⠉⠉⠒⠒⠂"),
    g("             ⠈⠉⠉⠉⠒⠒⠒⠂              ") + b("⠐⠒⠂") + g("    ⠈⠉⠉⠒⠒⠒⠒⠤⠤⠤⠤⠤⠄"),
    spaces(35) + l("⠈"),
  ];
}

export function cover(width: number, rows: number, p: Colors) {
  return inset(width, (w) => {
    const height = Math.max(1, rows - 5);
    const mark = centered(p.ink.bold("Ataraxia"), w);
    if (height < 9 || w < 20) return ["", mark];
    const view = tide(p);
    const art = height >= 15 ? view : view.slice(2, 10);
    const top = Math.max(0, Math.floor((height - art.length - 1) * 0.6));
    return [
      ...Array<string>(top).fill(""),
      mark,
      ...art.map((row) => sliceByColumn(row, Math.max(0, Math.floor((78 - w) / 2)), w)),
    ];
  });
}

export function formatUsage(u: Usage) {
  const cost = u.cost === undefined ? "—" : `$${u.cost.toFixed(5)}`;
  return `↑ ${u.input}  ↓ ${u.output}   cache ${u.cacheRead} read · ${u.cacheWrite} write   ${cost}`;
}

export function resultLines(
  items: Evidence[],
  w: number,
  p: Colors,
  expanded: boolean,
  hasAnswer: boolean,
) {
  const rows: string[] = [];
  const width = Math.max(6, w - 5);
  for (const [i, item] of items.entries()) {
    const n = `[${i + 1}]`;
    const domain = item.source ? new URL(item.source).hostname.replace(/^www\./, "") : "";
    const title = p.ink(clipped(redact(item.title), width));
    rows.push(p.quiet(n.padEnd(5)) + ends(title, p.quiet(domain), width));
    if (expanded || (!hasAnswer && i === 0)) {
      const quote = redact(item.text).replace(/\s+/g, " ").trim();
      const lines = wrap(quote, width, { hard: true }).split("\n");
      const limit = expanded ? lines.length : 5;
      for (const [index, line] of lines.slice(0, limit).entries()) {
        rows.push(
          "     " +
            p.quiet(index === limit - 1 && lines.length > limit ? clipped(`${line}…`, width) : line),
        );
      }
    }
    if (expanded) {
      for (const line of wrapTextWithAnsi(redact(citation(item)), width))
        rows.push(`     ${p.quiet(line)}`);
      rows.push(`     ${p.mist(clipped(`sha256  ${item.digest}`, width))}`);
    }
    rows.push("");
  }
  return rows;
}
