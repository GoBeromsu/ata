### Added

- Queue up to 20 messages during a reply. Edit, remove or reorder them, or press Ctrl+N to stop and send the next one.
- Chat and `ata -p` retry temporary failures up to three times before any reply text arrives. Esc cancels the countdown.

### Fixed

- Stopped and interrupted answers keep their text and position when you reopen a conversation. Esc puts waiting messages back in the input.
- Ordinary counts such as `token: 4k` no longer look like credentials. One-time codes and grouped credential numbers stay private.
