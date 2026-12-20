import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { clean, redact, UserError } from "./safety.ts";

export const asideDocs = "https://docs.aside.com/help/developers";
const sessionId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const response = z.object({
  session: z.object({ id: sessionId }),
  outcome: z.enum(["completed", "failed", "timed_out"]),
  answer: z.string().nullish(),
});
const stopped = "Stopped waiting. The Aside task may still be running. Check Aside before retrying.";
const invalid =
  "Use /aside <prompt> or /aside exec --session <id> <prompt>. Manage accounts and permissions in Aside.";

function request(input: string) {
  if (!input || /^(?:help|--help|-h)$/i.test(input)) return;
  const raw = input.replace(/^exec(?:\s+|$)/i, "");
  const resume = /^(?:--session|session resume)\s+(\S+)\s+([\s\S]+)$/.exec(raw);
  const id = resume?.[1];
  const prompt = (resume?.[2] ?? raw).trim();
  if (
    !prompt ||
    (id && !sessionId.safeParse(id).success) ||
    prompt.startsWith("-") ||
    /^(account|host|login|logout|settings|update|session|repl|mcp|secret)(\s|$)/i.test(prompt)
  )
    throw new UserError(invalid);
  if (prompt.length > 4000 || clean(prompt) !== prompt || redact(prompt) !== prompt)
    throw new UserError("Enter an Aside request without credentials (up to 4000 characters).");
  return { id, prompt };
}

async function executable(home: string) {
  for (const file of [
    join(home, ".local/bin/aside"),
    join(home, ".aside/cli/Aside CLI.app/Contents/MacOS/aside"),
  ]) {
    if (
      await access(file, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
  // execFile resolves PATH. Exclude empty and relative entries, including the current directory.
  return "aside";
}

export type AsideResult =
  | { kind: "status"; version?: string }
  | { kind: "answer"; text: string; id: string }
  | { kind: "unfinished"; id: string };

// Called only from the user's composer. There is no workspace, model or MCP capability here.
export async function aside(input: string, signal: AbortSignal, seconds: number): Promise<AsideResult> {
  const job = request(input.trim());
  const home = homedir();
  const file = await executable(home);
  const cwd = await mkdtemp(join(tmpdir(), "ata-aside-"));
  const args = job
    ? [
        ...(job.id ? ["session", "resume", job.id] : ["exec", "--permission", "guard"]),
        "--host",
        "local",
        "--json",
        "--timeout",
        `${Math.max(1, seconds - 2)}s`,
        "--",
        job.prompt,
      ]
    : ["--version"];
  try {
    signal.throwIfAborted();
    const running = promisify(execFile)(file, args, {
      cwd,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 512 * 1024,
      timeout: job ? seconds * 1000 : 5000,
      killSignal: "SIGKILL",
      env: {
        HOME: home,
        PATH: (process.env.PATH ?? "/usr/bin:/bin").split(delimiter).filter(isAbsolute).join(delimiter),
        TMPDIR: tmpdir(),
        LANG: process.env.LANG ?? "en_US.UTF-8",
        NO_COLOR: "1",
      },
    });
    running.child.stdin?.end();
    // Settle on execFile's close callback even when Esc arrives. Never replay an uncertain task.
    const stop = () => running.child.kill("SIGKILL");
    signal.addEventListener("abort", stop, { once: true });
    let output: string;
    let success = true;
    try {
      output = (await running).stdout;
    } catch (error) {
      const failure = error as { code?: string | number; killed?: boolean; stdout?: string };
      if (signal.aborted || failure.killed)
        throw new UserError(job ? stopped : "Aside status check stopped.");
      if (failure.code === "ENOENT") return { kind: "status" };
      success = false;
      output = failure.stdout ?? "";
    } finally {
      signal.removeEventListener("abort", stop);
    }
    if (!job) {
      const version = clean(output).trim();
      if (!success || !/^(?:aside\s+)?v?\d[\w.+-]{0,60}$/i.test(version))
        throw new UserError("Could not verify the local Aside CLI version.");
      return { kind: "status", version };
    }
    const parsed = response.safeParse(parseOutput(output));
    if (!parsed.success)
      throw new UserError("No verified response from Aside. Check the local app before retrying.");
    const { outcome, answer, session } = parsed.data;
    if (job.id && session.id !== job.id)
      throw new UserError("Aside returned a different session. Check the local app.");
    if (outcome === "timed_out") return { kind: "unfinished", id: session.id };
    if (!success || outcome !== "completed" || !answer?.trim())
      throw new UserError(
        "Aside could not complete this request. Check the local app and its permissions.",
      );
    return { kind: "answer", text: redact(answer.trim()), id: session.id };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function parseOutput(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}
