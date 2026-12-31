### Added

- Queue up to 20 messages during a reply. Edit, remove or reorder them, or press Ctrl+N to stop and send the next one.
- Chat and `ata -p` retry temporary failures up to three times before showing reply text. Esc cancels the countdown. Long waits show the local retry time.

### Changed

- Ctrl+↑/↓ moves queued messages. Use Ctrl+Shift+↑/↓ to jump between prompts.

### Fixed

- After Esc, the next question includes the visible part of the reply, marked as stopped. Dragging across bold text followed by Korean now copies the original characters.
- Chat streams replies even after a note search. It no longer attaches passages from a previous search to the next question. Esc puts waiting messages back in the input.
- Editing a note no longer blocks the queue or `/resume`. Retrying an unchanged failed draft after reopening answers the original question and continues the queue on success.
- Ordinary counts such as `token: 4k` no longer look like credentials. One-time codes and grouped credential numbers stay private.
