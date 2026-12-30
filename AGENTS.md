# AGENTS.md

Ataraxia (`ata`) is a conversational research agent for local Markdown folders.

## Commands

- `npm run verify` is the whole gate: lint, type check, build and tests.
- `npm run format` fixes style.
- Tests live in `tests/*.test.ts` and run with `npm test`.

## Changes

- Add one note in `changelog.d/<short-name>.md` for every change users will notice. Never edit `CHANGELOG.md`; the release script writes it.
- Write commit subjects as one plain sentence, with no `feat:` or `fix:` prefix.
- Open pull requests against `main`.
- Keep the four Senpi packages (`@code-yeongyu/senpi`, `@earendil-works/pi-ai`, `@earendil-works/pi-tui`, `@earendil-works/pi-pty`) on one version; bump them together.

## Releases

- Follow `RELEASING.md`.
- Never push a `v*` tag by hand: it skips the CI check and cannot be removed.

## Tooling

- Biome is the only formatter and linter, configured in `biome.json`, so style has one source.
- There are no git hooks; `npm run format` is explicit.
