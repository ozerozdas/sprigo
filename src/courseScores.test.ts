import { test } from "node:test";
import assert from "node:assert/strict";
import { EVAL_VERSION, MIN_SCORE_ITEMS, courseScoreFor, scoreModelKey, type CourseScore } from "./courseScores.ts";
import { COURSE_SCORES } from "./courseScoresData.ts";

const row = (over: Partial<CourseScore> = {}): CourseScore => ({
  course: "es", model: "qwen3.5:4b-mlx", accuracy: 70, items: 33, steps: 3, date: "2026-12-15", evalVersion: EVAL_VERSION, ...over,
});

test("scoreModelKey normalizes case, :latest and the -mlx build", () => {
  assert.equal(scoreModelKey(" Qwen3.5:4B-mlx:latest "), "qwen3.5:4b");
  assert.equal(scoreModelKey("qwen3.5:4b"), "qwen3.5:4b");
  assert.equal(scoreModelKey("gemma4:e2b-mlx"), "gemma4:e2b");
  assert.equal(scoreModelKey("qwen3:8b:latest"), "qwen3:8b");
});

test("courseScoreFor matches the model by normalized key and keeps the newest date", () => {
  const rows = [
    row({ model: "qwen3.5:4b-mlx", accuracy: 50, date: "2026-12-01" }),
    row({ model: "qwen3.5:4b-mlx", accuracy: 82, date: "2026-12-15" }),
    row({ model: "qwen3:8b", accuracy: 90 }),
    row({ course: "ro", model: "qwen3.5:4b", accuracy: 99 }),
  ];
  assert.equal(courseScoreFor("ES", "qwen3.5:4b", rows)?.accuracy, 82);
  assert.equal(courseScoreFor("es", "qwen3.5:4b-mlx:latest", rows)?.accuracy, 82);
  assert.equal(courseScoreFor("es", "qwen3:8b", rows)?.accuracy, 90);
  assert.equal(courseScoreFor("fr", "qwen3.5:4b", rows), null);
  assert.equal(courseScoreFor("es", "", rows), null);
  assert.equal(courseScoreFor("", "qwen3.5:4b", rows), null);
});

test("courseScoreFor ignores stale eval versions and undersized samples", () => {
  const stale = row({ accuracy: 99, date: "2026-12-16", evalVersion: EVAL_VERSION - 1 });
  const current = row({ accuracy: 70, date: "2026-12-15" });
  assert.equal(courseScoreFor("es", "qwen3.5:4b", [stale, current])?.accuracy, 70);
  assert.equal(courseScoreFor("es", "qwen3.5:4b", [stale]), null);

  assert.equal(MIN_SCORE_ITEMS, 30);
  assert.equal(courseScoreFor("es", "qwen3.5:4b", [row({ items: MIN_SCORE_ITEMS - 1 })]), null);
  assert.equal(courseScoreFor("es", "qwen3.5:4b", [row({ items: MIN_SCORE_ITEMS })])?.accuracy, 70);
});

test("the bundled course scores are in range and name a course, model, sample, date and eval version", () => {
  for (const r of COURSE_SCORES) {
    assert.match(r.course, /^[a-z]{2,3}(-[A-Z]{2})?$/, `${r.course}: course iso`);
    assert.ok(r.model.trim(), `${r.course}: model`);
    assert.ok(r.accuracy >= 0 && r.accuracy <= 100, `${r.course}/${r.model}: accuracy is a percentage`);
    assert.ok(Number.isInteger(r.items) && r.items > 0, `${r.course}/${r.model}: items counted`);
    assert.ok(Number.isInteger(r.steps) && r.steps > 0, `${r.course}/${r.model}: steps recorded`);
    assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/, `${r.course}/${r.model}: date recorded`);
    assert.ok(Number.isInteger(r.evalVersion) && r.evalVersion >= 1, `${r.course}/${r.model}: eval version recorded`);
  }
});
