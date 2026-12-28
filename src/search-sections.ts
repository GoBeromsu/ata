import { redact } from "./safety.ts";
import type { Note } from "./vault.ts";

export function* sections(note: Note, chunkSize: number) {
  let headingLine = 0;
  let from = note.start;
  let length = 0;
  let code = false;
  for (let i = from; i <= note.lines.length; i++) {
    const line = note.lines[i] ?? "";
    const head = !code && /^#{1,6}\s+(.+)/.exec(line);
    if (
      i === note.lines.length ||
      head ||
      (!code && !line.trim()) ||
      length > chunkSize ||
      i - from >= 12
    ) {
      if (length > 0) {
        const text = note.lines.slice(from, i).join("\n").trim();
        if (text) yield { line: from + 1, end: i, headingLine };
      }
      length = 0;
      from = line.trim() ? i : i + 1;
    }
    if (head) {
      headingLine = i + 1;
      from = i + 1;
      continue;
    }
    if (/^\s*(?:\x60{3}|~{3})/.test(line)) code = !code;
    if (line.trim()) length += line.length;
  }
}

export function materialize(note: Note, part: { line: number; end: number; headingLine: number }) {
  const { line, end, headingLine } = part;
  const heading = headingLine ? note.lines[headingLine - 1]?.replace(/^#{1,6}\s+/, "") : "";
  const text = end
    ? redact(
        note.lines
          .slice(line - 1, end)
          .join("\n")
          .trim(),
      )
    : note.title;
  return { ...part, end: end || 1, text, heading: redact(heading ?? "").slice(0, 140) };
}
