### Added

- Scroll the whole conversation with the mouse wheel or keyboard. Drag across text to copy without screen wrapping or margins, search with `/find` or Ctrl+F on empty input, and expand long messages in place with Ctrl+O.
- Earlier turns are summarized for the same model and account near 80% of the context window. `/compact` keeps recent messages intact. Use `/summary` to read the saved summary.

### Fixed

- Editing, moving, renaming or deleting a note no longer hides the conversation when its last path is still allowed. The chat explains which earlier answers and excerpts the model does not receive, including in side chats.
- Failed updates keep the last valid summary. Automatic retries wait five turns; `/compact` can retry sooner.
