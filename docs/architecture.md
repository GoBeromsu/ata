# Architecture

Ataraxia embeds Senpi through its public SDK. The core boundary is consent. Retrieval can read an authorized Markdown vault. Research may fetch public sources when requested. A separate user operation is required for any durable capture. No model tool can write files.

- [Runtime decision](adr/0003-runtime-ownership.md)
- [Evidence behind these choices](research/prior-art.md)
- [Current verification status](evaluation.md)

## Ownership and storage

`ATA_HOME` defaults to `~/.ata`. Keep it separate from the vault. `config.yaml`, `SOUL.md`, `USER.md` and `skills/*.md` are deliberately editable. A workspace directory named after the hash of the real vault path owns `MEMORY.md`, pending proposals and local work history. Explicit preferences can apply across vaults. Pending memories never enter prompts. An undo checks the exact current digest before restoring the last version. Manual edits win.

The vault is a directory of visible Markdown (`.md` or `.markdown`). A default model is scoped to the chosen default folder. Changing this default clears the saved model atomically. Search builds an in-memory MiniSearch index over paragraphs with their original line ranges, title, heading, path and tags. The first ranked paragraph per file wins. Limits are 2 MiB per file, 48 MiB total, 5,000 notes or 80,000 passages. Reads skip links, hidden directories and `node_modules`. Indexes are scoped to one request.

A capture preserves bytes in `.ata/sources/<identity>/<sha256>.txt`. With a source URL the identity excludes fragments and common campaign parameters while the original URL stays in frontmatter. Unsourced text uses the digest of its exact bytes. Visible notes carry their own version history and can be moved. Repeat capture reuses a verified match, including an unchanged HTML extraction. Changed bytes at one URL link to the previous digest. A lock covers each identity. Same-directory exclusive publication cannot overwrite an existing file. An interruption can leave an unreferenced snapshot. Repeating the capture can reuse it safely. Never prune snapshots or rewrite earlier notes automatically.

[Composition decisions](adr/0002-composition.md) explain the code left to Ataraxia. The runtime choice there is updated by [ADR 0003](adr/0003-runtime-ownership.md).

## Temporary research

An explicit topic goes once to the [MediaWiki search endpoint](https://www.mediawiki.org/wiki/API:REST_API/Reference/Sample_code:Search_pages) and once to [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/). Wikipedia uses Korean for Hangul, English otherwise. No vault context accompanies these queries. MiniSearch checks the returned titles and excerpts for all retained topic terms before interleaving matches. [Coverage and limitations](adr/0007-topic-evidence.md). Abstracts are labelled separately from bibliographic records. A single public URL uses a direct GET with DNS-aware filtering on every redirect, a 2 MiB body cap and a 30 second ceiling. No cookies, interactive browser, embedded media, paid search or credentials. An isolated Piscina thread runs Defuddle with async extractors disabled. A failed or cancelled request drains the pool. Only explicit capture publishes a note.

## Sessions and synthesis

Senpi's `SessionManager` persists an explicit header and `ata-run-v1` custom entries under the workspace. A local work record includes the query, mode, selected model, attempt, state, timestamps, cited paths or URLs and digests, and usage where available. It excludes excerpts and generated answers. A task lease spans the run. Explicit resume reacquires it, reopens the same session and reruns only the previous read request with current evidence. If the original model is disabled or differs from the active model, resume refuses to run. A model-free job stays model-free. The previous attempt remains inspectable in JSONL. A second attempt can cost tokens. There is no automatic replay or write operation on this path.

A separate in-memory `AgentSession` uses a controlled workspace, in-memory settings and no extension discovery, coding tools, goals, warmers, analytics or automatic model changes. Senpi owns credential storage and provider selection through `ModelRuntime`. The trusted location is an absolute `SENPI_CODING_AGENT_DIR` or `~/.senpi/agent`. [Why project stores are skipped](adr/0006-provider-scope.md). Explicit model selection transmits the question, trusted instructions and relevant evidence to that provider. Untrusted web content has **no tools**. Local synthesis has one sequential `read_passage` tool limited to numbered sources and checked against the original digest. Stale or repeated requests stop. A stable workspace discriminator precedes the instructions. The dynamic query and evidence are last. No prompt-response cache is stored by Ataraxia.

A turn can retry the same provider once. One wall deadline covers discovery and synthesis. Senpi's native turn timeout, an ordinary-call budget and duplicate checks cover different failure modes. A short single request with bounded snippets avoids transcript growth. Long chats, automatic compaction summaries, delegated LLMs and goal wakes are outside this version's scope. Interrupted and failed jobs can be retried explicitly. Completed runs cannot. Validating citation numbers does not establish that a claim is true.

## External clients

The official MCP SDK runs over stdio for one vault, with at most two calls active. `search` and `read` grant access to all in-scope visible notes. `--allow-research` adds public lookups, without the language model. `--allow-capture approved.json` loads one exact local draft at startup. A client can only confirm that draft or refrain. The launch-time operator grants the authority. A client cannot supply new text, select a file, bypass the schema or invoke a command. The JSONL audit in workspace state records startup grants, draft digest and accepted handler start/completion/error state by ID and timestamp. SDK rejections before the handler are outside this audit. It records no caller arguments or note contents.

## Interactive surface

The paired Senpi TUI library owns raw mode, alternate-screen rendering, keyboard events, editing, scroll and Markdown. Ataraxia selects a small command vocabulary. Home displays a static original illustration and composer. `/recent` requests recent titles. A query yields cited evidence. Ctrl+O toggles excerpts, paths and available metrics. A number opens the note or deliberately follows a public reference. Escape cancels one operation or steps back. The [starting folder](adr/0009-folder-and-interface.md) is the explicit folder, `ATA_VAULT`, the saved default or the working directory, in that order. Only foreground commands can infer a folder. A first launch opens no notes and creates no profile by itself. The English interface accepts Korean questions. The [shell shortcuts](adr/0011-cli-conventions.md) use the Senpi task records, editor and selector. Opening a question requires another Enter before sending it.

Only a user-entered `/aside` command can invoke the optional local Aside CLI. It receives the explicit request in a temporary directory, with selected environment variables. Its output has its own screen and does not enter the next model prompt, task history or capture input. Cancelling a CLI wait cannot guarantee that the browser worker stopped. [Terminal decisions and limits](adr/0005-terminal-and-aside.md).

## Releases

GitHub Actions verifies the npm archive on Linux and macOS. A stable tag publishes the tested artifact, checksum and provenance. Opting into startup checks allows a global npm install to fetch and apply stable upgrades. The CLI owns no background service. [Update policy and trust](adr/0004-releases.md).
