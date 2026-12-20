# 0010 · Recheck Bun for Ataraxia

Decision on 2026-12-20. Keep TypeScript on Node for this release. The deciding constraint in [0001](0001-runtime.md) was whether a network policy runs at connection time. Timing, a successful HTTP response and support for TypeScript are independent questions.

## What the other CLIs do

- [GJC's build](https://github.com/Yeachan-Heo/gajae-code/blob/227c77527b18aa21c30dbd0da13706f59c3a0f98/packages/coding-agent/scripts/build-binary.ts) stages native modules, runs the Bun compilation step and signs on macOS. Its [prebuilt distribution](https://github.com/Yeachan-Heo/gajae-code/blob/227c77527b18aa21c30dbd0da13706f59c3a0f98/README.md#L71) lets end users run GJC without installing Bun.
- [OmO's build](https://github.com/code-yeongyu/oh-my-openagent/blob/72ffec44f422d846720a672c3e9d9fc50096e6c4/script/build-omo-native.ts) runs Bun for Senpi payloads and runtime bundles. It also uses [Bun.build targeting Node](https://github.com/code-yeongyu/oh-my-openagent/blob/72ffec44f422d846720a672c3e9d9fc50096e6c4/script/build-cli-node.ts). The [install instructions](https://github.com/code-yeongyu/oh-my-openagent/blob/72ffec44f422d846720a672c3e9d9fc50096e6c4/README.md#L41-L52) offer a native command and a choice of package managers.

These sources establish concrete uses and distribution benefits. They do not establish why either project's authors originally chose Bun. Shipping one command without a runtime prerequisite is attractive. Moving to native bundles would also put OS targets, signing and the lifecycle of the extraction worker on the release path.

## Small experiments on macOS arm64

Using the published 0.1.1 `config.js` and `vault.js` directly in fresh processes, one small Korean note and one query, alternate tools for 12 pairs and discard the first pair. Check for the expected answer every time. The medians of 11 timed runs including startup were 56 ms on Bun 1.4.2 and 103 ms on Node 24.24.0, then 54 ms on Bun 1.5.0 and 99 ms on Node. Both Bun versions also extracted the example article in a Piscina worker. This measures a small local lookup, not time to first token or full terminal startup.

A private loopback fixture counted connections from the HTTP library to a literal loopback address and `localhost`. A separate GET to `https://example.org/` was the public control. This tests the transport directly, without the application's custom-port or runtime guard.

| Component | Node 24.24.0 | Bun 1.4.2 and 1.5.0 |
| --- | --- | --- |
| [request-filtering-agent](https://github.com/azu/request-filtering-agent) 3.3.1 with node-fetch 3.3.2 | 0 fixture hits, public result 200 | 2 fixture hits on each, public result 200 |
| [guarded-fetch](https://github.com/vercel-labs/guarded-fetch) 0.3.0 | 0 hits, public 200 | 0 hits, public 200 |
| [ssrf-guard](https://github.com/jonathanong/ssrf-guard) 2.2.0 | 0 hits, public 200 | 0 hits, public control failed at dispatcher close |

The second tool passes that surface test. Its second layer also depends on an Undici dispatcher's connect-time lookup. Supplied an Undici Agent with a lookup callback that always reports a test cancellation. Checked both an Undici request to the local fixture and a guarded request to the public example using that dispatcher. Node invoked the callback for both and stopped before either request completed. Neither Bun version invoked it and both requests returned 200. This does not establish that every Bun transport has the same limitation. It rules out relying on this contract in the combinations tested.

Use the maintained filtering path. No custom DNS, proxy, second network stack, runtime fork or Node subprocess for Bun. Reconsider after a supported transport passes both the connection-time and public controls, then recheck redirects, cancellation, credentials, scope and clean installation. The faster local start warrants revisiting it.
