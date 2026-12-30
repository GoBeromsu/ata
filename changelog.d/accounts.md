### Added

- See the active account, switch or add accounts with `/accounts`, and confirm individual sign-outs with `/logout`. The shell offers `ata account` and `ata logout`. Switching does not send a message or change Senpi's pin.
- If another terminal changes the active account, ata holds the question for review. Private account labels and remembered names help distinguish accounts. The shell reports changes on stderr for `ata -p`.
- Reveal the browser sign-in link with Ctrl+U. Enter keys only at the masked prompt. A successful check confirms model-list access, not chat access. Only a 401 rejects the key.
