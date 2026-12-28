import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { privateBytes, privateFolder } from "./capture-state.ts";
import { templateName, type Workspace } from "./config.ts";
import { withChatScope } from "./context.ts";
import { loadProject, openProject, type ProjectRequest } from "./project.ts";
import { exclusive, relativeName, replaceOwned, statIfPresent, UserError } from "./safety.ts";
import { withScope } from "./scope.ts";

export const grantName = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,48}$/)
  .refine((k) => !Object.hasOwn(Object.prototype, k));
const path = z.string().refine(relativeName);
const project = z.string().min(1).max(80).optional();
const host = z
  .strictObject({
    allow: z.array(path).min(1).max(200).optional(),
    exclude: z.array(path).max(400).default([]),
    project,
  })
  .refine((h) => h.allow || h.project, "Name the folders or the project this host may read");
const client = z.strictObject({
  command: z.string().min(1).max(4096),
  args: z.array(z.string().max(4096)).max(40).default([]),
  // Nothing is callable until a tool is named here.
  tools: z
    .array(z.string().regex(/^[\w./-]{1,128}$/))
    .max(40)
    .default([]),
  project,
});
// Other sections of policy.json, such as capture, belong to their own modules.
const permissions = z.object({
  version: z.literal(1),
  hosts: z.record(grantName, host).default({}),
  clients: z.record(grantName, client).default({}),
  skills: z.record(templateName, z.string().regex(/^[a-f0-9]{64}$/)).default({}),
});
export type Permissions = z.infer<typeof permissions>;
export type HostGrant = z.input<typeof host>;
export type ClientGrant = z.input<typeof client>;

const MAX_POLICY = 262_144;
const file = "policy.json";

function decode(bytes: Buffer) {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    raw = undefined;
  }
  const parsed = permissions.safeParse(raw);
  if (!parsed.success) throw new UserError("Permissions are unreadable. Check policy.json.");
  return { raw: raw as Record<string, unknown>, data: parsed.data };
}

// Each call sees the settings on disk now, so an open connection notices a revoked grant.
export async function permissionReader(ws: Workspace): Promise<() => Permissions> {
  const target = join(await privateFolder(ws), file);
  let seen: string | undefined;
  let current: Permissions;
  return () => {
    const info = lstatSync(target, { bigint: true, throwIfNoEntry: false });
    if (!info) return { version: 1, hosts: {}, clients: {}, skills: {} };
    if (!info.isFile() || info.nlink !== 1n || info.mode & 0o077n || info.size > MAX_POLICY)
      throw new UserError("Expected a private policy.json without links.");
    const stamp = `${info.dev}:${info.ino}:${info.ctimeNs}:${info.size}`;
    if (stamp !== seen) {
      current = decode(readFileSync(target)).data;
      seen = stamp;
    }
    return current;
  };
}

export async function readPermissions(ws: Workspace) {
  return (await permissionReader(ws))();
}

export async function changePermissions(
  ws: Workspace,
  edit: (current: Permissions) => Partial<Omit<Permissions, "version">>,
) {
  const target = join(await privateFolder(ws), file);
  await exclusive(target, async () => {
    const { raw, data } = (await statIfPresent(target))
      ? decode(await privateBytes(target, MAX_POLICY))
      : decode(Buffer.from('{"version":1}'));
    const bytes = Buffer.from(`${JSON.stringify({ ...raw, ...edit(data) }, null, 2)}\n`);
    if (bytes.length > MAX_POLICY) throw new UserError("Permissions are too large.");
    decode(bytes);
    await replaceOwned(target, bytes.toString("utf8"));
  });
}

export const entry = <T>(rows: Record<string, T>, name: string) =>
  Object.hasOwn(rows, name) ? rows[name] : undefined;

export function without<T>(rows: Record<string, T>, name: string) {
  if (!Object.hasOwn(rows, name)) throw new UserError("No such grant.");
  const { [name]: _, ...rest } = rows;
  return rest;
}

export function checkedGrant<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const field = parsed.error.issues[0]?.path.join(".");
  throw new UserError(`Invalid grant${field ? ` ${field}` : ""}.`);
}

export const checkedClient = (input: ClientGrant) => checkedGrant(client, input);

// Replacing a grant narrows open connections at once. Wider access needs a new connection.
export async function grantHost(ws: Workspace, name: string, input: HostGrant) {
  const id = checkedGrant(grantName, name);
  const grant = checkedGrant(host, input);
  for (const allowed of grant.allow ?? [])
    if (!(await statIfPresent(join(ws.vault, allowed))))
      throw new UserError("Choose folders or notes that exist in the vault.");
  if (grant.project) grant.project = (await loadProject(ws, grant.project)).name;
  await changePermissions(ws, ({ hosts }) => ({ hosts: { ...hosts, [id]: grant } }));
}

export const revokeHost = (ws: Workspace, name: string) =>
  changePermissions(ws, ({ hosts }) => ({ hosts: without(hosts, name) }));

export type Access = {
  // Use for search, read, graph, chat and MCP.
  readonly ws: Workspace;
  readonly project?: ProjectRequest;
  // Throws once the host grant is gone. Note rules are enforced by ws itself.
  readonly check: () => void;
};

// The one entry for a selected host or project. With neither, the workspace is unchanged.
export async function openAccess(
  base: Workspace,
  request: { host?: string; project?: string } = {},
): Promise<Access> {
  const { host: name } = request;
  if (name === undefined && request.project === undefined) return { ws: base, check() {} };
  const read = name === undefined ? undefined : await permissionReader(base);
  const opening = read && name !== undefined ? entry(read().hosts, name) : undefined;
  if (name !== undefined && !opening) throw new UserError("Unknown host. Grant it access first.");
  const chosen = request.project ?? opening?.project;
  const opened = chosen === undefined ? undefined : await openProject(base, chosen);
  if (opening?.project && opened?.project.name !== opening.project)
    throw new UserError("This host is limited to another project.");

  const current = () => {
    if (!read || name === undefined) return;
    try {
      const grant = entry(read().hosts, name);
      return grant?.project === opening?.project ? grant : undefined;
    } catch {
      // Unreadable settings grant nothing.
      return;
    }
  };
  const bind = (ws: Workspace) =>
    opening
      ? withScope(withScope(ws, { host: opening }), () => ({ host: current() ?? { allow: [] } }))
      : ws;
  // Turns are rechecked note by note, so narrowing a project keeps unrelated history usable.
  const identity = JSON.stringify([opened?.project.name, name]);
  const ws = withChatScope(bind(opened?.ws ?? base), () => ({ project: identity, revision: "1" }));
  return {
    ws,
    project: opened && { project: opened.project, ws, styles: bind(opened.styles) },
    check() {
      if (opening && !current())
        throw new UserError("Access for this host was revoked. Grant it again before retrying.");
    },
  };
}
