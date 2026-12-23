// Profile stats (DECISIONS E2, E6): XP, streak, daily goal/quests, optional hearts. Pure module, tested by src/progress.test.ts.
import { rollLeague, type LeagueState, type Who } from "./league.ts"; // .ts: node --test runs this file directly
import type { Goals } from "./goals.ts"; // type-only: goals.ts reads this module, so a value import here would be a cycle

export type Quest = { id: "q1" | "q2" | "q3"; icon: "bolt" | "book" | "dumbbell" | "list-check"; cur: number; goal: number };
export type Stats = {
  hearts: number; maxHearts: number; heartsOn: boolean; soundOn: boolean; reduceMotion: boolean;
  gameOn: boolean; gameAsked: boolean; // 1.21: "Game elements" master toggle, asked once per profile
  readableFont: boolean; textSize: number; highContrast: boolean; // #34: Atkinson Hyperlegible, zoom factor (1 = 100%), high-contrast colours
  streak: number; bestStreak: number; streakFreeze: number;
  gems: number; todayXp: number; bestDayXp: number; chests: number;
  day: string; lastActive: string | null; // local dates, YYYY-MM-DD
  quests: Quest[];
  doubleXpUntil: number; legendTickets: number; madnessBest: number; // shop + Word Rush
  league: LeagueState | null; weekXp: number;
  reminderOn: boolean; reminded: string; // nudges: last sent "YYYY-MM-DD:slot"
  speakOn: boolean;
  bargeIn: boolean; // the learner may talk over the tutor in a live call (SPR-17)
  memoryOn: boolean; // Sprigo keeps and uses facts about the learner (SPR-22–24)
  speechOn: boolean; // voice analysis: speech signals measured, used in the call and on the profile (SPR-25–27)
  scoreOn: boolean; // #223: each chat/call sentence is scored in the background and saved
  xpDays: Record<string, number>; // XP earned per local day, the last XP_DAYS days (#31 progress charts)
  accuracy: Partial<Record<Graded, [right: number, total: number]>>; // graded answers per exercise type, all time (#31)
  goals: Goals; // #43: weekly and monthly targets, per profile; their reports are derived, never stored
  reportedWeek: string; // #43: Monday of the last week whose summary was shown ("" = none yet)
  wrappedShown: string; // 1.17: the last year whose Year in Review opened by itself ("" = none yet)
  wrappedRewarded: string; // 1.17: the last year whose first shared slide paid the share reward ("" = none yet)
};
export type Graded = "choice" | "bank" | "input" | "match" | "speak";

export const DAILY_XP_GOAL = 50;
/** #43: a week of daily XP, then a month of weeks; both measured in XP until the learner picks another metric. */
export const DEFAULT_GOALS: Goals = {
  week: { metric: "xp", target: DAILY_XP_GOAL * 7 },
  month: { metric: "xp", target: DAILY_XP_GOAL * 30 },
};
const QUESTS: Quest[] = [
  { id: "q1", icon: "bolt", cur: 0, goal: DAILY_XP_GOAL },
  { id: "q2", icon: "list-check", cur: 0, goal: 3 },
  { id: "q3", icon: "dumbbell", cur: 0, goal: 1 },
];
export const NEW_STATS: Stats = {
  hearts: 5, maxHearts: 5, heartsOn: true, soundOn: true, reduceMotion: false, gameOn: true, gameAsked: false, readableFont: false, textSize: 1, highContrast: false, streak: 0, bestStreak: 0, streakFreeze: 0,
  gems: 0, todayXp: 0, bestDayXp: 0, chests: 0, day: "", lastActive: null, quests: QUESTS,
  doubleXpUntil: 0, legendTickets: 0, madnessBest: 0, league: null, weekXp: 0,
  reminderOn: false, reminded: "", speakOn: true, bargeIn: true, memoryOn: true, speechOn: true, scoreOn: true, xpDays: {}, accuracy: {},
  goals: { week: { ...DEFAULT_GOALS.week }, month: { ...DEFAULT_GOALS.month } }, reportedWeek: "", wrappedShown: "", wrappedRewarded: "",
};

/** 1.21: "Game elements" off hides the game layer; accrual keeps running, shop effects stop. */
export const gameOff = (s: Stats) => !s.gameOn;
/** Drops are active only while both the master switch and their own switch are on. */
export const dropsActive = (s: Stats) => s.gameOn && s.heartsOn;

/** Shop "Double XP": 15 minutes of ×2 on everything earned (ignored while game elements are off). */
export const DOUBLE_XP_MS = 15 * 60_000;
export const xpMult = (s: Stats, now = Date.now()) => (s.gameOn && s.doubleXpUntil > now ? 2 : 1);

export const today = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const addDays = (day: string, n: number) => { const [y, m, d] = day.split("-").map(Number); return today(new Date(y, m - 1, d + n)); };
const daysBetween = (a: string, b: string) => { let n = 0; while (addDays(a, n) < b) n++; return n; }; // ponytail: loop, gaps are days not years

/** Starts a new day: daily counters reset, hearts refill, a missed day breaks the streak unless freezes cover it. */
export function rollDay(s: Stats, day: string, who?: Who): Stats {
  const lg = rollLeague(s.league, s.weekXp, day, who); // a new day may also start a new league week (or redraw an old-format one)
  if (s.day === day) return lg.league === s.league ? s : { ...s, ...lg };
  let { streak, streakFreeze, lastActive } = s;
  if (lastActive && lastActive < day) {
    const missed = daysBetween(lastActive, day) - 1;
    if (missed > 0 && s.gameOn && streakFreeze >= missed) { streakFreeze -= missed; lastActive = addDays(day, -1); }
    else if (missed > 0) streak = 0;
  }
  // ponytail: hearts refill once a day instead of a timer.
  return { ...s, ...lg, day, streak, streakFreeze, lastActive, todayXp: 0, hearts: s.maxHearts, quests: QUESTS.map((q) => ({ ...q })) };
}

/** A finished lesson or practice session: streak, daily XP and quests. Returns the new stats. */
export function recordSession(s0: Stats, r: { xp: number; gems: number; kind: "lesson" | "practice" }, day: string): Stats {
  const s = rollDay(s0, day);
  const streak = s.lastActive === day ? s.streak : s.lastActive === addDays(day, -1) ? s.streak + 1 : 1;
  const todayXp = s.todayXp + r.xp;
  const quests = s.quests.map((q) => ({
    ...q, cur: q.cur + (q.id === "q1" ? r.xp : q.id === "q2" ? +(r.kind === "lesson") : +(r.kind === "practice")),
  }));
  const allDone = (qs: Quest[]) => qs.every((q) => q.cur >= q.goal);
  return {
    ...s, streak, bestStreak: Math.max(s.bestStreak, streak), lastActive: day,
    todayXp, bestDayXp: Math.max(s.bestDayXp, todayXp), gems: s.gems + r.gems, quests, weekXp: s.weekXp + r.xp, xpDays: logXp(s.xpDays, day, r.xp),
    chests: s.chests + +(allDone(quests) && !allDone(s.quests)), // all daily quests → one reward chest
  };
}

/** Days kept in `xpDays`; older ones are dropped so the stats JSON stays small. A year plus a month of margin,
 *  so the Year in Review (Dec 1–Jan 7) still sees every day of the year it recaps. */
export const XP_DAYS = 400;
function logXp(days: Record<string, number>, day: string, xp: number) {
  const from = addDays(day, 1 - XP_DAYS);
  return Object.fromEntries([...Object.entries(days).filter(([d]) => d >= from && d !== day), [day, (days[day] ?? 0) + xp]]);
}

/** The `n` days ending at `end`, oldest first. */
export const lastDays = (end: string, n: number) => Array.from({ length: n }, (_, i) => addDays(end, i - n + 1));

/** Running total per day: `before` plus everything up to and including that day. Days before the range count into the start. */
export function runningTotal(perDay: Record<string, number>, days: string[]) {
  let total = Object.entries(perDay).filter(([d]) => d < days[0]).reduce((a, [, n]) => a + n, 0);
  return days.map((d) => (total += perDay[d] ?? 0));
}

/** One graded answer counted for the accuracy chart. */
export function tally(acc: Stats["accuracy"], kind: Graded, ok: boolean): Stats["accuracy"] {
  const [right, total] = acc[kind] ?? [0, 0];
  return { ...acc, [kind]: [right + +ok, total + 1] };
}

/** Monday of `day`'s week, and the `n` weeks ending with it (oldest first), as YYYY-MM-DD. */
export function lastWeeks(day: string, n: number) {
  const [y, m, d] = day.split("-").map(Number);
  const monday = addDays(day, -((new Date(y, m - 1, d).getDay() + 6) % 7));
  return Array.from({ length: n }, (_, i) => addDays(monday, 7 * (i - n + 1)));
}
