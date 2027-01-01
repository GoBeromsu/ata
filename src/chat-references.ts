import { lexMarkdownTokens } from "@earendil-works/pi-tui/dist/components/markdown.js";
import { tokenSource } from "@earendil-works/pi-tui/dist/components/markdown-source.js";
import { rangeAt } from "@earendil-works/pi-tui/dist/source-ranges.js";

// Only ordinary prose can reference the results of this answer. Walk
// the same Markdown tree used by the terminal, never the rendered rows.
type Tokens = ReturnType<typeof lexMarkdownTokens>;
const number = /(?<![\w[])\[(\d+)\](?!\])/g;
function* prose(tokens: Tokens): Generator<Tokens[number]> {
  for (const token of tokens) {
    switch (token.type) {
      case "text":
        if (token.tokens) yield* prose(token.tokens);
        else yield token;
        break;
      case "paragraph":
      case "heading":
      case "strong":
      case "em":
      case "del":
      case "blockquote":
      case "list_item":
        if (!/^\s*\[\^[^\]]+\]:/.test(token.raw) && token.tokens) yield* prose(token.tokens);
        break;
      case "list":
        yield* prose(token.items);
        break;
      case "table":
        for (const cell of [...token.header, ...token.rows.flat()]) yield* prose(cell.tokens);
        break;
    }
  }
}

export function sourceNumbers(text: string, starts?: readonly number[]) {
  const ids = new Set<number>();
  if (text.includes("["))
    for (const body of prose(lexMarkdownTokens(text, { collectSources: !!starts }))) {
      for (const match of body.raw.matchAll(number)) {
        const id = Number(match[1]);
        const start = starts?.[id - 1];
        if (start) {
          const raw = tokenSource(body)?.raw;
          if (!raw || (rangeAt(raw.ranges, match.index)?.start ?? -1) < start) continue;
        }
        ids.add(id);
      }
    }
  return ids;
}

// A generated memory is not a source. Strip invented bare labels only;
// preserve original bracketed expressions and code, including array indices.
export function summaryText(text: string, input: string) {
  if (!text.includes("[")) return text;
  const output: string[] = [];
  let cursor = 0;
  for (const token of prose(lexMarkdownTokens(text, { collectSources: true }))) {
    const raw = tokenSource(token)?.raw;
    if (!raw) continue;
    for (const match of raw.text.matchAll(number)) {
      if (input.includes(match[0])) continue;
      const start = rangeAt(raw.ranges, match.index)?.start;
      if (start === undefined || start < cursor || !text.startsWith(match[0], start)) continue;
      output.push(text.slice(cursor, start));
      cursor = start + match[0].length;
    }
  }
  return output.join("") + text.slice(cursor);
}
