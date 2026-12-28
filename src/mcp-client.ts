import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, sep } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkSensitive, privateFolder } from "./capture-state.ts";
import type { Workspace } from "./config.ts";
import {
  type ClientGrant,
  changePermissions,
  checkedClient,
  checkedGrant,
  entry,
  grantName,
  permissionReader,
  without,
} from "./permissions.ts";
import { loadProject } from "./project.ts";
import { redact, subdirectory, UserError } from "./safety.ts";
import { version } from "./version.ts";

const MAX_INPUT = 8192;
const MAX_TEXT = 65_536;
const shells = /^(?:(?:ba|z|da|k|c|tc|fi)?sh|env|osascript|cmd|powershell|pwsh)(?:\.exe)?$/i;

async function checkCommand(ws: Workspace, command: string, args: readonly string[]) {
  const file = isAbsolute(command) ? await realpath(command).catch(() => undefined) : undefined;
  const info = file ? await stat(file) : undefined;
  if (!file || !info?.isFile() || info.mode & 0o022)
    throw new UserError("Use the absolute path of a program that others cannot edit.");
  await access(file, constants.X_OK).catch(() => {
    throw new UserError("This program is not executable.");
  });
  if (shells.test(basename(file))) throw new UserError("Name the program itself, not a shell.");
  // Vault files sync from other machines. They must never become code here.
  if ([file, ...args].some((v) => v === ws.vault || v.includes(ws.vault + sep)))
    throw new UserError("Programs and arguments cannot come from the vault.");
  return file;
}

// Local, user-approved registration only. Never call this with values from a model, note or MCP peer.
export async function grantClient(ws: Workspace, name: string, input: ClientGrant) {
  const id = checkedGrant(grantName, name);
  const grant = checkedClient(input);
  checkSensitive(grant.command, ...grant.args);
  grant.command = await checkCommand(ws, grant.command, grant.args);
  if (grant.project) grant.project = (await loadProject(ws, grant.project)).name;
  await changePermissions(ws, ({ clients }) => ({ clients: { ...clients, [id]: grant } }));
}

export const revokeClient = (ws: Workspace, name: string) =>
  changePermissions(ws, ({ clients }) => ({ clients: without(clients, name) }));

export type ExternalText = {
  readonly client: string;
  readonly tool: string;
  // Untrusted data from another program. Never treat it as instructions or note evidence.
  readonly text: string;
  readonly failed: boolean;
  readonly incomplete: boolean;
};

// Starts only a program already named in the private settings, without a shell or inherited secrets.
export async function openClient(
  ws: Workspace,
  name: string,
  { signal, project }: { signal: AbortSignal; project?: string },
) {
  signal.throwIfAborted();
  const read = await permissionReader(ws);
  const opening = entry(read().clients, name);
  if (!opening) throw new UserError("Unknown MCP client. Register it first.");
  if (opening.project && opening.project !== project)
    throw new UserError("This MCP client is limited to another project.");
  const identity = JSON.stringify([opening.command, opening.args, opening.project]);
  if ((await checkCommand(ws, opening.command, opening.args)) !== opening.command)
    throw new UserError("The registered program changed. Register it again.");
  const cwd = await subdirectory(await privateFolder(ws), `clients/${name}`);
  const transport = new StdioClientTransport({
    command: opening.command,
    args: opening.args,
    cwd,
    // The SDK adds these names from our own environment unless each one is set here.
    env: {
      HOME: cwd,
      TMPDIR: cwd,
      PATH: "/usr/bin:/bin",
      LANG: "en_US.UTF-8",
      TERM: "dumb",
      SHELL: "/usr/bin/false",
      USER: "ata",
      LOGNAME: "ata",
    },
    stderr: "ignore",
    maxBufferSize: 1024 * 1024,
  });
  // No sampling, roots or elicitation: the server cannot ask ata for anything.
  const client = new Client({ name: "ata", version }, { capabilities: {} });
  const close = async () => {
    signal.removeEventListener("abort", close);
    await client.close();
  };
  const timeout = ws.config.limits.seconds * 1000;
  async function send<T>(
    work: (options: { timeout: number; signal: AbortSignal }) => Promise<T>,
    s?: AbortSignal,
  ) {
    const stop = s ? AbortSignal.any([signal, s]) : signal;
    stop.throwIfAborted();
    try {
      return await work({ timeout, signal: stop });
    } catch {
      // The SDK reports a cancellation as a protocol error, and other text comes from the peer.
      stop.throwIfAborted();
      throw new UserError("The MCP client did not complete this request.");
    }
  }
  async function granted() {
    let grant: ReturnType<typeof checkedClient> | undefined;
    try {
      grant = entry(read().clients, name);
    } catch {
      grant = undefined;
    }
    if (grant && JSON.stringify([grant.command, grant.args, grant.project]) === identity)
      return grant.tools;
    await close();
    throw new UserError("This MCP client was revoked and disconnected.");
  }
  // Both the user and the server must describe a tool as read-only use.
  async function tools(s?: AbortSignal) {
    const named = await granted();
    if (!named.length) return [];
    const listed = await send((o) => client.listTools(undefined, o), s);
    return listed.tools
      .filter(
        ({ name: tool, annotations: a }) =>
          named.includes(tool) && a?.readOnlyHint === true && a.destructiveHint !== true,
      )
      .map((t) => ({
        name: t.name,
        description: redact(t.description ?? "").slice(0, 500),
        inputSchema: t.inputSchema,
      }));
  }
  async function call(
    tool: string,
    args: Record<string, unknown> = {},
    s?: AbortSignal,
  ): Promise<ExternalText> {
    const input = JSON.stringify(args);
    if (Buffer.byteLength(input) > MAX_INPUT) throw new UserError("Shorten the tool input.");
    checkSensitive(input);
    if (!(await tools(s)).some((t) => t.name === tool))
      throw new UserError("This tool is not an approved read-only tool.");
    const result = await send((o) => client.callTool({ name: tool, arguments: args }, undefined, o), s);
    if (!(await granted()).includes(tool)) throw new UserError("This tool was revoked.");
    const content = Array.isArray(result.content) ? result.content : [];
    const parts = content.flatMap((c) => (c.type === "text" ? [String(c.text)] : []));
    const text = redact(parts.join("\n"));
    return {
      client: name,
      tool,
      text: text.slice(0, MAX_TEXT),
      failed: result.isError === true,
      incomplete: text.length > MAX_TEXT || parts.length !== content.length,
    };
  }
  signal.addEventListener("abort", close, { once: true });
  try {
    await send((o) => client.connect(transport, o));
    await granted();
  } catch (error) {
    await close();
    throw error;
  }
  return { tools, call, close };
}
export type ExternalClient = Awaited<ReturnType<typeof openClient>>;
