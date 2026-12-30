### Added

- See the active account, switch or add accounts with `/accounts`, and confirm individual sign-outs with `/logout`. The shell offers `ata account` and `ata logout`. Switching does not send a message or change Senpi's pin.
- If another terminal changes the active account or ata could not read it at startup, ata holds the question for review. Names and numbers follow the account, not a reused slot. Choose again after an external sign-out. Shell model requests report account changes on stderr and still work with a read-only profile.
- A misspelt provider stays editable with a suggestion. A held `/resume` keeps the original question in place.
- Reveal the browser sign-in link with Ctrl+U. Enter keys only at the masked prompt. A successful check confirms model-list access, not chat access. Only a 401 rejects the key.
