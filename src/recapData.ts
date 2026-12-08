// DB → RecapSources for the Year in Review (src/wrapped.ts). Read-only SQL only, kept here because it spans
// tables; every other query stays in src/db.ts next to the table it reads. PLAN §4.
import { getProfile, listEnrollments, sqlHandle } from "./db";
import { buildSlides, computeRecap, type Recap, type RecapSources, type Slide } from "./wrapped";

type WordRow = { word: string; createdAt: string };
type SpeechRow = { createdAt: string; wpm: number; speechMs: number; words: number; who: string | null };
type StepRow = { stepId: string; legendary: number };

/** Everything `computeRecap(profileId, year)` needs, filtered to the local-time year where the plan says so.
 *  `steps` is all-time: `achievements()` reads cumulative counts. */
export async function loadRecapSources(profileId: number, year: number): Promise<RecapSources> {
  const profile = await getProfile(profileId);
  if (!profile) throw new Error(`No profile ${profileId}`);
  const d = await sqlHandle();
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const [enrollments, words, speech, journal, mistakes, activity, steps] = await Promise.all([
    listEnrollments(profileId),
    d.select<WordRow>(
      `SELECT w.word AS word, w.created_at AS createdAt
       FROM words w JOIN enrollments e ON e.id = w.enrollment_id
       WHERE e.profile_id = $1 AND date(w.created_at,'localtime') BETWEEN $2 AND $3
       ORDER BY w.created_at`, [profileId, from, to]),
    d.select<SpeechRow>(
      `SELECT created_at AS createdAt, wpm, speech_ms AS speechMs, words, who
       FROM speech_sessions
       WHERE profile_id = $1 AND date(created_at,'localtime') BETWEEN $2 AND $3
       ORDER BY created_at`, [profileId, from, to]),
    d.select<{ day: string }>("SELECT day FROM journal WHERE profile_id = $1 AND day BETWEEN $2 AND $3 ORDER BY day", [profileId, from, to]),
    d.select<{ createdAt: string }>(
      `SELECT m.created_at AS createdAt
       FROM mistakes m JOIN enrollments e ON e.id = m.enrollment_id
       WHERE e.profile_id = $1 AND date(m.created_at,'localtime') BETWEEN $2 AND $3`, [profileId, from, to]),
    d.select<{ at: string }>("SELECT at FROM activity WHERE profile_id = $1 AND date(at,'localtime') BETWEEN $2 AND $3 ORDER BY at", [profileId, from, to]),
    d.select<StepRow>(
      `SELECT step_id AS stepId, legendary FROM step_progress
       WHERE enrollment_id IN (SELECT id FROM enrollments WHERE profile_id = $1)`, [profileId]),
  ]);
  return {
    profile: { createdAt: profile.created_at },
    stats: profile.stats,
    enrollments: enrollments.map((e) => ({ courseIso: e.course_iso, level: e.level, xp: e.xp })),
    words, speech, journal, mistakes, activity,
    steps: steps.map((s) => ({ stepId: s.stepId, legendary: s.legendary === 1 })),
  };
}

/** A year's deck, computed: the store keeps one for the deck's first open (#M5: one read, not two). */
export type LoadedRecap = { recap: Recap; slides: Slide[]; has: boolean };

/** Something actually happened this year. The achievements slide exists for any profile because sign-in draws a
 *  league, so slide count alone would give every fresh profile a deck of zeros. */
const hasData = (r: Recap) =>
  r.totalXp > 0 || r.activeDays > 0 || r.wordsLearned > 0 || r.speakingMs > 0 ||
  r.mistakeCount > 0 || r.achievementsEarned > 0 || r.journalCount > 0 || r.accuracy !== null;

/** Reads the year once and builds both halves of the deck. */
export async function loadRecap(profileId: number, year: number): Promise<LoadedRecap> {
  const recap = computeRecap(year, await loadRecapSources(profileId, year));
  const slides = buildSlides(recap);
  return { recap, slides, has: slides.length > 2 && hasData(recap) };
}

/** Whether the year has something to recap: cover + summary alone (2 slides) are a year without data,
 *  so the deck is neither opened by itself nor offered on the path (PLAN §5, §8.3). */
export async function recapHasContent(profileId: number, year: number): Promise<boolean> {
  return (await loadRecap(profileId, year)).has;
}
