export const MIN_SAMPLES = 5;

export function median(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const low = sorted[Math.floor((sorted.length - 1) / 2)];
  const high = sorted[Math.floor(sorted.length / 2)];
  if (low === undefined || high === undefined) throw new Error("Median requires samples");
  return low + (high - low) / 2;
}

export function summarize(values: readonly number[]) {
  if (values.length < MIN_SAMPLES || values.some((value) => !Number.isFinite(value) || value < 0))
    return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return {
    median: median(values),
    variance: values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length,
    spread: Math.max(...values) - Math.min(...values),
  };
}

export function rankedResult(items: readonly { path: string; line: number; end: number }[]) {
  return JSON.stringify(items.map(({ path, line, end }) => [path, line, end]));
}

export function judgeSpeed(
  baseline: ReturnType<typeof summarize>,
  candidate: ReturnType<typeof summarize>,
  sameResults: boolean,
) {
  if (!baseline || !candidate || baseline.median <= 0)
    return { status: "inconclusive", reason: "insufficient-measurement" } as const;
  if (!sameResults) return { status: "inconclusive", reason: "result-mismatch" } as const;
  const difference = baseline.median - candidate.median;
  const noise = baseline.spread;
  if (noise > baseline.median / 10)
    return { status: "inconclusive", reason: "baseline-noise", difference, noise } as const;
  if (difference > noise) return { status: "improved", difference, noise } as const;
  if (difference < -noise) return { status: "regressed", difference, noise } as const;
  return { status: "inconclusive", reason: "within-baseline-noise", difference, noise } as const;
}
