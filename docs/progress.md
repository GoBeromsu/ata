# Progress and handoff

## 2026-12-20 · Research and runtime

- Verified six upstream projects, public components and issue tracker for Aside, and the extra OMH design reference. Reviewed source, changes and fix history in [prior art](research/prior-art.md).
- Ran both isolated SDK probes on Bun and Node. Tested the HTTP agent boundary on a disposable server. [Results](evaluation.md) and [decision](adr/0001-runtime.md).
- Created the public repository and chose MIT for the original code. No connection to a personal vault or paid provider.
- Next checkpoint is a tested local knowledge layer, followed by research, sessions, MCP, terminal and release verification. No working-product claim at this point.

## 2026-12-20 · Lifecycle comparison

- Superseded the initial Pi choice. [ADR 0003](adr/0003-runtime-ownership.md) weighs first-call recovery, bounded operation, goal ownership and upgrade costs above size. [ADR 0002](adr/0002-composition.md) lists existing solutions and the gaps requiring application code.
- Executed 23 local transport scenarios including goal continuation, fallback, deadlines, repeated calls and the two prior SDK versions. Four fresh native login-store probes passed. Pinned Senpi and its matching TUI. TypeScript and production audit passed at this step.
- Next implement the local evidence and profile boundaries, then connect them to native sessions.

## 2026-12-20 · Local evidence and profiles

- Local Markdown, Korean/English BM25+ passage search, capture, provenance, templates, editable procedures and reversible preferences implemented. Seven tests, type check and build passed. See [evaluation](evaluation.md).
- Next exercise filtered public web research, then attach task and model sessions, stdio MCP, CLI, terminal and publishing. The current module checkpoint does not expose a CLI yet.

## 2026-12-20 · Temporary research

- Public HTML and text research plus Korean/English topic discovery passed four additional tests and three live checks. The worker test observes exit. No key or real vault used.
- Next wire SDK task history, resume, auth and synthesis. Then MCP, CLI, terminal and release.

## 2026-12-20 · Runtime integration

- Eighteen tests passed plus two real offline-model questions. Native auth, isolated in-memory synthesis, durable references, abort, same-ID retry, budgets and cache counters exercised. See [evaluation](evaluation.md). Native OAuth with a live account remains untested.
- Next provide the scoped MCP server, shell and terminal experiences, packaged installation and update pipeline. Keep all subsequent auth and network tests isolated.

## 2026-12-20 · CLI and MCP

- CLI workflows and SDK stdio tools implemented. `npm run verify` passed all 22 tests, including interruption and recovery in separate CLI processes and external MCP tools. The packed artifact still needs testing.
- Next build the terminal workspace and its demonstration, inspect actual PTY frames, then finish installation, automatic updates and public release.

## 2026-12-20 · Interactive terminal

- Korean and English alternate-screen terminal, ephemeral example vault, command completion, reader, review and interruption. Twenty-six automated tests passed and the rendered terminal was inspected at multiple sizes. [Screens](evaluation.md#terminal--2026-12-20).
- Next verify an isolated npm prefix installation, opt-in automatic updates and digest checks. Run Actions on main, publish a version tag and verify the actual public artifact independently.

## 2026-12-20 · Distribution checkpoint

- Cold global-prefix installation and the automated package smoke test passed on macOS arm64. [Release decision](adr/0004-releases.md) and a pinned read-only verification matrix are ready. Only the isolated tag publisher has write rights.
- Next inspect the first Actions run, finish and test the opt-in update path, publish user documentation and release a verified tag.

## 2026-12-20 · Update policy

- All three [hosted verification jobs](https://github.com/GoBeromsu/ata/actions/runs/50592890716) passed. Implemented consent, daily startup check, release asset validation and guarded npm install. All 29 local tests and lint passed.
- Next run a comparative terminal evaluation, refine reading and explicit browser access, update the guide, then publish and test a release. A live upgrade requires a published package.

## 2026-12-20 · Reading and browser controls

- Compared GJC, OmO and two Ata builds on an isolated loopback fixture at two widths. [Study and outcomes](research/terminal-study.md), [terminal decisions](adr/0005-terminal-and-aside.md). Home art, stable input, citations, optional details, Korean wrapping and user-initiated Aside shipped in this checkpoint. Thirty-three local tests passed. Fixed a race from an earlier macOS CI run.
- Next check hosted tests on this revision, finish the public installation and usage guides, and verify the release, attestation and automatic upgrade using disposable prefixes. No personal account checks.

## 2026-12-20 · Provider boundaries

- Hosted verification passed for the reading and Aside changes. A new PTY authenticated a fixture once and reused the grant for two requests. Reproduced and fixed project runtime discovery and a model-free resume calling a previously selected model. [Decision](adr/0006-provider-scope.md). All 35 local tests passed, audit clean.
- Remaining release gate is the public user guide, then a main run, tag run, independent download and fresh install, followed by an opt-in upgrade from a disposable older version.

## 2026-12-20 · Release candidate 0.1.0

- [Korean guide](guide.md), [English guide](english.md), security reporting and contribution instructions prepared. Private vulnerability reporting is enabled for this public repository. Kept only original Ata screens from disposable data in the repository.
- Retested Korean, English, writing, verification and web lookups with an offline model. Improved the default profile, topic filtering, direct URL prompts, evidence on synthesis failures and the 0.1 example disposal notice. [Decision](adr/0007-topic-evidence.md). The offline model server is stopped.
- 37 tests passed locally. Lint, production audit, internal documentation targets and a clean packed smoke install passed. Next verify the exact main revision, push tag `v0.1.0`, verify the hosted archive and exercise installation, the daily check and an actual upgrade in temp prefixes.

## 2026-12-20 · Published 0.1.0

- [Public release](https://github.com/GoBeromsu/ata/releases/tag/v0.1.0) passed its matrix, attestation, anonymous download, clean installation and actual automatic update from an isolated version fixture. [Evidence](evaluation.md#public-010--2026-12-20).
- The installed package revealed an exact-title query over-ranking the first personal reflection and an empty command picker burying the most useful commands. Reproduce both in regression tests, release a patch and test a real public release-to-release upgrade.

## 2026-12-20 · Patch candidate 0.1.1

- Reproduced both 0.1.0 findings. Applied the [existing search and autocomplete controls](adr/0008-passage-and-picker.md). All 38 local tests and the compiled PTY check passed.
- Next run the hosted matrix for this revision and the release tag. Compare the attested archive to the local build, check a clean install and upgrade both 0.1.0 prefixes with precomputed hashes.

## 2026-12-20 · Released and verified 0.1.1

- [Public release](https://github.com/GoBeromsu/ata/releases/tag/v0.1.1) from `465a092` passed the [tag matrix and publication](https://github.com/GoBeromsu/ata/actions/runs/50597906562). Verified the attested bytes, public clean install, Korean and English PTYs, MCP client and real manual and automatic upgrades from 0.1.0. [Results and limits](evaluation.md).
- Added a regression test for profile edits and approved memory in fresh CLI requests. All 39 tests, Biome, build and production audit passed locally. The tagged package and main have the same application code. The public release is ready to use.
- To resume development, follow [CONTRIBUTING](../CONTRIBUTING.md). Keep the Senpi SDK, TUI and PTY pinned together and repeat the policy probes before changing them. Live paid accounts, browser sessions and personal notes were deliberately excluded. No further release is pending.

## 2026-12-20 · Ataraxia 0.2.0 candidate

- Updated the public name, added the long executable name and removed the temporary sample workflow. Start in an ordinary folder with English controls and multilingual questions. [Folder and model scope](adr/0009-folder-and-interface.md), [Bun recheck](adr/0010-bun-recheck.md), [shell](adr/0011-cli-conventions.md) and [search](adr/0012-question-terms.md).
- [49 tests, package and PTY results](evaluation.md#ataraxia-020-candidate--2026-12-20) passed locally. Updated the English and Korean guides and replaced the screenshots with local fixture runs.
- Next verify the main and tag matrices, check the public release attestation and file contents, install from the public URL and exercise upgrade paths from 0.1.1. Keep original notes and provider credentials out of all experiments.

## 2026-12-20 · Published 0.2.0

- Verified the [public release](https://github.com/GoBeromsu/ata/releases/tag/v0.2.0) locally after the main and tag matrices passed. [Install, upgrade, MCP and terminal evidence](evaluation.md#public-020--2026-12-20).
- The next priority is conversation as the primary interface. The 0.2.0 terminal treats ordinary questions as independent searches. Investigate Senpi's session, authentication, side question and selector APIs before changing the surface. Keep Markdown retrieval available on demand, credentials in the SDK and all development on synthetic notes.
