# What stayed on screen

Measured 2026-12-20 on macOS arm64. This is an interaction comparison, not a survey or a model benchmark.

## Experiment

Started the actual GJC 0.23.3 and OmO 5.1.165 executables and Ata at e1cef10 in independent pseudo-terminals. Each had a fresh temporary home, configuration, cwd and two synthetic Korean Markdown notes. Reference binaries were restricted to disposable storage and loopback. No signed-in services or paid inference. Compared one unconfigured run and then configured a disposable OpenAI-compatible SSE endpoint. It returned fixed tool calls, delayed about one second per response to allow observation, then the same Korean answer with [1]. The tools actually ran. The returned file contents and matches were inspected on loopback. This tests presentation and actions, not whether the other products would choose those tools autonomously.

At 92 columns by 28 rows, typed `/`, `mo` and Tab, cleared the draft, asked “인출 연습 일주일 뒤 정답률은 얼마였어?”, toggled Ctrl+O twice, submitted a follow-up and pressed Esc during the request. Compared the byte streams in an xterm.js screen and rendered the terminal frames with agg at the same size. Row numbers start at 1. A second pass used 52 × 22. No third-party art or personal material is shipped.

| Moment | GJC | OmO | Ata before redesign |
| --- | --- | --- | --- |
| First launch | A language choice and onboarding, then a large outlined mark and structured guidance. Warm highlights on the selection and small titles. | Instructions, tips, skills, model status and a plain prompt. The missing provider was explicit. | A temporary example vault, multicolored mark, recent notes, shortcuts, counts and several hints at once. |
| Commands | Five choices and a count under the editor. The input moved from row 27 to 21 and returned on completion. | Five choices with aligned descriptions. The input moved from 20 to 19 in this run. | Row 25 to 19 for `/`, 22 for `/mo` and back to 25 on Tab. All three completed `/model` with the same four keys. |
| Real reads | `search` returned two matches. Two `read` calls showed separate filenames. | `tool.grep` via eval returned two matches. Consecutive `read` calls shared one line under *Explored*. The grep preview still contained both file names and excerpts. | MiniSearch returned both sources. A `read_passage` requested one of them. No coding tools. |
| Answer and detail | Row 24. Ctrl+O expanded the search excerpt with line numbers while keeping the answer on row 24. | Row 18. Ctrl+O exposed actual note bodies. The answer moved to 20. | Row 8. Excerpts, paths and counters remained visible. Ctrl+O had no effect on evidence. |
| Cancellation | One Esc stopped the follow-up. The input was back on row 27. | One Esc stopped the follow-up. The paused state and previous answer remained visible. | One Esc cancelled work. The previous answer remained but there was no disclosure shortcut. |

## Implications

These are design judgments. A related warm color for the active choice and the mark gives GJC a consistent point of attention. OmO's grouped reads and one-key reveal let the user choose when to inspect the mechanism. Neither is universally sparse. In particular, the OmO grep surface displayed a preview. A research agent can omit the entire tool listing and retain more useful handles, numbered citations. Keep the prompt in one place, preserve the previous result on interruption, make short summaries visually distinct from quoted passages and let file names, digests and usage wait for an explicit request.

[Welcome layout](https://github.com/Yeachan-Heo/gajae-code/blob/227c77527b18aa21c30dbd0da13706f59c3a0f98/packages/coding-agent/src/modes/components/welcome.ts) · [GJC keys](https://github.com/Yeachan-Heo/gajae-code/blob/227c77527b18aa21c30dbd0da13706f59c3a0f98/packages/coding-agent/src/config/keybindings.ts) · [Exploration grouping in Senpi](https://github.com/code-yeongyu/senpi/blob/0a10ec381fb8e6547609d93f38106d22aae849c4/packages/coding-agent/src/modes/interactive/components/exploration-transcript-container.ts). OmO's reported engine was Senpi 2026.12.19-12. The linked implementation is from the independently reviewed Senpi checkout. The observations above are from the executable.

## Same experiment after the changes

Ran the same PTY input sequence, notes and fixed endpoint with the revised Ata. Numbers describe one-line drafts and this answer. Long input wraps, and long pages scroll.

| Observation | 92 × 28 | 52 × 22 |
| --- | --- | --- |
| Composer on home, slash menu, `/mo`, completion, Korean input, active read, answer, details and interrupted follow-up | Row 26 throughout | Row 20 throughout |
| Answer before and after Ctrl+O | Row 5 both times | Row 5 both times |
| Visible paths with the answer | 0 normally, 2 expanded | 0 normally, 1 expanded in this viewport |
| Interaction | Four keys for `/mo` + Tab, one chord for details, `1` + Enter for the original, one Esc for a running task | Same keys |

The command menu occupies the space **above** the draft. At 52 columns GJC's input had moved from 21 to 15 on `/mo` and OmO's from 19 to 13. Keeping the draft still lets a reader keep looking at one line. The active choice is bold, with a single colored marker. During the task, progress takes the place of a divider. The elapsed time appears only after five seconds. A cancelled follow-up leaves the answer visible and suggests `/resume`. The short text for model activity was clarified after the captures to describe drafting.

The [home screen](../images/ata.png) has an original static sail, one narrow reflection and small gray waves made of terminal characters. The sail disappears after submission. The palette uses a burgundy accent, a brighter shade for small marks on dark backgrounds and neutral text. The terminal can report its background and changes. There is also a [light override](../images/day.png). The text column stops at 74 cells. `/recent` is deliberate. No note titles are shown automatically.

With the fixture model enabled, the first answer showed 84% with [1] and two source titles. Ctrl+O exposed `Memory.md:7`, `Recall.md:3`, excerpts, digests and counters below it. Opening [1] read the note around line 7 and made no new model call. Without a model, [one excerpt](../images/retrieval.png) answers this particular question. [Details](../images/details.png) expose the other matches too. These percentages are from fictional notes.

## Browser boundary

GJC's `/aside` recognized an isolated copy of the local CLI. Also checked its missing-CLI path. Inspected `aside exec --help` and `aside session resume --help` under the same isolation. Ata checks the executable version only on `/aside`. Tested the request and follow-up paths with a fixture executable. Captured calls confirmed that ordinary research and retrieval did not invoke it, and that the next model question did not contain the browser response. No account, real browser session, live OAuth or paid task was used. This does not verify authenticated browser execution.

## Ataraxia 0.2 shell and first use

Ran `gjc --help` and `omo --help` from independent scratch folders with private homes and network access denied. Both list `-p` for a single message. GJC documents `-c` and `-r` for previous work and OmO exposes a session file. [ADR 0011](../adr/0011-cli-conventions.md) describes how those shortcuts fit a source reader that deliberately keeps no answer transcript.

Replaced the initial example workflow with a normal launch in the user's Markdown folder. The English prompt, command hint and folder now share one line. The long command is `ataraxia`. The original short command and package identity still work. The current images in this document show the new build.

- Compact [52 × 22 picker](../images/commands.png) and [result](../images/narrow.png). A native PTY test resizes an 80 × 24 terminal to 49 × 20, follows a Korean citation, enters `/as`, completes it with Tab and backs out. The output reader uses a streaming decoder. One test caught a Hangul character split across two reads at a resize.
- The [90 × 21 history picker](../images/history.png) uses Senpi's selection component. Pressing Enter once reopens an editable question. A second Enter runs it. Ctrl+O on the picker exposes details for the highlighted row. In a separate loopback test, opening the latest question, moving between rows and selecting one made zero model calls. Submitting the chosen question made one.
- The [English lookup](../images/answer.png) led back to [line 3](../images/source.png) of the meeting note with one number and Enter. The source was already local. No model was selected. All the pictured notes are fictional.

## Installed 0.2.0

Ran the actual installed command with the same question, two synthetic Korean passages, a fixed answer and one real `read_passage` against the first source. At 92 × 28 and 52 × 22 the input remained on rows 26 and 20 respectively throughout the menu, draft, read, completion, details and cancellation. The answer remained on row 5. Neither path appeared until Ctrl+O. Opening the first note made no new request. Both terminals restored their screen on exit.

The experiment also exposed a mismatch. After Esc the English interface suggested a shell command with an ID, even though the terminal accepts `/resume`. More fundamentally, a one-answer reader disappears on the next question. The test established good line placement but did not test a continuing conversation. The next evaluation must cover sign-in, choosing a model, dialogue without file access, conversational follow-ups, a side question and returning to a session.
