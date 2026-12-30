### Fixed

- Keep the terminal cursor at the insertion point, including inside Korean text and wrapped lines. Pickers keep early keystrokes and wait for a visible choice before accepting Enter.
- Keep mistyped commands editable, suggest a correction and show which command a unique prefix runs.
- When a list, chat switch, `ata -c` or `ata -r` shows a different draft, a double press or held Enter no longer sends it. Pause half a second after the last Enter or edit the draft to send immediately. Sign-in recovery and retries still need just one Enter.
- Backspace and new-line shortcuts work while a choice is being saved. Option+Enter also inserts a line in terminals using the Kitty keyboard protocol.
- Ignore marked repeats of Enter and Ctrl+C, recognize the CSI P form of F1 and block an unbracketed `/login`, provider and key sent together on three carriage-return-separated lines.

### Changed

- Ctrl+C stops a reply first and requires two presses within two seconds to quit from empty input. Ctrl+J inserts a line, Home/End move within text, and Ctrl+K only cuts to the line end. Use `/` for commands and Ctrl+Z to suspend in a job-control shell.
