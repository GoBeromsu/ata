import {
  copyLineSources,
  ProcessTerminal,
  parseSgrMouseEvent,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import { getLineSources, setLineSources } from "@earendil-works/pi-tui/dist/selection-source.js";
import type { SourceRange } from "@earendil-works/pi-tui/dist/source-ranges.js";

export function sourceBlock(rows: string[], begin: number) {
  const block = rows.slice(begin);
  const sources = getLineSources(rows);
  if (sources) setLineSources(block, sources.slice(begin, rows.length));
  return block;
}

// The viewport handles release before ordinary input listeners. Arm its
// native source-aware copy only for a drag, never for multi-click selection.
export class ChatTerminal extends ProcessTerminal {
  copyOnRelease?: (enabled: boolean) => void;
  override start(input: (data: string) => void, resize: () => void) {
    let start: { x: number; y: number } | undefined;
    let moved = false;
    super.start((data) => {
      const event = parseSgrMouseEvent(data);
      if (event && !(event.button & 64)) {
        if (event.release) {
          const far = start && (event.y !== start.y || Math.abs(event.x - start.x) > 1);
          this.copyOnRelease?.(!!far && moved);
          start = undefined;
        } else if (event.button & 32) {
          moved = true;
        } else {
          start = (event.button & 3) === 0 ? event : undefined;
          moved = false;
          this.copyOnRelease?.(false);
        }
      }
      input(data);
    }, resize);
  }
}

// pi-tui marks transformed Markdown as renderedFallback. ata's Korean
// wrapper inserts newlines which aren't part of the original text.
export function transformedSources(text: string, raw: string[], lines: string[]) {
  const first = getLineSources(raw)?.[0];
  if (first?.renderedFallback) return plainSources(text, lines);
  if (!first?.document.text.includes("\ufeff")) return copyLineSources(raw, lines);
  // The Markdown parser needs a boundary after bold punctuation. Neither
  // the drawn row nor the original text contains that synthetic UTF-16 unit.
  const source = first.document.text;
  const positions = Array.from(source.matchAll(/\ufeff/g), (m) => m.index);
  const at = (offset: number) => offset - positions.filter((i) => i < offset).length;
  const range = ({ start, end }: SourceRange) => ({ start: at(start), end: at(end) });
  const resolved = first.document.resolveLines?.() ?? getLineSources(raw);
  const original = resolved?.find((row) => row)?.document;
  if (!original) return;
  const document = {
    text: source.replaceAll("\ufeff", ""),
    enclosures: original.enclosures.map((e) => ({ ...range(e), content: range(e.content) })),
  };
  setLineSources(
    lines,
    resolved?.map((row) => {
      if (!row) return row;
      let removed = 0;
      const spans = row.ranges.spans.map((span) => {
        const offset = span.offset - removed;
        const source = span.source && range(span.source);
        const length = span.linear && source ? source.end - source.start : span.length;
        removed += span.length - length;
        return { ...span, offset, length, source };
      });
      return { ...row, document, ranges: { length: row.ranges.length - removed, spans } };
    }) ?? [],
  );
}

// ata wraps the question itself. Give pi-tui the exact UTF-16 source
// spans for those rows so its selection resolver can recover soft wraps.
export function plainSources(text: string, lines: string[]) {
  const document = { text, enclosures: [] };
  let cursor = 0;
  setLineSources(
    lines,
    lines.map((row) => {
      const line = stripTerminalSequences(row).trimEnd();
      if (!line) return null;
      const start = text.indexOf(line, cursor);
      if (start < 0) return undefined;
      cursor = start + line.length;
      return {
        document,
        ranges: {
          length: line.length,
          spans: [
            {
              offset: 0,
              length: line.length,
              linear: true,
              source: { start, end: cursor },
            },
          ],
        },
      };
    }),
  );
}
