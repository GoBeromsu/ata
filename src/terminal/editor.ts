import {
  CombinedAutocompleteProvider,
  Editor,
  type SelectListTheme,
  type SlashCommand,
  type TuiAltScreen,
} from "@earendil-works/pi-tui";
import type { Colors } from "./design.ts";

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
