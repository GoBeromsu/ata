import { clean } from "./safety.ts";

export type FidelitySource = {
  readonly path: string;
  readonly digest: string;
  readonly source?: string;
  // Number of the first entry in lines.
  readonly line: number;
  readonly lines: readonly string[];
};
export type FidelityCheck = {
  readonly text: string;
  readonly status: "source" | "request" | "unverified";
  readonly source?: {
    readonly id: number;
    readonly path: string;
    readonly line: number;
    readonly digest: string;
  };
};
export type Fidelity = {
  readonly quotes: readonly FidelityCheck[];
  readonly links: readonly FidelityCheck[];
};

const collapse = (value: string) => clean(value).replace(/\s+/g, " ").trim();
// Shorter quoted words are usually emphasis, not a quotation.
const MIN_INLINE = 8;

function quotations(draft: string) {
  const found: { text: string; cited?: number }[] = [];
  const add = (value: string, cited?: string, min = 1) => {
    const text = collapse(value);
    if (text.length >= min) found.push({ text, cited: cited ? Number(cited) : undefined });
  };
  const prose = draft.replace(/^```[\s\S]*?^```/gm, "").replace(/(?:^[ \t]*>.*(?:\n|$))+/gm, (block) => {
    const text = collapse(block.replace(/^[ \t]*>[ \t]?/gm, ""));
    const cited = text.match(/\s*\[(\d+)\]\.?$/);
    const body = cited ? text.slice(0, cited.index) : text;
    add(body.replace(/^[“"「『](.*)[”"」』]$/su, "$1"), cited?.[1]);
    return "\n";
  });
  for (const m of prose.matchAll(
    /(?:“([^”]+)”|"([^"\n]+)"|「([^」]+)」|『([^』]+)』)(?:[.,]?\s*\[(\d+)\])?/gu,
  ))
    add(m[1] ?? m[2] ?? m[3] ?? m[4] ?? "", m[5], MIN_INLINE);
  return found;
}

function linksIn(text: string) {
  const urls = [...text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)].map((m) =>
    m[0].replace(/[.,;:!?]+$/, ""),
  );
  const wiki = [...text.matchAll(/\[\[[^\]\n]+\]\]/g)].map((m) => m[0]);
  const files = [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => m[1] ?? "")
    .filter((target) => target && !/^https?:/.test(target));
  return new Set([...urls, ...wiki, ...files]);
}

function locate(text: string, source: FidelitySource) {
  let joined = "";
  const starts: number[] = [];
  for (const row of source.lines) {
    const value = collapse(row.replace(/^[ \t]*>[ \t]?/, ""));
    if (joined && value) joined += " ";
    starts.push(joined.length);
    joined += value;
  }
  const at = joined.indexOf(text);
  if (at >= 0) return source.line + starts.findLastIndex((start) => start <= at);
}

// Only proves that quotations and links were copied exactly. It says nothing about whether the
// surrounding prose follows from the evidence or whether the style suits the reader.
export function checkFidelity(
  draft: string,
  request: string,
  sources: readonly FidelitySource[],
): Fidelity {
  const trace = (
    text: string,
    find: (source: FidelitySource) => number | undefined,
    requested: boolean,
    cited?: number,
  ): FidelityCheck => {
    for (const [i, source] of sources.entries()) {
      if (cited !== undefined && cited !== i + 1) continue;
      const line = find(source);
      if (line !== undefined) {
        const { path, digest } = source;
        return { text, status: "source", source: { id: i + 1, path, line, digest } };
      }
    }
    return { text, status: requested && cited === undefined ? "request" : "unverified" };
  };
  const asked = collapse(request);
  const askedLinks = linksIn(request);
  return {
    quotes: quotations(draft).map(({ text, cited }) =>
      trace(text, (source) => locate(text, source), asked.includes(text), cited),
    ),
    links: [...linksIn(draft)].map((link) =>
      trace(
        link,
        (source) => {
          const row = source.lines.findIndex((value) => linksIn(value).has(link));
          if (row >= 0) return source.line + row;
          if (source.source === link) return source.line;
        },
        askedLinks.has(link),
      ),
    ),
  };
}

export const unverified = ({ quotes, links }: Fidelity) =>
  [...quotes, ...links].filter((check) => check.status === "unverified").length;
