### Added

- Code blocks in answers have a frame, a language label and syntax colors in dark and light terminals. Indentation is kept, and a line too long for the screen continues under it, inside lists and quotes too.
- Links are terminal hyperlinks that carry the full address however the text wraps. Only http and https addresses open. A label that names another host is followed by the real address. Terminals without hyperlink support show the address as text.
- `/copy 2` copies the answer before the last, `/copy code` the last code block (`/copy code 2` the one before) and `/copy all` the conversation. Every copy reports its number of characters. Without a working clipboard the text is saved to a private file whose path is shown.

### Fixed

- Text breaks at spaces, in Korean and inside tables too, and closing punctuation no longer starts a line. A table too wide for the terminal is shown as one record per row.
- A password in a link stays hidden while the answer streams, also when the scheme is written in capitals or the link follows a bracket.
