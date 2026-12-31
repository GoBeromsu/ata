### Added

- Scroll the whole conversation with the mouse wheel or keyboard. Drag across text to copy without screen wrapping or margins, search with `/find` or Ctrl+F on empty input, and expand long messages in place with Ctrl+O.
- Earlier turns are summarized for the same model and account near 80% of the context window. `/compact` keeps recent messages intact. Use `/summary` to read the saved summary.

### Fixed

- Chat remembers the conversation independently of note edits, moves and deletions. Side chats include answers about notes. Excluding a path withholds the answers that directly read it, not later turns.
- Failed updates keep the last valid summary. Automatic retries wait five turns; `/compact` can retry sooner.
