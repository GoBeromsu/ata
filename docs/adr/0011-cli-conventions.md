# 0011 · Make the first question and return trip short

Accepted for 0.2.0 before adding shortcuts. Checked the `--help` output of GJC 0.23.3 and OmO 5.1.165 in disposable homes with networking denied. Both advertise `-p` / `--print`. GJC also lists `-c` / `--continue` and `-r` / `--resume` with an optional ID or picker. OmO lists a session file option. This establishes the spelling in these builds. The [terminal study](../research/terminal-study.md) covers their interactive behavior.

The existing [Commander](https://github.com/tj/commander.js) parser supports option arguments, argument conflicts and grouped help. The existing task runner already validates questions and produces evidence and JSON. The pinned Senpi editor can load a draft and its public `SelectList` already handles arrow keys, Enter, scrolling and cell widths. Senpi session records have a query, mode, scope, references and usage, but deliberately lack answer text. A coding session picker would have to import broader session and file access, and reopening a transcript would require keeping private extracts. Use the existing [task list](../../src/tasks.ts) with the native selector and numbered choices instead. Do not add a second parser, history database or background service.

- `ata` and `ataraxia` open a folder. No sample notes, setup wizard or account prompt. The operator chooses when to search.
- `-p` prints a concise answer or the best passage with a citation. Support a quoted question and piped UTF-8 input. Keep the normal JSON result and the more detailed `ata ask`. Prevent combinations with other actions from starting a different operation.
- `-c` loads the latest question as an editable draft. `-r` opens recent work in this folder. `-r ID` loads a specific draft. A question starting with a slash must stay a question. A stored request cannot run a command, turn on browser access or cause a model call on launch. Pressing Enter asks a new question with current sources.
- `ata resume` and `/resume` retain their existing meaning. Only these explicit actions retry work under the original ID and its original model restrictions. Never replay a write.

These are intentional differences from a long-running chat agent. The selected folder owns the history. No arbitrary session path or implicit transfer of context across folders.
