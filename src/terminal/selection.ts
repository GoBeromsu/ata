import {
  copyLineSources,
  ProcessTerminal,
  parseSgrMouseEvent,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import { getLineSources, setLineSources } from "@earendil-works/pi-tui/dist/selection-source.js";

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
  if (getLineSources(raw)?.[0]?.renderedFallback) plainSources(text, lines);
  else copyLineSources(raw, lines);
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
