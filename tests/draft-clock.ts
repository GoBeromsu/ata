import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Ordinary PTY scenarios model a person reading before each submission.
// A single write (including a double Enter) never advances time twice.
// Timing-sensitive cases supply their own manual clock instead.
export const readingTime = [
  "--import",
  `data:text/javascript,${encodeURIComponent(`
    const real = process.uptime;
    let elapsed = 0;
    process.uptime = () => real() + elapsed;
    process.stdin.once("resume", () => {
      process.stdin.prependListener("data", chunk => {
        if (String(chunk).includes("\\r") || String(chunk).includes("\\x13")) elapsed += 0.5;
      });
    });
  `)}`,
];

// Only the child sees this clock. The PTY's own deadlines stay real.
export async function draftClock(root: string) {
  const preload = join(root, "draft-clock.mjs");
  const path = join(root, "now");
  const at = (ms: number) => writeFile(path, String(ms));
  await at(0);
  await writeFile(
    preload,
    `
    import {readFileSync} from "node:fs";
    process.uptime=()=>Number(readFileSync(${JSON.stringify(path)},"utf8"))/1000;
  `,
  );
  return { at, node: ["--import", pathToFileURL(preload).href] };
}
