import {
  copyLineSources,
  Input,
  Key,
  matchesKey,
  type ScrollView,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Translate } from "./design.ts";
import { layouts } from "./transcript.ts";

type Span = { row: number; start: number; end: number };
// Keep a map back to screen cells. A wrap can replace a space or split a word.
export function highlights(rows: string[], query: string) {
  const needle = query.normalize().toLowerCase().trim();
  const matches: Span[][] = [];
  if (!needle) return { rows, matches };
  const plain = rows.map((row) => stripTerminalSequences(row).normalize());
  const breaks = layouts.get(rows)?.breaks;
  const marked = new Map<number, Span[]>();
  for (const [row, line] of plain.entries()) {
    const text = line.trimEnd().toLowerCase();
    let start = 0;
    while (start < text.length) {
      start = text.indexOf(needle.charAt(0), start);
      if (start < 0) break;
      const spans: Span[] = [];
      let pos = start,
        i = row,
        offset = 0;
      while (offset < needle.length) {
        if (i !== row && breaks?.has(i)) break;
        const current = plain[i]?.trimEnd().toLowerCase();
        if (!current) break;
        if (i !== row) pos = current.length - current.trimStart().length;
        const chunk = needle.slice(offset, offset + current.length - pos);
        if (!current.startsWith(chunk, pos)) break;
        spans.push({ row: i, start: pos, end: pos + chunk.length });
        offset += chunk.length;
        if (needle[offset] === " " && offset + 1 < needle.length) offset++;
        i++;
      }
      if (offset === needle.length) {
        matches.push(spans);
        for (const span of spans) {
          const list = marked.get(span.row) ?? [];
          list.push(span);
          marked.set(span.row, list);
        }
        start += needle.length;
      } else start++;
    }
  }
  const painted = rows.slice();
  for (const [row, spans] of marked) {
    let line = plain[row] ?? "";
    for (const span of spans.reverse())
      line = `${line.slice(0, span.start)}\x1b[7m${line.slice(span.start, span.end)}\x1b[27m${line.slice(span.end)}`;
    painted[row] = line;
  }
  copyLineSources(rows, painted);
  return { rows: painted, matches: matches.reverse() };
}

export function finder(query: string, scroll: ScrollView, t: Translate) {
  const field = new Input({ prompt: t("찾기: ", "Find: ") });
  field.focused = true;
  field.setValue(query);
  field.handleInput("\x05");
  let index = 0;
  let result: ReturnType<typeof highlights> | undefined;
  let source: string[] | undefined;
  let jump = true;
  let originalCount = 0;
  return {
    draw(rows: string[], refresh: () => void) {
      if (source !== rows || !result) {
        source = rows;
        const count = result?.matches.length ?? 0;
        const next = highlights(rows, field.getValue());
        // Keep existing result numbers as streaming adds newer occurrences.
        // Enter can still visit the new matches after the original set.
        if (!result || !originalCount || next.matches.length < originalCount)
          originalCount = next.matches.length;
        if (next.matches.length > originalCount) {
          const added = next.matches.splice(0, next.matches.length - originalCount);
          next.matches.push(...added.reverse());
        }
        result = next;
        if (index >= result.matches.length) index = 0;
        if (count !== result.matches.length) refresh();
      }
      const match = result.matches[index];
      const first = match?.[0];
      if (jump && first) {
        scroll.updateLayout(rows.length, scroll.viewportHeight, refresh);
        scroll.scrollTo(Math.max(0, first.row - 2), { disableFollow: true });
        jump = false;
      }
      if (!first) return result.rows;
      const output = result.rows.slice();
      copyLineSources(result.rows, output);
      output[first.row] =
        output[first.row]?.replaceAll("\x1b[7m", "\x1b[1;7m").replaceAll("\x1b[27m", "\x1b[0m") ?? "";
      return output;
    },
    render(width: number) {
      const n = result?.matches.length ?? 0;
      const at = n ? index + 1 : 0;
      const count = t(`${at} / ${n}`, `${at} of ${n}`);
      return [
        `${field.render(Math.max(2, width - visibleWidth(count) - 2))[0] ?? ""}  ${count}`,
        t("Enter 이전 · ↑ 다음 · Esc 닫기", "Enter older · ↑ newer · Esc close"),
      ];
    },
    key(data: string) {
      const newer = matchesKey(data, Key.shift("enter")) || matchesKey(data, Key.up);
      if (newer || matchesKey(data, Key.enter) || matchesKey(data, Key.down)) {
        const n = result?.matches.length ?? 0;
        if (n) index = (index + (newer ? -1 : 1) + n) % n;
      } else {
        const old = field.getValue();
        field.handleInput(data);
        if (old === field.getValue()) return;
        result = undefined;
        index = 0;
      }
      jump = true;
    },
    close() {
      field.dispose();
      scroll.scrollToEnd();
    },
  };
}
