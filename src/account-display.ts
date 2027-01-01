import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { ModelRuntime } from "@code-yeongyu/senpi";
import type { CredentialSlot } from "@earendil-works/pi-ai/auth/pool/slots";
import { z } from "zod";
import { clean, hash, redact } from "./safety.ts";

const profile = z.object({
  signedInAt: z.number().int().positive().max(8640000000000000).optional(),
  profile: z
    .object({
      email: z.string().optional().catch(undefined),
      subscriptionType: z.string().optional().catch(undefined),
    })
    .optional(),
});
const claims = z.object({
  "https://api.openai.com/profile": z
    .object({ email: z.string().max(254).optional() })
    .optional()
    .catch(undefined),
  "https://api.openai.com/auth": z
    .object({ chatgpt_plan_type: z.string().max(48).optional() })
    .optional()
    .catch(undefined),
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

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const labelSchema = z.strictObject({
  seen: z.string().date(),
  name: z.string().max(48).optional().catch(undefined),
  owner: digest.optional(),
  pool: digest.optional(),
  number: z.number().int().positive().optional(),
});
export type Label = Readonly<z.infer<typeof labelSchema>>;
type Labels = Record<string, Label>;

// Reserve every surviving number before allocating gaps, even if a new
// account sorts ahead of a survivor. Legacy labels have no proof of ownership.
export function assignLabels(
  previous: Labels,
  entries: readonly { readonly id: string; readonly owner: string }[],
  pool: string,
) {
  const result: Labels = {};
  const used = new Set<number>();
  for (const entry of entries) {
    const old = previous[entry.id];
    if (old?.owner !== entry.owner || !old.number || used.has(old.number)) continue;
    used.add(old.number);
    result[entry.id] = old;
  }
  let number = 1;
  const seen = new Date().toISOString().slice(0, 10);
  for (const entry of entries) {
    if (result[entry.id]) continue;
    while (used.has(number)) number++;
    result[entry.id] = { pool, owner: entry.owner, number: number++, seen };
  }
  return result;
}
export function accountLabel(slot: CredentialSlot, number: number, label?: Label) {
  if (label?.name) return `${number}. ${label.name}`;
  const metadata = profile.safeParse(slot).data;
  const info = metadata?.profile;
  const fields = hints(slot.access);
  const name =
    slot.displayName || slot.email || info?.email || fields?.["https://api.openai.com/profile"]?.email;
  const plan = info?.subscriptionType || fields?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
  const text = redact(clean([plan, name].filter(Boolean).join(" · ")))
    .replace(/\s+/g, " ")
    .trim();
  if (text) return `${number}. ${text}`;
  const date = metadata?.signedInAt
    ? new Date(metadata.signedInAt).toISOString().slice(0, 10)
    : label?.seen;
  return `Account ${number}${date ? ` · ${date}` : ""}`;
}

const salt = randomUUID();
// If Senpi provides neither identity nor login ID, never persist a digest
// derived from a bearer. Only this process can recognize the temporary ID.
const temporary = new Map<string, string>();
export function temporaryOwner(proof: string) {
  const existing = temporary.get(proof);
  if (existing) return existing;
  const id = hash(randomUUID());
  temporary.set(proof, id);
  return id;
}
export const accountId = (path: string, provider: string, name: string) =>
  hash(`${path}:${provider}:${name}`);
export function owner(rt: ModelRuntime, provider: string, slot: CredentialSlot) {
  const identity =
    slot.subject ||
    (slot.access && rt.getProvider(provider)?.auth?.oauth?.accountIdentity?.({ access: slot.access }));
  if (identity) return hash(JSON.stringify([provider, slot.issuer, identity]));
  const login = slot.loginId ?? rt.authStorage?.get(provider)?.loginId;
  if (login) return hash(JSON.stringify([provider, login]));
  return undefined;
}

// Senpi rotates the provider's login ID even when only a sibling signs in.
// Compare the two observations in this process only. Neither the credential
// nor its comparison digest is part of the profile or conversation binding.
type Observation = { readonly material: string; readonly owner: string; readonly screen: string };
const observed = new Map<string, Map<string, Observation>>();
export function observePool(rt: ModelRuntime, provider: string, slots: readonly CredentialSlot[]) {
  const path = rt.authStorage?.getStoragePath();
  if (!path) return [];
  const pool = hash(`${path}:${provider}`);
  const previous = observed.get(pool);
  const next = new Map<string, Observation>();
  const changes = [];
  const generation = rt.authStorage?.get(provider)?.loginId;
  const shared = generation && hash(JSON.stringify([provider, generation]));
  for (const slot of slots) {
    if (!shared || slot.loginId || owner(rt, provider, slot) !== shared) continue;
    if (!slot.key && !(slot.access && slot.refresh)) continue;
    const id = accountId(path, provider, slot.name);
    const material = hash(
      salt + JSON.stringify([slot.key, slot.env, slot.access, slot.refresh, slot.issuer]),
    );
    const old = previous?.get(id);
    const same = old && old.material === material;
    if (same && old.owner !== shared)
      changes.push({ id, slot: hash(slot.name), before: old.owner, after: shared });
    next.set(id, {
      material,
      owner: shared,
      screen: old && (same || old.owner === shared) ? old.screen : shared,
    });
  }
  observed.set(pool, next);
  return changes;
}
export function destination(rt: ModelRuntime, provider: string, slot?: CredentialSlot) {
  if (!slot) return `${provider}:${rt.getProviderAuthStatus(provider).source ?? "none"}`;
  const path = rt.authStorage?.getStoragePath();
  const known = path
    ? observed.get(hash(`${path}:${provider}`))?.get(accountId(path, provider, slot.name))
    : undefined;
  const current = owner(rt, provider, slot);
  return hash(
    salt +
      JSON.stringify([
        provider,
        slot.name,
        known && current === known.owner ? known.screen : (current ?? [slot.access, slot.refresh]),
        slot.key,
        slot.env,
      ]),
  );
}

export type Destination = {
  readonly proof: string;
  readonly first: boolean | "first";
  readonly label: () => string;
};
// Per invocation, including all child promises (task commands, retries and compaction).
export const accountView = new AsyncLocalStorage<{
  readonly show?: (next: Destination) => boolean | "first";
  readonly print?: (message: string) => void;
}>();
