### Added

- Queue up to 20 messages during a reply. Edit, remove or reorder them, or press Ctrl+N to stop and send the next one.
- Chat and `ata -p` retry temporary failures up to three times before showing reply text. Esc cancels the countdown. Long waits show the local retry time.

### Changed

- Ctrl+↑/↓ moves queued messages. Use Ctrl+Shift+↑/↓ to jump between prompts.

### Fixed

- Stopped and interrupted replies keep their position and visible text while sources remain current. Note answers appear only after source checks. Esc puts waiting messages back in the input.
- Editing a note no longer blocks the queue or `/resume`. Retries omit outdated or inaccessible history. Retrying an unchanged failed draft after reopening answers the original question and continues the queue on success.
- Ordinary counts such as `token: 4k` no longer look like credentials. One-time codes and grouped credential numbers stay private.
