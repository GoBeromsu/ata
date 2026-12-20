# Security

Please use [private vulnerability reporting](https://github.com/GoBeromsu/ata/security/advisories/new) for suspected security problems. Include a minimal reproduction with synthetic files, the Ataraxia and Node versions and the platform. Omit credentials, browser identifiers, personal paths, production logs, real note contents and screenshots of private data. General bugs with public sample material can go to [Issues](https://github.com/GoBeromsu/ata/issues).

The current stable release is the supported line during the 0.x series.

## Trust boundaries

- Control who can write the vault, profile, Senpi store, executable search path and installed package. Ataraxia assumes a single trusted OS user on a local filesystem. It does not provide a sandbox against a hostile local process changing files underneath it. Keep `ATA_HOME` outside the vault. Use independent profiles and trusted absolute Senpi directories for separate identities.
- Treat research results, Markdown and model output as untrusted. Inspect quotations and links. Never paste credentials, signed links or personal data into queries. Redaction covers common patterns only. Raw originals intentionally preserve the supplied bytes. Profile files and history are local files, with no additional encryption or automatic expiry.
- Selecting a provider can send your question, instructions and excerpts to it. The SDK handles credentials. The `--local` flag disables inference. `/research` and opening public links make network requests. If you need a network boundary, use OS controls as well.
- Only a deliberate `/aside` request can invoke the local browser CLI. The prompt is passed as a process argument. Its browser permissions, costs, actions and session retention are outside Ataraxia's control. Stopping the CLI wait may leave the browser session running.
- A foreground CLI can use the launch directory as its Markdown folder. Explicit targets, `ATA_VAULT` and saved selections take priority. A saved model applies to the saved folder. A new default clears its selection. The MCP server requires an explicit or saved folder.
- An MCP client can read all eligible Markdown in the selected vault. Use a small shared folder and only the grants required. Enabling public research allows external queries. The local approval file authorizes its exact content at server startup.
- Use [official release assets](https://github.com/GoBeromsu/ata/releases) and a trusted npm installation. Check the attestation before installing manually. Self-updates verify GitHub's SHA-256 and byte length. They trust the release account, GitHub, npm and the configured dependency registry. [Release policy](docs/adr/0004-releases.md).
