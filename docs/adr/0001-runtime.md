# 0001 · Embed upstream Pi with TypeScript on Node 24

Superseded on 2026-12-20 by [0003](0003-runtime-ownership.md) for runtime choice. The Node networking decision stands. See [source identities](../research/prior-art.md) and [probe results](../evaluation.md). Both candidates can satisfy the core agent requirement. No fork or new agent runtime is justified.

| Requirement | Senpi 2026.12.20-2 | Pi 1.10.0 |
| --- | --- | --- |
| Auth and plans | [Native accounts, OAuth, environment keys and providers](https://github.com/code-yeongyu/senpi/blob/0a10ec381fb8e6547609d93f38106d22aae849c4/packages/coding-agent/docs/providers.md) | [Native auth, supported subscriptions](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/docs/subscriptions.md), `pi auth login`, provider refresh and credential store |
| Cache, usage, compaction | Provider handling, warm/affinity settings, CJK estimate fixes | Provider-specific transforms, usage counters and native compaction. Keep prefix stable. No warming calls needed |
| Sessions and orchestration | SessionManager, RPC host and worker lifecycle, goal wakes and fallback policies | SessionManager JSONL, in-process AgentSession, event stream, abort and queued prompts. No core subagent policy |
| Extension surface | [SDK](https://github.com/code-yeongyu/senpi/blob/0a10ec381fb8e6547609d93f38106d22aae849c4/packages/coding-agent/src/core/sdk.ts), hooks, custom tools, built-in MCP client | [Explicit resource loader](https://github.com/earendil-works/pi/blob/v1.10.0/packages/coding-agent/examples/sdk/12-full-control.ts), custom tools, Pi TUI, optional MCP client |
| Continuation | [Goal integration and held wake policy](https://github.com/code-yeongyu/senpi/blob/0a10ec381fb8e6547609d93f38106d22aae849c4/packages/coding-agent/docs/extensions.md) | Explicit continuation and resume suit short tasks. No background goal driver needed |
| Cost of adopting | MIT, downstream fork, many extra integrations and host lifecycle choices, 203 installed packages in probe | MIT, upstream, 120 installed packages in probe. Pin the SDK and test actual artifact on upgrade |
| Compatibility | Bun-first, Node 24 supported. Imports in some SDK examples use upstream names | Node 22.19+ upstream minimum, Bun also passed the SDK probe. Use Node 24 for the network boundary |

Both SDKs support the allowlist and persistence probes. Select the smaller upstream dependency graph. Use the installed Pi CLI implementation for sign-in so a local `pi` alias pointing to a different distribution cannot select the wrong account. Keep the provider-specific Google AI Ultra client reserved for Pi itself. Provider terms and plan availability still apply.

The maintained DNS-aware [request-filtering-agent](https://github.com/azu/request-filtering-agent) uses Node HTTP agent hooks. In an isolated HTTP fixture these hooks blocked both loopback requests on Node, while Bun 1.4.2 reached the fixture twice. Building a custom resolver or maintaining a second network path to accommodate Bun would add risk. Ship Node 24 with TypeScript, one npm lock and no install scripts. Re-evaluate Bun when the same network tests pass there.
