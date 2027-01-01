import {
  getCapabilities,
  setCapabilityOverrides,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import chalk, { Chalk, type ColorSupportLevel } from "chalk";
import wrap from "wrap-ansi";
import { redact } from "../safety.ts";
import type { Usage } from "../senpi.ts";
import { citation, type Evidence } from "../vault.ts";

// pi-tui would turn any address into a link as it is written. ata checks each
// address and writes the link itself, so pi-tui is told never to.
let hyperlinks: boolean | undefined;
function terminalLinks() {
  if (hyperlinks === undefined) {
    hyperlinks = getCapabilities().hyperlinks;
    setCapabilityOverrides({ hyperlinks: false });
  }
  return hyperlinks;
}

export function palette(
  light: boolean,
  level: ColorSupportLevel = process.env.NO_COLOR ? 0 : chalk.level,
  links?: boolean,
) {
  const supported = terminalLinks();
  const paint = new Chalk({ level });
  const c = (dark: string, pale: string) => paint.hex(light ? pale : dark);
  return {
    paint,
    light,
    // Whether this terminal opens OSC 8 hyperlinks.
    links: links ?? supported,
    ink: c("#e4e4e2", "#1e1d1e"),
    quiet: c("#a0a0a0", "#636364"),
    mist: c("#77797b", "#76777a"),
    line: c("#595c5f", "#b8b9ba"),
    shade: c("#3e4143", "#d8d8d8"),
    accent: c("#eb6275", "#a32142"),
    sail: c("#f23f53", "#bc173b"),
    warm: c("#efab99", "#953343"),
    edge: c("#ad374a", "#a32142"),
    user: paint.bgHex(light ? "#f6e9eb" : "#281a20"),
    // The area behind a code block.
    well: paint.bgHex(light ? "#f0efed" : "#25272a"),
    band: paint.bgHex(light ? "#f2e3e6" : "#321b22"),
    reflection: paint.hex("#a32142"),
  };
}
export type Colors = ReturnType<typeof palette>;
export type Translate = (ko: string, en: string) => string;
export const clipped = (value: string, width: number) => truncateToWidth(value, Math.max(0, width), "…");
export const spaces = (n: number) => " ".repeat(Math.max(0, n));

// pi-tui allows a row break before and after every Hangul syllable and middle
// dot and before a mark that stands alone, so Korean words were cut and a full
// stop could start a row. Each of these, and each space before such a mark,
// gets a stand-in of the same width, length and kind that pi-tui keeps inside
// a word. restore() puts the original characters back into the finished rows.
// Not after a list, quote or heading marker: its space is part of the Markdown.
const gap = (marks: string) =>
  new RegExp(
    String.raw`(?<=[^\s|])(?<!^[ \t>]*(?:[-+*>]|\d{1,9}[.)]|#{1,6})) +(?=[${marks}-]+(?=\s|$)|\[\d+\])`,
    "gmu",
  );
const closing = String.raw`.,;:!?)\]}…–—/`;
const gaps = { answer: gap(`${closing}·•`), line: gap(closing) };
// In an answer a dot between spaces stays with the word before it. ata's own lines of
// "a  ·  b  ·  c" keep breaking on either side of the dot, as their layout always did.
export function unbreakable(text: string, kind: keyof typeof gaps = "answer") {
  const free = (candidates: string[]) => candidates.find((spare) => !text.includes(spare));
  const glue = free(["\u00a0", "\u2007", "\u202f"]);
  const dot = free(["\u2e31", "\u2e33", "\u2027"]);
  const glued = glue ? text.replace(gaps[kind], (run) => glue.repeat(run.length)) : text;
  const held = dot ? glued.replaceAll("\u00b7", dot) : glued;
  const used = new Set(text.match(/[\ua000-\ua48c]/g));
  const back = new Map<string, string>();
  const there = new Map<string, string>();
  let next = 0xa000;
  const swapped = held.replace(/[가-힣ㄱ-ㆎ]/g, (syllable) => {
    let standIn = there.get(syllable);
    while (!standIn && next <= 0xa48c) {
      const spare = String.fromCharCode(next++);
      if (used.has(spare)) continue;
      standIn = spare;
      there.set(syllable, spare);
      back.set(spare, syllable);
    }
    return standIn ?? syllable;
  });
  if (swapped === text) return { text, restore: (row: string) => row };
  return {
    text: swapped,
    restore(row: string) {
      const spaced = glue ? row.replaceAll(glue, " ") : row;
      const dotted = dot ? spaced.replaceAll(dot, "\u00b7") : spaced;
      return back.size ? dotted.replace(/[\ua000-\ua48c]/g, (c) => back.get(c) ?? c) : dotted;
    },
  };
}
// One wrapping rule for every text ata writes: break at spaces, never inside a
// Korean word, and keep a closing mark with the word before it.
export function wrapWords(text: string, width: number) {
  const held = unbreakable(text, "line");
  return wrapTextWithAnsi(held.text, width).map(held.restore);
}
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

export function margin(width: number) {
  return Math.max(width < 60 ? 1 : 2, Math.floor((width - 110) / 2));
}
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

export function formatUsage(u: Usage, t: Translate) {
  const cost = u.cost === undefined ? "—" : `$${u.cost.toFixed(5)}`;
  return `↑ ${u.input}  ↓ ${u.output}   ${t(`캐시 읽기 ${u.cacheRead} · 쓰기 ${u.cacheWrite}`, `cache ${u.cacheRead} read · ${u.cacheWrite} write`)}   ${cost}`;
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
      for (const line of wrapWords(redact(citation(item)), width)) rows.push(`     ${p.quiet(line)}`);
      rows.push(`     ${p.mist(clipped(`sha256  ${item.digest}`, width))}`);
    }
    rows.push("");
  }
  return rows;
}

export function hud(
  w: number,
  p: Colors,
  opts: {
    t?: Translate;
    model?: string;
    account?: string;
    folder: string;
    local?: boolean;
    thinking?: string;
    percent?: number;
    usage?: Usage;
    activity?: string[];
    detail?: string[];
  },
) {
  const { model, folder, local, thinking, percent, usage, activity, detail } = opts;
  const name =
    model?.slice(model.indexOf("/") + 1) ??
    (local ? (opts.t?.("로컬", "Local") ?? "Local") : (opts.t?.("모델 없음", "No model") ?? "No model"));
  const support = thinking && thinking !== "off" ? `  ·  ${thinking}` : "";
  const pct = percent !== undefined ? `  ·  ${percent.toFixed(1)}%` : "";
  const cost = usage?.cost && usage.cost >= 0.005 ? `  $${usage.cost.toFixed(2)}` : "";
  const metric =
    usage && w >= 88
      ? `↑${usage.input.toLocaleString("en-US")}  ↓${usage.output.toLocaleString("en-US")}${cost}`
      : "";
  const choices = activity ?? detail;
  const reserve = choices ? visibleWidth(choices.at(-1) ?? "") + 2 : 0;
  const title = clipped(name, Math.min(w - reserve - 4, Math.max(9, Math.floor(w * 0.35))));
  const room = w - reserve - 4 - visibleWidth(title);
  const showEffort = visibleWidth(support) <= room;
  const showPct = visibleWidth((showEffort ? support : "") + pct) <= room;
  const info = p.band(
    ` ${p.sail.bold("◢")} ${p.warm.bold(title)}${showEffort ? p.quiet(support) : ""}${showPct ? (percent !== undefined && percent >= 80 ? p.warm.bold(pct) : p.accent(pct)) : ""} `,
  );
  const width = w - visibleWidth(info) - 2;
  const hint = choices?.find((s) => visibleWidth(s) <= width) ?? "";
  const combined = metric && !activity && hint && visibleWidth(metric + hint) + 20 <= width;
  const end = p.quiet(
    combined ? `${metric}    ${hint}` : hint || (visibleWidth(metric) <= width ? metric : ""),
  );
  const space = w - visibleWidth(info) - visibleWidth(end);
  // Keep the account number and folder together on narrow screens. Dates
  // remain available in the full account list.
  const short =
    folder && space < 42
      ? opts.account?.replace(/^((?:Account|계정) \d+) · \d{4}-\d\d-\d\d$/, "$1")
      : opts.account;
  const account =
    short && space >= 13 ? p.mist("  ·  ") + p.quiet(clipped(short, Math.min(26, space - 7))) : "";
  const left = space - visibleWidth(account);
  const place =
    (folder && left >= 13 ? p.mist("  /  ") + p.quiet(clipped(folder, Math.min(26, left - 8))) : "") +
    account;
  return ends(info + place, end, w);
}
