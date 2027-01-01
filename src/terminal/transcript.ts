import { type ScrollView, stripTerminalSequences } from "@earendil-works/pi-tui";

// Row offsets are meaningful only within one layout. Keep their logical
// owners alongside the rendered array, never in the saved conversation.
type Layout = {
  width: number;
  expanded: boolean;
  starts: Map<string, number>;
  folded: Set<string>;
  breaks: Set<number>;
};
export const layouts = new WeakMap<string[], Layout>();

export function anchorView(scroll: ScrollView, refresh: () => void) {
  let prior: string[] | undefined;
  return (rows: string[]) => {
    const next = layouts.get(rows);
    if (!next) return;
    const old = prior;
    prior = rows;
    if (!old || old === rows) return;
    const before = layouts.get(old);
    if (!before || (next.width === before.width && next.expanded === before.expanded)) return;
    const bottom = scroll.isFollowingEnd;
    if (bottom && (!next.expanded || before.expanded)) return;
    const anchor = Array.from(before.starts).findLast(([id, row]) =>
      bottom ? before.folded.has(id) && row >= scroll.scrollTop : row <= scroll.scrollTop,
    );
    if (!anchor) return;
    const target = next.starts.get(anchor[0]);
    if (target === undefined) return;
    let position = target;
    if (next.width !== before.width) {
      const marker = stripTerminalSequences(old[scroll.scrollTop] ?? "")
        .trim()
        .slice(0, 32);
      const end = Array.from(next.starts.values()).find((row) => row > target) ?? rows.length;
      if (marker)
        for (let i = target; i < end; i++) {
          if (stripTerminalSequences(rows[i] ?? "").includes(marker)) {
            position = i;
            break;
          }
        }
    }
    scroll.updateLayout(rows.length, scroll.viewportHeight, refresh);
    scroll.scrollTo(position, { disableFollow: true });
  };
}

// Consume rendered text in source order. The same phrase elsewhere in the
// answer cannot make a hard newline at the current position a soft wrap.
export function hardBreaks(text: string, lines: string[]) {
  const result: number[] = [];
  if (!text.includes("\n")) return result;
  const plain = (value: string) => value.normalize().replace(/[ \t*_`~]/g, "");
  const source = plain(text);
  let offset = 0;
  for (const [i, line] of lines.entries()) {
    const fragment = plain(stripTerminalSequences(line));
    if (!fragment) continue;
    const at = source.indexOf(fragment, offset);
    if (i && (at < 0 || source.slice(offset, at).includes("\n"))) result.push(i);
    if (at >= 0) offset = at + fragment.length;
  }
  return result;
}

export function ranges(numbers: number[]) {
  const spans: string[] = [];
  for (let i = 0; i < numbers.length; i++) {
    const start = numbers[i];
    if (start === undefined) continue;
    let end = start;
    while (numbers[i + 1] === end + 1) {
      i++;
      end++;
    }
    spans.push(start === end ? String(start) : `${start}-${end}`);
  }
  return spans.join(", ");
}
