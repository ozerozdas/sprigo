import { test } from "node:test";
import assert from "node:assert/strict";
import initSqlJs from "sql.js";
import { FutureSchemaError, runMigrations, schemaVersion, type Migration } from "./migrate.ts";
import { MIGRATIONS } from "./migrations.ts";
import { wrapSqlJs } from "./sqljs.ts";
import { USAGE_SQL } from "./usage.ts";

const SQL = await initSqlJs();
const fresh = () => wrapSqlJs(new SQL.Database());
const tables = async (db: ReturnType<typeof fresh>) =>
  (await db.select<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((r) => r.name);

const TABLES = ["activity", "ai_usage", "bookmarks", "content_cache", "device_settings", "enrollments", "journal", "memories", "mistakes", "profiles", "speech_sessions", "step_progress", "turn_scores", "tutors", "unit_notes", "words"];

/** Every table's rows, with row order normalised so snapshots compare independent of it. */
const snapshot = async (db: ReturnType<typeof fresh>) => {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const t of await tables(db))
    out[t] = (await db.select<Record<string, unknown>>(`SELECT * FROM ${t}`)).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return out;
};

test("empty database migrates to the latest version", async () => {
  const db = fresh();
  const r = await runMigrations(db, MIGRATIONS);
  const latest = Math.max(...MIGRATIONS.map((m) => m.v));
  assert.deepEqual(r, { from: 0, to: latest });
  assert.equal(await schemaVersion(db), latest);
  for (const t of TABLES) assert.ok((await tables(db)).includes(t), `table ${t} exists`);
});

test("existing pre-migration database (tables, user_version 0) keeps its data", async () => {
  const db = fresh();
  await db.execute(MIGRATIONS[0].sql); // what 0.1.x created, without user_version
  await db.execute("INSERT INTO device_settings(key, value) VALUES ($1, $2)", ["k", "v"]);
  assert.equal(await schemaVersion(db), 0);
  await runMigrations(db, MIGRATIONS);
  assert.equal(await schemaVersion(db), Math.max(...MIGRATIONS.map((m) => m.v)));
  assert.deepEqual(await db.select("SELECT key, value FROM device_settings"), [{ key: "k", value: "v" }]);
});

test("running twice is a no-op", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS);
  const again = await runMigrations(db, MIGRATIONS);
  assert.equal(again.from, again.to);
});

test("pending migrations apply in order", async () => {
  const db = fresh();
  const ms: Migration[] = [
    { v: 2, sql: "INSERT INTO t(x) VALUES ('two')" },
    { v: 1, sql: "CREATE TABLE t(x TEXT)" },
  ];
  await runMigrations(db, ms);
  assert.equal(await schemaVersion(db), 2);
  assert.deepEqual(await db.select("SELECT x FROM t"), [{ x: "two" }]);
});

test("a newer schema than the app knows throws FutureSchemaError and changes nothing", async () => {
  const db = fresh();
  await db.execute("PRAGMA user_version = 99");
  await assert.rejects(runMigrations(db, MIGRATIONS), (e: unknown) => e instanceof FutureSchemaError && e.found === 99 && e.known === Math.max(...MIGRATIONS.map((m) => m.v)));
  assert.equal(await schemaVersion(db), 99);
  assert.deepEqual(await tables(db), []);
});

test("a failing migration rolls back and keeps the previous version", async () => {
  const db = fresh();
  const ms: Migration[] = [
    { v: 1, sql: "CREATE TABLE a(x TEXT)" },
    { v: 2, sql: "CREATE TABLE b(x TEXT); INSERT INTO nope VALUES (1)" },
  ];
  await assert.rejects(runMigrations(db, ms));
  assert.equal(await schemaVersion(db), 1);
  assert.deepEqual(await tables(db), ["a"], "table b from the failed migration is rolled back");
});

test("backup runs once before migrating a database that has tables, never for an empty one", async () => {
  const calls: number[] = [];
  const backup = async (v: number) => { calls.push(v); };
  const ms: Migration[] = [{ v: 1, sql: "CREATE TABLE a(x TEXT)" }, { v: 2, sql: "CREATE TABLE b(x TEXT)" }];

  const empty = fresh();
  await runMigrations(empty, ms, backup);
  assert.deepEqual(calls, [], "no backup for a brand-new database");

  const old = fresh();
  await runMigrations(old, ms.slice(0, 1));
  await runMigrations(old, ms, backup);
  assert.deepEqual(calls, [2], "one backup, named after the target version");

  await runMigrations(old, ms, backup);
  assert.deepEqual(calls, [2], "no backup when nothing is pending");
});

test("v4: speech_sessions has nullable conditions and avoided", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS);
  const cols = await db.select<{ name: string; notnull: number }>("PRAGMA table_info(speech_sessions)");
  for (const c of ["conditions", "avoided"]) assert.equal(cols.find((x) => x.name === c)?.notnull, 0, c);
});

test("v7: bookmarks are one row per enrollment, kind and ref", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS);
  await db.execute("INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}')");
  await db.execute("INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (1, 1, 'es', 'A1')");
  const insert = "INSERT INTO bookmarks(enrollment_id, kind, ref) VALUES (1, $1, $2) ON CONFLICT DO NOTHING";
  await db.execute(insert, ["unit", "A1:greetings"]);
  await db.execute(insert, ["unit", "A1:greetings"]);
  await db.execute(insert, ["guide", "A1:greetings"]);
  assert.deepEqual(await db.select("SELECT kind, ref FROM bookmarks ORDER BY kind"), [{ kind: "guide", ref: "A1:greetings" }, { kind: "unit", ref: "A1:greetings" }]);
  await db.execute("DELETE FROM bookmarks WHERE enrollment_id = 1 AND kind = 'unit' AND ref = 'A1:greetings'");
  assert.deepEqual(await db.select("SELECT kind FROM bookmarks"), [{ kind: "guide" }]);
});

test("v8: ai_usage defaults created_at and rolls up by local month, feature and model", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS);
  await db.execute(`INSERT INTO ai_usage(provider, model, feature, input_tokens, output_tokens, created_at) VALUES
    ('openai', 'gpt-4o-mini', 'lesson', 100, 20, '2026-01-15 12:00:00'),
    ('openai', 'gpt-4o-mini', 'lesson', 50, 10, '2026-01-16 12:00:00'),
    ('ollama', 'qwen3:8b', 'check', 7, 3, '2026-02-01 12:00:00'),
    ('anthropic', 'claude-sonnet-4.5', 'tutor', 1, 2, '2026-02-01 12:00:00')`);
  await db.execute("INSERT INTO ai_usage(provider, model, feature, input_tokens, output_tokens) VALUES ('gemini', 'gemini-2.5-flash', 'guide', 1, 1)");
  const rows = await db.select<{ month: string; feature: string; provider: string; model: string; input_tokens: number; output_tokens: number }>(USAGE_SQL);
  assert.deepEqual(rows.filter((r) => r.month === "2026-01"), [
    { month: "2026-01", feature: "lesson", provider: "openai", model: "gpt-4o-mini", input_tokens: 150, output_tokens: 30 },
  ]);
  assert.deepEqual(rows.filter((r) => r.month === "2026-02").map((r) => r.feature).sort(), ["check", "tutor"]);
  const [now] = await db.select<{ created_at: string }>("SELECT created_at FROM ai_usage WHERE feature = 'guide'");
  assert.match(now.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
});

test("v9: custom tutors are one package per profile, with a source and a timestamp", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS);
  await db.execute("INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}')");
  await db.execute("INSERT INTO tutors(id, profile_id, data) VALUES ('custom:1', 1, '{}')");
  await db.execute("INSERT INTO tutors(id, profile_id, data, avatar, scene, source) VALUES ('custom:2', 1, '{}', 'data:image/png;base64,x', NULL, 'imported')");
  const rows = await db.select<{ id: string; source: string; avatar: string | null; created_at: string }>("SELECT id, source, avatar, created_at FROM tutors ORDER BY id");
  assert.deepEqual(rows.map((r) => [r.id, r.source, r.avatar]), [["custom:1", "local", null], ["custom:2", "imported", "data:image/png;base64,x"]]);
  for (const r of rows) assert.match(r.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  await assert.rejects(db.execute("INSERT INTO tutors(id, profile_id, data) VALUES ('custom:1', 1, '{}')"), "the id is the primary key");
});

test("v5 seeds FSRS state from word strength and keeps every word", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v <= 4));
  await db.execute("INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}')");
  await db.execute("INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (1, 1, 'es', 'A1')");
  for (const [w, s] of [["uno", 0], ["una", 1], ["dos", 2], ["tres", 3], ["cuatro", 4], ["cinco", 5]] as const)
    await db.execute("INSERT INTO words(enrollment_id, word, translation, strength, updated_at) VALUES (1, $1, 'x', $2, '2026-01-01 00:00:00')", [w, s]);
  await runMigrations(db, MIGRATIONS);
  const rows = await db.select<Record<string, unknown>>("SELECT word, state, stability, difficulty, reps, lapses, due, last_review FROM words ORDER BY strength, word");
  assert.equal(rows.length, 6);
  for (const [i, word] of ["uno", "una"].entries()) {
    const { due: newDue, ...fresh0 } = rows[i];
    assert.deepEqual(fresh0, { word, state: 0, stability: 0, difficulty: 0, reps: 0, lapses: 0, last_review: null });
    assert.match(String(newDue), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  }
  const seeded = (word: string, stability: number, reps: number, due: string) =>
    ({ word, state: 2, stability, difficulty: 5, reps, lapses: 0, due, last_review: "2026-01-01 00:00:00" });
  assert.deepEqual(rows.slice(2), [
    seeded("dos", 1, 1, "2026-01-02 00:00:00"),
    seeded("tres", 3, 2, "2026-01-04 00:00:00"),
    seeded("cuatro", 7, 3, "2026-01-08 00:00:00"),
    seeded("cinco", 15, 4, "2026-01-16 00:00:00"),
  ]);
});

// Orphans could only be written while `PRAGMA foreign_keys` was off, as it never was on before #184.
async function seedOrphans(db: ReturnType<typeof fresh>) {
  await db.execute("PRAGMA foreign_keys = OFF");
  await db.execute(`
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats, active_enrollment_id) VALUES (1, 'a', 'green', 'en', 'en', '{}', 10), (2, 'b', 'green', 'en', 'en', '{}', 99);
INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (10, 1, 'en', 'A1'), (30, 99, 'en', 'A1');
INSERT INTO step_progress(enrollment_id, step_id, state) VALUES (10, 's', 'done'), (99, 's', 'done');
INSERT INTO content_cache(enrollment_id, step_id, content) VALUES (10, 's', '{}'), (99, 's', '{}');
INSERT INTO mistakes(enrollment_id, item) VALUES (10, 'x'), (99, 'x');
INSERT INTO words(enrollment_id, word, translation) VALUES (10, 'w', 't'), (99, 'w', 't');
INSERT INTO bookmarks(enrollment_id, kind, ref) VALUES (10, 'unit', 'A1:greetings'), (99, 'unit', 'A1:greetings');
INSERT INTO unit_notes(enrollment_id, unit_ref, text) VALUES (10, 'A1:greetings', 'note'), (99, 'A1:greetings', 'note');
INSERT INTO journal(profile_id, day, text) VALUES (1, '2026-01-01', 'entry'), (99, '2026-01-01', 'entry');
INSERT INTO memories(profile_id, kind, text, source) VALUES (1, 'interest', 'x', 'tutor'), (99, 'interest', 'x', 'tutor');
INSERT INTO tutors(id, profile_id, data) VALUES ('custom:1', 1, '{}'), ('custom:99', 99, '{}');
INSERT INTO speech_sessions(profile_id, enrollment_id, mode, utterances, silences, wpm, pause_ratio, long_pauses, level, fillers, words, native_words, speech_ms) VALUES
  (1, 10, 'tutor', 1, 0, 90, 0.2, 0, 0.1, 0, 5, 0, 3000),
  (1, 99, 'tutor', 1, 0, 90, 0.2, 0, 0.1, 0, 5, 0, 3000),
  (99, 99, 'tutor', 1, 0, 90, 0.2, 0, 0.1, 0, 5, 0, 3000)`);
  await db.execute("PRAGMA foreign_keys = ON"); // the app opens the connection this way now
}

test("v11: drops rows whose parent is gone and keeps every valid row", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 11));
  await seedOrphans(db);

  await runMigrations(db, MIGRATIONS);
  assert.equal(await schemaVersion(db), Math.max(...MIGRATIONS.map((m) => m.v)));
  assert.deepEqual(await db.select("PRAGMA foreign_key_check"), [], "no constraint is left unsatisfied");

  assert.deepEqual(await db.select("SELECT id, active_enrollment_id FROM profiles"), [{ id: 1, active_enrollment_id: 10 }, { id: 2, active_enrollment_id: null }]);
  assert.deepEqual(await db.select("SELECT id FROM enrollments"), [{ id: 10 }]);
  for (const t of ["step_progress", "content_cache", "mistakes", "words", "bookmarks", "unit_notes"])
    assert.deepEqual(await db.select(`SELECT enrollment_id FROM ${t}`), [{ enrollment_id: 10 }], t);
  for (const t of ["journal", "memories", "tutors"])
    assert.deepEqual(await db.select(`SELECT profile_id FROM ${t}`), [{ profile_id: 1 }], t);
  assert.deepEqual(
    (await db.select<{ profile_id: number; enrollment_id: number | null }>("SELECT profile_id, enrollment_id FROM speech_sessions"))
      .map((s) => `${s.profile_id}:${s.enrollment_id ?? "null"}`)
      .sort(),
    ["1:10", "1:null"], // the NULL is the session whose enrollment was already gone
  );
});

test("v13: activity dates a completion and speech_sessions.who is nullable", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 13));
  await db.execute(`
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}');
INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (10, 1, 'es', 'A1')`);
  const before = await db.select<{ name: string }>("PRAGMA table_info(speech_sessions)");
  assert.equal(before.find((c) => c.name === "who"), undefined, "v12 has no who column");

  await runMigrations(db, MIGRATIONS);
  const cols = await db.select<{ name: string; notnull: number }>("PRAGMA table_info(speech_sessions)");
  assert.equal(cols.find((c) => c.name === "who")?.notnull, 0);

  await db.execute("INSERT INTO activity(profile_id, enrollment_id, step_id, xp, at) VALUES (1, 10, 'A1:greetings', 10, '2026-03-04 19:30:00')");
  await db.execute("INSERT INTO activity(profile_id, enrollment_id, xp) VALUES (1, NULL, 5)");
  const rows = await db.select<{ step_id: string | null; xp: number; at: string }>("SELECT step_id, xp, at FROM activity ORDER BY id");
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].step_id, rows[0].xp, rows[0].at], ["A1:greetings", 10, "2026-03-04 19:30:00"]);
  assert.deepEqual([rows[1].step_id, rows[1].xp], [null, 5], "the step and the enrollment are optional");
  assert.match(rows[1].at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual(await db.select("PRAGMA foreign_key_check"), []);
});

test("v14: turn_scores keeps a scored sentence and goes with its profile", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS);
  await db.execute(`
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}');
INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (10, 1, 'es', 'A1')`);
  await db.execute(`INSERT INTO turn_scores(id, profile_id, enrollment_id, source, talk_id, turn_index, character, text, corrected, note, grammar, vocab, fluency)
VALUES ('s1', 1, 10, 'chat', 'talk:1', 0, 'Mia', 'Yo es Ana', 'Yo soy Ana', 'Ser, not es.', 60, 85, 70)`);
  await db.execute(`INSERT INTO turn_scores(id, profile_id, enrollment_id, source, talk_id, turn_index, text, corrected, note, grammar, vocab, fluency)
VALUES ('s2', 1, NULL, 'tutor', 'talk:2', 1, 'Hola', '', '', 90, 90, 90)`);
  const rows = await db.select<{ id: string; enrollment_id: number | null; character: string | null; grammar: number }>(
    "SELECT id, enrollment_id, character, grammar FROM turn_scores ORDER BY id");
  assert.deepEqual(rows, [
    { id: "s1", enrollment_id: 10, character: "Mia", grammar: 60 },
    { id: "s2", enrollment_id: null, character: null, grammar: 90 },
  ]);
  await db.execute("DELETE FROM profiles WHERE id = 1");
  assert.deepEqual(await db.select("SELECT id FROM turn_scores"), [], "cascade");
});

test("v15: a character gets its own XP row and an old memory stays shared", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 15));
  await db.execute(`
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}');
INSERT INTO memories(profile_id, kind, text, source) VALUES (1, 'interest', 'Likes trains', 'chat')`);
  const before = await db.select<{ name: string }>("PRAGMA table_info(memories)");
  assert.equal(before.find((c) => c.name === "character_id"), undefined, "v14 has no character_id column");

  await runMigrations(db, MIGRATIONS);
  const cols = await db.select<{ name: string; notnull: number }>("PRAGMA table_info(memories)");
  assert.equal(cols.find((c) => c.name === "character_id")?.notnull, 0, "character_id is nullable");
  assert.equal((await db.select<{ character_id: string | null }>("SELECT character_id FROM memories"))[0].character_id, null, "an old memory stays shared");

  await db.execute("INSERT INTO memories(profile_id, kind, text, source, character_id) VALUES (1, 'goal', 'Wants to visit Rome', 'chat', 'mia')");
  await db.execute("INSERT INTO character_relationship(profile_id, character_id, xp) VALUES (1, 'mia', 60)");
  await db.execute("INSERT INTO character_relationship(profile_id, character_id) VALUES (1, 'custom:t-1')");
  const rel = await db.select<{ character_id: string; xp: number; seen: number }>(
    "SELECT character_id, xp, seen FROM character_relationship ORDER BY character_id");
  assert.deepEqual(rel, [
    { character_id: "custom:t-1", xp: 0, seen: 0 },
    { character_id: "mia", xp: 60, seen: 0 },
  ]);
  const relCols = (await db.select<{ name: string }>("PRAGMA table_info(character_relationship)")).map((c) => c.name);
  assert.equal(relCols.includes("level"), false, "the level is derived, never stored");
  assert.deepEqual(await db.select("PRAGMA foreign_key_check"), []);

  await db.execute("DELETE FROM profiles WHERE id = 1");
  assert.deepEqual(await db.select("SELECT character_id FROM character_relationship"), [], "cascade");
});

test("v16: tutors gain nullable art and origin columns without touching old rows", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 16));
  await db.execute(`
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}');
INSERT INTO tutors(id, profile_id, data, source) VALUES ('custom:1', 1, '{"name":"Ada"}', 'local')`);
  const before = (await db.select<{ name: string }>("PRAGMA table_info(tutors)")).map((c) => c.name);
  assert.equal(before.includes("art"), false);
  assert.equal(before.includes("origin"), false);

  await runMigrations(db, MIGRATIONS);
  const cols = await db.select<{ name: string; notnull: number }>("PRAGMA table_info(tutors)");
  assert.equal(cols.find((c) => c.name === "art")?.notnull, 0);
  assert.equal(cols.find((c) => c.name === "origin")?.notnull, 0);
  const rows = await db.select<{ art: string | null; origin: string | null }>("SELECT art, origin FROM tutors");
  assert.deepEqual(rows, [{ art: null, origin: null }]);

  await db.execute("UPDATE tutors SET art = $1, origin = $2 WHERE id = 'custom:1'",
    ["<svg viewBox=\"0 0 200 200\"></svg>", JSON.stringify({ kind: "url", url: "https://example.com/t.json", version: "1.0.0", customized: false })]);
  assert.deepEqual(await db.select("SELECT art, origin FROM tutors"), [{ art: "<svg viewBox=\"0 0 200 200\"></svg>", origin: JSON.stringify({ kind: "url", url: "https://example.com/t.json", version: "1.0.0", customized: false }) }]);
});

test("v17: enrollments gain a goal defaulting to general and turn_scores keep the goal they were scored under", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 17));
  await db.execute(`
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}');
INSERT INTO enrollments(id, profile_id, course_iso, level, xp) VALUES (10, 1, 'es', 'A1', 40);
INSERT INTO turn_scores(id, profile_id, enrollment_id, source, talk_id, turn_index, text, corrected, note, grammar, vocab, fluency)
VALUES ('s1', 1, 10, 'chat', 'talk:1', 0, 'Hola', '', '', 90, 90, 90)`);
  const before = (await db.select<{ name: string }>("PRAGMA table_info(enrollments)")).map((c) => c.name);
  assert.equal(before.includes("goal"), false, "v16 has no goal column");

  await runMigrations(db, MIGRATIONS);
  const eCols = await db.select<{ name: string; notnull: number; dflt_value: string | null }>("PRAGMA table_info(enrollments)");
  const goal = eCols.find((c) => c.name === "goal");
  assert.equal(goal?.notnull, 1, "enrollments.goal is NOT NULL");
  assert.equal(goal?.dflt_value, "'general'");
  const tCols = await db.select<{ name: string; notnull: number }>("PRAGMA table_info(turn_scores)");
  assert.equal(tCols.find((c) => c.name === "goal")?.notnull, 0, "turn_scores.goal is nullable");

  assert.deepEqual(await db.select("SELECT id, level, xp, goal FROM enrollments"), [{ id: 10, level: "A1", xp: 40, goal: "general" }]);
  assert.deepEqual(await db.select("SELECT id, goal FROM turn_scores"), [{ id: "s1", goal: null }], "a legacy score keeps no goal");

  await db.execute("UPDATE enrollments SET goal = 'travel' WHERE id = 10");
  assert.deepEqual(await db.select("SELECT goal FROM enrollments"), [{ goal: "travel" }]);
  await assert.rejects(db.execute("UPDATE enrollments SET goal = NULL WHERE id = 10"), "a goal is always set");
});

test("v11: a v10 database with no orphans comes through untouched", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 11));
  // Written with foreign keys on (src/sqljs.ts), the way the app has written since #184.
  await db.execute(`
INSERT INTO device_settings(key, value) VALUES ('lang', 'en');
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats, active_enrollment_id) VALUES (1, 'a', 'green', 'en', 'en', '{"streak":3}', 10);
INSERT INTO enrollments(id, profile_id, course_iso, level, xp) VALUES (10, 1, 'en', 'A1', 30);
INSERT INTO step_progress(enrollment_id, step_id, state, legendary) VALUES (10, 'A1:greetings', 'done', 1);
INSERT INTO content_cache(enrollment_id, step_id, content) VALUES (10, 'A1:greetings', '{}');
INSERT INTO mistakes(enrollment_id, item) VALUES (10, 'word:hello');
INSERT INTO words(enrollment_id, word, translation, strength) VALUES (10, 'hello', 'hola', 2);
INSERT INTO bookmarks(enrollment_id, kind, ref) VALUES (10, 'unit', 'A1:greetings');
INSERT INTO unit_notes(enrollment_id, unit_ref, text) VALUES (10, 'A1:greetings', 'note');
INSERT INTO journal(profile_id, day, text) VALUES (1, '2026-01-01', 'entry');
INSERT INTO memories(profile_id, kind, text, source) VALUES (1, 'interest', 'music', 'tutor');
INSERT INTO tutors(id, profile_id, data) VALUES ('custom:1', 1, '{}');
INSERT INTO ai_usage(provider, model, feature, input_tokens, output_tokens) VALUES ('openai', 'gpt-4o-mini', 'lesson', 10, 2);
INSERT INTO speech_sessions(profile_id, enrollment_id, mode, utterances, silences, wpm, pause_ratio, long_pauses, level, fillers, words, native_words, speech_ms) VALUES
  (1, 10, 'tutor', 1, 0, 90, 0.2, 0, 0.1, 0, 5, 0, 3000),
  (1, NULL, 'free', 1, 0, 90, 0.2, 0, 0.1, 0, 5, 0, 3000)`);
  const before = await snapshot(db);

  await runMigrations(db, MIGRATIONS.filter((m) => m.v <= 11));
  assert.deepEqual(await snapshot(db), before, "v11 removes nothing when every parent exists");
  assert.deepEqual(await db.select("PRAGMA foreign_key_check"), []);
});

test("v11: applying the cleanup twice is idempotent", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 11));
  await seedOrphans(db);
  const v11 = MIGRATIONS.find((m) => m.v === 11)!;

  await db.execute(v11.sql);
  const once = await snapshot(db);
  assert.deepEqual(await db.select("PRAGMA foreign_key_check"), []);

  await db.execute(v11.sql);
  assert.deepEqual(await snapshot(db), once, "the second pass finds nothing left to remove");
  assert.deepEqual(await db.select("PRAGMA foreign_key_check"), []);
});

test("runMigrations leaves foreign keys enforced", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS);
  const [pragma] = await db.select<{ foreign_keys: number }>("PRAGMA foreign_keys");
  assert.equal(pragma.foreign_keys, 1);
});

test("v12: drops only the content_cache keys written before levels were part of them", async () => {
  const db = fresh();
  await runMigrations(db, MIGRATIONS.filter((m) => m.v < 12));
  await db.execute(`
INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}');
INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (10, 1, 'en', 'A1')`);
  const legacy = ["story:greetings", "guide:greetings", "practice:greetings", "word:hello", "word:b1"];
  const kept = ["story:A1:greetings", "guide:B2:food", "practice:C1:society-and-environment", "word:A1:hello", "write:A1:greetings",
    "episode:A1:greetings", "listen:A1:greetings", "legend:greet-1", "garden:note", "A1:checkpoint", "greet-1", "storyline"];
  for (const k of [...legacy, ...kept])
    await db.execute("INSERT INTO content_cache(enrollment_id, step_id, content) VALUES (10, $1, '{}')", [k]);

  await runMigrations(db, MIGRATIONS);
  const left = (await db.select<{ step_id: string }>("SELECT step_id FROM content_cache")).map((r) => r.step_id).sort();
  assert.deepEqual(left, [...kept].sort());
});
