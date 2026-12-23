import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import initSqlJs from "sql.js";
import { parseCourse } from "../course.ts";
import { MIGRATIONS } from "../migrations.ts";
import { runMigrations } from "../migrate.ts";
import { wrapSqlJs } from "../sqljs.ts";
import { addDays, rollDay, today } from "../progress.ts";
import { FAMILIES, achievements } from "../achievements.ts";
import { applyScenario } from "./seeds.ts";
import type { ScenarioId } from "./registry.ts";

const SQL = await initSqlJs();
const es = parseCourse(readFileSync(new URL("../../courses/es.yml", import.meta.url), "utf8"), "es.yml");

async function fresh() {
  const db = wrapSqlJs(new SQL.Database());
  await runMigrations(db, MIGRATIONS);
  return db;
}

type Db = Awaited<ReturnType<typeof fresh>>;
const rows = <T = Record<string, unknown>>(db: Db, sql: string, args?: unknown[]) => db.select<T>(sql, args);
const setting = async (db: Db, key: string) =>
  (await rows<{ value: string | null }>(db, "SELECT value FROM device_settings WHERE key = $1", [key]))[0]?.value ?? null;
const statsOf = async (db: Db, id = 1) =>
  JSON.parse((await rows<{ stats: string }>(db, "SELECT stats FROM profiles WHERE id = $1", [id]))[0]!.stats) as Record<string, any>;
const snapshot = async (db: Db) => {
  const out: Record<string, unknown[]> = {};
  for (const t of ["profiles", "enrollments", "step_progress", "words", "device_settings"]) {
    out[t] = (await rows(db, `SELECT * FROM ${t}`)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  return out;
};
const doneIds = async (db: Db, enrollmentId: number) =>
  (await rows<{ step_id: string; legendary: number }>(db, "SELECT step_id, legendary FROM step_progress WHERE enrollment_id = $1 AND state = 'done'", [enrollmentId]));

const M2_IDS: ScenarioId[] = [
  "progress-new", "progress-streak", "progress-level", "progress-achievements", "progress-roll",
  "drops-empty", "drops-off", "drops-rich", "game-off", "course-none", "course-picker", "course-midlesson",
];
const M3_SEED_IDS: ScenarioId[] = [
  "ai-none", "ai-ok", "ai-error", "ai-slow", "ai-nokey", "tts-nokey", "tts-slow", "net-offline", "net-online",
];

test("seeds are idempotent and never touch a non-empty DB", async () => {
  for (const id of [...M2_IDS, ...M3_SEED_IDS]) {
    const db = await fresh();
    assert.equal(await applyScenario(db, [es], id), true, `${id} seeds on an empty DB`);
    const before = await snapshot(db);
    assert.equal(await applyScenario(db, [es], id), false, `${id} skips a seeded DB`);
    assert.deepEqual(await snapshot(db), before, `${id} is unchanged by a second apply`);
  }
  const db = await fresh();
  await applyScenario(db, [es], "progress-new");
  assert.equal(await applyScenario(db, [es], "drops-empty"), false);
  assert.equal((await statsOf(db)).hearts, 5, "a different scenario does not overwrite progress-new");
});

test("boot scenarios are prepared by devInstall, not SQL seeds; unknown ids are no-ops", async () => {
  for (const id of ["boot-future", "boot-corrupt", "boot-locked", "boot-unreachable", "nope"] as ScenarioId[]) {
    const db = await fresh();
    assert.equal(await applyScenario(db, [es], id), false);
    assert.equal((await rows<{ n: number }>(db, "SELECT count(*) AS n FROM profiles"))[0]!.n, 0);
  }
});

test("base profile: Spanish course, native English, mock AI, auto sign-in", async () => {
  const db = await fresh();
  await applyScenario(db, [es], "progress-new");
  const [p] = await rows<{ id: number; native_lang: string; ui_lang: string; active_enrollment_id: number }>(db, "SELECT * FROM profiles");
  assert.equal(p!.native_lang, "en");
  assert.equal(p!.ui_lang, "en");
  assert.deepEqual(await rows(db, "SELECT course_iso, level, xp FROM enrollments"), [{ course_iso: "es", level: "A1", xp: 0 }]);
  assert.equal(await setting(db, "last_profile"), String(p!.id));
  assert.deepEqual(JSON.parse((await setting(db, "ai"))!), { provider: "ollama", baseURL: "http://localhost:11434", model: "mock:latest" });
});

test("progress-new: fresh profile with no done steps", async () => {
  const db = await fresh();
  await applyScenario(db, [es], "progress-new");
  const s = await statsOf(db);
  assert.equal(s.day, today());
  assert.equal(s.hearts, 5);
  assert.equal(s.streak, 0);
  assert.equal(s.gems, 0);
  assert.equal(s.gameOn, true);
  assert.equal(s.gameAsked, true, "dev scenarios skip the one-time game style sheet");
  assert.equal((await doneIds(db, 1)).length, 0);
  assert.equal((await rows(db, "SELECT 1 FROM words")).length, 0);
});

test("progress-streak: 30-day streak, best 45, xpDays backfilled 30 days", async () => {
  const db = await fresh();
  await applyScenario(db, [es], "progress-streak");
  const s = await statsOf(db);
  assert.equal(s.streak, 30);
  assert.equal(s.bestStreak, 45);
  assert.equal(s.lastActive, today());
  assert.equal(Object.keys(s.xpDays).length, 30);
  assert.ok(today() in s.xpDays);
  assert.equal((await rows<{ xp: number }>(db, "SELECT xp FROM enrollments"))[0]!.xp, 1800);
});

test("progress-level: B1, ~3000 XP, most A1/A2 steps done, legendaries and words", async () => {
  const db = await fresh();
  await applyScenario(db, [es], "progress-level");
  const [e] = await rows<{ level: string; xp: number }>(db, "SELECT level, xp FROM enrollments");
  assert.equal(e!.level, "B1");
  assert.equal(e!.xp, 3000);
  const done = await doneIds(db, 1);
  const a1 = new Set(es.levels.A1!.units.flatMap((u) => u.steps.map((s) => s.id)));
  const a2 = new Set(es.levels.A2!.units.flatMap((u) => u.steps.map((s) => s.id)));
  const doneA1 = done.filter((r) => a1.has(r.step_id)).length;
  const doneA2 = done.filter((r) => a2.has(r.step_id)).length;
  assert.equal(doneA1, 32);
  assert.equal(doneA2, 28);
  assert.equal(done.filter((r) => r.legendary === 1).length, 3);
  assert.equal((await rows(db, "SELECT 1 FROM words")).length, 24);
});

test("progress-achievements: every family earned, with partial tiers", async () => {
  const db = await fresh();
  await applyScenario(db, [es], "progress-achievements");
  const s = await statsOf(db);
  assert.ok(s.bestStreak >= 100);
  assert.equal(s.bestDayXp, 300);
  const [e] = await rows<{ xp: number }>(db, "SELECT xp FROM enrollments");
  assert.ok(e!.xp >= 5000);
  const done = await doneIds(db, 1);
  assert.ok(done.filter((r) => !r.step_id.includes(":")).length >= 100);
  assert.ok(done.filter((r) => r.step_id.startsWith("story:")).length >= 20);
  assert.ok(done.filter((r) => r.legendary === 1).length >= 10);
  const words = (await rows(db, "SELECT 1 FROM words")).length;
  assert.ok(words >= 200);
  const list = achievements({
    bestStreak: s.bestStreak, bestDayXp: s.bestDayXp, xp: e!.xp, words,
    legendary: done.filter((r) => r.legendary === 1).length,
    lessons: done.filter((r) => !r.step_id.includes(":")).length,
    stories: done.filter((r) => r.step_id.startsWith("story:")).length,
  });
  for (const f of FAMILIES) assert.ok(list.some((a) => a.family === f.id && a.earned), `family ${f.id} earned`);
  assert.ok(list.some((a) => !a.earned), "some tiers stay partial");
});

test("progress-roll: yesterday's state rolls over and refills hearts", async () => {
  const db = await fresh();
  await applyScenario(db, [es], "progress-roll");
  const yesterday = addDays(today(), -1);
  const s = await statsOf(db);
  assert.equal(s.lastActive, yesterday);
  assert.equal(s.streak, 5);
  assert.equal(s.day, yesterday);
  assert.equal(s.hearts, 2);
  const rolled = rollDay(s as any, today());
  assert.equal(rolled.day, today());
  assert.equal(rolled.hearts, 5);
  assert.equal(rolled.todayXp, 0);
  assert.equal(rolled.streak, 5, "yesterday is not a missed day");
});

test("drops presets", async () => {
  let db = await fresh();
  await applyScenario(db, [es], "drops-empty");
  let s = await statsOf(db);
  assert.equal(s.hearts, 0);
  assert.equal(s.heartsOn, true);
  assert.equal(s.gems, 0);
  assert.equal(await setting(db, "last_profile"), "1");

  db = await fresh();
  await applyScenario(db, [es], "drops-off");
  assert.equal((await statsOf(db)).heartsOn, false);

  db = await fresh();
  await applyScenario(db, [es], "drops-rich");
  s = await statsOf(db);
  assert.equal(s.gems, 1000);
  assert.equal(s.chests, 3);
  assert.equal(s.legendTickets, 2);
  assert.equal(s.hearts, 5);
});

test("game presets", async () => {
  const db = await fresh();
  await applyScenario(db, [es], "game-off");
  const s = await statsOf(db);
  assert.equal(s.gameOn, false);
  assert.equal(s.gameAsked, true);
  assert.equal(s.heartsOn, true);
  assert.equal(s.streak, 12);
  assert.equal(s.chests, 2);
  assert.equal(s.gems, 250);
});

test("course presets: no course, picker, mid-lesson", async () => {
  let db = await fresh();
  await applyScenario(db, [es], "course-none");
  assert.equal((await rows<{ n: number }>(db, "SELECT count(*) AS n FROM enrollments"))[0]!.n, 0);
  assert.equal((await rows<{ n: number }>(db, "SELECT count(*) AS n FROM profiles"))[0]!.n, 1);
  assert.equal(await setting(db, "last_profile"), "1");

  db = await fresh();
  await applyScenario(db, [es], "course-picker");
  assert.equal((await rows<{ n: number }>(db, "SELECT count(*) AS n FROM profiles"))[0]!.n, 2);
  assert.equal(await setting(db, "last_profile"), null, "last_profile cleared");

  db = await fresh();
  await applyScenario(db, [es], "course-midlesson");
  const a1 = es.levels.A1!.units.flatMap((u) => u.steps.map((s) => s.id));
  const done = new Set((await doneIds(db, 1)).map((r) => r.step_id));
  assert.deepEqual([...done].sort(), a1.slice(0, 5).sort());
  assert.ok(!done.has(a1[5]!), "the next step is the current one");
  assert.equal(await setting(db, "last_profile"), "1");
});

test("ai presets: no ai setting, mock ollama, or OpenAI without a key", async () => {
  let db = await fresh();
  await applyScenario(db, [es], "ai-none");
  assert.equal(await setting(db, "ai"), null, "ai-none has no provider (first-run setup)");
  assert.equal(await setting(db, "last_profile"), "1");

  for (const id of ["ai-ok", "ai-error", "ai-slow"] as ScenarioId[]) {
    db = await fresh();
    await applyScenario(db, [es], id);
    assert.deepEqual(JSON.parse((await setting(db, "ai"))!), { provider: "ollama", baseURL: "http://localhost:11434", model: "mock:latest" });
    assert.equal(await setting(db, "last_profile"), "1");
  }

  db = await fresh();
  await applyScenario(db, [es], "ai-nokey");
  const ai = JSON.parse((await setting(db, "ai"))!);
  assert.equal(ai.provider, "openai");
  assert.equal(ai.model, "gpt-4o-mini");
  assert.equal(await setting(db, "last_profile"), "1");
});

test("tts presets and net presets seed a base profile with the right settings", async () => {
  let db = await fresh();
  await applyScenario(db, [es], "tts-nokey");
  assert.equal(await setting(db, "tts"), "elevenlabs");
  assert.equal(await setting(db, "last_profile"), "1");
  assert.ok(JSON.parse((await setting(db, "ai"))!).provider === "ollama", "story generation can reach the shim");

  db = await fresh();
  await applyScenario(db, [es], "tts-slow");
  assert.equal(await setting(db, "tts"), "local");

  for (const id of ["net-offline", "net-online"] as ScenarioId[]) {
    db = await fresh();
    await applyScenario(db, [es], id);
    assert.equal((await rows<{ n: number }>(db, "SELECT count(*) AS n FROM profiles"))[0]!.n, 1);
    assert.equal(JSON.parse((await setting(db, "ai"))!).provider, "ollama");
    assert.equal(await setting(db, "last_profile"), "1");
  }
});
