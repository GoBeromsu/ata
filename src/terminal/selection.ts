import {
  copyLineSources,
  ProcessTerminal,
  parseSgrMouseEvent,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import {
  getLineSources,
  type SourceDocument,
  type SourceLine,
  setLineSources,
} from "@earendil-works/pi-tui/dist/selection-source.js";
import {
  concatRanges,
  emptyRanges,
  linearRanges,
  repeatedRange,
  type SourceRange,
  sliceRanges,
} from "@earendil-works/pi-tui/dist/source-ranges.js";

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

// A stretch of the drawn text that differs from the answer: at..at+length was written for start..end.
export type Edit = { at: number; length: number; start: number; end: number };
// The rows of one code block: its label row, its last row and the column it starts in.
export type Frame = { top: number; bottom: number; indent: number };
type Answer = {
  source: string;
  edits: Edit[];
  frames: Frame[];
  // Code lines ata wrapped itself, by the rows they were drawn as.
  wrapped: Map<string, { line: string; lead: number; texts: string[] }>;
};
type Row = SourceLine | null | undefined;

// pi-tui maps a code row only when it shows a whole source line. A line ata
// wrapped under its own indentation is found again in the text under the fence.
function wrappedCode(rows: Row[], texts: string[], prepared: string, { frames, wrapped }: Answer) {
  for (const { top, bottom, indent } of frames) {
    const fence = rows[top]?.ranges.spans.find((span) => span.source && span.offset >= indent)?.source;
    if (!fence) continue;
    let start = fence.end + 1;
    for (let row = top + 1; row < bottom; ) {
      let next = row + 1;
      while (next < bottom && texts[next]?.slice(indent).startsWith("┆ ")) next++;
      const end = prepared.indexOf("\n", start);
      const written = prepared.slice(start, end < 0 ? undefined : end);
      const drawn = texts.slice(row, next).map((text, n) => text.slice(indent + (n ? 0 : 2)).trimEnd());
      const entry = next > row + 1 ? wrapped.get(drawn.join("\n")) : undefined;
      // pi-tui reads a tab as three spaces. where[] leads back to the line as written.
      const read = written.replaceAll("\t", "   ");
      const where = Array.from(written).flatMap((unit, n) =>
        Array<number>(unit === "\t" ? 3 : 1).fill(n),
      );
      const at = (offset: number) => start + (where[offset] ?? written.length);
      const base = read.length - (entry?.line.length ?? 0);
      if (entry && read.endsWith(entry.line)) {
        const fixed: Row[] = [];
        let cursor = 0;
        for (const [n, text] of entry.texts.entries()) {
          const found = entry.line.indexOf(text, cursor);
          const line = rows[row + n];
          const hole = line?.ranges.spans.find((span) => span.source === null && span.offset >= indent);
          if (found < 0 || !line || !hole) break;
          cursor = found + text.length;
          const range = { start: at(base + found), end: at(base + cursor) };
          fixed.push({
            ...line,
            ranges: concatRanges([
              sliceRanges(line.ranges, 0, hole.offset),
              // The indentation of the line is selected as a whole.
              n
                ? repeatedRange(undefined, 2 + entry.lead)
                : repeatedRange(found ? { start: at(base), end: range.start } : undefined, entry.lead),
              range.end - range.start === text.length
                ? linearRanges(range.start, text.length)
                : repeatedRange(range, text.length),
            ]),
          });
        }
        if (fixed.length === entry.texts.length) rows.splice(row, fixed.length, ...fixed);
      }
      start += written.length + 1;
      row = next;
    }
  }
  return rows;
}

// pi-tui maps a drawn row back to the text it was given. ata gives it prepared
// text and wraps long code lines itself, so positions are translated to the
// answer as it was written. This runs when a selection is copied, never while drawing.
export function answerSources(raw: string[], lines: string[], answer: Answer) {
  const drawn = getLineSources(raw)?.find((row) => row)?.document;
  if (!drawn?.resolveLines) return void copyLineSources(raw, lines);
  const table = ({ start, end }: SourceRange) =>
    answer.edits.find(
      (edit) => edit.start !== edit.end && edit.at < end && edit.at + edit.length > start,
    );
  const place = (at: number) => {
    let shift = 0;
    for (const edit of answer.edits) {
      if (edit.at + edit.length > at) break;
      shift += edit.end - edit.start - edit.length;
    }
    return at + shift;
  };
  // A rewritten table is selected as a whole.
  const origin = (range: SourceRange) => {
    const whole = table(range);
    return whole
      ? { start: whole.start, end: whole.end }
      : { start: place(range.start), end: place(range.end) };
  };
  const hidden = (text: string, to: number) => text.slice(0, to).split("\ufeff").length - 1;
  const document: SourceDocument = {
    text: answer.source,
    enclosures: [],
    resolveLines() {
      const resolved = drawn.resolveLines?.();
      const prepared = resolved?.find((row) => row)?.document;
      if (!resolved || !prepared) return;
      const texts = raw.map((row) => stripTerminalSequences(row));
      const written: SourceDocument = {
        text: answer.source,
        enclosures: prepared.enclosures.flatMap((enclosure) =>
          table(enclosure) ? [] : [{ ...origin(enclosure), content: origin(enclosure.content) }],
        ),
      };
      return wrappedCode([...resolved], texts, prepared.text, answer).map((row, i) => {
        if (!row) return row;
        const text = texts[i] ?? "";
        // The mark after bold punctuation is drawn by pi-tui and removed from the row.
        const spans = row.ranges.spans.map((span) => {
          const before = hidden(text, span.offset);
          return {
            offset: span.offset - before,
            length: span.length - hidden(text, span.offset + span.length) + before,
            source: span.source && origin(span.source),
            linear: span.linear && !(span.source && table(span.source)),
          };
        });
        const length = row.ranges.length - hidden(text, row.ranges.length);
        return { ...row, document: written, ranges: { length, spans } };
      });
    },
  };
  setLineSources(
    lines,
    lines.map((_, sourceRow) => ({ document, ranges: emptyRanges, sourceRow })),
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
