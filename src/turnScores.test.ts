// Per-sentence score storage (#223): the real SQL from src/turnScores.ts against the sql.js test database.
import { test } from "node:test";
import assert from "node:assert/strict";
import initSqlJs from "sql.js";
import { runMigrations } from "./migrate.ts";
import { MIGRATIONS } from "./migrations.ts";
import { wrapSqlJs } from "./sqljs.ts";
import { listTalkScores, listTurnScores, saveTurnScore, type NewTurnScore } from "./turnScores.ts";

const SQL = await initSqlJs();

async function seeded() {
  const db = wrapSqlJs(new SQL.Database());
  await runMigrations(db, MIGRATIONS);
  await db.execute("INSERT INTO profiles(id, name, color, ui_lang, native_lang, stats) VALUES (1, 'a', 'green', 'en', 'en', '{}')");
  await db.execute("INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (10, 1, 'es', 'A1')");
  return db;
}
const row = (over: Partial<NewTurnScore> = {}): NewTurnScore => ({
  profileId: 1, enrollmentId: 10, source: "chat", talkId: "talk:1", turnIndex: 0, character: "Mia",
  text: "hola", score: { grammar: 90, vocab: 90, fluency: 90, corrected: "", note: "" }, goal: null, ...over,
});

test("a saved score is stored whole and read back", async () => {
  const db = await seeded();
  const score = { grammar: 60, vocab: 85, fluency: 70, corrected: "Yo soy Ana.", note: "Ser, not es." };
  const id = await saveTurnScore(db, row({ text: "Yo es Ana", score, goal: "travel" }));
  const [r] = await listTalkScores(db, "talk:1");
  assert.equal(r.id, id);
  assert.deepEqual(
    { profile: r.profile_id, enrollment: r.enrollment_id, source: r.source, talk: r.talk_id, turn: r.turn_index, character: r.character, text: r.text, corrected: r.corrected, note: r.note, grammar: r.grammar, vocab: r.vocab, fluency: r.fluency, goal: r.goal },
    { profile: 1, enrollment: 10, source: "chat", talk: "talk:1", turn: 0, character: "Mia", text: "Yo es Ana", corrected: "Yo soy Ana.", note: "Ser, not es.", grammar: 60, vocab: 85, fluency: 70, goal: "travel" });
  assert.match(r.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
});

test("a score saved without a goal reads back as NULL, like the legacy rows", async () => {
  const db = await seeded();
  await saveTurnScore(db, row({ goal: null }));
  assert.equal((await listTalkScores(db, "talk:1"))[0].goal, null);
  await db.execute(`INSERT INTO turn_scores(id, profile_id, enrollment_id, source, talk_id, turn_index, text, corrected, note, grammar, vocab, fluency)
VALUES ('legacy', 1, 10, 'chat', 'talk:old', 0, 'hola', '', '', 90, 90, 90)`);
  assert.equal((await listTalkScores(db, "talk:old"))[0].goal, null);
});

test("a profile's history is newest first, honours the limit, and stays within one enrollment", async () => {
  const db = await seeded();
  for (let i = 0; i < 3; i++) await saveTurnScore(db, row({ talkId: `talk:${i}`, turnIndex: i, text: `line ${i}` }));
  // saved in the same second, so insertion order (rowid) decides: the last one written is the newest
  assert.deepEqual((await listTurnScores(db, 1, 10)).map((r) => r.text), ["line 2", "line 1", "line 0"]);
  assert.deepEqual((await listTurnScores(db, 1, 10, 2)).map((r) => r.text), ["line 2", "line 1"]);
  assert.deepEqual(await listTurnScores(db, 2, 10), [], "another profile has nothing");

  // Two courses on one profile: the level card must see only the course it belongs to (#224, C1).
  await db.execute("INSERT INTO enrollments(id, profile_id, course_iso, level) VALUES (11, 1, 'fr', 'A1')");
  await saveTurnScore(db, row({ enrollmentId: 11, talkId: "talk:fr", text: "bonjour" }));
  assert.deepEqual((await listTurnScores(db, 1, 10)).map((r) => r.text), ["line 2", "line 1", "line 0"]);
  assert.deepEqual((await listTurnScores(db, 1, 11)).map((r) => r.text), ["bonjour"]);
});

test("one talk reads back in turn order, whatever order it was saved", async () => {
  const db = await seeded();
  for (const i of [2, 0, 1]) await saveTurnScore(db, row({ turnIndex: i, text: `t${i}` }));
  assert.deepEqual((await listTalkScores(db, "talk:1")).map((r) => [r.turn_index, r.text]), [[0, "t0"], [1, "t1"], [2, "t2"]]);
  assert.deepEqual(await listTalkScores(db, "talk:missing"), []);
});

test("a score with no enrollment is kept but belongs to no course list", async () => {
  const db = await seeded();
  await saveTurnScore(db, row({ enrollmentId: null, source: "tutor" }));
  assert.equal((await listTalkScores(db, "talk:1"))[0].enrollment_id, null);
  assert.deepEqual(await listTurnScores(db, 1, 10), [], "a tutor turn is not one course's turn");
  await db.execute("DELETE FROM profiles WHERE id = 1");
  assert.deepEqual(await listTurnScores(db, 1, 10), [], "cascade");
});
