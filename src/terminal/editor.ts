import {
  CombinedAutocompleteProvider,
  Editor,
  getKeybindings,
  Key,
  matchesKey,
  type SelectListTheme,
  type SlashCommand,
  TuiAltScreen,
} from "@earendil-works/pi-tui";
import type { Colors, Translate } from "./design.ts";

// Identity is the action Enter would take, not the keys that opened it.
// A key received before paint is never evidence of a deliberate choice.
export function draftEnter(now: () => number) {
  let visible: object | undefined;
  let ready = 0;
  let ignored = false;
  return {
    draw(target: object | undefined) {
      if (visible !== target) {
        visible = target;
        ready = now() + 500;
        ignored = false;
      }
    },
    press(target: object | undefined, repeat: boolean) {
      if (!target) return repeat;
      const time = now();
      if (!repeat && target === visible && time >= ready) return false;
      ready = time + 500;
      ignored = true;
      return true;
    },
    hint(t: Translate, draft: boolean) {
      if (!visible) return "";
      if (!ignored) return draft ? t("Enter로 보내세요.", "Press Enter to send.") : "";
      return draft
        ? t("0.5초 쉬고 Enter로 보내세요.", "Pause for 0.5 s. Press Enter to send.")
        : t("0.5초 쉬고 Enter를 다시 누르세요.", "Pause for 0.5 s. Press Enter again.");
    },
  };
}

// This pi-tui emits mid-run markers only when it splits out a cursor glyph.
// The outer hardware renderer strips that glyph's inverse styling at the marker.
export class ChatScreen extends TuiAltScreen {
  private marking = false;

  override getShowHardwareCursor() {
    return !this.marking && super.getShowHardwareCursor();
  }

  draft(editor: Editor, width: number) {
    this.marking = true;
    try {
      return editor.render(width);
    } finally {
      this.marking = false;
    }
  }

  suspend() {
    if (process.platform === "win32") return false;
    this.stop({ preserveScreen: true });
    try {
      // Self-delivery returns on continuation, or immediately for an orphan
      // process group. Don't signal the shell or wait for a missing SIGCONT.
      process.kill(process.pid, "SIGTSTP");
      return true;
    } finally {
      this.start();
      this.requestRender(true);
    }
  }
}

// The alternate screen handles viewport bindings before the focused component.
export function viewportKeys() {
  const bindings = getKeybindings();
  const saved = bindings.getUserBindings();
  bindings.setUserBindings({
    ...saved,
    "tui.altScreen.top": "ctrl+home",
    "tui.altScreen.bottom": "ctrl+end",
    "tui.altScreen.previousPrompt": "ctrl+shift+up",
    "tui.altScreen.nextPrompt": "ctrl+shift+down",
  });
  return () => bindings.setUserBindings(saved);
}

export function edit(editor: Editor, data: string) {
  const undo = matchesKey(data, Key.ctrl("_")) || matchesKey(data, Key.ctrlShift("-"));
  if (undo) return editor.handleInput("\x1b[45;5u");
  // LF overlaps legacy Enter; Kitty reports Option+Enter separately.
  const newline = data === "\n" || matchesKey(data, Key.alt("enter"));
  editor.handleInput(newline ? "\x1b[13;2u" : data);
}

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
  function decode(event: string, draft: string | undefined, choosing: boolean) {
    const framed = expired.shift();
    if (
      framed ||
      !event.endsWith(end) ||
      Buffer.byteLength(event) > 1024 * 1024 + start.length + end.length
    )
      return;
    // StdinBuffer also wraps unframed CR bursts as paste. Split only a
    // picker opener and its filter, never a message, argument or real paste.
    const body = event.slice(start.length, -end.length);
    const combined = (draft ?? "") + body;
    // A CR burst can open the provider filter. Once a provider is present,
    // no following line belongs to the composer, even inside a real paste.
    const login = /^\s*\/(?:login|logi|log|lo|l)([ \t]+[^\r\n]*)?[\r\n]+([\s\S]+)$/i.exec(combined);
    if (login) {
      const filter = login[2] ?? "";
      const providerOnly =
        framed === undefined ? /^[^\r\n]+\r?$/.test(filter) : /^[a-z][a-z0-9_]{0,31}\r$/.test(filter);
      if (login[1]?.trim() || !providerOnly) return { unsafeLogin: true };
    }
    if (framed === undefined) {
      if (choosing && body.startsWith("\r")) return Array.from(body);
      if (draft === undefined) return event;
      if (["\x0c", "\x12", "\x10"].includes(body.charAt(0)) && !body.includes("\n"))
        return Array.from(body);
      const cr = body.indexOf("\r");
      if (
        cr >= 0 &&
        /^[^\r\n]*\r[^\r\n]*\r?$/.test(body) &&
        /^\/(?:login|model|sessions|thinking|project|prompts)$/i.test(draft + body.slice(0, cr)) &&
        (!draft || cr === 0)
      )
        return Array.from(body);
    }
    return event;
  }
  return { observe, decode };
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
          // A command gets its slash. A choice after a command is shown as typed.
          const label = argument ? primary : `/${primary.replace(/^\//, "")}`;
          return (
            (isSelected ? p.accent("› ") + p.ink.bold(label) : p.quiet(`  ${label}`)) +
            p.quiet(description ?? "")
          );
        },
      },
    },
    { paddingX: 0, autocompleteMaxVisible: 5 },
  );
  let argument = false;
  const order = new Map(catalog.map(({ name }, i) => [name, i]));
  const provider = new CombinedAutocompleteProvider(
    catalog.map((c) => ({
      ...c,
      get description() {
        return c.description;
      },
      argumentHint: undefined,
    })),
    state,
    null,
  );
  // Keep the SDK's file, shell and project completion providers out of notes.
  editor.setAutocompleteProvider({
    triggerCharacters: ["/"],
    async getSuggestions(lines, line, col, opts) {
      // Command names, and the choices of a command that offers some.
      const command = /^\/([a-z]+) \S*$/i.exec(lines[0] ?? "")?.[1]?.toLowerCase();
      argument = catalog.some((c) => c.name === command && c.getArgumentCompletions);
      if (line !== 0 || !(argument || /^\/[a-z]*$/i.test(lines[0] ?? ""))) return null;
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
