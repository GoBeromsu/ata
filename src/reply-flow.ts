import type { Workspace } from "./config.ts";
import { clean, redact, UserError } from "./safety.ts";
import type { Request } from "./senpi.ts";

// A stream prefix isn't a complete credential. Hold a possible key, URL or
// numeric field until its boundary is known, even across several deltas.
export function preview(raw: string) {
  return redact(
    clean(raw)
      .replace(/(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|https?:\/\/)\S*$/gi, "")
      .replace(/token\s*[:=]\s*\d[\d., \t]*$/i, "token: ")
      .replace(/-+BEGIN [^-\n]*$/, ""),
  );
}

// Don't introduce a paragraph break inside a masked field, or while a
// credential or its label can still be completed by the next model turn.
export function paragraphBreak(text: string, delta: string) {
  if (!text || /\n\n$/u.test(text) || delta.startsWith("\n\n")) return "";
  const tail = text.match(/\S+$/u)?.[0] ?? "";
  const visible = preview(text);
  const joined = text + delta;
  if (!preview(joined).startsWith(visible)) return "";
  // preview holds even a harmless URL until the next whitespace. A URL
  // with an unfinished user:password@ field must still stay together.
  // The scheme can follow a bracket or a quote, as in "(https:".
  if (/https?:\/?$/iu.test(tail)) return "";
  if (/^https?:\/\//iu.test(tail)) {
    const token = tail + delta.split(/\s/u, 1)[0];
    if (redact(token) !== token) return "";
  } else if (!visible.endsWith(tail)) return "";
  if (
    /(?:authorization|api[-_]?key|(?:access_|refresh_)?token|password|secret)["']?\s*[:=]\s*["']?(?:bearer\s+)?$/iu.test(
      text,
    )
  )
    return "";
  const word = tail.toLowerCase();
  if (
    word &&
    [
      "sk-",
      "ghp_",
      "gho_",
      "ghu_",
      "ghs_",
      "ghr_",
      "github_pat_",
      "xoxb-",
      "xoxa-",
      "xoxp-",
      "xoxr-",
      "xoxs-",
      "akia",
      "http",
      "https",
      "authorization",
      "password",
      "api_key",
      "api-key",
      "apikey",
      "token",
      "secret",
      "bearer",
      "access_token",
      "refresh_token",
    ].some((label) => {
      if (!label.startsWith(word)) return false;
      if (word === label) return label === "bearer" || /^[\s:="'/]/u.test(delta);
      return label.startsWith(word + delta[0]?.toLowerCase());
    })
  )
    return "";
  return text.endsWith("\n") || delta.startsWith("\n") ? "\n" : "\n\n";
}

// A host:port and a user:password prefix are indistinguishable until the
// rest of the authority arrives. Never publish a separator speculatively.
export function chatSpeech(emit?: (text: string) => void) {
  let text = "";
  const pending: string[] = [];
  function append(chunk: string) {
    text += chunk;
    emit?.(chunk);
  }
  function flush() {
    if (!pending.length) return;
    const joined = pending.join("");
    const separator = joined && paragraphBreak(text, joined);
    if (pending.length === 1 || !separator) {
      if (joined) append(separator + joined);
    } else {
      for (const part of pending) if (part) append(paragraphBreak(text, part) + part);
    }
    pending.length = 0;
  }
  return {
    tool() {
      pending.push("");
    },
    write(delta: string) {
      if (!pending.length) return append(delta);
      pending[pending.length - 1] += delta;
      if (!/https?:\/\/[^/?#\s]*$/iu.test(text) || /\s/u.test(delta)) flush();
    },
    finish() {
      flush();
      return text;
    },
  };
}

export type Cause = "limit" | "server" | "timeout" | "network";
export function reason(cause: Cause, t: (ko: string, en: string) => string) {
  return {
    limit: t("요청 한도 초과 (429)", "Rate limited (429)"),
    server: t("서버 오류", "Server unavailable"),
    timeout: t("시간 초과", "Time limit reached"),
    network: t("네트워크 오류", "Network error"),
  }[cause];
}
export type Retry = {
  readonly cause: Cause;
  readonly seconds: number;
  readonly attempt: number;
  readonly elapsed: number;
  readonly now: () => void;
};
export type RetryHooks = {
  readonly onRetry?: (retry?: Retry) => void;
  readonly clock?: { readonly now: () => number; readonly tick: (done: () => void) => () => void };
};
const systemClock = {
  now: Date.now,
  tick(done: () => void) {
    const timer = setTimeout(done, 1000);
    return () => clearTimeout(timer);
  },
};
export class CitationRejected extends UserError {}
export class ScopeChanged extends UserError {
  readonly project: boolean;
  constructor(project: boolean) {
    super(
      project
        ? "Project access changed. Reopen the original project."
        : "Note access changed. Review the question.",
    );
    this.project = project;
  }
}
export class PassingError extends UserError {
  readonly cause: Cause;
  readonly delay?: number;
  readonly retryAt?: string;
  elapsed = 0;
  constructor(message: string, cause: Cause, delay?: number) {
    const now = new Date();
    const then = new Date(now.getTime() + (delay ?? 0) * 1000);
    const date =
      then.toDateString() === now.toDateString()
        ? ""
        : `${then.getFullYear()}-${String(then.getMonth() + 1).padStart(2, "0")}-${String(then.getDate()).padStart(2, "0")} `;
    const retryAt =
      delay && delay > 60 && Number.isFinite(then.getTime())
        ? `${date}${then.toTimeString().slice(0, 8)}`
        : undefined;
    super(retryAt ? `${message} Try again in ${delay}s (${retryAt}).` : message);
    this.retryAt = retryAt;
    this.cause = cause;
    this.delay = delay;
  }
}

async function countdown(hooks: RetryHooks, signal: AbortSignal, state: Omit<Retry, "now">) {
  const clock = hooks.clock ?? systemClock;
  const deadline = clock.now() + state.seconds * 1000;
  let skip = false;
  try {
    while (!skip && clock.now() < deadline) {
      signal.throwIfAborted();
      const wake = Promise.withResolvers<void>();
      const finish = () => wake.resolve();
      const cancel = clock.tick(finish);
      signal.addEventListener("abort", finish, { once: true });
      try {
        hooks.onRetry?.({
          ...state,
          seconds: Math.ceil((deadline - clock.now()) / 1000),
          now() {
            skip = true;
            wake.resolve();
          },
        });
        await wake.promise;
      } finally {
        cancel();
        signal.removeEventListener("abort", finish);
      }
    }
  } finally {
    hooks.onRetry?.();
  }
}

export async function answerQuestion(ws: Workspace, job: Request, hooks: RetryHooks) {
  const { respond } = await import("./senpi.ts");
  const { signal, admission } = job;
  const clock = hooks.clock ?? systemClock;
  let output = false;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const start = clock.now();
    const timeout = AbortSignal.timeout(ws.config.limits.seconds * 1000);
    try {
      return await respond(ws, {
        ...job,
        signal: AbortSignal.any([signal, timeout]),
        admission: {
          ...admission,
          accept(binding) {
            if (!attempt) admission?.accept?.(binding);
            if (admission) admission.anchor = binding;
          },
        },
        onText(delta) {
          output ||= !!delta;
          job.onText?.(delta);
        },
      });
    } catch (error) {
      signal.throwIfAborted();
      const failure = timeout.aborted ? new PassingError("Time limit reached.", "timeout") : error;
      if (!(failure instanceof PassingError)) throw failure;
      failure.elapsed = Math.round((clock.now() - start) / 1000);
      if (output || !hooks.onRetry || attempt >= 3 || !admission?.anchor) throw failure;
      const seconds = Math.max(1, failure.delay ?? 2 ** (attempt + 1));
      if (seconds > 60) throw failure;
      await countdown(hooks, signal, {
        attempt: attempt + 1,
        seconds,
        cause: failure.cause,
        elapsed: failure.elapsed,
      });
    }
  }
}
