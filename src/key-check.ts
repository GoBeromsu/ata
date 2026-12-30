import type { ModelRuntime } from "@code-yeongyu/senpi";
import { checkedStore } from "./auth.ts";
import { UserError } from "./safety.ts";

// Discovery only: no completion, provider fallback, retry, redirects or model context.
export async function checkKey(
  rt: ModelRuntime,
  provider: string,
  candidate: {
    readonly key: string;
    readonly signal: AbortSignal;
  },
) {
  const { key, signal } = candidate;
  const store = await checkedStore(rt, signal);
  if (store.get(provider)?.type === "oauth" && store.has(provider))
    throw new UserError("Sign out of the saved OAuth accounts before switching to an API key.");
  const model = rt.getModels(provider)[0];
  if (!model) return "unchecked";
  const url = URL.parse(model.baseUrl);
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)))
  )
    return "unchecked";
  const headers: Record<string, string> = {};
  const path = url.pathname.replace(/\/+$/, "");
  switch (model.api) {
    case "openai-completions":
    case "openai-responses":
      headers.Authorization = `Bearer ${key}`;
      url.pathname = `${path}/models`;
      break;
    case "anthropic-messages":
      headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
      url.pathname = `${path.endsWith("/v1") ? path : `${path}/v1`}/models`;
      break;
    case "google-generative-ai":
      headers["x-goog-api-key"] = key;
      url.pathname = `${path || "/v1beta"}/models`;
      break;
    default:
      return "unchecked";
  }
  try {
    const response = await fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
    });
    await response.body?.cancel();
    if (
      response.status === 401 ||
      response.status === 403 ||
      (response.status === 400 && model.api === "google-generative-ai")
    )
      return "rejected";
    return response.ok ? "accepted" : "unchecked";
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof TypeError || error instanceof DOMException) return "unchecked";
    throw error;
  }
}
