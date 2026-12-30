### Added

- Find earlier prompts across restarts with Ctrl+P or `/prompts`. Type to filter and press Enter to recall without sending. Main and side chats share history within a folder and project. `/prompts clear` asks before deleting it.
- Get a warning before leaving with sensitive text that cannot be saved. Repeat Ctrl+D, `/quit` or `/exit` to leave anyway, even after Tab completion.

### Fixed

- Keep typing when a queued message is refused. Recall it with Up or Ctrl+P. Refused `/remember` commands return to the editor. Sensitive prompts stay in memory only.
- Allow counts such as `token: 500.` and `token: 500개` while still rejecting credential labels and grouped codes.
- Move between wrapped rows before browsing other prompts. Clearing history removes temporary copies left by a crash. ata names files it sets aside and retries failed history writes once at exit.
