import { type Account, activeRow, type Inventory, inventory } from "../accounts.ts";
import { checkedStore } from "../auth.ts";
import { runtime } from "../model-runtime.ts";
import { UserError } from "../safety.ts";
import type { Select } from "./choose.ts";
import type { Translate } from "./design.ts";

export function accountMenu(
  home: string,
  choose: Select,
  t: Translate,
  display: (list: Inventory) => void,
) {
  const label = (row: Account) => t(row.label.replace(/^Account /, "계정 "), row.label);
  const changed = () =>
    t("계정이 변경되었습니다. 목록을 다시 확인하세요.", "Accounts changed. Review the current list.");
  async function manage(mode: "login" | "accounts" | "logout", requested: string, signal: AbortSignal) {
    const rt = await runtime(signal);
    let provider = requested;
    if (!provider) {
      const store = await checkedStore(rt, signal);
      const ids = Object.keys(store.getAll()).filter((id) =>
        store.listSlots(id).some((slot) => !slot.signedOut),
      );
      if (!ids.length)
        throw new UserError(t("저장한 계정이 없습니다. /login", "No saved accounts. Use /login."));
      provider =
        ids.length === 1 && ids[0]
          ? ids[0]
          : (
              await choose(
                {
                  title: t("서비스 선택", "Choose a provider"),
                  choices: ids.map((value) => ({ value, label: rt.getProvider(value)?.name || value })),
                },
                signal,
              )
            ).value;
    }
    async function load() {
      const current = await inventory(rt, { home, provider, signal, interactive: true });
      display(current);
      return current;
    }
    let list = await load();
    const { title } = list;
    const add = { add: provider };
    let target = activeRow(list);
    if (mode === "login") {
      if (!list.rows.length && !list.external) return add;
      const current = target ? label(target) : list.external;
      if (current) {
        const result = await choose(
          {
            title: t(`${title} · ${current} 사용 중`, `${title}: signed in as ${current}`),
            fixed: true,
            loginAction: true,
            choices: [
              { value: "keep", label: t("이 계정 계속 사용", "Keep using this account") },
              { value: "add", label: t("다른 계정 추가", "Add another account") },
              { value: "logout", label: t("로그아웃", "Sign out") },
            ],
          },
          signal,
        );
        if (result.value === "keep") return {};
        if (result.value === "add") return add;
      }
    }
    if (list.external)
      throw new UserError(
        list.external === "environment"
          ? t(
              "환경 변수로 설정한 키입니다. 셸에서 환경 변수를 해제하세요.",
              "This key comes from the environment. Unset it in your shell.",
            )
          : t(
              "models.json에 설정한 키입니다. 해당 파일에서 해제하세요.",
              "Remove this configured key in models.json, not in ata.",
            ),
      );
    if (mode === "logout" && !list.rows.length)
      throw new UserError(t("로그아웃할 계정이 없습니다.", "No saved account to sign out."));
    if (mode === "accounts") target = undefined;
    let notice = "";
    for (;;) {
      if (!target) {
        const { value } = await choose(
          {
            title: [notice, title].filter(Boolean).join(" · "),
            fixed: true,
            accounts: true,
            choices: [
              ...list.rows.map((row) => ({
                value: String(row.number),
                label: `${row.active ? "✓ " : ""}${label(row)}`,
                description: row.signInAgain ? t("다시 로그인", "Sign in again") : undefined,
              })),
              ...(mode === "logout" && list.rows.length
                ? []
                : [{ value: "add", label: t("계정 추가", "Add an account") }]),
            ],
            hint:
              mode === "logout"
                ? t("Enter 로그아웃 확인   Esc 취소", "Enter review sign-out   Esc cancel")
                : t(
                    "Enter 선택  Del 로그아웃  ^R 이름  Esc 취소",
                    "Enter use  Del sign out  ^R rename  Esc cancel",
                  ),
          },
          signal,
        );
        if (value === "add") return add;
        const row = list.rows.find((r) => String(r.number) === value.split(":").at(-1));
        if (!row) throw new UserError(changed());
        if (value.startsWith("rename:")) {
          const name = await choose(
            { title: t("계정 이름", "Account name"), visibleInput: true },
            signal,
          );
          notice = (await row.rename(name.value)) ? "" : changed();
          list = await load();
          continue;
        }
        if (mode === "logout" || value.startsWith("delete:")) target = row;
        else if (await row.select()) {
          const name = label(row);
          return {
            message: t(`${title} · ${name} 사용 중`, `Now using ${name} for ${title}.`),
            provider,
          };
        }
      }
      if (target) {
        const name = label(target);
        const pin = target.pinned
          ? t("\nSenpi의 계정 고정도 해제됩니다.", "\nThis clears the Senpi pin too.")
          : "";
        const confirm = await choose(
          {
            title:
              t(
                `${title} · ${name}에서 로그아웃할까요? 다른 Senpi 프로그램에서도 이 계정이 로그아웃됩니다.`,
                `Sign out ${name} from ${title}? All other Senpi programs lose this sign-in too.`,
              ) + pin,
            fixed: true,
            choices: [
              { value: "keep", label: t("유지", "Keep") },
              { value: "remove", label: t("로그아웃", "Sign out") },
            ],
          },
          signal,
        );
        if (confirm.value !== "remove") return {};
        const result = await target.remove();
        if (result !== "changed") {
          const after = await load();
          const warning =
            result === "unconfirmed"
              ? t(" 원격 해제를 확인할 수 없습니다.", " Remote revocation unconfirmed.")
              : "";
          return {
            provider,
            empty: !after.rows.length && !after.external,
            message:
              t(`${title} · ${name} 로그아웃 완료`, `Signed out ${name} from ${title}.`) +
              warning +
              (target.active && after.rows.length
                ? t(" /accounts 에서 계정을 선택하세요.", " Choose with /accounts.")
                : ""),
          };
        }
      }
      notice = changed();
      list = await load();
      target = undefined;
    }
  }
  return { manage, label };
}
