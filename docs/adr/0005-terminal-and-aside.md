# 0005 · A reading surface and explicit Aside requests

Accepted 2026-12-20, before the redesign. [Comparison](../research/terminal-study.md) and [earlier component choices](0002-composition.md).

## Keep the editor, move the choices

The paired Senpi TUI already measures Unicode, renders Markdown, scrolls, handles commands, controls the alternate screen and queries terminal colors. Its full coding client also knows how to collapse adjacent exploration calls. It would import a transcript, coding actions and tool lifecycle assumptions for an interface whose content unit is a citation. Ata already has the evidence and line ranges. A tool transcript would duplicate them.

Keep the library's editor, autocomplete state and navigation. The editor appends suggestions below a draft, moving the caret up six rows in the existing 92 × 28 test. Put its rendered suggestions above the same draft. No additional menu, editor, history service, renderer, animation loop or UI dependency. Use a small original terminal illustration on the home screen only. Show names, passages, file locations and counters on demand. Keep one leading local excerpt when a model is disabled so opening a file is optional.

## Give the operator a separate browser command

[GJC's command](https://github.com/Yeachan-Heo/gajae-code/blob/227c77527b18aa21c30dbd0da13706f59c3a0f98/docs/aside-integration.md) delegates to the installed [Aside CLI](https://docs.aside.com/help/developers). Its helper expects GJC's own command runtime and permits raw account arguments. A general browser MCP client can run outside a deliberate slash invocation and broadens the model's tool list. Senpi's PTY is useful for interactive tests but a PTY can merge diagnostics and answers. Node's `execFile` already provides separate streams, argv, output limits and a timeout. Use those with the official CLI, no shell and no installer, custom browser session store or account API.

Only `/aside` starts this path. A bare command checks the local version and shows help. A prompt is an explicit delegation to the user's local Aside instance. Pass a single argument, Guard permissions for new tasks and a clean working directory. Do not pass model keys, prompts, vault text, task history or the running shell environment. No MCP registration, arbitrary flags, sign-in, REPL or account changes. Keep output separate from model and capture inputs. Use JSON to isolate the final reply from tool traces.

The installed CLI (2.26.1218.1125) describes `session resume` for continuation. Map the familiar `/aside exec --session <id> <prompt>` locally. Do not turn a failed resume into new work. The application owns only its CLI subprocess. An interrupted wait does not establish that the browser stopped. Report that uncertainty, point to Aside's session controls and never retry automatically. The permission setting is not a browser read-only sandbox. Aside's billing, retention, browser permissions and capabilities still apply.

## Line breaks in Korean sources

A real 92 × 28 frame split “받았다” after “받았” in the lead quote. Senpi's default [wrapper](https://github.com/code-yeongyu/senpi/blob/0a10ec381fb8e6547609d93f38106d22aae849c4/packages/tui/src/utils.ts) allows a break at each Hangul character. [wrap-ansi](https://github.com/chalk/wrap-ansi) 11.0.0 kept the same Korean words intact at 69 and 43 cells in a disposable installation, with a hard limit for long unbroken tokens. Use it for plain excerpts. Keep Senpi's Markdown parser for formatted documents and its native measurement for final terminal cell bounds. Avoid a line-breaking implementation in Ata.
