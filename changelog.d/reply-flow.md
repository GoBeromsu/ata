### Added

- Queue up to 20 messages during a reply. Edit, remove or reorder them, or press Ctrl+N to stop and send the next one.
- Chat and `ata -p` retry temporary failures up to three times before showing reply text. Esc cancels the countdown. Long waits show the local retry time.

### Changed

- Ctrl+↑/↓ moves queued messages. Use Ctrl+Shift+↑/↓ to jump between prompts.

### Fixed

- Chat refreshes a reusable index instead of cutting off note searches after ten seconds. Esc during a lookup stops only the search. A reference can link only to a result already found in that answer.
- Ctrl+D preserves stopped main-chat replies. Questions stopped during summarization stay in order, and stopped answers return when their notes are allowed again.
- Esc and Ctrl+C keep the question and visible reply marked as stopped in later requests, side chats and summaries. After a restart, confirming the same conversation once is enough. Dragging across bold text followed by Korean copies the original characters.
- Failed and repeated note lookups let the model finish answering. Text before, between and after searches stays together, including when checking for secrets. Code, links and footnotes no longer create false sources.
- Chat streams replies even after a note search. It no longer attaches passages from a previous search to the next question. Esc puts waiting messages back in the input.
- Editing a note no longer blocks the queue or `/resume`. Retrying an unchanged failed draft after reopening answers the original question and continues the queue on success.
- Ordinary counts such as `token: 4k` no longer look like credentials. One-time codes and grouped credential numbers stay private.
