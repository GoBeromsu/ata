# Ataraxia

Ask your Markdown notes a question. Jump straight to the passage that answers it.

[Install](#install) · [Guide](docs/english.md) · [한국어](docs/guide.md) · [Releases](https://github.com/GoBeromsu/ata/releases/latest) · [How we test](docs/evaluation.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/day.png">
  <img src="docs/images/ata.png" alt="Ataraxia in a terminal. A small red sail above a quiet line of waves. The prompt is ready in the Notes folder." width="100%">
</picture>

## Install

On macOS or Linux with [Node.js](https://nodejs.org/) 24.15+ and npm, install the latest stable GitHub release.

```sh
npm install --global --ignore-scripts https://github.com/GoBeromsu/ata/releases/latest/download/ata.tgz
```

Open a terminal in any folder of Markdown files and run **`ata`**. The full command is `ataraxia`. Local search works without an account, editor plug-in or indexing service.

```sh
ata
```

## Find the reason behind a decision

You remember that the launch moved. Did anyone write down why? Ask in your own words, in English or Korean. Here is a local lookup in a folder of fictional meeting notes.

![An actual terminal session. A reader asks why a launch was delayed. The first passage says the screen reader skipped citations.](docs/images/answer.png)

Press **1** then **Enter** to [read the source](docs/images/source.png). **Esc** takes you back. **Ctrl+O** reveals paths, line numbers, other excerpts and available usage. **/** opens [commands](docs/images/commands.png). **Ctrl+D** exits.

### From the shell

```sh
ata -p "Why did we delay the launch?"
ata -c
ata -r
```

`-p` prints one result and exits. `-c` brings back the last question as a draft. `-r` opens a [picker](docs/images/history.png). Nothing is resubmitted until you press Enter. Use `--json` for structured output.

| In the terminal | What happens |
| --- | --- |
| `/search launch review` | Find matching passages locally, even with a model enabled. |
| `/research retrieval practice` | Look for public references, then open a numbered source. |
| `/capture` | Save the open article, its URL and the original bytes. Repeating the same capture reuses the note. |
| `/compose` or `/verify` followed by a request | Draft or check a claim using the selected model. With no model, inspect the matching evidence. |
| `/aside` | Check the optional local Aside CLI. Add a prompt to deliberately use your browser. |
| `/interview` | Personalize answers and review changes before saving. |

## What stays local

- **Your folder.** Ataraxia searches visible `.md` and `.markdown` files on demand. Opening a folder leaves it unchanged. `ata init .` optionally remembers a default folder. `ata .` chooses the current folder for one session.
- **Your questions.** Task history stores questions, source references, status and usage in `~/.ata`, separately for each folder. It excludes answer text and excerpts. Each question uses current evidence. Search is lexical, so a paraphrase with no shared terms can miss.
- **Your connections.** [Model synthesis](docs/english.md#optional-synthesis) is optional. The selected provider receives your question, profile instructions and relevant excerpts and may charge for usage. Public research uses the web and never saves a note by itself. Only an explicit `/aside` request can use your browser session.

## Updates

`ata update` installs the latest stable release. `ata update --check` only checks. To opt into a check and automatic installation on startup at most once a day, run `ata update --enable`. Turn it off with `ata update --disable`. [Verification and rollback](docs/adr/0004-releases.md)

## Inside Ataraxia

[Architecture](docs/architecture.md) · [Senpi and Pi](docs/adr/0003-runtime-ownership.md) · [Bun experiments](docs/adr/0010-bun-recheck.md) · [Terminal study](docs/research/terminal-study.md) · [Prior art](docs/research/prior-art.md)

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
