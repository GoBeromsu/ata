### Added

- Scroll the whole conversation with the mouse wheel or keyboard. Drag to copy, search with `/find` or Ctrl+F on empty input, and expand long messages in place with Ctrl+O.
- Earlier turns are summarized for the same model and account near 80% of the context window. `/compact` keeps recent messages intact. Use `/summary` to read the saved summary.

### Fixed

- Editing a note no longer hides the conversation. Answers based on the earlier version stay visible but are kept out of later requests.
- Failed updates keep the last valid summary. Automatic retries wait five turns; `/compact` can retry sooner.
