### Added

- Ctrl+R shows conversation titles first and searches messages as they load. Rename with Ctrl+R in the list or `/rename`. Delete or `/delete` asks before permanently removing the chat, summaries, saved drafts and waiting messages. Prompt history and saved notes stay. Ctrl+D or Esc closes one list layer.

### Fixed

- The open list picks up new and changed conversations. Unreadable lines no longer hide a chat or get cut off when you continue. Empty files and newer formats open read-only. `ata -c` skips empty files. If damage hides the title, confirm deletion by conversation ID.
- A failed transcript deletion leaves drafts and waiting messages intact. If later cleanup fails, use `/delete retry` in the same project. It only cleans up files identified at deletion, never a later draft.
