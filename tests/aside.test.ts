import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { aside } from "../src/aside.ts";
import { fixture } from "./fixture.ts";

async function cli(t: TestContext) {
  const { root } = await fixture(t);
  const log = join(root, "calls");
  const bin = join(root, ".local/bin");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "aside"),
    `#!${process.execPath}
const fs=require("node:fs");
const args=process.argv.slice(2);
const prompt=args.at(-1);
fs.appendFileSync(process.env.HOME+"/calls", JSON.stringify({args, env:Object.keys(process.env),cwd:process.cwd(),pid:process.pid})+"\\n");
console.error("private diagnostics in stderr");
if(prompt==="--version")console.log("2.26.1218.1125");
else if(prompt==="wait")setInterval(()=>{},500);
else if(prompt==="invalid"){console.log("private text");process.exitCode=1}
else {
const timeout=prompt==="slow";
console.log(JSON.stringify({session:{id:"ses_42"},outcome:timeout?"timed_out":"completed",answer:"\\x1b[31m84%\\x1b[m token=private",error:"private diagnostics"}));
if(timeout)process.exitCode=1;
}
`,
    { mode: 0o700 },
  );
  return async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
}

test("Only explicit user requests call the local CLI with literal argv, Guard, private cwd and no inherited credentials", async (t) => {
  const calls = await cli(t);
  const { signal } = new AbortController();
  assert.deepEqual(await aside("", signal, 30), { kind: "status", version: "2.26.1218.1125" });
  const query = '현재 탭의 "결론" 요약 $(date) & 제목';
  assert.deepEqual(await aside(query, signal, 30), {
    kind: "answer",
    text: "84% token=[redacted]",
    id: "ses_42",
  });
  await aside("exec --session ses_42 이어 읽기", signal, 30);
  const [probe, first, next] = await calls();
  assert.deepEqual(probe.args, ["--version"]);
  assert.deepEqual(first.args, [
    "exec",
    "--permission",
    "guard",
    "--host",
    "local",
    "--json",
    "--timeout",
    "28s",
    "--",
    query,
  ]);
  assert.deepEqual(next.args, [
    "session",
    "resume",
    "ses_42",
    "--host",
    "local",
    "--json",
    "--timeout",
    "28s",
    "--",
    "이어 읽기",
  ]);
  assert.ok(!first.env.includes("ATA_HOME") && !first.env.includes("PI_CODING_AGENT_DIR"));
  await assert.rejects(access(first.cwd));
  for (const invalid of [
    "account list",
    "repl",
    "mcp",
    "--update",
    "exec --permission full-access x",
    "exec --session ../path x",
    "token=private",
  ]) {
    await assert.rejects(aside(invalid, signal, 30), /Use \/aside|credentials/);
  }
  assert.equal((await calls()).length, 3);
});

test("Aside timeout is distinct from failure. Neither causes a new attempt or discloses traces", async (t) => {
  const calls = await cli(t);
  const { signal } = new AbortController();
  assert.deepEqual(await aside("slow", signal, 30), { kind: "unfinished", id: "ses_42" });
  await assert.rejects(aside("invalid", signal, 30), /No verified response/);
  assert.equal((await calls()).length, 2);
});

test("Esc settles the owned CLI process, without assuming that the external browser stopped", async (t) => {
  const calls = await cli(t);
  const controller = new AbortController();
  const pending = aside("wait", controller.signal, 10);
  const verification = assert.rejects(pending, /may still be running/);
  let info: { pid: number; cwd: string } | undefined;
  for (let i = 0; i < 100 && !info; i++) {
    await wait(30);
    info = (await calls().catch(() => []))[0];
  }
  controller.abort();
  await verification;
  assert.ok(info);
  assert.throws(() => process.kill(info.pid, 0), { code: "ESRCH" });
  await assert.rejects(access(info.cwd));
  assert.equal((await calls()).length, 1);
});
