import assert from "node:assert/strict";
import { test } from "node:test";
import { ScrollView } from "@earendil-works/pi-tui";
import { type Chat, converse } from "../src/chat.ts";
import { palette } from "../src/terminal/design.ts";
import { highlights } from "../src/terminal/find.ts";
import { openLogin, trackMouse } from "../src/terminal/library.ts";
import { anchorView } from "../src/terminal/transcript.ts";
import { conversation } from "../src/terminal/views.ts";
import { interceptBrowser } from "./oauth-fixture.ts";
import { provider } from "./provider.ts";

const hooks = () => ({ signal: AbortSignal.timeout(12000) });

test("A resize keeps the reader's paragraph and bottom expansion shows the start of a paste", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  const paste = Array.from({ length: 60 }, (_, i) => `paste row ${i}`).join("\n");
  f.behavior.answer = "ok";
  await converse(f.ws, c, paste, hooks());
  const render = (width: number, expand = false) =>
    conversation(c, "", "", expand, width, palette(false, 0), (_, en) => en);
  const viewport = new ScrollView({ render, invalidate() {} }, { follow: "end", scrollbar: "hidden" });
  const align = anchorView(viewport, () => {});
  const folded = render(120);
  viewport.updateLayout(folded.length, 16, () => {});
  align(folded);
  const expanded = render(120, true);
  align(expanded);
  viewport.updateLayout(expanded.length, 16, () => {});
  assert.match(expanded.slice(viewport.scrollTop, viewport.scrollTop + 16).join("\n"), /paste row 0/);
  f.behavior.answer = Array.from({ length: 12 }, (_, i) => `paragraph ${i} ${"word ".repeat(42)}`).join(
    "\n\n",
  );
  await converse(f.ws, c, "read these", hooks());
  const wide = render(120, true);
  viewport.updateLayout(wide.length, 16, () => {});
  align(wide);
  viewport.scrollTo(wide.findIndex((line) => line.includes("paragraph 7 ")));
  const narrow = render(100, true);
  align(narrow);
  assert.match(narrow[viewport.scrollTop] ?? "", /paragraph 7 /);
});

test("Long review: mouse reporting is disabled around the external launcher", async (t) => {
  const stub = interceptBrowser(t);
  const writes: string[] = [];
  const release = trackMouse((data) => writes.push(data));
  try {
    await openLogin(new URL("https://fixture.invalid/"), hooks().signal);
    assert.equal(stub.opened.length, 1);
    assert.match(writes.join(""), /1006l.*1006h/);
  } finally {
    release();
  }
});

test("Long review: resizing reanchors by turn rather than an obsolete row number", async (t) => {
  const f = await provider(t);
  const c: Chat = { turns: [] };
  f.behavior.answer = "wrapped answer ".repeat(22);
  for (let i = 1; i <= 8; i++) await converse(f.ws, c, `MARKER-${i}`, hooks());
  const render = (w: number) => conversation(c, "", "", false, w, palette(false, 0), (_, en) => en);
  const viewport = new ScrollView({ render, invalidate() {} }, { follow: "end", scrollbar: "hidden" });
  const refresh = () => {};
  const align = anchorView(viewport, refresh);
  const wide = render(120);
  viewport.updateLayout(wide.length, 10, refresh);
  align(wide);
  viewport.scrollTo(wide.findIndex((l) => l.includes("MARKER-5")));
  const narrow = render(50);
  align(narrow);
  assert.match(narrow[viewport.scrollTop] ?? "", /MARKER-5/);
});

test("Long review: search never joins two source lines but crosses wrapped display rows", async (t) => {
  const f = await provider(t);
  f.behavior.answer = "see the\nnext line\nbee\nkeeper\nbeekeeper";
  const c: Chat = { turns: [] };
  const word = "abcdefghij".repeat(8);
  await converse(f.ws, c, `left\nright ${word}`, hooks());
  const rows = conversation(c, "", "", false, 40, palette(false, 0), (_, en) => en);
  assert.equal(highlights(rows, "thenext").matches.length, 0);
  assert.equal(highlights(rows, "the next").matches.length, 0);
  assert.equal(highlights(rows, "leftright").matches.length, 0);
  assert.equal(highlights(rows, "beekeeper").matches.length, 1);
  assert.equal(highlights(rows, word).matches.length, 1);
});
