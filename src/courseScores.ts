// Per-course accuracy from the lesson eval rule checks (v1.20): the course picker shows a "~NN%" chip when a
// course was measured for the configured model (or the recommended one). The bundled rows live in
// src/courseScoresData.ts, written by `pnpm course-scores`.
// Pure module (no Vite/Tauri imports) for node --test (src/courseScores.test.ts).
import { modelKey } from "./modelGuide.ts";

export type CourseScore = {
  /** Course iso, e.g. "es". */
  course: string;
  /** Ollama's model name, normalized (lowercase, `:latest` and `-mlx` stripped), e.g. "qwen3.5:4b". */
  model: string;
  /** Share of generated exercises that passed the eval rule checks, 0–100. */
  accuracy: number;
  /** Exercises the percentage is based on (expected items; an errored step counts against it). */
  items: number;
  /** Sample steps behind the score (3 per CEFR level). */
  steps: number;
  /** When the eval ran, YYYY-MM-DD. */
  date: string;
  /** Rule-check and sample version; bump when either changes so old scores are not compared as current. */
  evalVersion: number;
};

/** Version of the rule checks and sample rule behind the bundled scores. Bump with either change. */
export const EVAL_VERSION = 2;

/** Below this sample size a percentage is too noisy to show in the picker. */
export const MIN_SCORE_ITEMS = 30;

/** Model key for course scores: same as modelKey, with the Apple-only `-mlx` build folded into its base name.
 *  Unlike guideFor in src/modelGuide.ts, which keeps the plain and -mlx builds apart so the cross-platform tag is
 *  never credited with Apple-only measurements, the accuracy chip looks a score up for what the user configured:
 *  folding -mlx lets the recommended `qwen3.5:4b` find the `qwen3.5:4b-mlx` row this machine measured. */
export const scoreModelKey = (name: string) => modelKey(name).replace(/-mlx$/, "");

/** Newest score for a course and model, or null when there is none (stale eval version, small sample, unmeasured).
 *  The model is matched by scoreModelKey, so `qwen3.5:4b-mlx` and `qwen3.5:4b` find the same row. */
export function courseScoreFor(course: string, model: string, rows: readonly CourseScore[]): CourseScore | null {
  const iso = course.trim().toLowerCase(), key = scoreModelKey(model);
  if (!iso || !key) return null;
  let newest: CourseScore | null = null;
  for (const r of rows) {
    if (r.course.trim().toLowerCase() !== iso) continue;
    if (r.evalVersion !== EVAL_VERSION || r.items < MIN_SCORE_ITEMS) continue;
    if (scoreModelKey(r.model) !== key) continue;
    if (!newest || r.date > newest.date) newest = r;
  }
  return newest;
}
