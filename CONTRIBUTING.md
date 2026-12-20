# Contributing to Ata

Start with [the mission](docs/vision.md), [the ownership boundary](docs/architecture.md) and [the latest checkpoint](docs/progress.md). For a proposed component, identify a maintained solution, reproduce its gap and record the smallest necessary change under [docs/adr](docs/adr/). Keep agent capabilities scoped and preserve source bytes. For security issues, use [private reporting](SECURITY.md).

## Development

Use Node.js 24.15+ with npm on macOS or Linux. This is a TypeScript project. Tests use disposable files, localhost fixtures and real pseudo-terminals.

```sh
npm ci --ignore-scripts
npm run lint
npm run verify
node dist/cli.js demo
npm audit --omit=dev --audit-level=high
```

For manual tests outside the demo, isolate both the profile and provider store. Use a shell dedicated to the exercise.

```sh
work="$(mktemp -d)"
export HOME="$work" ATA_HOME="$work/profile" SENPI_CODING_AGENT_DIR="$work/senpi"
export PI_CODING_AGENT_DIR="$work/pi" ATA_NO_UPDATE=1
node dist/cli.js init "$work/notes"
node dist/cli.js capture "Recall" --text "A week later, the mean score was 84 percent."
node dist/cli.js --local ask "What was the mean score?"
node dist/cli.js --lang en
```

Do not use a personal vault or real account for development. Remove only the temporary directory you created when done. Review `git diff` and test a packed install with `node scripts/smoke.mjs "$(npm pack --silent)"`. Run `npm run format` on changed code. Keep the shrinkwrap in sync. Document behavior changes, experiments and limitations.

Use [the runtime probes](docs/evaluation.md) when changing Senpi. Pin the SDK, TUI and PTY to the same build. Check native login, actual tool schemas, abort and resume, retries, pre-call records, terminal width, usage and a clean package install. A new SDK release alone is no reason to update.

## Releasing

The [workflow](.github/workflows/release.yml) tests pull requests, main and version tags. Only the release job on a tag gets write permissions. It publishes to GitHub Releases without npm registry credentials.

1. Choose a stable version and use `npm version X.Y.Z --no-git-tag-version`. Check the package and shrinkwrap. Review changes and release notes. Run the development checks and isolated install.
2. Land the reviewed version on main. Verify the commit's complete CI matrix and a clean checkout.
3. Tag that exact commit with `git tag -a vX.Y.Z -m "Ata X.Y.Z"` and push that tag. Inspect the tag workflow. It packages from verified sources, records a SHA-256 digest, attests the tested Linux/Node 24 artifact and publishes the archive and checksum together.
4. In a new directory use `gh release download vX.Y.Z --repo GoBeromsu/ata`, `shasum -a 256 -c SHA256SUMS` and `gh attestation verify ata.tgz --repo GoBeromsu/ata`. Install the downloaded tarball under a temporary npm prefix, then exercise the demo, CLI, package worker and update checks. Record the results and link the workflow run.
5. Correct a broken public build with a new patch version. Keep previously published version tags and files stable. Users can disable automatic updates and reinstall a specific verified tag.
