import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ModelRuntime } from "@code-yeongyu/senpi";
import type { CredentialSlot } from "@earendil-works/pi-ai/auth/pool/slots";
import { z } from "zod";
import { clean, hash, redact } from "./safety.ts";

const profile = z.object({
  signedInAt: z.number().int().positive().max(8640000000000000).optional(),
  profile: z
    .object({ email: z.string().optional(), subscriptionType: z.string().optional() })
    .optional(),
});
const claims = z.object({
  "https://api.openai.com/profile": z.object({ email: z.string().max(254).optional() }).optional(),
  "https://api.openai.com/auth": z
    .object({ chatgpt_plan_type: z.string().max(48).optional() })
    .optional(),
});

// Unverified presentation hints only. Never feed these into selection, binding or storage.
function hints(access?: string) {
  if (!access || access.length > 32768) return;
  const parts = access.split(".");
  const payload = parts[1];
  if (parts.length !== 3 || !payload || !/^[\w-]+$/.test(payload)) return;
  try {
    const text = new TextDecoder("utf8", { fatal: true }).decode(Buffer.from(payload, "base64url"));
    return claims.safeParse(JSON.parse(text)).data;
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    return;
  }
}

export type Label = { readonly seen: string; readonly name?: string };
export function accountLabel(slot: CredentialSlot, number: number, label?: Label) {
  if (label?.name) return `${number}. ${label.name}`;
  const metadata = profile.safeParse(slot).data;
  const info = metadata?.profile;
  const fields = hints(slot.access);
  const name =
    slot.displayName || slot.email || info?.email || fields?.["https://api.openai.com/profile"]?.email;
  const plan = info?.subscriptionType || fields?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
  const text = redact(clean([name, plan].filter(Boolean).join(" · ")))
    .replace(/\s+/g, " ")
    .trim();
  if (text) return `${number}. ${text}`;
  const date = metadata?.signedInAt
    ? new Date(metadata.signedInAt).toISOString().slice(0, 10)
    : label?.seen;
  return `Account ${number}${date ? ` · ${date}` : ""}`;
}

const salt = randomUUID();
export const accountId = (path: string, provider: string, name: string) =>
  hash(`${path}:${provider}:${name}`);
export function destination(rt: ModelRuntime, provider: string, slot?: CredentialSlot) {
  if (!slot) return `${provider}:${rt.getProviderAuthStatus(provider).source ?? "none"}`;
  const identity =
    slot.subject ||
    (slot.access && rt.getProvider(provider)?.auth?.oauth?.accountIdentity?.({ access: slot.access }));
  return hash(
    salt +
      JSON.stringify([
        provider,
        slot.name,
        slot.issuer,
        identity || [slot.access, slot.refresh, slot.key],
        slot.env,
      ]),
  );
}

export type Destination = {
  readonly proof: string;
  readonly label: () => string;
};
// Per invocation, including all child promises (task commands, retries and compaction).
export const accountView = new AsyncLocalStorage<{
  readonly show?: (next: Destination) => boolean;
  readonly print?: (message: string) => void;
}>();
