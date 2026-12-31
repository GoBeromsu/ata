import { join } from "node:path";
import { capture, textSource } from "./capture.ts";
import { checkSensitive } from "./capture-state.ts";
import { type Chat, restoreChat } from "./chat.ts";
import { sourceNumbers } from "./chat-references.ts";
import type { Workspace } from "./config.ts";
import { authorized, currentScope, replyText } from "./context.ts";
import { checkFidelity } from "./fidelity.ts";
import type { GitApproval } from "./history.ts";
import { openAccess } from "./permissions.ts";
import { capturePolicy, stampExecution } from "./policy.ts";
import { styleExamples } from "./project.ts";
import { hash, readBounded, UserError } from "./safety.ts";
import { noteStamp, requireNote } from "./scope.ts";
import { type Answer, composition } from "./tasks.ts";
import { type Evidence, MAX_NOTE } from "./vault.ts";

export type SaveSelection = Answer | { readonly chat: Chat; readonly turnId?: string };
export type SaveContext = { readonly project?: string; readonly signal?: AbortSignal };
type Reference = Omit<Evidence, "text">;
type Citation = Pick<Reference, "path" | "line" | "digest"> & { readonly id: number };
type Quote = Citation & { readonly text: string };
export type SavePreview = {
  readonly turnId: string;
  readonly userText: string;
  readonly interpretation: string;
  readonly quotes: readonly Quote[];
  readonly references: readonly Citation[];
  readonly plain: boolean;
  readonly partial: boolean;
  readonly status: "ready" | "unverified";
  readonly model?: string;
  readonly effort: string;
  readonly content: string;
  readonly digest: string;
};

function selected(chat: Chat, id = chat.turns.at(-1)?.turnId) {
  const matches = chat.turns.filter((t) => t.turnId === id);
  const turn = matches[0];
  if (!id || matches.length !== 1 || !turn || turn.reply.stopReason !== "stop")
    throw new UserError("Choose a completed turn with its original ID.");
  return turn;
}

async function original(ws: Workspace, input: SaveSelection, context: SaveContext) {
  const access = await openAccess(ws, { project: context.project });
  // Only the plain local workspace or the local openAccess binding. In particular,
  // a host binding must go through the separately approved MCP capture path.
  const bound = "chatScope" in ws;
  const project = currentScope(ws).project;
  if (bound && (!context.project || project !== currentScope(access.ws).project))
    throw new UserError("Select the original local project. Hosts require fixed approval.");
  if ("chat" in input) {
    const { chat, turnId } = input;
    const live = selected(chat, turnId);
    if (!chat.id || !chat.file || !authorized(ws, live) || (context.project && !("chatScope" in ws)))
      throw new UserError("Original conversation or project unavailable.");
    const stored = await restoreChat(ws, chat.id, context.signal ?? AbortSignal.timeout(15000));
    const turn = selected(stored, live.turnId);
    if (
      stored.file !== chat.file ||
      stored.id !== chat.id ||
      !turn.turnId ||
      !turn.execution ||
      turn.execution.servedModel !== (turn.reply.responseModel || undefined) ||
      live.query !== turn.query ||
      live.at !== turn.at ||
      JSON.stringify(live.reply) !== JSON.stringify(turn.reply) ||
      JSON.stringify(live.execution) !== JSON.stringify(turn.execution) ||
      JSON.stringify(live.sources) !== JSON.stringify(turn.sources) ||
      live.partial !== turn.partial ||
      !authorized(ws, turn)
    )
      throw new UserError("Original turn changed or missing.");
    return {
      ws: access.ws,
      turnId: turn.turnId,
      userText: turn.query,
      interpretation: replyText(turn.reply),
      execution: turn.execution,
      sources: turn.sources,
      sourceStarts: turn.sourceStarts,
      partial: !!turn.partial,
      session: stored.id,
    };
  }
  const { query, execution } = composition(ws, input);
  const { job, summary, items, notices } = structuredClone(input);
  if (
    !summary ||
    (job.mode !== "compose" && job.mode !== "verify") ||
    job.status !== "completed" ||
    job.project?.name !== context.project ||
    job.project?.revision !== access.project?.project.revision
  )
    throw new UserError("Select the original completed composition and project.");
  if (job.style?.length) {
    const examples = access.project && (await styleExamples(access.project)).examples;
    if (
      !job.style.every((s) =>
        examples?.some((e) => s.path === e.path && s.line === e.line && s.digest === e.digest),
      )
    )
      throw new UserError("Style access or original changed.");
  }
  return {
    ws: access.ws,
    turnId: job.id,
    userText: query,
    interpretation: summary,
    execution,
    sources: items,
    partial: notices.length > 0,
    session: job.id,
  };
}

async function fresh(ws: Workspace, refs: Reference[]) {
  return Promise.all(
    refs.map(async ({ path, line, end, digest, route }, index) => {
      for (const via of route ?? []) requireNote(ws, via);
      const stamp = noteStamp(ws, path);
      if (!stamp) throw new UserError("Original source unavailable.");
      const bytes = await readBounded(join(ws.vault, path), MAX_NOTE);
      const raw = bytes.toString("utf8");
      if (stamp !== requireNote(ws, path) || hash(bytes) !== digest || !Buffer.from(raw).equals(bytes))
        throw new UserError("Original source unavailable: source bytes or passage changed.");
      // Keep the actual separators: CRLF must not verify a generated LF quotation.
      const rows = raw.split(/(\r\n?|\n)/);
      if (
        !Number.isInteger(line) ||
        !Number.isInteger(end) ||
        line < 1 ||
        end < line ||
        end * 2 - 1 > rows.length
      )
        throw new UserError("Source passage unavailable.");
      const body = rows.slice((line - 1) * 2, end * 2 - 1).join("");
      return { id: index + 1, path, digest, line, body, lines: body.split(/\r\n?|\n/) };
    }),
  );
}

// The compose advisory check folds whitespace. Publication instead requires a literal
// match, including short quotations, in the indicated original passage.
function trace(
  text: string,
  query: string,
  evidence: { sources: Awaited<ReturnType<typeof fresh>>; ids: Set<number> },
) {
  const { sources, ids } = evidence;
  const references = sources
    .filter((s) => ids.has(s.id))
    .map(({ id, path, line, digest }) => ({ id, path, line, digest }));
  const quotes: Quote[] = [];
  const { links } = checkFidelity(text, query, sources);
  let valid = references.length === ids.size && links.every((l) => l.status !== "unverified");
  const match = (value: string, cited?: string) => {
    if (!cited && query.includes(value)) return;
    for (const { id, path, line, body, digest } of sources) {
      if (cited ? id !== Number(cited) : !ids.has(id)) continue;
      const at = body.indexOf(value);
      if (at < 0 || !value.trim()) continue;
      quotes.push({
        id,
        path,
        line: line + body.slice(0, at).split(/\r\n?|\n/).length - 1,
        digest,
        text: value,
      });
      return;
    }
    valid = false;
  };
  const prose = text.replace(/(?:^[ \t]*>.*(?:\n|$))+/gm, (block) => {
    const body = block.replace(/^[ \t]*>[ \t]?/gm, "").replace(/\n$/, "");
    const cited = body.match(/\s*\[(\d+)\]\.?$/);
    match(
      body.slice(0, cited?.index ?? body.length).replace(/^[“"「『](.*)[”"」』]$/su, "$1"),
      cited?.[1],
    );
    return "\n";
  });
  for (const m of prose.matchAll(
    /(?:“([^”]+)”|"([^"\n]+)"|「([^」]+)」|『([^』]+)』|‘([^’]+)’)(?:[.,]?\s*\[(\d+)\])?/gu,
  ))
    match(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "", m[6]);
  return { quotes, references, valid };
}

function literal(text: string) {
  let size = 3;
  for (const run of text.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1);
  const fence = "`".repeat(size);
  return `${fence}\n${text}\n${fence}`;
}
const location = (c: Citation) => `[${c.id}] ${c.path}:${c.line} SHA-256 ${c.digest}`;

async function review(ws: Workspace, input: SaveSelection, context: SaveContext) {
  context.signal?.throwIfAborted();
  const data = await original(ws, input, context);
  const { turnId, userText, interpretation, execution, partial } = data;
  if (!userText.trim() || !interpretation.trim() || interpretation.includes("[redacted]"))
    throw new UserError("Incomplete or redacted original.");
  const policy = await capturePolicy(data.ws);
  const sources = await fresh(data.ws, data.sources);
  const ids =
    "chat" in input
      ? sourceNumbers(interpretation, "sourceStarts" in data ? data.sourceStarts : undefined)
      : new Set([...interpretation.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  const plain = "chat" in input && (!sources.length || !ids.size);
  const { quotes, references, valid } = plain
    ? { quotes: [], references: [], valid: true }
    : trace(interpretation, userText, { sources, ids });
  const { servedModel: model, effort } = execution;
  const content = [
    "## User message",
    literal(userText),
    ...(plain
      ? ["## Answer without a checked source"]
      : [
          "## Verified quotations",
          ...quotes.map((q) => `${location(q)}\n${literal(q.text)}`),
          "## Passage references",
          ...references.map(location),
        ]),
    "## Model interpretation (not verified)",
    literal(interpretation),
    ...(partial ? ["Search coverage may be incomplete."] : []),
  ].join("\n\n");
  checkSensitive(content, JSON.stringify(execution), turnId);
  const status = valid && model?.trim() ? "ready" : "unverified";
  const digest = hash(
    JSON.stringify([
      ws.state,
      currentScope(ws),
      context.project,
      policy,
      ws.config.templates,
      ws.config.defaultTemplate,
      data.session,
      turnId,
      execution,
      data.sources,
      userText,
      interpretation,
      partial,
      content,
      status,
    ]),
  );
  const preview: SavePreview = {
    turnId,
    userText,
    interpretation,
    quotes,
    references,
    plain,
    partial,
    status,
    model,
    effort,
    content,
    digest,
  };
  context.signal?.throwIfAborted();
  return { preview, target: data.ws };
}

const pending = new WeakMap<
  SavePreview,
  { workspace: Workspace; owner: Chat | Answer; digest: string }
>();

export async function previewSaveTurn(ws: Workspace, input: SaveSelection, context: SaveContext = {}) {
  const { preview } = await review(ws, input, context);
  if (preview.status === "ready")
    pending.set(preview, {
      workspace: ws,
      owner: "chat" in input ? input.chat : input,
      digest: hash(JSON.stringify(preview)),
    });
  return preview;
}

export function cancelSaveTurn(preview: SavePreview) {
  pending.delete(preview);
}

export async function confirmSaveTurn(
  ws: Workspace,
  input: SaveSelection,
  approval: SaveContext & {
    readonly preview: SavePreview;
    readonly expectedDigest: string;
    readonly interactive: true;
    readonly git?: GitApproval;
  },
) {
  const { preview, expectedDigest, interactive, signal } = approval;
  const proof = pending.get(preview);
  pending.delete(preview);
  if (
    !proof ||
    proof.workspace !== ws ||
    interactive !== true ||
    proof.owner !== ("chat" in input ? input.chat : input) ||
    expectedDigest !== preview.digest ||
    proof.digest !== hash(JSON.stringify(preview))
  )
    throw new UserError("Review the original preview and confirm interactively.");
  const { preview: current, target } = await review(ws, input, approval);
  if (!current.model || current.status !== "ready" || current.digest !== expectedDigest)
    throw new UserError("Save preview changed. Review again.");
  const { model, effort, turnId, content } = current;
  const execution = stampExecution({ runtime: "senpi", model, effort, turnId });
  const title = `Conversation ${turnId}`;
  return capture(
    target,
    textSource(title, content),
    {
      git: approval.git,
      execution,
      evidence:
        !("chat" in input) && input.job.mode === "verify"
          ? input.items.map(({ path, digest, route }) => ({ path, digest, route }))
          : undefined,
      fields: {
        ...execution,
        description: title,
        created_by: "agent",
        authorship: "mixed",
        protected: true,
      },
    },
    signal,
  );
}
