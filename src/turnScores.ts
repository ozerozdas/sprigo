// Per-sentence scores over any SqlDb (#223): src/db.ts binds the app's database, the Node tests bind sql.js.
// Split from src/db.ts so the real SQL is exercised without the browser/Tauri module scope (src/contentCache.ts, #192).
import type { SqlDb } from "./migrate";
import type { TurnScore } from "./turnScore";
import type { LearningGoal } from "./learningGoal";

export type TurnScoreSource = "chat" | "rehearsal" | "tutor";
export type TurnScoreRow = {
  id: string; profile_id: number; enrollment_id: number | null; source: TurnScoreSource;
  talk_id: string; turn_index: number; character: string | null;
  text: string; corrected: string; note: string;
  grammar: number; vocab: number; fluency: number; goal: LearningGoal | null; created_at: string;
};
export type NewTurnScore = {
  profileId: number; enrollmentId: number | null; source: TurnScoreSource; talkId: string;
  turnIndex: number; character: string | null; text: string; score: TurnScore; goal: LearningGoal | null;
};
const TURN_SCORE_COLS = "id, profile_id, enrollment_id, source, talk_id, turn_index, character, text, corrected, note, grammar, vocab, fluency, goal, created_at";

/** Stores one scored sentence; the id is generated here like a tutor's. Returns it so a caller can point at the row. */
export async function saveTurnScore(d: SqlDb, x: NewTurnScore) {
  const id = crypto.randomUUID();
  await d.execute(
    `INSERT INTO turn_scores(id, profile_id, enrollment_id, source, talk_id, turn_index, character, text, corrected, note, grammar, vocab, fluency, goal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [id, x.profileId, x.enrollmentId, x.source, x.talkId, x.turnIndex, x.character, x.text,
      x.score.corrected, x.score.note, x.score.grammar, x.score.vocab, x.score.fluency, x.goal]);
  return id;
}
/**
 * One enrollment's latest scores, newest first: the level card reads these (#224), and a course change must not mix
 * the other course's turns in. created_at has one-second resolution, so rowid breaks a tie within the same second.
 */
export async function listTurnScores(d: SqlDb, profileId: number, enrollmentId: number, limit = 20): Promise<TurnScoreRow[]> {
  return d.select<TurnScoreRow>(`SELECT ${TURN_SCORE_COLS} FROM turn_scores WHERE profile_id = $1 AND enrollment_id = $2 ORDER BY created_at DESC, rowid DESC LIMIT $3`, [profileId, enrollmentId, limit]);
}
/** One talk's scores in turn order: the end-of-talk summary and tests read these. */
export async function listTalkScores(d: SqlDb, talkId: string): Promise<TurnScoreRow[]> {
  return d.select<TurnScoreRow>(`SELECT ${TURN_SCORE_COLS} FROM turn_scores WHERE talk_id = $1 ORDER BY turn_index`, [talkId]);
}
