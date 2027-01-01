# Changelog

What changed for people who use Ataraxia. Releases up to 0.5.0 are described on [GitHub Releases](https://github.com/GoBeromsu/ata/releases).

## 0.6.0 - 2027-01-01

### Breaking

- The model you choose with Enter is remembered in every folder and after every restart. Questions in any folder, including `ata -p`, `ask`, `compose`, `verify` and `research`, now send relevant excerpts to that model's provider instead of answering with local excerpts outside the default folder. Use `--local` to keep a folder local. `ata model off` clears the remembered model everywhere.

### Added

- See the active account, switch or add accounts with `/accounts`, and confirm individual sign-outs with `/logout`. The shell offers `ata account` and `ata logout`. Switching does not send a message or change Senpi's pin.
- An early Enter waits for the account. Esc cancels. The last account, or a single account on first use, needs no second Enter. A changed destination or several accounts on first use need confirmation. Shell model requests report account changes on stderr and still work with a read-only profile.
- `/accounts`, `/login` and `ata login` set a damaged `accounts.json` aside and start fresh. Adding a sibling preserves names and choices when ata can verify the original credential. Choose again after an external sign-out.
- Short keys after a provider on the `/login` line are discarded before they can enter drafts or history.
- A misspelt provider stays editable with a suggestion. A held `/resume` keeps the original question in place.
- Reveal the browser sign-in link with Ctrl+U. Enter keys only at the masked prompt. A successful check confirms model-list access, not chat access. Only a 401 rejects the key.
- The reasoning effort you choose with Shift+Tab or `/thinking` is remembered in every folder, after a restart and for `ata -p`, `ask`, `compose`, `verify` and `research`. The status line shows the level that is sent. A failed question keeps its level until you choose another one, which then applies to every unanswered question of the chat. A model that does not support it uses its own default.
- `/copy` copies the last answer of the main or side chat or the `/ask` or `/compose` result on screen as Markdown, even while another reply is being written.
- Scroll the whole conversation with the mouse wheel or keyboard. Drag across text to copy without screen wrapping or margins, search with `/find` or Ctrl+F on empty input, and expand long messages in place with Ctrl+O.
- Earlier turns are summarized for the same model and account near 80% of the context window. `/compact` keeps recent messages intact. Use `/summary` to read the saved summary.
- Ctrl+R shows conversation titles first and searches messages as they load. Rename with Ctrl+R in the list or `/rename`. Delete or `/delete` asks before permanently removing the chat, summaries, saved drafts and waiting messages. Prompt history and saved notes stay. Ctrl+D or Esc closes one list layer.
- Try unreleased changes with a nightly build from the GitHub releases page. `ata update` keeps following stable releases only.
- Find earlier prompts across restarts with Ctrl+P or `/prompts`. Type to filter and press Enter to recall without sending. Main and side chats share history within a folder and project. `/prompts clear` asks before deleting it.
- Get a warning before leaving with sensitive text that cannot be saved. Repeat Ctrl+D, `/quit` or `/exit` to leave anyway, even after Tab completion.
- Code blocks in answers have a frame, a language label and syntax colors in dark and light terminals. Indentation is kept, and a line too long for the screen continues under it, inside lists and quotes too.
- Links are terminal hyperlinks that carry the full address however the text wraps. Only http and https addresses open. A label that names another host is followed by the real address. Terminals without hyperlink support show the address as text.
- `/copy 2` copies the answer before the last, `/copy code` the last code block (`/copy code 2` the one before) and `/copy all` the conversation. Every copy reports its number of characters. Without a working clipboard the text is saved to a private file whose path is shown.
- Queue up to 20 messages during a reply. Edit, remove or reorder them, or press Ctrl+N to stop and send the next one.
- Chat and `ata -p` retry temporary failures up to three times before showing reply text. Esc cancels the countdown. Long waits show the local retry time.
- `/settings`, `/status` and `/version` show options and storage paths. Set a theme or remember a language with `/language`. `/help` starts with keyboard shortcuts. Leaving an open chat prints a command to reopen it in its folder and project unless an argument contains control or formatting characters.

### Changed

- Sign-in, models and the terminal screen run on Senpi 2026.12.26, with smaller library updates.
- Ctrl+T now switches between the main and side chats. Ctrl+- and Ctrl+_ undo edits.
- Ctrl+↑/↓ moves queued messages. Use Ctrl+Shift+↑/↓ to jump between prompts.
- Ctrl+C stops a reply first and requires two presses within two seconds to quit from empty input. Ctrl+J inserts a line, Home/End move within text, and Ctrl+K only cuts to the line end. Use `/` for commands and Ctrl+Z to suspend in a job-control shell.

### Fixed

- Retrying a restored question keeps its place after an undone edit or a change to note access. Citations in chat are optional. Unknown numbers stay plain text and no longer interrupt a reply. `/save` labels answers without checked sources.
- Recall cleared text with Up and keep drafts when switching chats. After a normal exit, reopen the chat to recover saved drafts and queued messages. Sensitive text stays in memory only. Press Esc twice to clear text. Ctrl+K deletes to the end of the line when editing.
- Chat remembers the conversation independently of note edits, moves and deletions. Side chats include answers about notes. Excluding a path withholds the answers that directly read it, not later turns.
- Failed updates keep the last valid summary. Automatic retries wait five turns; `/compact` can retry sooner.
- The open list picks up new and changed conversations. Unreadable lines no longer hide a chat or get cut off when you continue. Empty files and newer formats open read-only. `ata -c` skips empty files. If damage hides the title, confirm deletion by conversation ID.
- A failed transcript deletion leaves drafts and waiting messages intact. If later cleanup fails, use `/delete retry` in the same project. It only cleans up files identified at deletion, never a later draft.
- Keep typing when a queued message is refused. Recall it with Up or Ctrl+P. Refused `/remember` commands return to the editor. Sensitive prompts stay in memory only.
- Allow counts such as `token: 500.` and `token: 500개` while still rejecting credential labels and grouped codes.
- Move between wrapped rows before browsing other prompts. Clearing history removes temporary copies left by a crash. ata names files it sets aside and retries failed history writes once at exit.
- Text breaks at spaces, in Korean and inside tables too, and closing punctuation no longer starts a line. A table too wide for the terminal is shown as one record per row.
- A password in a link stays hidden while the answer streams, also when the scheme is written in capitals or the link follows a bracket.
- Chat refreshes a reusable index instead of cutting off note searches after ten seconds. Esc during a lookup stops only the search. A reference can link only to a result already found in that answer.
- Ctrl+D preserves stopped main-chat replies. Questions stopped during summarization stay in order, and stopped answers return when their notes are allowed again.
- Esc and Ctrl+C keep the question and visible reply marked as stopped in later requests, side chats and summaries. After a restart, confirming the same conversation once is enough. Dragging across bold text followed by Korean copies the original characters.
- Failed and repeated note lookups let the model finish answering. Text before, between and after searches stays together, including when checking for secrets. Code, links and footnotes no longer create false sources.
- Chat streams replies even after a note search. It no longer attaches passages from a previous search to the next question. Esc puts waiting messages back in the input.
- Editing a note no longer blocks the queue or `/resume`. Retrying an unchanged failed draft after reopening answers the original question and continues the queue on success.
- Ordinary counts such as `token: 4k` no longer look like credentials. One-time codes and grouped credential numbers stay private.
- Korean diagnostics cover missing and changed sources during `/save`, account checks, model limits, result notices and template warnings.
- ata uses the account you just signed in with, even after a restart, without changing Senpi’s pin. When access expires, sign in from the chat and press Enter to send the restored question. If the account is different, ata keeps your history out of the new chat. If ata can’t tell whether it’s the same account, it asks before sharing earlier messages.
- Keep the terminal cursor at the insertion point, including inside Korean text and wrapped lines. Pickers keep early keystrokes and wait for a visible choice before accepting Enter.
- Keep mistyped commands editable, suggest a correction and show which command a unique prefix runs.
- Enter waits for half a second after a supplied draft, list or question appears. Each early Enter restarts the pause, even if you add text. Ordinary typing, Up recall, sign-in recovery and retries still need just one Enter.
- Keep text typed or pasted during startup and model switches. Backspace, new-line shortcuts and Shift+Tab work while a model choice saves. Option+Enter also inserts a line in terminals using the Kitty keyboard protocol.
- Retrying a deletion removes the conversation from a legacy search index even after another deletion rewrites the index.
- Ignore marked repeats of Enter and Ctrl+C, recognize the CSI P form of F1 and block an unbracketed `/login`, provider and key sent together on three carriage-return-separated lines.
