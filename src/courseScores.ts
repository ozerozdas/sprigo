// Per-course accuracy from the lesson eval rule checks (v1.20): the course picker shows a "~NN%" chip when a
// course was measured. The bundled rows live in src/courseScoresData.ts, written by `pnpm course-scores`.
// Pure module (no Vite/Tauri imports) for node --test (src/courseScores.test.ts).
import { modelKey } from "./modelGuide.ts";

export type CourseScore = {
  /** Course iso, e.g. "es". */
  course: string;
  /** Ollama's model name, e.g. "qwen3.5:4b-mlx". */
  model: string;
  /** Share of generated exercises that passed the eval rule checks, 0–100. */
  accuracy: number;
  /** Exercises the percentage is based on (expected items; an errored step counts against it). */
  items: number;
  /** When the eval ran, YYYY-MM-DD. */
  date: string;
  /** Rule-check and sample version; bump when either changes so old scores are not compared as current. */
  evalVersion: number;
};

/** Version of the rule checks and sample rule behind the bundled scores. Bump with either change. */
export const EVAL_VERSION = 1;

/** Newest score per model for a course, best first; a model measured more than once keeps its latest date.
 *  Returns [] for a course that was never measured. */
export function courseScoresFor(course: string, rows: readonly CourseScore[]): CourseScore[] {
  const iso = course.trim().toLowerCase();
  const newest = new Map<string, CourseScore>();
  for (const r of rows) {
    if (r.course.trim().toLowerCase() !== iso) continue;
    const k = modelKey(r.model);
    if (!k) continue;
    const old = newest.get(k);
    if (!old || r.date > old.date) newest.set(k, r);
  }
  return [...newest.values()].sort((a, b) => b.accuracy - a.accuracy || a.model.localeCompare(b.model));
}

/** Highest rule pass rate for a course, or null when it has no score (the UI then shows nothing). */
export function bestCourseScore(course: string, rows: readonly CourseScore[]): CourseScore | null {
  return courseScoresFor(course, rows)[0] ?? null;
}
