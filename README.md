# Ataraxia

Chat with a research agent in your terminal. Ask about your notes, follow a citation back to the original Markdown, and keep writing in your own editor.

![A Korean conversation with a local model about a sample study. Both answers cite the original note.](docs/images/chat.png)

## Start

Install with Node.js 24.15+ and npm on macOS or Linux. Run `ata` or `ataraxia` in a folder of Markdown files.

```sh
npm install --global --ignore-scripts https://github.com/GoBeromsu/ata/releases/latest/download/ata.tgz
ata
```

Use `/login` to connect a provider through Senpi, then choose a model. **Enter** selects it for this session. **Ctrl+S** saves the folder and model as your defaults. `ata .` explicitly opens the current folder. For account-free search, use `/search` or start with `ata --local`.

## In a conversation

| Action | Keys |
| --- | --- |
| Switch model or reasoning effort | **Ctrl+L** or `/model` · **Shift+Tab** or `/thinking` |
| Start a side conversation, even mid-reply | `/btw …` · **Esc** returns · **Ctrl+_** switches back |
| Inspect citations and usage | **Ctrl+O** · `/read 1` previews · `/open 1` opens in the system editor |
| Start fresh or return to a chat | `/new` · **Ctrl+R** or `/sessions` |
| Stop a reply or retry it | **Esc** · `/resume` |
| See commands or exit | `/` · **Ctrl+D** |

`ata -c` continues the latest conversation. `ata -r` opens the picker. `ata -p "Why was the launch postponed?"` asks once. With a model, `ata -c` can continue that answer. Add `--json` for scripts.

## Your data

- Chat and citations stay in `~/.ata` by folder. The selected provider receives messages, profile instructions and relevant excerpts, and may charge for use. Side conversations use a snapshot of the chat and are never saved to it. `/interview` updates preferences after review.
- Search reads visible `.md` and `.markdown` files on demand. `/research` uses public sources. `/capture` saves an open article with its original bytes and URL. Only `/aside` invokes the optional local Aside CLI, which can use signed-in browser accounts.
- `ata update` installs a verified GitHub release. `ata update --enable` opts into daily checks on launch. Use `--disable` to stop them.

[Releases](https://github.com/GoBeromsu/ata/releases) · [Report a security issue privately](https://github.com/GoBeromsu/ata/security/advisories/new) · [MIT](LICENSE)
