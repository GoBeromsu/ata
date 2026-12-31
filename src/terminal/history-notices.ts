import type { Turn } from "../chat.ts";
import { maySendVersion, type Omissions } from "../context.ts";
import { redact } from "../safety.ts";
import type { Translate } from "./design.ts";

export function versionNotice(version: Turn["version"], t: Translate, explained: boolean) {
  if (!version) return;
  const parts: string[] = [];
  if (version.changes.length) {
    const names = redact(version.changes.join(", "));
    parts.push(
      t(`${names}의 이전 버전을 바탕으로 한 대화입니다.`, `Based on an earlier version of ${names}.`),
    );
  }
  if (version.missing.length) {
    const names = redact(version.missing.join(", "));
    parts.push(
      t(
        `${names} 파일이 이동되거나 삭제되었습니다.`,
        `${names} ${version.missing.length === 1 ? "was" : "were"} moved or deleted.`,
      ),
    );
  }
  if (!explained && !maySendVersion(version))
    parts.push(t("모델에는 이 대화를 보내지 않습니다.", "The model does not see these turns."));
  return parts.join(" ");
}

// Keep the explanation with the question affected, not with a past
// request failure. A persistent condition needs only one explanation.
export function contextLoss(o: Omissions | undefined, t: Translate) {
  const reasons: string[] = [];
  if (o?.sideNotes)
    reasons.push(
      t(
        "노트를 바탕으로 한 답변은 별도 대화에 공유하지 않습니다.",
        "Answers from notes are not shared with a side chat.",
      ),
    );
  if (o?.stale)
    reasons.push(
      t(
        "노트가 바뀌거나 사라진 이전 대화는 모델에 보내지 않습니다.",
        "The model does not see earlier turns based on changed or missing notes.",
      ),
    );
  if (o?.untracked)
    reasons.push(
      t(
        "출처를 확인할 수 없는 대화는 모델에 보내지 않습니다.",
        "The model does not see turns with unverified origins.",
      ),
    );
  if (o?.excerpts && !o.stale && !o.sideNotes)
    reasons.push(
      t(
        "이전 노트 구절은 모델에 보내지 않습니다.",
        "The model does not see some earlier note passages.",
      ),
    );
  if (o?.shortSummary)
    reasons.push(t("모델에는 요약의 일부만 보냅니다.", "The model receives only part of the summary."));
  if (o?.compressed.length)
    reasons.push(
      t(
        "모델에는 이전 대화의 일부를 발췌해서 보냅니다.",
        "The model receives extracts of some earlier turns.",
      ),
    );
  if (o?.omitted)
    reasons.push(
      t(
        "문맥 한도로 일부 대화는 모델에 보내지 않습니다.",
        "Some earlier turns do not fit and are not sent to the model.",
      ),
    );
  return reasons;
}
