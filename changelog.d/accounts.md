### Added

- See the active account, switch or add accounts with `/accounts`, and confirm individual sign-outs with `/logout`. The shell offers `ata account` and `ata logout`. Switching does not send a message or change Senpi's pin.
- An early Enter waits for the account. Esc cancels. The last account, or a single account on first use, needs no second Enter. A changed destination or several accounts on first use need confirmation. Shell model requests report account changes on stderr and still work with a read-only profile.
- `/accounts`, `/login` and `ata login` set a damaged `accounts.json` aside and start fresh. Adding a sibling preserves names and choices when ata can verify the original credential. Choose again after an external sign-out.
- Short keys after a provider on the `/login` line are discarded before they can enter drafts or history.
- A misspelt provider stays editable with a suggestion. A held `/resume` keeps the original question in place.
- Reveal the browser sign-in link with Ctrl+U. Enter keys only at the masked prompt. A successful check confirms model-list access, not chat access. Only a 401 rejects the key.
