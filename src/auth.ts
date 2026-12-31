import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, rename } from "node:fs/promises";
import { join } from "node:path";
import { AuthStorage, type ModelRuntime } from "@code-yeongyu/senpi";
import { z } from "zod";
import {
  accountId,
  accountLabel,
  accountView,
  assignLabels,
  destination,
  labelSchema,
  observePool,
  owner,
  temporaryOwner,
} from "./account-display.ts";
import { PassingError } from "./reply-flow.ts";
import {
  directory,
  exclusive,
  explain,
  hash,
  readBounded,
  replaceOwned,
  statIfPresent,
  UserError,
} from "./safety.ts";

export class DraftRequired extends UserError {
  constructor(
    message = "Cannot verify the same account. Check the selected account in Senpi before sending.",
  ) {
    super(message);
  }
}
export class AuthenticationFailed extends UserError {
  readonly denied: boolean;
  readonly reason: string;
  refusal?: Refusal;
  constructor(reason: string, denied = true, message = reason) {
    super(message);
    this.reason = reason;
    this.denied = denied;
  }
}
export class ModelUnavailable extends UserError {}
export type AdmissionFailureCode =
  | "sign_in_required"
  | "auth_busy"
  | "auth_failed"
  | "multiple_slots"
  | "screen_changed"
  | "pin_changed"
  | "account_unavailable"
  | "account_unverified"
  | "account_changed_before_refresh"
  | "account_changed_after_refresh";

const admissionMessages: Record<AdmissionFailureCode, string> = {
  sign_in_required: "Sign in again before sending this question.",
  auth_busy: "The credential store is busy. Retry after the other sign-in finishes.",
  auth_failed: "The credential store could not be verified. Check Senpi sign-in and retry.",
  multiple_slots: "Open ata and use /accounts to choose a saved account.",
  screen_changed: "Account changed. Check the account and press Enter again.",
  pin_changed: "The pinned account is missing. Sign in again to choose an account.",
  account_unavailable: "The selected account is unavailable. Sign in again before sending.",
  account_unverified: "Cannot confirm the account for this conversation.",
  account_changed_before_refresh: "The selected account changed before refresh. This chat was not sent.",
  account_changed_after_refresh: "The selected account changed during refresh. This chat was not sent.",
};

export class AdmissionFailure extends DraftRequired {
  readonly code: AdmissionFailureCode;
  readonly firstDisplay: boolean;
  constructor(code: AdmissionFailureCode, firstDisplay = false) {
    super(firstDisplay ? "This account will be used. Press Enter to send." : admissionMessages[code]);
    this.code = code;
    this.firstDisplay = firstDisplay;
  }
}

type Diagnostic = { httpStatus?: number; code?: string; resetsAt?: number };
export function modelRejected(detail: string, diagnostic?: Diagnostic) {
  if (!diagnostic?.httpStatus && /\b401\b|unauthori[sz]ed/i.test(detail)) return false;
  if (diagnostic?.httpStatus !== undefined && ![400, 404].includes(diagnostic.httpStatus)) return false;
  return (
    diagnostic?.code === "model_not_found" ||
    /\bmodel_not_found\b|\bmodel is not supported when using Codex with a ChatGPT account\b/i.test(
      detail,
    )
  );
}
export function providerFailure(
  provider: string,
  error: unknown,
  retry = false,
  diagnostic?: Diagnostic,
) {
  const prefix = `No complete response from ${provider}. `;
  const detail =
    diagnostic?.httpStatus === 401
      ? "401"
      : error instanceof Error
        ? `${error.name} ${error.message}`
        : String(error);
  if (modelRejected(detail, diagnostic))
    return new ModelUnavailable(
      `${prefix}This model is unavailable for this account. Choose another with /model, then send the draft again.`,
    );
  const status = diagnostic?.httpStatus ?? Number(detail.match(/\b([45]\d\d)\b/)?.[1]);
  const marker = detail.match(/\(retry-after-ms: (\d+)\)$/)?.[1];
  const delay = marker
    ? Math.ceil(Number(marker) / 1000)
    : diagnostic?.resetsAt
      ? Math.ceil((diagnostic.resetsAt - Date.now()) / 1000)
      : undefined;
  if (status === 429 || (!status && /rate.?limit|quota/i.test(detail)))
    return new PassingError(
      `${prefix}Rate limit (429). Wait or check your quota before retrying.`,
      "limit",
      delay,
    );
  if (status === 408 || (!status && /timeout|timed out|deadline|ETIMEDOUT|stream stalled/i.test(detail)))
    return new PassingError(
      `${prefix}Time limit reached. Retry with a shorter request.`,
      "timeout",
      delay,
    );
  if (
    status >= 500 ||
    (!status && /overloaded|service unavailable|temporarily unavailable/i.test(detail))
  )
    return new PassingError(
      `${prefix}Service unavailable (${status || 503}). Try again later.`,
      "server",
      delay,
    );
  if (
    !status &&
    /network|fetch failed|ECONN|ENOTFOUND|connection|socket|EAI_AGAIN|terminated|stream ended/i.test(
      detail,
    )
  )
    return new PassingError(
      `${prefix}Network error. Check your connection and retry.`,
      "network",
      delay,
    );
  if (
    /401|unauthori[sz]ed|authentication|invalid.grant|invalid.api.key|reauthoriz|refresh.token/i.test(
      detail,
    )
  ) {
    if (retry) return new AuthenticationFailed("Access still denied. Sign in with another account.");
    const reason = /invalid.grant|reauthoriz|refresh.token/i.test(detail)
      ? "Refresh refused (401)"
      : "Access denied (401)";
    return new AuthenticationFailed(
      reason,
      true,
      `${prefix}${reason}. Use ata login ${provider} or /login, then send again.`,
    );
  }
  return new UserError(`${prefix}Check provider availability and model settings.`);
}

// Exact API key continuity is only provable in this process. Never persist a key or
// a reusable key fingerprint. A new process can still verify an unchanged login ID.
const processSalt = randomUUID();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
type Labels = Record<string, z.infer<typeof labelSchema>>;
const accountSchema = z.strictObject({
  version: z.literal(1),
  labels: z.record(digest, labelSchema).default({}).catch({}),
  printed: z.record(digest, digest).default({}).catch({}),
  used: z.record(digest, digest).default({}).catch({}),
  accounts: z.record(
    z.string().regex(/^[a-f0-9]{64}:[a-z0-9_-]{1,64}$/),
    z
      .strictObject({
        slot: digest,
        pin: digest.optional(),
        signIn: z.string().uuid().optional(),
        owner: digest.optional(),
      })
      .nullable(),
  ),
});

class DamagedProfile extends UserError {}
async function readAccount(path: string): Promise<z.infer<typeof accountSchema>> {
  try {
    return await parseProfile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "EACCES" || error.code === "EPERM"))
      throw new UserError(explain(error));
    throw error;
  }
}
async function parseProfile(path: string): Promise<z.infer<typeof accountSchema>> {
  const info = await statIfPresent(path);
  if (!info) return { version: 1, accounts: {}, labels: {}, printed: {}, used: {} };
  if (!info.isFile()) throw new UserError("A regular accounts.json file is required.");
  if (info.size <= 1048576) {
    const text = (await readBounded(path, 1048576)).toString();
    try {
      const result = accountSchema.safeParse(JSON.parse(text));
      if (result.success) return result.data;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  throw new DamagedProfile("accounts.json is invalid. Sign in again with /login.");
}

// A sender must fail closed. Only explicit account management may repair the
// profile, after checking again under the same lock as a choice or rename.
export async function repairAccounts(home: string) {
  const path = join(home, "accounts.json");
  try {
    await readAccount(path);
    return false;
  } catch (error) {
    if (!(error instanceof DamagedProfile)) throw error;
  }
  await directory(home);
  return exclusive(path, async () => {
    try {
      await readAccount(path);
      return false;
    } catch (error) {
      if (!(error instanceof DamagedProfile)) throw error;
    }
    await rename(path, `${path}.broken-${randomUUID()}`);
    await replaceOwned(path, JSON.stringify({ version: 1, accounts: {} }));
    return true;
  });
}

// Presentation is optional. This never handles a failed credential or choice read.
async function displayWrite(
  home: string,
  update: (data: z.infer<typeof accountSchema>) => boolean,
  required = false,
) {
  try {
    const path = join(await directory(home), "accounts.json");
    if (required) await access(home, constants.W_OK);
    await exclusive(
      path,
      async () => {
        const data = await readAccount(path);
        if (update(data)) await replaceOwned(path, JSON.stringify(data));
      },
      required,
    );
  } catch (error) {
    if (required || !(error instanceof Error && ("code" in error || error instanceof UserError)))
      throw error;
  }
}

function accountScope(store: AuthStorage, provider: string) {
  const path = store.getStoragePath();
  if (!path) throw new AdmissionFailure("auth_failed");
  const flat = store.get(provider);
  const pin = flat && "pinned" in flat && typeof flat.pinned === "string" ? flat.pinned : undefined;
  return { key: `${hash(path)}:${provider}`, pin, pinHash: pin ? hash(pin) : undefined };
}

export async function saveAccount(
  rt: ModelRuntime,
  home: string,
  login: { readonly provider: string; readonly slot?: string; readonly selecting?: boolean },
) {
  if (!rt.authStorage) throw new AdmissionFailure("auth_failed");
  const { key, pinHash } = accountScope(rt.authStorage, login.provider);
  if (!login.slot) return;
  const storePath = rt.authStorage.getStoragePath();
  if (storePath && !login.selecting)
    refusedRefresh.delete(accountId(storePath, login.provider, login.slot));
  const slot = hash(login.slot);
  const chosen = rt.authStorage.listSlots(login.provider).find((s) => s.name === login.slot);
  const path = join(await directory(home), "accounts.json");
  if (login.selecting) await access(home, constants.W_OK);
  if (!login.selecting) await repairAccounts(home);
  await exclusive(path, async () => {
    const data = await readAccount(path);
    const { accounts } = data;
    accounts[key] = {
      slot,
      owner: chosen && owner(rt, login.provider, chosen),
      pin: pinHash,
      signIn: login.selecting ? accounts[key]?.signIn : randomUUID(),
    };
    await replaceOwned(path, JSON.stringify(data));
  });
}

export async function forgetAccount(
  store: AuthStorage,
  home: string,
  removal: {
    readonly provider: string;
    readonly name: string;
    readonly active?: string;
  },
) {
  const { key, pinHash } = accountScope(store, removal.provider);
  const path = join(await directory(home), "accounts.json");
  await exclusive(path, async () => {
    const data = await readAccount(path);
    const { accounts } = data;
    const storePath = store.getStoragePath();
    if (storePath) delete data.labels[accountId(storePath, removal.provider, removal.name)];
    const saved = accounts[key];
    if (!removal.active || removal.active === removal.name) {
      // A null choice requires a deliberate selection even with a sole survivor.
      if (store.listSlots(removal.provider).some((s) => !s.signedOut)) accounts[key] = null;
      else delete accounts[key];
    } else if (saved?.slot === hash(removal.active)) {
      // Only carry the effective choice across the removal of a different pinned slot.
      saved.pin = pinHash;
    } else if (saved?.slot === hash(removal.name)) delete accounts[key];
    await replaceOwned(path, JSON.stringify(data));
  });
}
const processId = randomUUID();
// Only the random generation travels with a turn. Its credential proof stays in memory.
const anonymous = new Map<string, { readonly generation: string; readonly digest: string }>();
const tokenPair = (c: { readonly access: string; readonly refresh: string }) =>
  hash(processSalt + JSON.stringify([c.access, c.refresh]));
export type Binding = {
  readonly account?: string;
  readonly login?: string;
  readonly stamp?: string;
  readonly slot?: string;
  readonly ambient?: boolean;
  readonly process?: string;
  readonly generation?: string;
};
export type Refusal = {
  readonly binding: Binding;
  readonly sessionId: string;
  readonly signedIn: boolean;
  readonly key?: boolean;
};
export function restartedKey(refused?: Refusal) {
  return !!refused && (refused.key || refused.binding.ambient) && refused.binding.process !== processId;
}
export type Admission = {
  anchor?: Binding;
  stopped?: readonly Binding[];
  parentStops?: readonly Binding[];
  parentId?: string;
  refused?: Refusal;
  observe?: (binding: Binding, key: boolean) => void;
  backgroundSessionId?: string;
  expected?: Binding;
  conversation?: Binding;
  continues?: boolean;
  confirmed?: boolean;
  resume?: boolean;
  denied?: boolean;
  accept?: (binding: Binding) => void;
};

// A mismatch takes precedence over missing proof, even on a confirmed resend.
function checkContinuity(admission: Admission, current: Binding, oauth: boolean) {
  const bindings: (Binding | undefined)[] = [...(admission.stopped ?? [])];
  if (admission.resume) bindings.push(admission.expected);
  if (admission.continues) bindings.push(admission.resume ? admission.conversation : admission.expected);
  let unverified = false;
  for (const prior of bindings) {
    const sameProcess = prior?.process === processId;
    if (oauth && !current.account) {
      if (
        !prior ||
        prior.account ||
        !sameProcess ||
        !current.slot ||
        prior.slot !== current.slot ||
        prior.stamp !== current.stamp ||
        !current.generation ||
        prior.generation !== current.generation
      )
        unverified = true;
      continue;
    }
    if (!prior || (current.ambient && !sameProcess)) {
      unverified = true;
      continue;
    }
    if (!oauth && !current.ambient && !sameProcess) {
      if (!prior.process) unverified = true;
      else if (
        (current.login && prior.login && current.login !== prior.login) ||
        (current.slot && prior.slot && current.slot !== prior.slot)
      )
        throw new AdmissionFailure("account_changed_before_refresh");
      else if (!current.login || !prior.login || !current.slot || !prior.slot) unverified = true;
      continue;
    }
    if (!prior.account || !current.account) unverified = true;
    else if (prior.account !== current.account)
      throw new AdmissionFailure("account_changed_before_refresh");
    else if (current.ambient && !prior.ambient) unverified = true;
  }
  if (unverified && !admission.confirmed) throw new AdmissionFailure("account_unverified");
}

function waitForAuthRetry(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    const timer = setTimeout(finish, 25);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function checkedStore(rt: ModelRuntime, signal: AbortSignal) {
  const store = rt.authStorage;
  if (!store) throw new AdmissionFailure("auth_failed");
  signal.throwIfAborted();
  let state: ReturnType<typeof store.reload>;
  try {
    state = store.reload();
  } catch {
    throw new AdmissionFailure("auth_failed");
  }
  if (state === "busy") {
    let verifiedBusy = false;
    try {
      verifiedBusy = store.isCredentialStoreBusy();
    } catch {
      throw new AdmissionFailure("auth_failed");
    }
    if (!verifiedBusy) throw new AdmissionFailure("auth_busy");
    await waitForAuthRetry(signal);
    signal.throwIfAborted();
    try {
      state = store.reload();
    } catch {
      throw new AdmissionFailure("auth_failed");
    }
  }
  if (state === "busy") throw new AdmissionFailure("auth_busy");
  if (state !== "loaded") throw new AdmissionFailure("auth_failed");
  return store;
}

export async function selection(
  rt: ModelRuntime,
  store: AuthStorage,
  request: { home: string; provider: string },
) {
  const { home, provider } = request;
  const { key, pin, pinHash } = accountScope(store, provider);
  const data = await readAccount(join(home, "accounts.json"));
  const all = store.listSlots(provider);
  const slots = all.filter((s) => !s.signedOut);
  const pool = hash(key);
  const changes = observePool(rt, provider, slots);
  if (changes.length) {
    const carry = (profile: typeof data) => {
      let changed = false;
      for (const { id, slot, before, after } of changes) {
        const saved = profile.accounts[key];
        if (saved?.slot === slot && saved.owner === before) {
          saved.owner = after;
          changed = true;
        }
        const label = profile.labels[id];
        if (label?.owner === before) {
          label.owner = after;
          changed = true;
        }
        if (profile.used[pool] === hash(id + before)) {
          profile.used[pool] = hash(id + after);
          changed = true;
        }
        const storeKey = key.split(":")[0];
        if (storeKey && profile.printed[storeKey] === hash(id + before)) {
          profile.printed[storeKey] = hash(id + after);
          changed = true;
        }
      }
      return changed;
    };
    if (carry(data)) await displayWrite(home, carry);
  }
  const { accounts, labels, used } = data;
  const saved = accounts[key];
  const selected = saved && slots.find((s) => hash(s.name) === saved.slot);
  const missing = saved && (!selected || (saved.owner && saved.owner !== owner(rt, provider, selected)));
  const preferred = saved && saved.pin === pinHash ? selected : undefined;
  const first = slots[0];
  const sameKey = first?.key && slots.every((s) => s.key === first.key && !s.env);
  const slot = preferred ?? (pin ? slots.find((s) => s.name === pin) : first);
  const recent = saved?.signIn;
  const failure =
    (missing && all.length) ||
    (saved === null && slots.length) ||
    (!preferred && slots.length > 1 && !pin && !sameKey)
      ? "multiple_slots"
      : pin && !slot
        ? "pin_changed"
        : undefined;
  const path = store.getStoragePath();
  if (!path) throw new AdmissionFailure("auth_failed");
  const entries = slots.map((s) => ({
    id: accountId(path, provider, s.name),
    owner: owner(rt, provider, s) ?? temporaryOwner(destination(rt, provider, s)),
  }));
  const assigned = assignLabels(labels, entries, pool);
  const stale = (data: Labels) =>
    Object.keys(data).filter((id) => data[id]?.pool === pool && !assigned[id]);
  async function remember(rename?: { id: string; name: string }) {
    if (!rename && !stale(labels).length && entries.every(({ id }) => labels[id] === assigned[id]))
      return assigned;
    let current = assigned;
    await displayWrite(
      home,
      (data) => {
        current = assignLabels(data.labels, entries, pool);
        for (const id of stale(data.labels)) delete data.labels[id];
        const target = rename && current[rename.id];
        if (target) current[rename.id] = { ...target, name: rename.name };
        Object.assign(data.labels, current);
        return true;
      },
      !!rename,
    );
    return current;
  }
  return {
    slots,
    pin,
    slot: failure ? undefined : slot,
    recent,
    failure,
    labels: assigned,
    last: used[pool],
    pool,
    remember,
  } as const;
}

export async function admit(
  rt: ModelRuntime,
  request: { home: string; provider: string; signal: AbortSignal; sessionId?: string },
  admission: Admission,
) {
  const { provider, signal, sessionId } = request;
  const store = await checkedStore(rt, signal);
  const { slot, recent, failure, slots, labels, last, pool } = await selection(rt, store, request);
  if (failure) throw new AdmissionFailure(failure);
  const selected = async (afterRefresh = false) => {
    let credential: Awaited<ReturnType<typeof store.readSlot>> | undefined;
    try {
      credential = slot ? await store.readSlot(provider, slot.name, { signal }) : undefined;
    } catch {
      signal.throwIfAborted();
      throw new AdmissionFailure("auth_failed");
    }
    if (slot && !credential)
      throw new AdmissionFailure(afterRefresh ? "account_changed_after_refresh" : "account_unavailable");
    return credential;
  };
  const scope = `${sessionId}:${provider}:`;
  const identify = (c: Awaited<ReturnType<typeof selected>>, scope: string): Binding => {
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
  const credential = await selected();
  const view = accountView.getStore();
  const path = store.getStoragePath();
  if (!path) throw new AdmissionFailure("auth_failed");
  const id = accountId(path, provider, slot?.name ?? "");
  const number = labels[id]?.number ?? (slot ? slots.indexOf(slot) + 1 : 0);
  const printed = {
    legacy: id,
    id: hash(id + (slot ? (owner(rt, provider, slot) ?? "") : "")),
    path,
    provider,
    number,
    pool,
  };
  // The projection can carry a provider-level name. Only the selected pool
  // slot names the destination, including after a token refresh.
  const actual =
    slot && credential?.type === "oauth"
      ? { ...slot, ...credential, name: slot.name }
      : slot && credential?.type === "api_key"
        ? store.listSlots(provider).find((s) => s.name === slot.name)
        : slot;
  if (slot && !actual) throw new AdmissionFailure("account_unavailable");
  const target: import("./account-display.ts").Destination = {
    first: last ? last !== printed.id : slots.length > 1 ? "first" : false,
    proof: destination(rt, provider, actual),
    label: () =>
      actual
        ? accountLabel(actual, number, labels[id])
        : (rt.getProviderAuthStatus(provider).source ?? ""),
  };
  // A pooled slot can still contain a config expression. Resolve it through
  // the same flat store the request uses, never through the provider's pin.
  let resolved = credential;
  if (!credential) {
    const key = (await rt.getAuth(provider, { signal }))?.auth.apiKey;
    if (key) resolved = { type: "api_key", key };
  } else if (credential.type === "api_key" && credential.key && slot?.key === credential.key) {
    resolved = await AuthStorage.inMemory({ [provider]: credential }).read(provider, { signal });
    if (resolved?.type !== "api_key" || !resolved.key) throw new AdmissionFailure("account_unavailable");
  }
  const source = admission.backgroundSessionId ? `${admission.backgroundSessionId}:${provider}:` : scope;
  const identity = identify(resolved, scope);
  const priorProof = anonymous.get(source);
  const generation =
    credential?.type === "oauth" && !identity.account
      ? priorProof && credential.refresh && priorProof.digest === tokenPair(credential)
        ? priorProof.generation
        : randomUUID()
      : undefined;
  const binding: Binding = {
    ...identity,
    generation,
    stamp: recent,
    process: processId,
    slot: slot ? hash(slot.name) : undefined,
    ambient: !credential,
  };
  // Compare copied history in its original scope, but never authorize the
  // parent session by confirming a side question.
  const comparison = source === scope ? binding : { ...binding, ...identify(resolved, source) };
  const changed = resolved && view?.show?.(target);
  if (changed && !admission.continues) throw new AdmissionFailure("screen_changed", changed === "first");
  if (admission.anchor && !resolved) throw new AdmissionFailure("sign_in_required");
  if (admission.anchor)
    checkContinuity(
      { continues: true, expected: admission.anchor },
      binding,
      credential?.type === "oauth",
    );
  checkContinuity(admission, comparison, credential?.type === "oauth");
  if (admission.parentStops?.length) {
    const parent = admission.parentId
      ? { ...binding, ...identify(resolved, `${admission.parentId}:${provider}:`) }
      : comparison;
    checkContinuity(
      { stopped: admission.parentStops, confirmed: admission.confirmed },
      parent,
      credential?.type === "oauth",
    );
  }
  if (changed) throw new AdmissionFailure("screen_changed", changed === "first");
  const refused = admission.refused;
  const prior =
    refused?.binding ?? (admission.resume && admission.denied ? admission.expected : undefined);
  if (prior && !(recent && recent !== prior.stamp)) {
    // Only the original process can compare key hashes. After restart allow one
    // attempt; a refusal records the current process. Continuity was checked above.
    const candidate = refused ? identify(resolved, `${refused.sessionId}:${provider}:`) : identity;
    const changed =
      (resolved?.type === "api_key" && prior.process !== processId) ||
      candidate.account !== prior.account;
    if (
      !changed &&
      binding.slot === prior.slot &&
      !(candidate.login && prior.login && candidate.login !== prior.login)
    )
      throw new AdmissionFailure("sign_in_required");
  }
  admission.observe?.(binding, resolved?.type === "api_key");
  if (!generation) admission.accept?.(binding);
  if (!resolved) return;
  if (credential?.type === "oauth") {
    // Refresh under Senpi's normal slot lock before isolating this turn. The
    // request runtime must not be able to rotate to a sibling on model 401.
    try {
      await rt.getAuth(provider, { slotName: slot?.name, signal });
    } catch (error) {
      signal.throwIfAborted();
      if (providerFailure(provider, error) instanceof AuthenticationFailed)
        refusedRefresh.set(id, target.proof);
      throw error;
    }
    refusedRefresh.delete(id);
    const after = await selected(true);
    if (after?.type !== "oauth" || identify(after, scope).account !== binding.account)
      throw new AdmissionFailure("account_changed_after_refresh");
    if (generation) {
      // Senpi binds a completed rotation to both pairs of tokens.
      if (
        (credential.refresh !== after.refresh || credential.access !== after.access) &&
        after.refreshContinuity !==
          hash(JSON.stringify([credential.access, credential.refresh, after.access, after.refresh]))
      )
        throw new AdmissionFailure("account_unverified");
      // Renewal survives a failed request. Only a completed turn can adopt a new generation.
      anonymous.set(scope, { generation, digest: tokenPair(after) });
      admission.accept?.(binding);
    }
    if (view) await rememberUse(request.home, printed, view.print);
    if (slot && (credential.refresh !== after.refresh || credential.access !== after.access)) {
      const renewed = { ...slot, ...after, name: slot.name };
      view?.show?.({
        ...target,
        proof: destination(rt, provider, renewed),
        label: () => accountLabel(renewed, number, labels[id]),
      });
    }
    return AuthStorage.inMemory({ [provider]: after });
  }
  // Keep the compared key literal through the request store's config expansion.
  const literal =
    resolved.type === "api_key" && resolved.key
      ? { ...resolved, key: resolved.key.replace(/^!|\$/g, (match) => `$${match}`) }
      : resolved;
  if (view) await rememberUse(request.home, printed, view.print);
  return AuthStorage.inMemory({ [provider]: literal });
}

export const refusedRefresh = new Map<string, string>();
async function rememberUse(
  home: string,
  choice: { id: string; path: string; provider: string; number: number; pool: string; legacy: string },
  print?: (text: string) => void,
) {
  await displayWrite(home, (data) => {
    const changed = data.used[choice.pool] !== choice.id;
    data.used[choice.pool] = choice.id;
    if (!print) return changed;
    const key = hash(choice.path);
    const previous = data.printed[key];
    if (previous === choice.id) return changed;
    data.printed[key] = choice.id;
    if (previous && previous !== choice.legacy)
      print(`${choice.provider} · ${choice.number ? `Account ${choice.number}` : "configured key"}\n`);
    return true;
  });
}
