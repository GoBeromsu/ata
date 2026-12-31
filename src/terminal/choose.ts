import {
  fuzzyFilter,
  Input,
  Key,
  matchesKey,
  SelectList,
  type SelectListTheme,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { clean, redact, UserError } from "../safety.ts";
import type { Interaction } from "../senpi.ts";
import { type Colors, clipped, type Translate } from "./design.ts";
import { loginEvents } from "./library.ts";

type Choice = { value: string; label: string; description?: string; body?: string };
type Question = {
  title: string;
  choices?: Choice[];
  filter?: string;
  hint?: string;
  details?: readonly string[];
  save?: boolean;
  fixed?: boolean;
  accounts?: boolean;
  conversations?: boolean;
  nestedChat?: boolean;
  load?: (signal: AbortSignal, progress: (loading?: boolean) => void) => Promise<void>;
  visibleInput?: boolean;
  providers?: readonly string[];
  loginAction?: boolean;
};
export type Select = (q: Question, signal: AbortSignal) => Promise<{ value: string; save: boolean }>;
export type Panel = {
  readonly conversations?: boolean;
  readonly nestedChat?: boolean;
  render(w: number, p: Colors, rows: number): string[];
  handleInput(data: string): void;
};

export function prompt(t: Translate, theme: SelectListTheme, mount: (panel?: Panel) => void): Select {
  return async (
    {
      title,
      choices,
      filter,
      hint,
      details,
      save,
      fixed,
      accounts,
      conversations,
      nestedChat,
      load,
      visibleInput,
      providers,
      loginAction,
    },
    signal,
  ) => {
    signal.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<{ value: string; save: boolean }>();
    // Unmount at once: the keys after Enter can arrive in the same chunk and are not for this list.
    const finish = (picked: { value: string; save: boolean }) => {
      mount(undefined);
      resolve(picked);
    };
    const input = new Input({
      secret: !choices && !visibleInput,
      prompt: "› ",
      placeholder: choices ? t("검색", "Filter") : undefined,
    });
    input.focused = true;
    if (filter) input.setValue(filter);
    const cancel = () => reject(new DOMException("Cancelled", "AbortError"));
    let list: SelectList | undefined;
    let shown: string | undefined;
    let discarded = false;
    let current = 8;
    let filtered = choices;
    let previousQuery = "";
    let loading = !!load;
    function update(progress = false) {
      if (!choices) return;
      const query = input.getValue().trim().normalize().toLowerCase();
      const selected = progress ? list?.getSelectedItem()?.value : undefined;
      const results = conversations
        ? (!progress && filtered && query.startsWith(previousQuery) ? filtered : choices).filter((c) =>
            c.body?.includes(query),
          )
        : fuzzyFilter(choices, input.getValue(), (c) => `${c.label} ${c.description ?? ""} ${c.value}`);
      if (conversations) {
        filtered = results;
        previousQuery = query;
      }
      list = new SelectList(results, current, theme, {
        minPrimaryColumnWidth: 12,
        maxPrimaryColumnWidth: 60,
      });
      if (selected) {
        const index = results.findIndex((c) => c.value === selected);
        if (index >= 0) list.setSelectedIndex(index);
      }
    }
    // Keys can arrive before the first render.
    update();
    signal.addEventListener("abort", cancel, { once: true });
    input.onSubmit = (value) => {
      if (value.trim()) finish({ value, save: false });
    };
    input.onEscape = cancel;
    const panel: Panel = {
      conversations,
      nestedChat,
      render(w, p, rows) {
        const height = Math.max(1, Math.min(8, rows - 9));
        if (height !== current) {
          current = height;
          update();
        }
        const info = discarded
          ? t(
              "입력 폐기 · 키는 가려진 입력란에만 입력하세요. Esc 취소",
              "Discarded. Use the masked prompt. Esc cancel",
            )
          : (hint ?? t("↑↓ 이동   Enter 선택   Esc 취소", "↑↓ move   Enter select   Esc cancel"));
        const tips = save
          ? t("Ctrl+S 기본 폴더와 모델로 저장", "Ctrl+S set default folder and model")
          : "";
        shown = list?.getSelectedItem()?.value;
        return [
          ...wrapTextWithAnsi(p.ink.bold(redact(title)), w),
          ...(fixed ? [] : input.render(w)),
          "",
          ...(loading ? [p.quiet(t("대화 본문 불러오는 중…", "Loading messages…"))] : []),
          ...(choices && !list?.getSelectedItem() && !loading
            ? [p.quiet(t("일치하는 항목이 없습니다.", "No matches"))]
            : (list?.render(w) ?? [])),
          "",
          ...(details ?? []).flatMap((line) => wrapTextWithAnsi(p.quiet(redact(line)), w)),
          p.quiet(clipped(info, w)),
          ...(tips ? [p.quiet(clipped(tips, w))] : []),
        ];
      },
      handleInput(data) {
        if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")))
          return nestedChat ? finish({ value: "", save: false }) : cancel();
        if ((providers || loginAction) && data.startsWith("\x1b[200~")) {
          discarded = true;
          return;
        }
        if (data === "\n") return;
        if (list && choices) {
          if (
            (accounts || conversations) &&
            (matchesKey(data, Key.delete) || matchesKey(data, Key.ctrl("r")))
          ) {
            const item = list.getSelectedItem();
            if (item && item.value === shown && item.value !== "add")
              finish({
                value: `${matchesKey(data, Key.ctrl("r")) ? "rename" : "delete"}:${item.value}`,
                save: false,
              });
            return;
          }
          const pin = Boolean(save && matchesKey(data, Key.ctrl("s")));
          if (pin || matchesKey(data, Key.enter)) {
            const item = list.getSelectedItem();
            if (item && item.value === shown) finish({ value: item.value, save: pin });
            return;
          }
          if ([Key.up, Key.down, Key.pageUp, Key.pageDown].some((key) => matchesKey(data, key)))
            return list.handleInput(data);
        }
        if (fixed) return;
        input.handleInput(data);
        if (providers) {
          const value = input.getValue().toLowerCase();
          if (!providers.some((name) => name.toLowerCase().includes(value))) {
            input.setValue("");
            discarded = true;
          }
        }
        update();
      },
    };
    mount(panel);
    const work = new AbortController();
    if (load) {
      const child = AbortSignal.any([signal, work.signal]);
      const progress = (busy = loading) => {
        if (!child.aborted) {
          loading = busy;
          update(true);
          mount(panel);
        }
      };
      void load(child, progress).then(
        () => {
          loading = false;
          progress();
        },
        (error) => {
          if (!child.aborted) reject(error);
        },
      );
    }
    try {
      return await promise;
    } finally {
      work.abort();
      signal.removeEventListener("abort", cancel);
      input.dispose();
      mount(undefined);
    }
  };
}

export async function signIn(
  raw: string,
  choose: Select,
  notify: (text: string, link?: URL) => void,
  t: Translate,
  signal: AbortSignal,
  home: string,
  proceed?: (provider: string) => Promise<boolean>,
) {
  if (raw && !/^[a-z0-9_-]+(?: --api-key)?$/i.test(raw))
    throw new UserError("Use /login or /login provider. Enter secrets only in the masked prompt.");
  const { loginOptions, login } = await import("../senpi.ts");
  const [filter, flag] = raw.split(" ");
  const options = (await loginOptions(signal)).filter(
    (o) => (!flag || o.apiKey) && (!filter || o.provider === filter),
  );
  if (!options.length) throw new UserError("Unknown provider. Use /login to choose one.");
  if (filter && proceed && !(await proceed(filter))) return;
  const choice =
    options.length === 1
      ? options[0]
      : options[
          Number(
            (
              await choose(
                {
                  title: t("로그인", "Sign in"),
                  providers: options.flatMap((o) => [o.provider, o.label]),
                  choices: options.map((row, i) => ({
                    value: String(i),
                    label: row.label,
                    description: row.apiKey ? t("API 키", "API key") : "OAuth",
                  })),
                },
                signal,
              )
            ).value,
          )
        ];
  if (!choice) throw new UserError("Choose a provider.");
  if (!filter && proceed && !(await proceed(choice.provider))) return;
  const finished = new AbortController();
  const interaction: Interaction = {
    async prompt(p) {
      const child = p.signal ? AbortSignal.any([signal, p.signal]) : signal;
      const q: Question = { title: p.message };
      if (p.type === "select")
        q.choices = p.options.map((o) => ({
          value: o.id,
          label: redact(o.label),
          description: o.description ? redact(o.description) : undefined,
        }));
      else q.hint = t("가려진 입력   Enter 확인   Esc 취소", "Hidden input   Enter submit   Esc cancel");
      return (await choose(q, child)).value;
    },
    notify: loginEvents(
      choice.apiKey,
      AbortSignal.any([signal, finished.signal]),
      (status, link, code) => {
        const label = {
          waiting: t("인증 대기 중", "Waiting for sign-in"),
          opening: t("브라우저에서 계속하세요", "Check your browser"),
          manual: t("Ctrl+Y로 링크를 복사하세요", "Copy the link with Ctrl+Y"),
          device: clean(code ?? ""),
        };
        notify([link?.hostname, label[status]].filter(Boolean).join("  ·  "), link);
      },
    ),
  };
  try {
    const result = await login(
      choice.provider,
      choice.apiKey,
      signal,
      home,
      interaction,
      t("ko", "en") === "ko",
    );
    return choice.apiKey ? { provider: choice.provider, listed: result.authenticated } : choice.provider;
  } finally {
    finished.abort();
    notify("");
  }
}
