import { select } from "@inquirer/prompts";
import { activeRow, inventory } from "./accounts.ts";
import { checkedStore } from "./auth.ts";
import { runtime } from "./model-runtime.ts";
import { UserError } from "./safety.ts";

type Request = { readonly home: string; readonly provider?: string; readonly signal: AbortSignal };
export async function listAccounts(request: Request, interactive: boolean, ko: boolean) {
  const rt = await runtime(request.signal);
  const store = await checkedStore(rt, request.signal);
  const providers = request.provider
    ? [request.provider]
    : [
        ...new Set([
          ...Object.keys(store.getAll()),
          ...rt
            .getProviders()
            .map((p) => p.id)
            .filter((id) => rt.getProviderAuthStatus(id).configured),
        ]),
      ];
  const rows = [];
  const lines: string[] = [];
  for (const provider of providers) {
    const list = await inventory(rt, { ...request, provider, interactive });
    for (const row of list.rows) {
      const { number, active, signInAgain, pinned } = row;
      rows.push({ provider, number, active, signInAgain, pinned, source: list.kind });
      const label = interactive ? row.label : `Account ${number}`;
      lines.push(
        `${list.title}  ${active ? "✓" : " "} ${ko ? label.replace(/^Account /, "계정 ") : label}${signInAgain ? (ko ? " (다시 로그인)" : " (Sign in again)") : ""}`,
      );
    }
    if (list.external) {
      rows.push({ provider, active: true, source: list.external });
      lines.push(`${list.title}  ✓ ${list.external}`);
    }
  }
  return {
    rows,
    lines: lines.length
      ? lines
      : [
          ko
            ? "저장한 계정이 없습니다. ata login 으로 로그인하세요."
            : "No saved accounts. Use ata login.",
        ],
  };
}

export async function signOut(request: Request, ko: boolean) {
  const { signal } = request;
  const rt = await runtime(signal);
  const t = (k: string, e: string) => (ko ? k : e);
  let provider = request.provider;
  if (!provider) {
    const store = await checkedStore(rt, signal);
    const ids = Object.keys(store.getAll()).filter((id) =>
      store.listSlots(id).some((s) => !s.signedOut),
    );
    if (!ids.length) throw new UserError(t("저장한 계정이 없습니다.", "No saved accounts."));
    provider =
      ids.length === 1 && ids[0]
        ? ids[0]
        : await select(
            {
              message: t("서비스 선택", "Provider"),
              choices: ids.map((value) => ({ name: rt.getProvider(value)?.name || value, value })),
            },
            { signal },
          );
  }
  const load = () => inventory(rt, { ...request, provider, signal, interactive: true });
  const list = await load();
  if (list.external)
    return t(
      `${list.external}에서 설정한 키입니다. 해당 설정에서 해제하세요.`,
      `Key from ${list.external}. Remove it there, not in ata.`,
    );
  if (!list.rows.length) return t("저장한 계정이 없습니다.", "No saved accounts.");
  const row =
    activeRow(list) ??
    (await select(
      { message: list.title, choices: list.rows.map((value) => ({ name: value.label, value })) },
      { signal },
    ));
  const label = `${list.title} · ${ko ? row.label.replace(/^Account /, "계정 ") : row.label}`;
  const message =
    t(
      `${label} 로그아웃? 다른 Senpi 프로그램에서도 로그아웃됩니다.`,
      `Sign out ${label}? All other Senpi programs lose this sign-in too.`,
    ) + (row.pinned ? t(" Senpi 고정도 해제됩니다.", " This clears the Senpi pin too.") : "");
  const yes = await select(
    {
      message,
      choices: [
        { name: t("유지", "Keep"), value: false },
        { name: t("로그아웃", "Sign out"), value: true },
      ],
    },
    { signal },
  );
  if (!yes) return t("유지했습니다.", "Kept.");
  const outcome = await row.remove();
  if (outcome === "changed")
    return [
      t("계정 변경으로 취소했습니다.", "Accounts changed. Nothing removed."),
      ...(await load()).rows.map((r) => r.label),
    ].join("\n");
  return (
    t(`${label} 로그아웃 완료`, `Signed out ${label}.`) +
    (outcome === "unconfirmed" ? t(" 원격 해제 미확인", " Remote revocation unconfirmed.") : "")
  );
}
