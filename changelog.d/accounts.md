### Added

- See the active account, switch or add accounts with `/accounts`, and confirm individual sign-outs with `/logout`. The shell offers `ata account` and `ata logout`. Switching does not send a message or change Senpi's pin.
- Reveal the browser sign-in link with Ctrl+U. New API keys are checked with a model-list request where supported. ata distinguishes a rejected key from one it could not check.
