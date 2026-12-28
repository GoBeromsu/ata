import { randomUUID } from "node:crypto";
import { AuthStorage, type ModelRuntime } from "@code-yeongyu/senpi";
import { hash, UserError } from "./safety.ts";

export class DraftRequired extends UserError {
  constructor() {
    super("Cannot verify the same account. Check the selected account in Senpi before sending.");
  }
}
export class AuthenticationFailed extends UserError {}

export function providerFailure(provider: string, error: unknown, retry = false) {
  const prefix = `No complete response from ${provider}. `;
  const detail = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  if (/\b429\b|rate.?limit|quota/i.test(detail))
    return new UserError(`${prefix}Rate limit (429). Wait or check your quota before retrying.`);
  if (/timeout|timed out|deadline|ETIMEDOUT/i.test(detail))
    return new UserError(`${prefix}Time limit reached. Retry with a shorter request.`);
  if (/\b503\b|service unavailable|temporarily unavailable/i.test(detail))
    return new UserError(`${prefix}Service unavailable (503). Try again later.`);
  if (/network|fetch failed|ECONN|ENOTFOUND|connection|socket|EAI_AGAIN/i.test(detail))
    return new UserError(`${prefix}Network error. Check your connection and retry.`);
  if (
    /401|unauthori[sz]ed|authentication|invalid.grant|invalid.api.key|reauthoriz|refresh.token/i.test(
      detail,
    )
  )
    return new AuthenticationFailed(
      retry
        ? "Access still denied. Check the selected account and pin in Senpi before sending again."
        : `${prefix}${/invalid.grant|reauthoriz|refresh.token/i.test(detail) ? "Refresh refused" : "Access denied"} (401). Use ata login ${provider} or /login, then /resume.`,
    );
  return new UserError(`${prefix}Check provider availability and model settings.`);
}

// Exact API key continuity is only provable in this process. Never persist a key or
// a reusable key fingerprint. A new process can still verify an unchanged login ID.
const processSalt = randomUUID();
const signIns = new Map<string, { slot?: string; stamp: string }>();
export function signedIn(rt: ModelRuntime, provider: string, slot?: string) {
  signIns.set(`${rt.authStorage?.getStoragePath()}:${provider}`, { slot, stamp: randomUUID() });
}
export type Binding = { account?: string; login?: string; stamp?: string };
export type Admission = {
  expected?: Binding;
  resume?: boolean;
  denied?: boolean;
  accept?: (binding: Binding) => void;
};

export async function admit(
  rt: ModelRuntime,
  request: { provider: string; signal: AbortSignal; sessionId?: string },
  admission: Admission,
) {
  const { provider, signal, sessionId } = request;
  const store = rt.authStorage;
  if (store?.reload() !== "loaded") throw new DraftRequired();
  const flat = store.get(provider);
  const slots = store.listSlots(provider);
  const pin = flat && "pinned" in flat ? flat.pinned : undefined;
  const first = slots[0];
  const sameKey = first?.key && slots.every((s) => s.key === first.key && !s.env);
  const slot = pin ? slots.find((s) => s.name === pin) : first;
  const recent = signIns.get(`${store.getStoragePath()}:${provider}`);
  if (pin && recent?.slot && recent.slot !== pin && !sameKey) throw new DraftRequired();
  if ((slots.length > 1 && !pin && !sameKey) || (pin && !slot) || slot?.signedOut)
    throw new DraftRequired();
  const selected = async () => {
    const credential = slot ? await store.readSlot(provider, slot.name, { signal }) : undefined;
    if (slot && !credential) throw new DraftRequired();
    return credential;
  };
  const identify = (c: Awaited<ReturnType<typeof selected>>): Binding => {
    const scope = `${sessionId}:${provider}:`;
    if (c?.type === "api_key" && c.key)
      return {
        account: hash(processSalt + scope + JSON.stringify([c.key, c.env])),
        login: c.loginId ? hash(scope + c.loginId) : undefined,
      };
    if (c?.type === "oauth") {
      const identity = c.subject || rt.getProvider(provider)?.auth?.oauth?.accountIdentity?.(c);
      return {
        account: identity ? hash(scope + JSON.stringify([c.issuer, identity])) : undefined,
        login: c.loginId ? hash(scope + c.loginId) : undefined,
      };
    }
    return {};
  };
  let credential = await selected();
  const binding = { ...identify(credential), stamp: recent?.stamp };
  const prior = admission.expected;
  if (admission.resume || prior?.account || prior?.login) {
    const sameLogin = binding.login && binding.login === prior?.login;
    const sameAccount = binding.account && binding.account === prior?.account;
    if (!sameAccount && !(sameLogin && (credential?.type === "api_key" || !admission.resume)))
      throw new DraftRequired();
    if (
      admission.denied &&
      !(recent && recent.stamp !== prior?.stamp) &&
      !(binding.login && prior?.login && !sameLogin)
    )
      throw new UserError("Sign in to the same account with /login before using /resume.");
  }
  admission.accept?.(binding);
  if (!credential) return;
  if (credential.type === "oauth") {
    // Refresh under Senpi's normal slot lock before isolating this turn. The
    // request runtime must not be able to rotate to a sibling on model 401.
    await rt.getAuth(provider, { slotName: slot?.name, signal });
    credential = await selected();
    if (!credential || identify(credential).account !== binding.account) throw new DraftRequired();
  }
  return AuthStorage.inMemory({ [provider]: credential });
}
