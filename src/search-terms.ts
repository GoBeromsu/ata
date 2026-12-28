import { clean } from "./safety.ts";

export function forms(word: string) {
  const term = word.normalize("NFC").toLowerCase();
  const stem = term.replace(
    /^([가-힣]{2,}?)(?:에서는|으로는|에서|에게|으로|에는|이란|이|가|은|는|을|를|와|과|에|의|도|로)$/u,
    "$1",
  );
  return term === stem ? term : [term, stem];
}
const filler = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "by",
  "does",
  "do",
  "for",
  "from",
  "in",
  "is",
  "of",
  "on",
  "the",
  "to",
  "what",
  "where",
  "which",
  "why",
  "how",
  "내",
  "왜",
  "무엇",
  "뭐야",
  "무엇인가",
  "어떻게",
  "알려줘",
  "대해",
  "대한",
  "했지",
]);

export function searchTerms(query: string, context: "topic" | "notes" = "topic") {
  const terms = clean(query)
    .trim()
    .split(/[\p{P}\p{Z}\s]+/u)
    .filter(Boolean)
    .slice(0, 40);
  const useful = terms.filter((term) => {
    const key = term.toLowerCase();
    if (context === "notes" && (key === "when" || key === "we")) return false;
    return !filler.has(key);
  });
  return (useful.length ? useful : terms).join(" ");
}
