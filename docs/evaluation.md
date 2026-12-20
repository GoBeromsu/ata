# Evaluation

## What the MVP demonstrates

Use `npm ci --ignore-scripts`, `npm run lint` and `npm run verify` on a checkout. The suite creates disposable profiles and vaults. Model fixtures use a local endpoint. Live HTTPS, local model and signed release checks are separate experiments recorded below.

| User action | What was observed | Scope of the check |
| --- | --- | --- |
| 1. Sign in once | [Masked native login](../tests/terminal.test.ts) authenticated two later questions in a new terminal. | Disposable Senpi provider. No live account, OAuth refresh or plan entitlement test. |
| 2. Ask about Markdown | [Korean and English questions](../tests/vault.test.ts) returned known notes and paragraphs. | Lexical matching on synthetic data. |
| 3. Inspect an answer | [Open a citation](../tests/terminal.test.ts) with a number and Enter. Ctrl+O revealed the location and hash. | Number checks cannot prove factual support. |
| 4. Research without saving | Public lookups returned references and Defuddle extracted an article. Hashes in the test vault stayed unchanged. | The profile records questions and references. Web requests leave the device. |
| 5. Save deliberately | [Template tests](../tests/vault.test.ts) validated metadata and byte-preserving snapshots. | Local filesystem with hard links. |
| 6. Save again | Concurrent identical captures produced one note. An edited source received a new revision. | Content and source identity, no semantic deduplication. |
| 7. Interrupt and resume | [SIGINT](../tests/cli.test.ts) returned 130. A new process completed attempt two under the same ID. | A retry reads current evidence. It can cost tokens. |
| 8. Cancel delegated work | [A live parsing worker](../tests/research.test.ts) and [the fixture Aside CLI](../tests/aside.test.ts) exited after interruption. | No model subagents. An external browser task may outlive its CLI. |
| 9. Change preferences | The interview waited for review. [Repeated questions](../tests/cli.test.ts) used manual edits and respected approval and undo. | Tested what entered the request. Model adherence can vary. |
| 10. Use an MCP client | [External stdio client](../tests/mcp.test.ts) searched and opened an original. An optional grant allowed one exact draft. | The default grant includes all eligible notes in the chosen folder. |
| 11. Inspect usage | A real local llama.cpp response reported 626 cache-read tokens on a repeated query. [Fixture tests](../tests/tasks.test.ts) covered accounting and retry. | Cost unknown. Cache hits depend on the provider. |
| 12. Start from scratch | [Smoke check](../scripts/smoke.mjs) installed the package outside the checkout. Public release checks include a separate anonymous download. | macOS and Linux with Node.js 24.15+ and npm. |

## Runtime probes · 2026-12-20 UTC

macOS arm64. In independent empty directories install either `@code-yeongyu/senpi@2026.12.20-2` or `@earendil-works/pi-coding-agent@1.10.0` with `bun add --exact --ignore-scripts`. Copy [probe-runtime.mjs](../scripts/probe-runtime.mjs) to each, run `env -i HOME="$PWD" PATH="$PATH" node probe-runtime.mjs pi` (or `senpi`), then repeat with Bun 1.4.2.

| Candidate | Packages / allocated size here | Bun 1.4.2 | Node 24.24.0 |
| --- | --- | --- | --- |
| Senpi | 203 / 648 MiB | pass | pass |
| Upstream Pi | 120 / 164 MiB | pass | pass |

All four runs allowed only the fixture evidence tool, exposed session stats, aborted an idle session and recovered a user message and custom marker under the same ID. A custom marker alone did **not** flush a file for either runtime. The harness uses a disposable key override and makes no inference call. Size depends on platform and package-manager storage.

A separate IPv4 HTTP fixture tried `127.0.0.1` and `localhost` through `node-fetch@3.3.2` and `request-filtering-agent@3.3.1`. Node blocked both before the server handler. Bun reached it twice. Both extracted a Korean paragraph from a LinkeDOM document using Defuddle 0.19.13 with asynchronous fallback disabled.

## Reassessment · actual requests on loopback, 2026-12-20

Same clean installation procedure as above. Copy [probe-policy.mjs](../scripts/probe-policy.mjs) and [probe-storage.mjs](../scripts/probe-storage.mjs) and use Node. Run `env -i HOME="$PWD" PATH="$PATH" node probe-storage.mjs senpi` and `env -i HOME="$PWD" PATH="$PATH" node probe-policy.mjs senpi normal`. Replace the final scenario with `stall`, `retry`, `repeat`, `fallback` or `goal`. Substitute `pi` for the other SDK. Install `@narumitw/pi-goal@0.58.3` alongside Pi 1.10.0 only for its goal scenario. The test server produces OpenAI-compatible synthetic SSE, never bills a provider and never receives a real key.

| Observed behavior | Pi 1.6.0 → 1.10.0 | Senpi 2026.11.21-2 → 2026.12.20-2 |
| --- | --- | --- |
| Single native API-key prompt, later available in a fresh runtime, private file mode | both pass | both pass |
| Explicit header API plus custom marker visible before first user message | unavailable in both | both pass |
| Only fixture tool on wire, no vault AGENTS.md marker | both pass | both pass |
| Simulated 64 input including 32 cached, 8 output | 32 input + 32 cache read + 8 output | same |
| HTTP 503 once then success, one allowed retry | two requests | two requests |
| Continuing 503, Senpi fallback policy supplied to both | two requests to primary, no switch | primary twice then configured backup |
| No response, 500 ms Senpi wall cap, 1.9 s harness guard | guard called at ~1.9 s both times | stopped in 527 / 534 ms without guard, current version also emitted `turn_deadline_stop` |
| Four identical tool rounds followed by text | five requests both times | five requests both times |
| One goal wake allowed plus direct response | 1.10.0 with extension and separate limit issued two requests | both issued two with only goal builtin |
| Repeated tool prompts | stable system text within run | stable system text within run |

This tests a named configuration, not the impossibility of other arrangements. Pi has provider timeouts. A total cap differs from an idle timeout. The 550 ms observation of goal wakes doesn't certify arbitrary background schedules. These are synthetic counters, not measured savings. No auth refresh against a live account was attempted.

Counted timestamped versions using `npm view <package> time --json` from 2026-11-20 05:51:14 inclusive to 2026-12-20 05:51:14 UTC exclusive, counting numeric-leading names. Seven Pi versions, 103 Senpi versions (28 unsuffixed). Compared installed public declarations across endpoints. The new Senpi returned Promises from session reads and stats. The same JavaScript probes with `await` succeeded on both versions. A cold npm install of the current Senpi + matching TUI alias with lifecycle scripts disabled passed the normal policy probe.

## Local evidence and profiles · 2026-12-20

`npm run verify` passed all seven tests in [vault.test.ts](../tests/vault.test.ts) on Node 24.24.0. Seven curated Korean and English queries over five notes returned the expected note and first line at rank one. A heading-only result initially beat the body. Skipping bare headings as standalone passages corrected that case. This tiny deterministic sample does not estimate real-world recall or semantic retrieval performance.

Four concurrent saves of the same bytes with different titles produced one note. Tests covered an interrupted raw-only save, an edited snapshot, a moved note, original URL, changed source version, byte-for-byte CRLF preservation, rejection of reserved fields, custom folder and body, unsafe paths, proposal visibility, manual edits, undo and vault isolation. Real vaults were not opened. These tests cover local filesystems with hard links.

## Research · 2026-12-20

Four [research tests](../tests/research.test.ts) passed. They use Korean HTML and metadata fixtures, loopback addresses and isolated temporary paths. During an extraction of 45,000 paragraphs, a real worker was brought online, aborted, observed exiting and verified to have thread ID −1. An initial test checked the worker before the asynchronous creation event. Awaiting the event fixed the test. No delegated model processes are started.

Manual live checks on the same machine fetched `https://example.org/` (577 source bytes at test time), produced a readable Defuddle passage, then returned four mixed Wikipedia/Crossref references for each of `Retrieval practice` and `정보 검색`. The HTTP agent rejected a loopback address. External searches can vary and are excluded from CI.

## SDK integration · 2026-12-20

`npm run verify` passed 18 tests including seven in [tasks.test.ts](../tests/tasks.test.ts). A fresh random credential passed through Senpi's native login once for an isolated provider, then authenticated two requests from fresh model runtimes. The credential stayed in the SDK store (private permissions). Inspected outbound schemas and prompts, stable within a workspace, different between workspaces. Verified local tool scope, zero web tools, no vault instruction discovery, no archived passages or answers in Ata home, no exposure of an echoed credential in CLI-facing errors and observed synthetic usage. Exercised one retry, repeated tool call refusal, a one-turn limit, a two-second deadline, interrupted preflight and cancellation during a live HTTP stream. Concurrent resume was refused, explicit resume used the original ID and model, a completed request could not be repeated with resume.

Real local inference on loopback with llama.cpp and [Qwen3-0.6B Q8_0](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/tree/23749fefcc72300e3a2ad315e1317431b06b590a) used a disposable Senpi `openai-completions` provider, context 32,768 and max output 600, no thinking. Two questions about one synthetic note correctly returned 48 learners and 84 percent, both with [1]. The first call reported 628 uncached input, 16 output and zero cache reads. The next reported 81 uncached input, 20 output and **548 cache read**. Cost unknown. A prior 8,192-token configuration failed the SDK's safety-margin check before inference. Ata now distinguishes that case from sign-in failures. These observations do not guarantee cache hits, model quality or subscription access on another setup. The test server was shut down.

## Processes and permissions · 2026-12-20

Twenty-two tests passed. [CLI tests](../tests/cli.test.ts) cover fresh setup, JSON output, capture, evidence, memory and a real SIGINT during an HTTP stream followed by same-ID resume in another process. A one-shot signal listener was removed before another exit hook ran, resulting in signal termination. Keeping it installed until cleanup returned exit status 130 and an interrupted record.

[Stdio tests](../tests/mcp.test.ts) spawn the CLI via the official MCP client. Default tools are exactly search and read. Traversal, loopback research, a missing confirmation and payload substitution all failed. A changed file after server startup did not change the authorized bytes. The first approval published once, the second reused that note, the audit excluded paths, queries and body text, and the child PID had exited on close.

## Terminal · 2026-12-20

`npm run verify` passed 26 tests. [Terminal tests](../tests/terminal.test.ts) use the matching Senpi PTY and its xterm.js screen. A real 80×24 session opens the Korean 0.1 example, asks a question, follows a citation, shrinks to 49×20, uses the command palette and renders Korean input, exits the alternate screen and deletes its sample workspace. Separate tests exercise the interview review step and Esc during a loopback provider request followed by `/resume` and displayed cache counts. Layout tests span 24 to 220 columns, light and dark palettes, 0/256/truecolor and long CJK references. The unstyled check ignores the renderer's SGR reset sequences. This tests UTF-8 input, not every terminal's OS-level composition behavior.

Manual PTY captures at 52×22, 80×24, 102×29 and 120×35 informed the compact wordmark, alignment and row budgets. See [home](images/ata.png) and [evidence](images/retrieval.png), rendered from actual terminal bytes with agg and a D2Koding font. A first iteration hid the mark at 80×24.

## Pre-release install · 2026-12-20

A clean npm prefix on macOS arm64 with Node 24.24.0 and disabled lifecycle scripts installed the archived CLI in approximately 681 MiB here including transitive runtime dependencies. Directly ran `ata init`, `capture`, `ask` and live `research https://example.org` from that prefix. [The offline package smoke test](../scripts/smoke.mjs) separately verified version, fresh setup, deduplication, task history, original bytes, hashes, doctor and a packaged Defuddle worker. Local actionlint, lint and the production dependency audit passed. Release CI results are tracked separately.

## Distribution checks · 2026-12-20

[Run 50592890716](https://github.com/GoBeromsu/ata/actions/runs/50592890716) passed verification on macOS 15 with Node 24, and Ubuntu 24.04 with Node 24 and 26. It ran on the main branch. Publication was skipped as intended. After this checkpoint, `npm run verify` passed 29 local tests including [release checks](../tests/update.test.ts) for URL, tag, size, digest, prefix, disabled defaults, malformed policy recovery and refusal to install over source. Lint passed. Neither test simulates success of the actual release API.

## Reading and Aside · 2026-12-20

[Matching PTY experiments](research/terminal-study.md) compared GJC and OmO with the original and revised Ata. Both 92 × 28 and 52 × 22 runs kept the new one-line draft on the same row from home to menu, answer, details and cancellation. The reference commands ran real file tools with fixed model responses in temporary homes. No real credentials, global configuration or personal notes were used.

[Run 50593692178](https://github.com/GoBeromsu/ata/actions/runs/50593692178) on the earlier terminal saw a macOS PTY frame halfway through a write. The home assertion found a title before the prompt arrived. Tests now wait for the relevant prompt or complete result instead of treating the first text as proof of a finished frame.

The revised suite includes [Aside argv, failure, timeout and cancellation](../tests/aside.test.ts) and a terminal test that inspects the next model request, task history and capture boundary. A local copy of the real CLI supplied version and help only. Its authenticated execution and browser cancellation remain unverified. The fixture child was observed exiting.

`npm run verify` passed 33 tests locally on Node 24.24.0 after the changes.

## Sign-in, working directory and resume · 2026-12-20

[Run 50595526222](https://github.com/GoBeromsu/ata/actions/runs/50595526222) passed all three matrix jobs after the terminal changes. Two new regression tests then reproduced an implicit project provider and a model call despite `--local` on resume. After [the scope changes](adr/0006-provider-scope.md), the CLI ignored the project provider and detected the user provider from the same working directory. Model-off and changed-model retries made **zero** further requests. Restoring the selection allowed one retry. The original version of this test had intentionally deleted the selection to check durability, overlooking current consent.

A new [native PTY test](../tests/terminal.test.ts) used the CLI's masked API-key prompt with a freshly generated string, verified it did not appear on screen and authenticated two questions from a second terminal without signing in again. Provider responses were local fixtures. All 35 tests, lint and the production dependency audit passed locally.

## Release candidate · 2026-12-20

[Run 50595782852](https://github.com/GoBeromsu/ata/actions/runs/50595782852) passed on macOS and Linux for the provider changes. The next local candidate passed 37 tests, Biome, a production dependency audit and `scripts/smoke.mjs` on the packed 0.1.0 archive. The npm file list contained only the manifest, shrinkwrap, license, README, defaults and compiled code. The guide's standard-input example ran twice and reused the first capture. A native 0.1 terminal test now saves temporary text and checks the disposal warning and the unchanged real fixture folder.

Real llama.cpp on localhost, Qwen3-0.6B Q8_0 with reasoning disabled, used three synthetic notes. One of the first two Korean lookups came back in English. Changed the editable [default voice](../defaults/SOUL.md) and tested three Korean lookups, an English lookup on another study and a Korean request for an English answer. All five returned the requested language, a valid citation and the expected figure or description. In a subsequent two-question English run, the second response reported 81 uncached input tokens and 626 cache reads. These are specific observations on a tiny sample, with no assertion about typical accuracy or savings.

A separate verification prompt accepted an incorrect 100% claim even though the cited note recorded 84%. Discarded that experimental instruction. The retained instruction quoted 84% in both trials. Verification now includes the lead excerpt. The PTY test also proves an unsupported [39] disappears while the original remains accessible without another model call. A URL alone initially prompted a vague answer. Describing the single-page task explicitly yielded a cited summary of the example domain's purpose.

[Topic experiment](adr/0007-topic-evidence.md) on ten candidates per topic. The new filter kept 1, 5, 9, 10 and 4 candidates respectively for `인출 연습`, `정보 검색`, `retrieval practice`, `spaced repetition` and `간격 효과`. Live discovery and a direct page with the local model left the three visible notes unchanged. The retained Korean excerpt about experts mentioned both concepts but was not an original study of the testing effect. Search results are leads. A shared title across different DOI records also motivated including publication years where available. No external model account or private browser was used.

## Public 0.1.0 · 2026-12-20

[Main](https://github.com/GoBeromsu/ata/actions/runs/50596995434) and [tag](https://github.com/GoBeromsu/ata/actions/runs/50597143195) passed on macOS 15 / Node 24 and Ubuntu 24.04 / Node 24 and 26. [The public archive](https://github.com/GoBeromsu/ata/releases/tag/v0.1.0) was 91,377 bytes, SHA-256 `9744420887b96c38c5555addbf8b866542e4b9dd3cd7be3e1226b5e41a0989b6`. The anonymous latest URL returned identical bytes. Verified the checksum and GitHub attestation, requiring the repository, release workflow, tag ref and source commit `50c5eb3459671ce027428afd6dc5165a40b58f64`. All unpacked files matched the local candidate.

A separate empty HOME and global npm prefix installed from the public latest URL with scripts off in 13 seconds here. Checked setup, local Korean retrieval, line 22, provenance, repeated capture and real HTTPS extraction. File checksums before and after research matched. Two captures each of the text and web source produced two notes total. A separate SDK client tested allowed and rejected MCP writes, search, original reads and child exit. The installed 0.1 example restored both 92 × 28 Korean and 52 × 22 English terminals and deleted sample workspaces. Both showed 84%, hid paths until expansion and held the input row steady.

In another isolated prefix, repacked just the candidate's version fields as 0.0.9 for testing. No 0.0.9 was published. `ATA_NO_UPDATE=1` bypassed a due check. Running the actual command in a PTY updated 0.0.9 to public 0.1.0. The next start left the check timestamp unchanged. Note, config and preference digests matched, then automatic updates were disabled. A second prefix starting on the current version entered the TUI without installation.

A shorter MCP query matching the exact capture title initially selected the personal reflection at line 19. Adding the word for score found the original at line 22. The same short query reproduced this in the installed CLI. A fresh PTY also exposed the runtime's empty slash ordering. See [the patch rationale](adr/0008-passage-and-picker.md).

## Patch candidate 0.1.1 · 2026-12-20

Both regressions failed on 0.1.0. The test saw `interview` first, and the reflection instead of the paragraph with 84%. On the same three-note fixture used with the public CLI, the compiled patch returned the evidence on line 22 for `인출 연습` and the reflection on line 19 for `참가자 수도`. The original heading remained available. The 52 × 22 PTY showed `search`, `research`, `aside`, `recent` and `capture` in that order with the draft still on row 20. The 49 × 20 test also filtered `/as`, completed it with Tab and returned with Esc. All 38 tests, Biome, type checks, build and production dependency audit passed locally. No new dependencies.

## Public 0.1.1 · 2026-12-20

[Main](https://github.com/GoBeromsu/ata/actions/runs/50597784325) and [tag](https://github.com/GoBeromsu/ata/actions/runs/50597906562) passed the full three-job matrix with 38 tests plus the install check. The [release](https://github.com/GoBeromsu/ata/releases/tag/v0.1.1) contains a 91,578-byte `ata.tgz` with SHA-256 `7bafa9dd82ea03886fa20d9ea57ae850cb1cc8642b78ef6a4daeadbfbe574883`. Verified GitHub's attestation for the publisher workflow, tag and source commit `465a09209e82e6c480bb227bf48f0429dab994a1`. The anonymous latest download matched byte for byte. All 30 files matched the unpacked local candidate. The local and hosted compressed archives themselves had different digests.

- An empty HOME and prefix installed the public release with lifecycle scripts off in 11 seconds here. Default automatic updates were off. Live research left the test vault unchanged. Repeated text and URL captures each produced one note. An external MCP client found and read the original line 22 with the short title query. It could confirm a preapproved draft twice, producing one note. It could not substitute different text. Both server processes exited.
- Two independent **public 0.1.0 to public 0.1.1** upgrades succeeded. On one prefix, `ata update --check` identified the patch and `ata update` installed it. Hashes of three visible notes, their three original snapshots, the voice, preferences and configuration stayed unchanged. Its previously failing title lookup now returned the original in the CLI and over MCP.
- On the other prefix, the ordinary PTY launch after `ata update --enable` installed the patch. A prior launch with `ATA_NO_UPDATE=1` had left the check due. The next ordinary launch opened the TUI without changing the check time. The existing note, configuration and edited profile digests matched. The same test on an already-current prefix opened the TUI without installing. Updates were disabled again in both test profiles. An unauthenticated metadata request briefly returned the previous release during propagation. Both updater clients resolved the new release.
- The installed 0.1 example kept the draft on row 26 (92 × 28 Korean dark) and row 20 (52 × 22 English light). The same five commands appeared first, ordered from `/search` to `/capture`. Both 0.1 example processes restored the terminal and removed their sample workspaces.
- The installed CLI reused one native fixture login in four fresh processes. Editing `SOUL.md`, `USER.md` and `skills/ask.md` changed the next request. A proposed memory was absent until approval, present once approved and absent again after undo. The extra regression test on main raises the local total to 39. No change to the shipped application.
- A separate compiled CLI experiment wrote 500 small synthetic Korean notes with similar language and one target. `인출 연습` and `인출 연습은 일주일 뒤 정답률에 어떤 영향을 줬어?` each found the target's line 10 first, with no notes skipped. The two processes took 270 and 239 ms including startup on this Mac. These two runs used a warm filesystem. They do not establish typical performance or retrieval quality.

## Ataraxia 0.2.0 candidate · 2026-12-20

- Rechecked [Bun 1.4.2, Bun 1.5.0 and Node 24.24.0](adr/0010-bun-recheck.md). The small local lookup was faster on Bun. The tested connection-time enforcement still depended on Node. No new runtime packages were added.
- [Folder selection](adr/0009-folder-and-interface.md) and [command behavior](adr/0011-cli-conventions.md) passed on disposable profiles. Bare startup from an ordinary folder discovered the requested Korean note. The note tree was identical after reading. A first question created a task record outside that tree, with no saved folder. Home and profile overlaps were excluded. MCP still refused to infer a grant from cwd. A switch to a second folder sent zero requests to the first folder's configured provider. Switching back after a temporary override retained its original selection. Saving a new default removed the old selection.
- [Native PTY and shell checks](research/terminal-study.md#ataraxia-02-shell-and-first-use) exercised English controls, Korean input, scope of the picker and a literal question starting with `/note`. One-shot text, piped UTF-8 and JSON agreed on the first citation. Invalid UTF-8, oversized input and mixing action flags with a capture were rejected.
- A file with a long Markdown extension went from zero results to one on its original third line. Four phrasings of a [calendar question](adr/0012-question-terms.md) initially chose a different note. All four found Friday after filtering two function words from local questions. The earlier seven Korean/English lookups and the original-versus-reflection regression still passed. These are curated examples.
- Local Node 24.24.0 on macOS arm64 passed all **49 tests**, type check, build, Biome, actionlint and the runtime audit. Inspected the 30-file npm archive and ran the [package test](../scripts/smoke.mjs) in a fresh prefix. Both command names worked. A piped question found Friday in a `.markdown` file before any profile setup. The packaged article worker passed. npm reported a transitive `node-domexception@1.0.0` deprecation warning. It did not prevent installation. No real account or personal notes were used for testing.

## Public 0.2.0 · 2026-12-20

[Main](https://github.com/GoBeromsu/ata/actions/runs/50601577861) and [tag](https://github.com/GoBeromsu/ata/actions/runs/50601733657) passed on macOS 15 / Node 24 and Ubuntu 24.04 / Node 24 and 26. The [public package](https://github.com/GoBeromsu/ata/releases/tag/v0.2.0) was 91,388 bytes. SHA-256 `8c440ccc4823db71cd18f56800f796447accd1e8d59b52f7cefd7ff1871083b4`. The checksum and GitHub attestation verified against the release workflow, tag and source commit `0a267dbfebe3893744967e3f1fcd55bd04e32a4e`. The anonymous latest download matched. All 30 unpacked files matched the local build.

- With an empty HOME and npm prefix, installing the latest URL with scripts off took 12 seconds here. Both names ran 0.2.0. A piped Korean lookup found 84% on line 3 of a `.markdown` note before setup. Copied the test harness to a disposable directory and pointed its application imports and executable at the installed JavaScript. 46 tests passed. The three update tests depend on checkout layout, so the installed checks used real upgrades instead.
- Research on `https://example.org/` left the notes unchanged. Two deliberate captures produced one note and a verified snapshot. A separate MCP SDK client read the original third line and confirmed an approved draft twice. It created one note, rejected substituted content and both server processes exited.
- An explicit global update from 0.1.1 changed both executable names to 0.2.0. The application files matched the verified package. A fresh shell resolved both commands. The update check reported current and automatic updates remained disabled.
- A separate disposable prefix upgraded from public 0.1.1 to 0.2.0 with automatic updates enabled. `ATA_NO_UPDATE=1` left the check due. A plain PTY launch applied the update, then the next launch left the timestamp alone. All 12 tracked file digests matched, including notes, source bytes, profile edits and approved memory. The previous task was still present. The fixture opt-in was then disabled.
- Eight guide frames matched the installed terminal renderings pixel for pixel. The details screen showed a new task timestamp. Repeated the [matched conversation experiment](research/terminal-study.md) using synthetic notes, a temporary SDK provider and the installed command. No live subscription login, authenticated browser task or personal vault.
