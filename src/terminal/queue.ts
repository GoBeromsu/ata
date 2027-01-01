import { Key, matchesKey } from "@earendil-works/pi-tui";
import { redact } from "../safety.ts";
import { clipped, type Translate } from "./design.ts";

export class Outbox {
  readonly messages: string[];
  selected?: number;
  steer = false;
  paused = false;
  revision?: string;
  constructor(saved?: string | string[]) {
    this.messages = typeof saved === "string" ? [saved] : (saved ?? []);
    this.paused = !!this.messages.length;
  }
  get size() {
    return this.messages.length;
  }
  take(index = 0) {
    this.selected = undefined;
    const [text] = this.messages.splice(index, 1);
    if (!this.size) this.paused = false;
    return text;
  }
  restore(draft: string) {
    this.selected = undefined;
    this.paused = false;
    return [...this.messages.splice(0), draft].filter(Boolean).join("\n\n");
  }
  handle(data: string, edit: (text: string) => void) {
    if (!this.size) return false;
    const up = matchesKey(data, Key.alt("up"));
    if (up || matchesKey(data, Key.alt("down"))) {
      this.selected = up ? this.size - 1 : 0;
      return true;
    }
    const i = this.selected;
    if (i === undefined) return false;
    const move = matchesKey(data, Key.ctrl("up")) ? -1 : matchesKey(data, Key.ctrl("down")) ? 1 : 0;
    const direction = move || (matchesKey(data, Key.up) ? -1 : matchesKey(data, Key.down) ? 1 : 0);
    const to = Math.min(this.size - 1, Math.max(0, i + direction));
    if (direction) {
      const value = this.messages[i];
      if (move && value !== undefined) {
        this.messages.splice(i, 1);
        this.messages.splice(to, 0, value);
      }
      this.selected = to;
    } else if (matchesKey(data, Key.enter)) edit(this.take(i) ?? "");
    else if (matchesKey(data, Key.delete)) this.take(i);
    else {
      this.selected = undefined;
      return matchesKey(data, Key.escape);
    }
    return true;
  }
  rows(width: number, t: Translate) {
    const start = this.selected === undefined ? 0 : Math.max(0, this.selected - 2);
    const end = this.selected === undefined && this.size > 3 ? 2 : 3;
    const rows = this.messages
      .slice(start, start + end)
      .map((text, i) =>
        clipped(
          `  ${start + i === this.selected ? "›" : "↳"} ${start + i + 1}  ${redact(text).replace(/\s+/g, " ")}`,
          width,
        ),
      );
    if (this.selected !== undefined)
      rows.push(t("Enter 수정 · Del 삭제 · Ctrl+↑↓ 이동", "Enter edit · Del remove · Ctrl+↑↓ move"));
    else if (this.size > 3) rows.push(t(`  ↳ 외 ${this.size - 2}개`, `  ↳ +${this.size - 2} more`));
    return rows;
  }
}
