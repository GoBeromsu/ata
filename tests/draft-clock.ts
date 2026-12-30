import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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
    const epoch=Date.now();
    Date.now=()=>epoch+Number(readFileSync(${JSON.stringify(path)},"utf8"));
  `,
  );
  return { at, node: ["--import", pathToFileURL(preload).href] };
}
