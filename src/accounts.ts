import { isDeepStrictEqual } from "node:util";
import type { ModelRuntime } from "@code-yeongyu/senpi";
import { listSlots, projectSlot, removeSlot } from "@earendil-works/pi-ai/auth/pool/slots";
import { z } from "zod";
import { AdmissionFailure, checkedStore, forgetAccount, saveAccount, selection } from "./auth.ts";
import { clean, hash, redact, UserError } from "./safety.ts";

type Request = { readonly home: string; readonly provider: string; readonly signal: AbortSignal };
type Removal = "changed" | "removed" | "unconfirmed";
export type Inventory = Awaited<ReturnType<typeof inventory>>;
export type Account = Inventory["rows"][number];
export const activeRow = (list: Inventory) => list.rows.find((row) => row.active);
const profile = z.object({
  signedInAt: z.number().int().positive().max(8640000000000000).optional(),
  profile: z
    .object({ email: z.string().optional(), subscriptionType: z.string().optional() })
    .optional(),
});

// Never serialize the private presentation or the credential captured by these actions.
export async function inventory(rt: ModelRuntime, request: Request) {
  const { provider, home, signal } = request;
  if (!/^[a-z0-9_-]{1,64}$/.test(provider)) throw new UserError("Choose a provider.");
  const store = await checkedStore(rt, signal);
  const { slots, pin, slot: active } = await selection(store, home, provider);
  const shown = store.get(provider);
  const source = rt.getProviderAuthStatus(provider).source;
  const external = slots.length
    ? undefined
    : source === "environment"
      ? "environment"
      : source?.startsWith("models_json")
        ? "models.json"
        : undefined;
  const definition = rt.getProvider(provider);
  const title = clean(definition?.auth?.oauth?.name || definition?.name || provider);
  const all = listSlots(shown);
  if (new Set(all.map((s) => s.name)).size !== all.length) throw new AdmissionFailure("auth_failed");
  const rows = slots.map((slot, index) => {
    const { name } = slot;
    const number = index + 1;
    const metadata = profile.safeParse(slot).data;
    const info = metadata?.profile;
    const label = redact(
      clean(slot.displayName || slot.email || info?.email || info?.subscriptionType || ""),
    )
      .replace(/\s+/g, " ")
      .trim();
    const date = metadata?.signedInAt
      ? new Date(metadata.signedInAt).toISOString().slice(0, 10)
      : undefined;
    const pinned = name === pin;
    const selected = name === active?.name;
    const current = () => {
      signal.throwIfAborted();
      const result = store.reload();
      if (result !== "loaded")
        throw new AdmissionFailure(result === "busy" ? "auth_busy" : "auth_failed");
      return isDeepStrictEqual(store.get(provider), shown);
    };
    return {
      number,
      label: label ? `${number}. ${label}` : `Account ${number}${date ? ` · ${date}` : ""}`,
      id: hash(`${store.getStoragePath()}:${provider}:${name}`),
      active: selected,
      pinned,
      expired: slot.expires !== undefined && slot.expires <= Date.now(),
      async select() {
        if (!current()) return false;
        await saveAccount(rt, home, { provider, slot: name, selecting: true });
        return true;
      },
      async remove(): Promise<Removal> {
        if (!current()) return "changed";
        const credential = projectSlot(shown, name);
        if (all.length === 1) {
          // Senpi cannot compare and drop the last slot atomically. A same-name
          // replacement between this reread and removeSlot would also be removed.
          store.removeSlot(provider, name);
        } else {
          let matched = false;
          await store.modify(
            provider,
            async (latest) => {
              if (!isDeepStrictEqual(latest, shown)) return;
              matched = true;
              return removeSlot(latest, name);
            },
            { signal },
          );
          if (!matched) {
            current();
            return "changed";
          }
        }
        if (store.reload() !== "loaded" || store.listSlots(provider).some((s) => s.name === name))
          throw new AdmissionFailure("auth_failed");
        await forgetAccount(store, home, { provider, name, active: active?.name });
        const oauth = definition?.auth?.oauth;
        if (credential?.type === "oauth" && oauth?.revoke) {
          try {
            const result = await oauth.revoke(credential, {
              slotId: name,
              signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
            });
            if (result.status !== "revoked") return "unconfirmed";
          } catch {
            return "unconfirmed";
          }
        }
        return "removed";
      },
    };
  });
  return { provider, title, rows, external, kind: shown?.type };
}
