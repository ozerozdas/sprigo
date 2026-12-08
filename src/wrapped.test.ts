import { test } from "node:test";
import assert from "node:assert/strict";
import { NEW_STATS, type Stats } from "./progress.ts";
import { buildSlides, computeRecap, personaOf, wrappedWindow, type Recap, type RecapSources } from "./wrapped.ts";

/** A local Date as the UTC text SQLite stores (`YYYY-MM-DD HH:MM:SS`). */
const utc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

const ZERO: RecapSources = {
  profile: { createdAt: "2025-01-01 00:00:00" },
  stats: NEW_STATS,
  enrollments: [], words: [], speech: [], journal: [], mistakes: [], activity: [], steps: [],
};

test("wrappedWindow: December, the first week of January, then nothing", () => {
  const at = (y: number, m: number, d: number) => wrappedWindow(new Date(y, m - 1, d));
  assert.deepEqual(at(2026, 12, 1), { year: 2026 });
  assert.deepEqual(at(2026, 12, 31), { year: 2026 });
  assert.deepEqual(at(2027, 1, 1), { year: 2026 });
  assert.deepEqual(at(2027, 1, 7), { year: 2026 });
  assert.equal(at(2027, 1, 8), null);
  assert.equal(at(2026, 11, 30), null);
  assert.equal(at(2027, 2, 1), null);
});

test("computeRecap: empty sources give a safe zero recap, not NaN", () => {
  const r = computeRecap(2026, ZERO);
  assert.deepEqual(
    r,
    {
      year: 2026, totalXp: 0, xpSince: null, bestDayXp: 0, activeDays: 0, longestStreak: 0, bestStreakAllTime: 0, wordsLearned: 0,
      firstWord: null, lastWord: null, speakingMs: 0, avgWpm: null, topTutor: null, topMonth: null, topWeekday: null,
      topHour: null, accuracy: null, mistakeCount: 0, journalCount: 0, achievementsEarned: 0, league: null, cefr: null,
      persona: null,
    },
  );
});

test("computeRecap: totals, streaks with gaps, first/last words, weighted wpm", () => {
  const stats: Stats = {
    ...NEW_STATS, bestDayXp: 60, bestStreak: 9,
    xpDays: { "2025-12-31": 100, "2026-03-01": 20, "2026-03-02": 30, "2026-03-04": 10, "2026-03-05": 5, "2026-03-06": 5 },
    accuracy: { choice: [8, 10], input: [2, 5], speak: [0, 0] },
    league: { week: "2026-03-02", tier: 3, rivals: [], last: "up" },
  };
  const r = computeRecap(2026, {
    ...ZERO,
    profile: { createdAt: utc(new Date(2026, 0, 1, 12)) }, // began this year: every enrollment point is this year's
    stats,
    enrollments: [{ courseIso: "es", level: "A1", xp: 500 }, { courseIso: "es", level: "B2", xp: 250 }],
    words: [
      { word: "adios", createdAt: utc(new Date(2026, 5, 1, 12)) },
      { word: "hola", createdAt: utc(new Date(2026, 0, 10, 12)) },
      { word: "gato", createdAt: utc(new Date(2026, 5, 2, 12)) },
      { word: "old", createdAt: utc(new Date(2025, 5, 1, 12)) },
    ],
    speech: [
      { createdAt: utc(new Date(2026, 1, 2, 12)), wpm: 100, speechMs: 60_000, words: 10, who: "ada" },
      { createdAt: utc(new Date(2026, 1, 3, 12)), wpm: 80, speechMs: 120_000, words: 30, who: "ada" },
      { createdAt: utc(new Date(2026, 1, 4, 12)), wpm: 70, speechMs: 60_000, words: 10, who: "ben" },
      { createdAt: utc(new Date(2025, 1, 4, 12)), wpm: 50, speechMs: 60_000, words: 100, who: "old" },
    ],
    journal: [{ day: "2026-02-01" }, { day: "2026-02-02" }, { day: "2025-01-01" }],
    mistakes: [
      { createdAt: utc(new Date(2026, 0, 2, 12)) }, { createdAt: utc(new Date(2026, 6, 2, 12)) },
      { createdAt: utc(new Date(2026, 7, 2, 12)) }, { createdAt: utc(new Date(2025, 0, 2, 12)) },
    ],
    steps: [
      { stepId: "greetings", legendary: false }, { stepId: "u1-l2", legendary: false },
      { stepId: "story:1", legendary: false }, { stepId: "A1:checkpoint", legendary: true },
    ],
  });

  assert.equal(r.totalXp, 750, "sum over enrollments, all earned this year");
  assert.equal(r.bestDayXp, 30, "the best day inside the year, not stats.bestDayXp (60, an older record)");
  assert.equal(r.activeDays, 5, "2025 days are not in the recap year");
  assert.equal(r.longestStreak, 3, "Mar 4–6; the 2-day gap at Mar 3 breaks the run");
  assert.equal(r.bestStreakAllTime, 9);
  assert.equal(r.wordsLearned, 3);
  assert.deepEqual(r.firstWord, { word: "hola", at: utc(new Date(2026, 0, 10, 12)) });
  assert.deepEqual(r.lastWord, { word: "gato", at: utc(new Date(2026, 5, 2, 12)) });
  assert.equal(r.speakingMs, 240_000, "the 2025 session is left out");
  assert.equal(r.avgWpm, 82, "(100×10 + 80×30 + 70×10) / 50");
  assert.equal(r.topTutor, "ada");
  assert.deepEqual(r.accuracy, { right: 10, total: 15 });
  assert.equal(r.journalCount, 2);
  assert.equal(r.mistakeCount, 3);
  assert.equal(r.cefr, "B2", "highest enrollment level");
  assert.deepEqual(r.league, { tier: 3, last: "up" });
  assert.equal(r.achievementsEarned, 6, "streak I–II, xp I, lessons I, stories I, legendary I; the year's best day is 30, below dayXp I");
});

test("computeRecap: total XP is year-scoped, not the all-time enrollment total", () => {
  const xpDays = { "2025-12-31": 100, "2026-01-02": 20, "2026-01-03": 30 };
  const enrollments = [{ courseIso: "es", level: "A1" as const, xp: 5000 }];
  const older = computeRecap(2026, { ...ZERO, stats: { ...NEW_STATS, xpDays }, enrollments });
  assert.equal(older.totalXp, 50, "an older profile counts only the year's xpDays, not all-time enrollments");
  assert.equal(older.bestDayXp, 30, "the year's best day, not an older record");

  const fresh = computeRecap(2026, {
    ...ZERO, profile: { createdAt: utc(new Date(2026, 4, 1, 12)) }, stats: { ...NEW_STATS, xpDays }, enrollments,
  });
  assert.equal(fresh.totalXp, 5000, "a profile begun this year trusts enrollments, where all XP is this year's");
  assert.equal(fresh.bestDayXp, 30, "but its best day still ignores days before the year");

  const legacy = computeRecap(2026, {
    ...ZERO, profile: { createdAt: utc(new Date(2026, 4, 1, 12)) }, stats: { ...NEW_STATS, xpDays },
  });
  assert.equal(legacy.totalXp, 50, "no enrollment rows yet: the day buckets still count");
});

test("computeRecap: an all-time best day does not inflate this year's sprinter ratio", () => {
  const xpDays = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`2026-02-${String(i + 1).padStart(2, "0")}`, 10]));
  const r = computeRecap(2026, { ...ZERO, stats: { ...NEW_STATS, bestDayXp: 900, xpDays } });
  assert.equal(r.totalXp, 100);
  assert.equal(r.bestDayXp, 10, "the record 900 was earned before the year");
  assert.equal(r.persona, null, "10 XP on the best day is not double the 10 XP average");
});

test("computeRecap: a profile older than the year reports the first day its day buckets cover", () => {
  // An install upgraded from a build that kept only 90 days of xpDays has nothing before ~October of the year.
  const xpDays = { "2025-11-02": 40, "2026-09-14": 30, "2026-09-15": 10 };
  const older = computeRecap(2026, {
    ...ZERO, profile: { createdAt: utc(new Date(2024, 4, 1, 12)) }, stats: { ...NEW_STATS, xpDays },
  });
  assert.equal(older.xpSince, "2026-09-14", "the copy says 'since' instead of implying the whole year");
  assert.equal(older.totalXp, 40, "and the total is the partial sum the buckets actually hold");

  const covered = computeRecap(2026, {
    ...ZERO, profile: { createdAt: utc(new Date(2024, 4, 1, 12)) },
    stats: { ...NEW_STATS, xpDays: { ...xpDays, "2026-01-01": 5 } },
  });
  assert.equal(covered.xpSince, null, "a bucket on Jan 1 covers the whole year");

  const fresh = computeRecap(2026, {
    ...ZERO, profile: { createdAt: utc(new Date(2026, 8, 1, 12)) }, stats: { ...NEW_STATS, xpDays },
  });
  assert.equal(fresh.xpSince, null, "a profile begun this year has no earlier months to be missing");
});

test("computeRecap: zero-XP days are not active days, do not bridge a streak, and do not win a month", () => {
  const xpDays = { "2026-01-05": 0, "2026-03-02": 5, "2026-03-03": 0, "2026-03-04": 5 };
  const r = computeRecap(2026, {
    ...ZERO, profile: { createdAt: utc(new Date(2026, 0, 1, 12)) }, stats: { ...NEW_STATS, xpDays },
  });
  assert.equal(r.activeDays, 2, "only the two days that earned XP");
  assert.equal(r.longestStreak, 1, "Mar 3 earned nothing, so Mar 2 and Mar 4 are separate runs");
  assert.equal(r.topMonth, "2026-03", "the empty January key is not a busiest month");
  assert.equal(r.bestDayXp, 5);
});

test("computeRecap: top month/weekday/hour come from activity when present, xpDays otherwise", () => {
  const at = (h: number, m = 15) => utc(new Date(2026, 5, m, h, 30));
  const withActivity = computeRecap(2026, {
    ...ZERO,
    stats: { ...NEW_STATS, xpDays: { "2026-01-01": 5, "2026-01-02": 5, "2026-01-03": 5 } },
    activity: [{ at: at(10) }, { at: at(10) }, { at: at(9) }],
  });
  assert.equal(withActivity.topMonth, "2026-06", "activity wins over the January xpDays");
  assert.equal(withActivity.topWeekday, (new Date(2026, 5, 15).getDay() + 6) % 7);
  assert.equal(withActivity.topHour, 10);
  assert.equal(withActivity.activeDays, 3, "xpDays still counts active days");

  const fallback = computeRecap(2026, { ...ZERO, stats: { ...NEW_STATS, xpDays: { "2026-01-01": 5, "2026-01-02": 5, "2026-01-03": 5 } } });
  assert.equal(fallback.topMonth, "2026-01", "xpDays keys bucket by local month");
  assert.equal(fallback.topWeekday, (new Date(2026, 0, 1).getDay() + 6) % 7);
  assert.equal(fallback.topHour, null, "no hour without activity");
});

test("computeRecap: a speech session with no words still adds time but not wpm", () => {
  const r = computeRecap(2026, {
    ...ZERO,
    speech: [{ createdAt: utc(new Date(2026, 3, 1, 12)), wpm: 120, speechMs: 30_000, words: 0, who: null }],
  });
  assert.equal(r.speakingMs, 30_000);
  assert.equal(r.avgWpm, null);
  assert.equal(r.topTutor, null);
});

const base: Recap = computeRecap(2026, ZERO);
const persona = (patch: Partial<Recap>) => personaOf({ ...base, ...patch });

test("personaOf: hour rules only fire with an hour", () => {
  assert.equal(persona({ topHour: 23 }), "nightOwl");
  assert.equal(persona({ topHour: 2 }), "nightOwl");
  assert.equal(persona({ topHour: 4 }), "nightOwl");
  assert.equal(persona({ topHour: 5 }), "earlyBird");
  assert.equal(persona({ topHour: 8 }), "earlyBird");
  assert.equal(persona({ topHour: 9 }), null);
});

test("personaOf: marathoner at 21 rooted days, 20 is not enough", () => {
  assert.equal(persona({ longestStreak: 20, activeDays: 20, totalXp: 1000, bestDayXp: 60 }), null);
  assert.equal(persona({ longestStreak: 21, activeDays: 21, totalXp: 1000, bestDayXp: 60 }), "marathoner");
  assert.equal(persona({ activeDays: 180, longestStreak: 3, totalXp: 1000, bestDayXp: 60 }), "marathoner");
});

test("personaOf: sprinter needs a double average day, a week of days and some XP", () => {
  assert.equal(persona({ activeDays: 7, totalXp: 70, bestDayXp: 20 }), "sprinter");
  assert.equal(persona({ activeDays: 7, totalXp: 70, bestDayXp: 19 }), null);
  assert.equal(persona({ activeDays: 6, totalXp: 60, bestDayXp: 20 }), null, "six days is not a week");
  assert.equal(persona({ activeDays: 7, totalXp: 0, bestDayXp: 20 }), null, "a day bucket with XP but no total is not a sprinter");
});

test("personaOf: collector, chatterbox, and priority order", () => {
  assert.equal(persona({ wordsLearned: 300 }), "collector");
  assert.equal(persona({ wordsLearned: 299 }), null);
  assert.equal(persona({ speakingMs: 2 * 3_600_000 }), "chatterbox");
  assert.equal(persona({ avgWpm: 90 }), "chatterbox");
  assert.equal(persona({ avgWpm: 89 }), null);
  assert.equal(persona({ topHour: 1, wordsLearned: 400 }), "nightOwl", "hour wins first");
  assert.equal(persona({ longestStreak: 30, wordsLearned: 400 }), "marathoner");
});

test("buildSlides: cover and summary always render, in that order", () => {
  assert.deepEqual(buildSlides(base).map((s) => s.id), ["cover", "summary"]);
});

test("buildSlides: each metric slide appears with content and hides when its metric is zero", () => {
  const recap: Recap = {
    ...base, totalXp: 500, bestDayXp: 40, activeDays: 10, longestStreak: 4, wordsLearned: 12,
    firstWord: { word: "hola", at: "2026-01-01 12:00:00" }, lastWord: { word: "gato", at: "2026-02-01 12:00:00" },
    speakingMs: 60_000, avgWpm: 80, topTutor: "ada", topHour: 10,
    accuracy: { right: 8, total: 10 }, mistakeCount: 2, achievementsEarned: 3, league: { tier: 2 }, cefr: "B1", persona: "marathoner",
  };
  assert.deepEqual(buildSlides(recap).map((s) => s.id), ["cover", "effort", "habit", "words", "speaking", "accuracy", "achievements", "summary"]);
  assert.deepEqual(buildSlides(recap).flatMap((s) => s.missing), [], "nothing is missing on a full recap");

  const quiet: Recap = { ...base, totalXp: 50, activeDays: 0 };
  assert.deepEqual(buildSlides(quiet).map((s) => s.id), ["cover", "effort", "summary"]);
});

test("buildSlides: a missing line is flagged for copy swap, never a zero", () => {
  const r = buildSlides({ ...base, totalXp: 100, activeDays: 3, speakingMs: 5000, mistakeCount: 1, achievementsEarned: 1 });
  const by = (id: string) => r.find((s) => s.id === id)!;
  assert.deepEqual(by("cover").missing, ["cefr"]);
  assert.deepEqual(by("effort").missing, ["hour"]);
  assert.deepEqual(by("habit").missing, ["persona"]);
  assert.deepEqual(by("speaking").missing, ["tutor"]);
  assert.deepEqual(by("accuracy").missing, ["accuracy"]);
  assert.deepEqual(by("achievements").missing, ["league"]);

  const words = buildSlides({ ...base, wordsLearned: 5 })[1];
  assert.deepEqual(words.missing, ["firstWord", "lastWord"], "no first/last word to show");
});

test("buildSlides: a swap keeps the slide, a zero metric removes it", () => {
  const noAccuracy = buildSlides({ ...base, mistakeCount: 4 });
  assert.ok(noAccuracy.some((s) => s.id === "accuracy"), "mistakes alone keep the slide");
  const noSpeaking = buildSlides({ ...base, topTutor: "ada" });
  assert.ok(!noSpeaking.some((s) => s.id === "speaking"), "no time means no slide even with a tutor");
});

test("buildSlides: the prizes slide survives on the league alone", () => {
  const slides = buildSlides({ ...base, achievementsEarned: 0, league: { tier: 4 } });
  const prizes = slides.find((s) => s.id === "achievements");
  assert.ok(prizes, "with no prize earned the league is still worth a slide");
  assert.deepEqual(prizes!.missing, [], "the league supplies the headline, so no line is missing");
  assert.ok(!buildSlides({ ...base, achievementsEarned: 0, league: null }).some((s) => s.id === "achievements"));
});
