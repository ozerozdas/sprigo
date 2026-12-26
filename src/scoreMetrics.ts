// Metrics for the sentence-scoring gold eval (#223): where a score falls in its expected band, how close a correction
// is, how stable the repeats are, whether nicer sentences score higher, and whether a model's numbers can be trusted
// or the UI should fall back to labels. Pure, tested by src/scoreMetrics.test.ts; the runner is scripts/evalScore.ts.
import { z } from "zod";
import { GOALS } from "./learningGoal.ts";
import type { TurnScore } from "./turnScore.ts";

export const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export type Level = (typeof LEVELS)[number];
export const AXES = ["grammar", "vocab", "fluency"] as const;
export type Axis = (typeof AXES)[number];
export const BANDS = ["low", "mid", "high"] as const;
export type Band = (typeof BANDS)[number];

/** One shared scale for all three axes; a score on a boundary belongs to the higher band. */
export const BAND_RANGES: Record<Band, { min: number; max: number }> = {
  low: { min: 0, max: 49 },
  mid: { min: 50, max: 74 },
  high: { min: 75, max: 100 },
};

/** A correction this close after normalisation is the same fix with a typo, not a different answer. */
export const NEAR = 0.1;
/** A level's mean needs this many calls before it can shape the monotonicity number. */
export const MONO_MIN_N = 3;
/** A fall this small between levels is repeat noise, not a model that scores lower levels higher. */
export const MONO_TOL = 2;

/** What "the numbers are consistent" means. The runner prints these next to the verdict. */
export const VERDICT = { parse: 0.9, bands: 0.6, stability: 15, monotonicity: 0.75 } as const;

export const goldItemSchema = z.object({
  level: z.enum(LEVELS),
  goal: z.enum(GOALS).optional(), // #283: the learning goal the expected correction is written for; omitted = general
  text: z.string().min(1),
  corrected: z.string().min(1),
  bands: z.object({ grammar: z.enum(BANDS), vocab: z.enum(BANDS), fluency: z.enum(BANDS) }),
});
export type GoldItem = z.infer<typeof goldItemSchema>;

/** One model call on one gold sentence; `score` is null when the reply could not be used. */
export type ScoreRow = { item: GoldItem; score: TurnScore | null; ms: number };
export type LevelStat = { level: Level; n: number; mean: number };
export type EvalMetrics = {
  calls: number;
  parsed: number;
  parseRate: number | null;
  bands: Record<Axis, number | null>;
  stability: number | null;
  monotonicity: number | null;
  exact: number;
  near: number;
  miss: number;
  correctionRate: number | null;
  medianMs: number | null;
  levels: LevelStat[];
};

export const bandOf = (score: number): Band => (score < BAND_RANGES.low.max + 1 ? "low" : score < BAND_RANGES.mid.max + 1 ? "mid" : "high");

/** Stable key for grouping one sentence's repeats (the same text can appear in two languages or under two goals). */
export const itemKey = (i: Pick<GoldItem, "level" | "text" | "goal">) =>
  `${i.level}|${i.goal ? `${i.goal}|` : ""}${i.text}`;

export const mean = (v: number[]): number | null => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/** Population standard deviation; null until there are two values to compare. */
export function stddev(v: number[]): number | null {
  if (v.length < 2) return null;
  const m = mean(v)!;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length);
}

export function median(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b), h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

const norm = (s: string) => s.toLocaleLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();

/** Code-point Levenshtein, two rows at a time: gold sentences are short, so no library is worth adding. */
export function editDistance(a: string, b: string): number {
  const x = [...a], y = [...b];
  if (!x.length) return y.length;
  if (!y.length) return x.length;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[y.length];
}

export type CorrectionMatch = "exact" | "near" | "miss";

/** `exact`: the same characters after trimming. `near`: same words after case/punctuation, or a reasonable typo. */
export function correctionMatch(actual: string, expected: string): CorrectionMatch {
  if (actual.trim() === expected.trim()) return "exact";
  const a = norm(actual), b = norm(expected);
  if (a === b) return "near";
  const longest = Math.max(a.length, b.length);
  return longest > 0 && editDistance(a, b) / longest <= NEAR ? "near" : "miss";
}

/** "Correct" gold items are the ones whose expected correction is the sentence itself. */
export const isCorrectItem = (i: Pick<GoldItem, "text" | "corrected">) => i.text.trim() === i.corrected.trim();

export const rate = (hits: number, total: number): number | null => (total ? hits / total : null);

/** Per level, averaged over the calls the model actually answered; levels with no data are left out. */
export function levelMeans(rows: { level: Level; score: number }[]): LevelStat[] {
  return LEVELS.flatMap((level) => {
    const v = rows.filter((r) => r.level === level).map((r) => r.score);
    const m = mean(v);
    return m === null ? [] : [{ level, n: v.length, mean: m }];
  });
}

/** Share of adjacent level pairs where the higher level does not score meaningfully lower. */
export function monotonicity(levels: LevelStat[]): number | null {
  const usable = levels.filter((l) => l.n >= MONO_MIN_N);
  if (usable.length < 2) return null;
  let ok = 0;
  for (let i = 1; i < usable.length; i++) if (usable[i].mean >= usable[i - 1].mean - MONO_TOL) ok++;
  return ok / (usable.length - 1);
}

export function metricsOf(rows: ScoreRow[]): EvalMetrics {
  const calls = rows.length;
  const parsed = rows.flatMap((r) => (r.score ? [{ ...r, score: r.score }] : []));
  const bands = { grammar: 0, vocab: 0, fluency: 0 } as Record<Axis, number>;
  const groups = new Map<string, number[]>();
  let exact = 0, near = 0;

  for (const r of rows) {
    if (r.score) {
      for (const a of AXES) if (bandOf(r.score[a]) === r.item.bands[a]) bands[a]++;
      const key = itemKey(r.item), g = groups.get(key) ?? [];
      g.push((r.score.grammar + r.score.vocab + r.score.fluency) / 3);
      groups.set(key, g);
    }
    const kind = correctionMatch(r.score ? r.score.corrected || r.item.text : "", r.item.corrected);
    if (kind === "exact") exact++; else if (kind === "near") near++;
  }

  const spreads = [...groups.values()].flatMap((g) => { const s = stddev(g); return s === null ? [] : [s]; });
  const levels = levelMeans(parsed.flatMap((r) => (isCorrectItem(r.item) ? [{ level: r.item.level, score: (r.score.grammar + r.score.vocab + r.score.fluency) / 3 }] : [])));

  return {
    calls,
    parsed: parsed.length,
    parseRate: rate(parsed.length, calls),
    bands: { grammar: rate(bands.grammar, calls), vocab: rate(bands.vocab, calls), fluency: rate(bands.fluency, calls) },
    stability: mean(spreads),
    monotonicity: monotonicity(levels),
    exact,
    near,
    miss: calls - exact - near,
    correctionRate: rate(exact + near, calls),
    medianMs: median(rows.map((r) => r.ms)),
    levels,
  };
}

export type Verdict = "numbers" | "labels";

/** "numbers" only when parse, bands, stability and (if measurable) monotonicity all clear VERDICT. */
export function verdictOf(m: EvalMetrics): Verdict {
  const bandMean = mean(AXES.flatMap((a) => (m.bands[a] === null ? [] : [m.bands[a]!])));
  if (m.parseRate === null || m.parseRate < VERDICT.parse) return "labels";
  if (bandMean === null || bandMean < VERDICT.bands) return "labels";
  if (m.stability === null || m.stability > VERDICT.stability) return "labels";
  if (m.monotonicity !== null && m.monotonicity < VERDICT.monotonicity) return "labels";
  return "numbers";
}

const pct = (v: number | null) => (v === null ? "n/a" : `${Math.round(v * 100)}%`);

/** Why a model got "labels", in the runner's words; empty when every threshold was met. */
export function verdictReasons(m: EvalMetrics): string[] {
  const out: string[] = [];
  const bandMean = mean(AXES.flatMap((a) => (m.bands[a] === null ? [] : [m.bands[a]!])));
  if (m.parseRate === null || m.parseRate < VERDICT.parse) out.push(`parse ${pct(m.parseRate)} < ${pct(VERDICT.parse)}`);
  if (bandMean === null || bandMean < VERDICT.bands) out.push(`bands ${pct(bandMean)} < ${pct(VERDICT.bands)}`);
  if (m.stability === null || m.stability > VERDICT.stability) out.push(`stability ${m.stability === null ? "n/a" : m.stability.toFixed(1)} > ${VERDICT.stability}`);
  if (m.monotonicity !== null && m.monotonicity < VERDICT.monotonicity) out.push(`monotonicity ${pct(m.monotonicity)} < ${pct(VERDICT.monotonicity)}`);
  return out;
}
