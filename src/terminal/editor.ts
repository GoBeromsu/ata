import {
  CombinedAutocompleteProvider,
  Editor,
  type SelectListTheme,
  type SlashCommand,
  type TuiAltScreen,
} from "@earendil-works/pi-tui";
import type { Colors } from "./design.ts";

// Senpi's StdinBuffer assembles paste frames. Observe only marker timing before
// it does so: a completed editor event alone cannot reveal a stalled paste.
export function pasteGuard() {
  const start = "\x1b[200~",
    end = "\x1b[201~";
  let suffix = "",
    opened: number | undefined;
  const expired: boolean[] = [];
  function observe(chunk: Buffer | string) {
    let input = suffix + chunk.toString();
    const now = performance.now();
    for (;;) {
      const marker = opened === undefined ? start : end;
      const index = input.indexOf(marker);
      if (index < 0) {
        suffix = input.slice(1 - marker.length);
        return;
      }
      if (opened === undefined) opened = now;
      else {
        expired.push(now - opened >= 1000);
        opened = undefined;
      }
      input = input.slice(index + marker.length);
    }
  }
  function accepts(event: string) {
    if (!event.startsWith(start)) return true;
    return (
      !expired.shift() &&
      event.endsWith(end) &&
      Buffer.byteLength(event) <= 1024 * 1024 + start.length + end.length
    );
  }
  return { observe, accepts };
}

export function composerInput(
  ui: TuiAltScreen,
  colors: () => Colors,
  listTheme: SelectListTheme,
  catalog: SlashCommand[],
  state: string,
  // raw is the text as typed. The editor trims its own copy.
  submit: (text: string, raw: string) => void,
) {
  const editor = new Editor(
    ui,
    {
      borderColor: (s) => colors().line(s),
      selectList: {
        ...listTheme,
        renderRow: ({ primary, description, isSelected }) => {
          const p = colors();
          const label = `/${primary.replace(/^\//, "")}`;
          return (
            (isSelected ? p.accent("› ") + p.ink.bold(label) : p.quiet(`  ${label}`)) +
            p.quiet(description ?? "")
          );
        },
      },
    },
    { paddingX: 0, autocompleteMaxVisible: 5 },
  );
  const order = new Map(catalog.map(({ name }, i) => [name, i]));
  const provider = new CombinedAutocompleteProvider(
    catalog.map((c) => ({ ...c, argumentHint: undefined })),
    state,
    null,
  );
  // Keep the SDK's file, shell and project completion providers out of notes.
  editor.setAutocompleteProvider({
    triggerCharacters: ["/"],
    async getSuggestions(lines, line, col, opts) {
      if (line !== 0 || !/^\/[a-z]*$/i.test(lines[0] ?? "")) return null;
      const result = await provider.getSuggestions(lines, line, col, { ...opts, force: false });
      if (result?.prefix === "/") {
        result.items.sort(
          (a, b) => (order.get(a.value) ?? catalog.length) - (order.get(b.value) ?? catalog.length),
        );
      }
      return result;
    },
    applyCompletion: (...args) => provider.applyCompletion(...args),
  });
  editor.onSubmit = (text, details) => submit(text, details?.rawText ?? text);
  editor.focused = true;
  return editor;
}
