# Ata

Ask a question about local Markdown, read the original passage and decide what belongs in your notes. Ata works with ordinary folders and Obsidian vaults. You can search without an account.

[한국어](../README.md) · [Release](https://github.com/GoBeromsu/ata/releases/latest) · [Architecture](architecture.md) · [Evaluation](evaluation.md)

![A small red sail in the light terminal theme](images/day.png)

## Try it

Use Node.js 24.15 or newer and npm on macOS or Linux.

```sh
npm install --global --ignore-scripts https://github.com/GoBeromsu/ata/releases/latest/download/ata.tgz
ata demo --lang en
```

Press **Tab** then **Enter** to look up a sample recall experiment. Type **1** and press **Enter** to open the cited note. **Esc** takes you back. **Ctrl+O** reveals more excerpts, paths, line numbers and any usage reported by a provider. **Ctrl+D** exits. The demo uses fictional notes in a temporary folder. Its changes disappear on normal exit.

## Work with your notes

```sh
export ATA_LANG=en
ata init "$HOME/Notes"
ata doctor
ata
```

Replace the path with a Markdown folder. Ata creates it if missing. It keeps your profile outside the vault. Use `ata --vault "/path/to/another/folder"` for a one-off selection. For separate profiles use `ATA_HOME` or `--home`. The interface defaults to Korean. Questions can be in either language.

| Input | Result |
| --- | --- |
| `What did I write about retrieval practice?` | Matching passages, with a cited answer if a model is selected |
| `/search retrieval practice` | Search the local vault without synthesis |
| `/recent` or `/read Research/Learning.md` | Recent titles or a passage from a specific note |
| `/research retrieval practice` | Wikipedia excerpts and Crossref records. Open a number to inspect a source. |
| `/research https://example.org/` | Read a public page without saving it to the vault |
| `/capture` | Save the open web source and an immutable snapshot |
| `/compose Write a paragraph on retrieval practice` | Draft using relevant passages with a model |
| `/verify Practice always works` | Evaluate the claim against matching notes with a model |
| `/interview` | Review answer preferences before saving |
| `/history` and `/resume` | Inspect work and retry an interrupted read |
| `/help` | All commands and shortcuts |

Enter `/` for command completion. Use **Esc** to cancel a running query. Each question starts from current evidence. Include the subject again in follow-ups. With synthesis off, writing and verification requests return relevant excerpts. Search is lexical, with one top passage per note. Hidden folders and linked files are excluded. A request indexes up to 5,000 notes, 48 MiB or 80,000 passages, with a 2 MiB per-file cap. Use narrower vaults for large libraries. For topic discovery, use short terms. Candidates missing any significant term in the title and excerpt are omitted. Verification displays the leading quote alongside the answer. If synthesis fails, the terminal keeps the source available.

## Optional synthesis

```sh
ata login
ata models chatgpt-subscription
ata model chatgpt-subscription/gpt-5.5
ata ask "What did we measure after one week?"
ata model off
```

Use a model listed for your provider and plan. `ata login` invokes Senpi's subscription OAuth flow. For API keys use e.g. `ata login openai --api-key` and enter the key at the masked prompt. The SDK uses `~/.senpi/agent` or a trusted absolute `SENPI_CODING_AGENT_DIR`, independently of `ATA_HOME`. [Local model example](guide.md#모델을-쓰고-싶을-때). A model selection persists across vault changes within a profile. `/model` inside the terminal applies to this session only.

A configured model receives the question, your instructions and relevant excerpts. It may incur charges. Local synthesis can request nearby lines of numbered evidence. Public research synthesis gets no file tools or vault memory. Citation checks verify the numbers. Open the original to assess the claim. `--local` disables model synthesis. Public research, an explicit Aside request or a manual update can still use the network.

`ata --json history` lists requests, status, source references and available usage. Answers and excerpts are excluded from task records. Resume reads current evidence and may consume tokens again. It requires the original model to be selected. There is no automatic replay of captures, no unattended model delegation and no background service.

## Preserve a source

In the terminal type `/note Reading log | First recall, then reread.` or use the CLI.

```sh
printf '%s\n' 'First recall, then reread.' | ata capture 'Reading log' --stdin --template idea
ata capture https://example.org/
ata search 'recall'
```

The CLI prints a relative path. Inspect it with `ata provenance "relative/path.md"`. Back up the hidden `.ata/sources` folder alongside your notes. It preserves original bytes. A repeated capture of the same source reuses the verified note. Changing only the title, template or reflection does not edit a previous note. Changed material at the same URL links to its previous version. See the [template examples](../defaults/config.yaml).

## Control what connects

- `/aside` checks the local [Aside CLI](https://docs.aside.com/help/developers). `/aside Summarize the open page` explicitly delegates to it. It can use signed-in accounts, take actions and incur charges. Guard is used for new sessions. Its response stays out of model context and normal task history. **Esc stops waiting.** Check Aside itself before retrying. To continue, use `/aside exec --session <id> <prompt>`.
- `ata --vault "/shared/notes" mcp` serves stdio `search` and `read` over the entire selected folder. Only share intended notes. `--allow-research` permits outbound queries. `--allow-capture /path/approved.json` permits publishing just one preapproved draft. [Example JSON and MCP configuration](guide.md#외부-에이전트에서-사용하기).
- Edit `SOUL.md`, `USER.md`, `skills/*.md` and `config.yaml` in `~/.ata`. Each vault has its own `MEMORY.md` under the state directory shown by `ata doctor`. Review `/remember` proposals with `/memory`. Only `/approve <id>` adds one. Use `/undo` for memory and `ata preferences --undo` for an interview change.

## Updates

`ata update --check` checks the latest stable GitHub release. `ata update` installs a newer release with npm. Automatic updates default to off. `ata update --enable` opts into a startup check at most once per day. `ata update --disable` opts out. Only a verified global npm layout on macOS or Linux can self-update. A source checkout is left alone. [Verification, manual rollback and trust](adr/0004-releases.md).

[Contributing](../CONTRIBUTING.md) · [Security](../SECURITY.md) · [MIT](../LICENSE)
