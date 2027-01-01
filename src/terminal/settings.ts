import type { Workspace } from "../config.ts";
import type { Appearance } from "../language.ts";
import { update, updatePreferences } from "../update.ts";
import { version } from "../version.ts";
import type { Select } from "./choose.ts";
import type { Translate } from "./design.ts";
import type { Page } from "./views.ts";

type Settings = {
  readonly ws: Workspace;
  readonly effort?: string;
  readonly account: string;
  readonly theme: Appearance["theme"];
  readonly t: Translate;
  readonly choose: Select;
};
export async function settings(
  view: Settings,
  signal: AbortSignal,
  interactive: boolean,
): Promise<Page | string> {
  const { ws, effort, account, theme, t, choose } = view;
  const { enabled, lastCheck } = await updatePreferences(ws.home);
  const state = enabled ? t("켜짐", "on") : t("꺼짐", "off");
  const themes = [
    { value: "system", label: t("시스템 (터미널 배경)", "System (terminal)") },
    { value: "light", label: t("밝게", "Light") },
    { value: "dark", label: t("어둡게", "Dark") },
  ];
  const provider = ws.config.model?.split("/")[0];
  const title = t("설정", "Settings");
  const choices = [
    {
      value: "model",
      label: t("모델", "Model"),
      description: ws.config.model ?? t("모델 없음", "No model"),
    },
    { value: "thinking", label: t("추론 강도", "Reasoning effort"), description: effort ?? "—" },
    { value: "language", label: t("언어", "Language"), description: t("한국어", "English") },
    {
      value: "theme",
      label: t("테마", "Theme"),
      description: themes.find((row) => row.value === theme)?.label,
    },
    {
      value: "accounts",
      label: t("계정", "Account"),
      description: [provider, account].filter(Boolean).join(" · ") || "—",
    },
    {
      value: "version",
      label: t("버전", "Version"),
      description: `ata ${version} · ${t("마지막 확인", "Last check")} ${lastCheck ? new Date(lastCheck).toISOString().slice(0, 10) : "—"}`,
    },
    { value: "updates", label: t("자동 업데이트", "Automatic updates"), description: state },
    { value: "folders", label: t("데이터 폴더", "Data folders") },
  ];
  const folders = [
    `${t("프로필", "Profile")}: ${ws.home}`,
    `${t("대화", "Conversations")}: ${ws.state}/conversations`,
  ];
  const page = {
    title,
    blocks: [
      {
        label: "",
        lines: [...choices.map((c) => [c.label, c.description].filter(Boolean).join(": ")), ...folders],
      },
    ],
  };
  if (!interactive) return page;
  const { value } = await choose({ title, choices, fixed: true, details: folders }, signal);
  if (value === "theme")
    return `theme ${(await choose({ title: t("테마", "Theme"), choices: themes, fixed: true }, signal)).value}`;
  if (value === "updates") {
    await update(ws.home, enabled ? "disable" : "enable", signal);
    return "status";
  }
  if (value === "folders" || value === "version") return page;
  return value;
}
