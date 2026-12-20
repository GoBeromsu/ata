# Architecture

Ata embeds Senpi through its public SDK. The core boundary is consent. Retrieval can read an authorized Markdown vault. Research may fetch public sources when requested. A separate user operation is required for any durable capture. No model tool can write files.

- [Runtime decision](adr/0003-runtime-ownership.md)
- [Evidence behind these choices](research/prior-art.md)
- [Current verification status](evaluation.md)

## Ownership and storage

`ATA_HOME` defaults to `~/.ata`. Keep it separate from the vault. `config.yaml`, `SOUL.md`, `USER.md` and `skills/*.md` are deliberately editable. A workspace directory named after the hash of the real vault path owns `MEMORY.md`, pending proposals and local work history. Explicit preferences can apply across vaults. Pending memories never enter prompts. An undo checks the exact current digest before restoring the last version. Manual edits win.

The vault is a directory of visible Markdown. Search builds an in-memory MiniSearch index over paragraphs with their original line ranges, title, heading, path and tags. The first ranked paragraph per file wins. Limits are 2 MiB per file, 48 MiB total, 5,000 notes or 80,000 passages. Reads skip links, hidden directories and `node_modules`. Indexes are scoped to one request.

A capture preserves bytes in `.ata/sources/<identity>/<sha256>.txt`. With a source URL the identity excludes fragments and common campaign parameters while the original URL stays in frontmatter. Unsourced text uses the digest of its exact bytes. Visible notes carry their own version history and can be moved. Repeat capture reuses a verified match, including an unchanged HTML extraction. Changed bytes at one URL link to the previous digest. A lock covers each identity. Same-directory exclusive publication cannot overwrite an existing file. An interruption can leave an unreferenced snapshot. Repeating the capture can reuse it safely. Never prune snapshots or rewrite earlier notes automatically.

[Composition decisions](adr/0002-composition.md) explain the code left to Ata. The runtime choice there is updated by [ADR 0003](adr/0003-runtime-ownership.md).

## Temporary research

An explicit topic goes once to the [MediaWiki search endpoint](https://www.mediawiki.org/wiki/API:REST_API/Reference/Sample_code:Search_pages) and once to [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/). Wikipedia uses Korean for Hangul, English otherwise. No vault context accompanies these queries. Abstracts are labelled separately from bibliographic records. A single public URL uses a direct GET with DNS-aware filtering on every redirect, a 2 MiB body cap and a 30 second ceiling. No cookies, interactive browser, embedded media, paid search or credentials. An isolated Piscina thread runs Defuddle with async extractors disabled. A failed or cancelled request drains the pool. Only explicit capture publishes a note.
