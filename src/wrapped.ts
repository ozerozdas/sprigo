// The Year in Review ("Wrapped"): a pure, deterministic recap of one year from data the app already keeps.
// No DB, no React, no Date.now() — pass `year` in. Tested by src/wrapped.test.ts; the loader is src/recapData.ts.
import { CEFR, type Cefr } from "./course.ts";
import { achievements } from "./achievements.ts";
import { addDays, today, type Stats } from "./progress.ts";

/** Dec 1–Dec 31 → this year; Jan 1–Jan 7 → the previous year; else null. Local time (PLAN §8.1). */
export function wrappedWindow(now: Date): { year: number } | null {
  const m = now.getMonth(), d = now.getDate(), y = now.getFullYear();
  if (m === 11) return { year: y };
  if (m === 0 && d <= 7) return { year: y - 1 };
  return null;
}

/** Raw rows for one profile. The loader filters most of them to `year`; `computeRecap` re-filters anyway.
 *  `steps` is all-time like `achievements()` reads it; timestamps are SQLite UTC (`YYYY-MM-DD HH:MM:SS`). */
export type RecapSources = {
  profile: { createdAt: string };
  stats: Stats;
  enrollments: { courseIso: string; level: Cefr; xp: number }[];
  words: { word: string; createdAt: string }[];
  speech: { createdAt: string; wpm: number; speechMs: number; words: number; who: string | null }[];
  journal: { day: string }[];
  mistakes: { createdAt: string }[];
  activity: { at: string }[];
  steps: { stepId: string; legendary: boolean }[];
};

export type PersonaId = "nightOwl" | "earlyBird" | "marathoner" | "sprinter" | "collector" | "chatterbox";

export type Recap = {
  year: number;
  totalXp: number; // year-scoped: Σ enrollments when the profile began this year, else Σ xpDays in the year
  xpSince: string | null; // first covered local day when the year's day buckets start after Jan 1, else null
  bestDayXp: number; // best day inside the year (max xpDays value; stats.bestDayXp for a profile begun this year)
  activeDays: number; // distinct xpDays keys in year
  longestStreak: number; // longest contiguous run of active days inside the year
  bestStreakAllTime: number; // stats.bestStreak, for copy that says "longest ever"
  wordsLearned: number; // words created in year
  firstWord: { word: string; at: string } | null;
  lastWord: { word: string; at: string } | null;
  speakingMs: number;
  avgWpm: number | null; // words-weighted mean
  topTutor: string | null; // mode of speech `who`; null when none recorded (2026 rows)
  topMonth: string | null; // "YYYY-MM" from activity, else xpDays
  topWeekday: number | null; // 0..6 (Mon=0) from activity, else xpDays
  topHour: number | null; // 0..23 from activity only (null for 2026)
  accuracy: { right: number; total: number } | null;
  mistakeCount: number;
  journalCount: number;
  achievementsEarned: number;
  league: { tier: number; last?: "up" | "down" | "stay" } | null;
  cefr: Cefr | null; // highest enrollment level
  persona: PersonaId | null;
};

export type SlideId = "cover" | "effort" | "habit" | "words" | "speaking" | "accuracy" | "achievements" | "summary";
/** A line whose value is absent renders alternate copy instead of a number; `buildSlides` says which. */
export type SlideLine = "cefr" | "persona" | "hour" | "tutor" | "accuracy" | "firstWord" | "lastWord" | "league";
export type Slide = { id: SlideId; missing: SlideLine[] };

/** SQLite's `CURRENT_TIMESTAMP` is UTC without a zone marker; `new Date` needs both. */
const utcDate = (ts: string) => new Date(ts.includes("T") ? ts : `${ts.replace(" ", "T")}Z`);
const localDay = (ts: string) => today(utcDate(ts));
const inYear = (day: string, year: number) => day.slice(0, 4) === String(year);
/** 0..6 with Monday first, from a local `YYYY-MM-DD`. */
const weekdayOf = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return (new Date(y, m - 1, d).getDay() + 6) % 7;
};
/** Highest count; ties go to the smaller key (earlier month, Monday-first weekday, small hour). */
function mode(counts: Map<number, number>): number | null {
  let best: number | null = null, bestN = 0;
  for (const [k, n] of counts) if (best === null || n > bestN || (n === bestN && k < best)) { best = k; bestN = n; }
  return best;
}
const count = (m: Map<number, number>, k: number) => m.set(k, (m.get(k) ?? 0) + 1);

/** Every derived value comes from `s`; `year` is explicit, so the same sources always give the same recap. */
export function computeRecap(year: number, s: RecapSources): Recap {
  const { stats } = s;
  // Only days that earned XP are active days: a session can finish with 0 XP (quest-only practice), and counting
  // those keys would inflate active days, bridge a streak across a gap, and crown a busiest month (L3).
  const days = [...new Set(Object.keys(stats.xpDays).filter((d) => inYear(d, year) && (stats.xpDays[d] ?? 0) > 0))].sort();
  let longest = 0, run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && days[i] === addDays(days[i - 1], 1) ? run + 1 : 1;
    longest = Math.max(longest, run);
  }

  const words = s.words.filter((w) => inYear(localDay(w.createdAt), year)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const speech = s.speech.filter((x) => inYear(localDay(x.createdAt), year));
  const activity = s.activity.filter((a) => inYear(localDay(a.at), year));

  const speakingMs = speech.reduce((a, x) => a + x.speechMs, 0);
  const spoken = speech.reduce((a, x) => a + (x.words > 0 ? x.words : 0), 0);
  const wpmSum = speech.reduce((a, x) => a + (x.words > 0 ? x.wpm * x.words : 0), 0);
  const avgWpm = spoken > 0 ? Math.round((wpmSum / spoken) * 10) / 10 : null;

  const tutorCounts = new Map<string, number>();
  for (const x of speech) {
    const who = x.who?.trim();
    if (who) tutorCounts.set(who, (tutorCounts.get(who) ?? 0) + 1);
  }
  let topTutor: string | null = null, tutorN = 0;
  for (const [who, n] of tutorCounts) if (n > tutorN || (n === tutorN && topTutor !== null && who < topTutor)) { topTutor = who; tutorN = n; }

  // Month and weekday come from `activity` when it has rows; 2026 falls back to the xpDays keys (no hour there).
  const months = new Map<number, number>(), weekdays = new Map<number, number>(), hours = new Map<number, number>();
  if (activity.length) for (const a of activity) {
    const d = utcDate(a.at);
    count(months, d.getMonth());
    count(weekdays, (d.getDay() + 6) % 7);
    count(hours, d.getHours());
  }
  else for (const d of days) {
    count(months, Number(d.slice(5, 7)) - 1);
    count(weekdays, weekdayOf(d));
  }
  const topMonthM = mode(months);

  let accuracyRight = 0, accuracyTotal = 0;
  for (const pair of Object.values(stats.accuracy)) if (pair) { accuracyRight += pair[0]; accuracyTotal += pair[1]; }

  // A year in review counts only this year's XP. `enrollments.xp` is all-time (the app never resets it), so it is
  // trustworthy only when the profile itself began inside the year — then every point is this year's. Otherwise use
  // the day buckets, which `recordSession` keeps for XP_DAYS (400) days and therefore cover the whole year once the
  // app has run that long — but an older build kept only 90 days, hence `xpSince` below.
  // `activity` is not added on top: its XP is already inside those session day totals (and the loader carries only
  // `at`), so mixing the two sources would double count. `xpDays` is the source that spans the year.
  const createdInYear = inYear(localDay(s.profile.createdAt), year);
  const enrolledXp = s.enrollments.reduce((a, e) => a + e.xp, 0);
  const dayXp = days.reduce((a, d) => a + (stats.xpDays[d] ?? 0), 0);
  const totalXp = createdInYear && enrolledXp > 0 ? enrolledXp : dayXp;
  // Coverage: the buckets keep XP_DAYS days, but a profile upgraded from a build that kept only 90 days starts
  // later than the year. Then the totals above (and the days/streak beside them) are partial, and the copy says
  // "since <day>" instead of implying the whole year. A genuinely new profile has nothing to be partial about.
  const firstOfYear = `${year}-01-01`;
  const xpSince = localDay(s.profile.createdAt) < firstOfYear && days.length > 0 && days[0] > firstOfYear ? days[0] : null;
  // Same scoping for the best day and the sprinter persona ratio: an all-time record from an earlier year must not
  // crown this year's learner a sprinter.
  const bestDayXp = days.length ? Math.max(...days.map((d) => stats.xpDays[d] ?? 0)) : createdInYear ? stats.bestDayXp : 0;
  const cefrIndex = Math.max(-1, ...s.enrollments.map((e) => CEFR.indexOf(e.level)));
  const lessons = s.steps.filter((x) => !x.stepId.includes(":")).length;
  const stories = s.steps.filter((x) => x.stepId.startsWith("story:")).length;
  const legendary = s.steps.filter((x) => x.legendary).length;

  const recap: Omit<Recap, "persona"> = {
    year,
    totalXp,
    xpSince,
    bestDayXp,
    activeDays: days.length,
    longestStreak: longest,
    bestStreakAllTime: stats.bestStreak,
    wordsLearned: words.length,
    firstWord: words.length ? { word: words[0].word, at: words[0].createdAt } : null,
    lastWord: words.length ? { word: words[words.length - 1].word, at: words[words.length - 1].createdAt } : null,
    speakingMs,
    avgWpm,
    topTutor,
    topMonth: topMonthM === null ? null : `${year}-${String(topMonthM + 1).padStart(2, "0")}`,
    topWeekday: mode(weekdays),
    topHour: activity.length ? mode(hours) : null,
    accuracy: accuracyTotal > 0 ? { right: accuracyRight, total: accuracyTotal } : null,
    mistakeCount: s.mistakes.filter((m) => inYear(localDay(m.createdAt), year)).length,
    journalCount: s.journal.filter((j) => inYear(j.day, year)).length,
    achievementsEarned: achievements({
      bestStreak: stats.bestStreak, bestDayXp, xp: totalXp, lessons, stories, legendary, words: words.length,
    }).filter((a) => a.earned).length,
    league: stats.league ? { tier: stats.league.tier, last: stats.league.last } : null,
    cefr: cefrIndex >= 0 ? CEFR[cefrIndex] : null,
  };
  return { ...recap, persona: personaOf(recap) };
}

/** First match in priority order; null when nothing fits (the copy then omits the persona line). PLAN §6. */
export function personaOf(r: Omit<Recap, "persona">): PersonaId | null {
  const h = r.topHour;
  if (h !== null && (h >= 22 || h <= 4)) return "nightOwl";
  if (h !== null && h >= 5 && h <= 8) return "earlyBird";
  if (r.longestStreak >= 21 || r.activeDays >= 180) return "marathoner";
  if (r.totalXp > 0 && r.activeDays >= 7 && r.bestDayXp >= 2 * (r.totalXp / Math.max(1, r.activeDays))) return "sprinter";
  if (r.wordsLearned >= 300) return "collector";
  if (r.speakingMs >= 2 * 3_600_000 || (r.avgWpm !== null && r.avgWpm >= 90)) return "chatterbox";
  return null;
}

/** The slides that survive fallback, in fixed order. Cover and summary always render; a slide whose every
 *  metric is zero/absent hides, and a missing line (`Slide.missing`) swaps copy in the SVG builder. PLAN §5. */
export function buildSlides(r: Recap): Slide[] {
  const slides: Slide[] = [];
  slides.push({ id: "cover", missing: r.cefr ? [] : ["cefr"] });
  if (r.totalXp > 0) slides.push({ id: "effort", missing: r.topHour === null ? ["hour"] : [] });
  if (r.activeDays > 0) slides.push({ id: "habit", missing: r.persona ? [] : ["persona"] });
  if (r.wordsLearned > 0) slides.push({ id: "words", missing: [...(r.firstWord ? [] : ["firstWord" as const]), ...(r.lastWord ? [] : ["lastWord" as const])] });
  if (r.speakingMs > 0) slides.push({ id: "speaking", missing: r.topTutor === null ? ["tutor"] : [] });
  if (r.accuracy || r.mistakeCount > 0) slides.push({ id: "accuracy", missing: r.accuracy ? [] : ["accuracy"] });
  if (r.achievementsEarned > 0 || r.league) slides.push({ id: "achievements", missing: r.league ? [] : ["league"] });
  slides.push({ id: "summary", missing: [] });
  return slides;
}
