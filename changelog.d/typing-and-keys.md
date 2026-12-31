### Fixed

- Keep the terminal cursor at the insertion point, including inside Korean text and wrapped lines. Pickers keep early keystrokes and wait for a visible choice before accepting Enter.
- Keep mistyped commands editable, suggest a correction and show which command a unique prefix runs.
- Enter waits for half a second after a supplied draft, list or question appears. Each early Enter restarts the pause, even if you add text. Ordinary typing, Up recall, sign-in recovery and retries still need just one Enter.
- Keep text typed or pasted during startup and model switches. Backspace, new-line shortcuts and Shift+Tab work while a model choice saves. Option+Enter also inserts a line in terminals using the Kitty keyboard protocol.
- Retrying a deletion removes the conversation from a legacy search index even after another deletion rewrites the index.
- Ignore marked repeats of Enter and Ctrl+C, recognize the CSI P form of F1 and block an unbracketed `/login`, provider and key sent together on three carriage-return-separated lines.

### Changed

- Ctrl+C stops a reply first and requires two presses within two seconds to quit from empty input. Ctrl+J inserts a line, Home/End move within text, and Ctrl+K only cuts to the line end. Use `/` for commands and Ctrl+Z to suspend in a job-control shell.
