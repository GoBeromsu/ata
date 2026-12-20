# Evaluation

## Runtime probes · 2026-12-20 UTC

macOS arm64. In independent empty directories install either `@code-yeongyu/senpi@2026.12.20-2` or `@earendil-works/pi-coding-agent@1.10.0` with `bun add --exact --ignore-scripts`. Copy [probe-runtime.mjs](../scripts/probe-runtime.mjs) to each, run `env -i HOME="$PWD" PATH="$PATH" node probe-runtime.mjs pi` (or `senpi`), then repeat with Bun 1.4.2.

| Candidate | Packages / allocated size here | Bun 1.4.2 | Node 24.24.0 |
| --- | --- | --- | --- |
| Senpi | 203 / 648 MiB | pass | pass |
| Upstream Pi | 120 / 164 MiB | pass | pass |

All four runs allowed only the fixture evidence tool, exposed session stats, aborted an idle session and recovered a user message and custom marker under the same ID. A custom marker alone did **not** flush a file for either runtime. The harness uses a disposable key override and makes no inference call. Size depends on platform and package-manager storage.

A separate IPv4 HTTP fixture tried `127.0.0.1` and `localhost` through `node-fetch@3.3.2` and `request-filtering-agent@3.3.1`. Node blocked both before the server handler. Bun reached it twice. Both extracted a Korean paragraph from a LinkeDOM document using Defuddle 0.19.13 with asynchronous fallback disabled.
