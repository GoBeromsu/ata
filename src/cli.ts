#!/usr/bin/env node
import { version } from "./version.ts";

// Both global commands are executed during installation verification. A plain
// version probe needs neither the vault nor the command tree.
if (
  !process.versions.bun &&
  Number(process.versions.node.split(".")[0]) >= 24 &&
  process.argv.length === 3 &&
  ["-v", "-V", "--version"].includes(process.argv[2] ?? "")
) {
  process.stdout.write(`${version}\n`);
} else {
  await import("./cli-main.ts");
}
