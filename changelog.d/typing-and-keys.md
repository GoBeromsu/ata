### Fixed

- Keep the terminal cursor at the insertion point, including inside Korean text and wrapped lines. Pickers keep early keystrokes and wait for a visible choice before accepting Enter.
- Keep mistyped commands editable, suggest a correction and show which command a unique prefix runs.

### Changed

- Ctrl+C stops a reply first and requires two presses within two seconds to quit from empty input. Ctrl+J inserts a line, Home/End move within text, and Ctrl+K only cuts to the line end. Use `/` for commands and Ctrl+Z to suspend in a job-control shell.
