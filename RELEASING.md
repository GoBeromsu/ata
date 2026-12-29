# Releasing

One workflow, [`ci.yml`](.github/workflows/ci.yml), tests every change and publishes every release.

```
metadata → package (build once, seal) → verify (3 platforms, same bytes) → CI gate
                                                                             ├─ pull request, branch push, rehearsal: stop
                                                                             ├─ vX.Y.Z tag: approve → attest → publish
                                                                             └─ nightly:              attest → publish
```

## Branches

- `main` is the release line. Stable tags must point at a commit on `main`.
- `dev`, when it exists, collects feature pull requests between releases. Merge it into `main` to release; the release script then opens the pull request that brings `main` back into `dev`.

## Stable release

From a clean `main` that matches `origin/main`:

```sh
npm run release -- 0.6.0
```

The script bumps both manifests, runs lint and the full tests, commits, tags, pushes `main` and the tag atomically, and follows the run until the release is public. If the push is rejected, nothing is public: delete the local tag and commit, then start again.

`ata update` and the README install link both follow `releases/latest`, so publication ends by downloading the release and comparing it with the tested bytes.

Never move or reuse a pushed tag. If a run fails for an outside reason, rerun its failed jobs. If the code is at fault, fix it and release the next patch version.

## Nightly

At 04:23 UTC the workflow publishes `main` as a prerelease such as `0.6.1-nightly.20261229122000.g0123456789ab`, unless that commit already has a release. `ata update` ignores prereleases. To publish one now:

```sh
gh workflow run ci.yml --ref dev -f mode=nightly
```

`-f mode=rehearsal` runs everything up to the gate and publishes nothing. The sealed package stays on the run as the `release` artifact.

## Credentials

There are no stored secrets. Only `attest` and `publish` can write, and neither checks out or runs repository code; `tests/release.test.ts` fails if that changes. Check a download with:

```sh
gh attestation verify ata.tgz --repo GoBeromsu/ata
```

## Repository settings

The workflow cannot set these itself:

- Environment `release`: required reviewers, and deployment limited to `v*` tags. Without reviewers, approval passes immediately.
- Rules for `main` and `dev`: require the `CI gate` check. The release script pushes to `main` directly, so whoever releases needs bypass on `main`.
- Rule for `v*` tags: block updates and deletions.
