### Fixed

- Keep the terminal cursor at the insertion point, including inside Korean text and wrapped lines. Pickers keep early keystrokes and wait for a visible choice before accepting Enter.
- Keep mistyped commands editable, suggest a correction and show which command a unique prefix runs.
- An extra Enter while leaving a list no longer sends a draft or puts an edited message back in the queue. Option+Enter also inserts a line in terminals using the Kitty keyboard protocol.
- Ignore marked repeats of Enter and Ctrl+C, recognize the CSI P form of F1 and block unbracketed login macros that would expose a key in the message box.

### Changed

- Ctrl+C stops a reply first and requires two presses within two seconds to quit from empty input. Ctrl+J inserts a line, Home/End move within text, and Ctrl+K only cuts to the line end. Use `/` for commands and Ctrl+Z to suspend in a job-control shell.
