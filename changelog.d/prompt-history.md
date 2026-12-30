### Added

- Find earlier prompts across restarts with Ctrl+P or `/prompts`. Type to filter and press Enter to recall without sending. Main and side chats share history within a folder and project. `/prompts clear` asks before deleting it.
- Get a warning before leaving with sensitive text that cannot be saved. Repeat Ctrl+D or `/quit` to leave anyway.

### Fixed

- Edit refused messages in place and recall sensitive prompts during the session without saving them to disk. A count such as `token: 500` is no longer mistaken for a credential.
- Move between lines before browsing other prompts. Clearing history now removes temporary copies left by a crash. Oversized or improperly permissioned history files are set aside so new prompts can be saved.
