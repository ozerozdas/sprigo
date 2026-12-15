import { test } from "node:test";
import assert from "node:assert/strict";
import { EVAL_VERSION, bestCourseScore, courseScoresFor, type CourseScore } from "./courseScores.ts";
import { COURSE_SCORES } from "./courseScoresData.ts";

const row = (over: Partial<CourseScore> = {}): CourseScore => ({
  course: "es", model: "qwen3.5:4b-mlx", accuracy: 70, items: 12, date: "2026-12-15", evalVersion: EVAL_VERSION, ...over,
});

test("courseScoresFor keeps one row per model, newest date first, best accuracy first", () => {
  const rows = [
    row({ model: "qwen3:8b", accuracy: 50, date: "2026-12-01" }),
    row({ model: "qwen3:8b", accuracy: 60, date: "2026-12-15" }),
    row({ model: "gemma4:e2b-mlx", accuracy: 80 }),
    row({ model: "qwen3.5:4b-mlx", accuracy: 80 }),
  ];
  const got = courseScoresFor("es", rows);
  assert.deepEqual(got.map((r) => [r.model, r.accuracy, r.date]), [
    ["gemma4:e2b-mlx", 80, "2026-12-15"],
    ["qwen3.5:4b-mlx", 80, "2026-12-15"],
    ["qwen3:8b", 60, "2026-12-15"],
  ]);
});

test("bestCourseScore picks the highest accuracy, or null when the course has no score", () => {
  const rows = [row({ accuracy: 42 }), row({ model: "gemma4:e2b-mlx", accuracy: 71, date: "2026-12-14" })];
  assert.equal(bestCourseScore("ES", rows)?.accuracy, 71);
  assert.equal(bestCourseScore("es", rows)?.model, "gemma4:e2b-mlx");
  assert.equal(bestCourseScore("fr", rows), null);
  assert.equal(bestCourseScore("", rows), null);
});

test("courseScoresFor ignores other courses and a blank model name", () => {
  const rows = [row({ course: "es" }), row({ course: "ro", accuracy: 99 }), row({ model: "  " })];
  assert.deepEqual(courseScoresFor("es", rows).map((r) => r.course), ["es"]);
  assert.deepEqual(courseScoresFor("de", rows), []);
});

test("the bundled course scores are in range and name a course, model, date and eval version", () => {
  for (const r of COURSE_SCORES) {
    assert.match(r.course, /^[a-z]{2,3}(-[A-Z]{2})?$/, `${r.course}: course iso`);
    assert.ok(r.model.trim(), `${r.course}: model`);
    assert.ok(r.accuracy >= 0 && r.accuracy <= 100, `${r.course}/${r.model}: accuracy is a percentage`);
    assert.ok(Number.isInteger(r.items) && r.items > 0, `${r.course}/${r.model}: items counted`);
    assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/, `${r.course}/${r.model}: date recorded`);
    assert.ok(Number.isInteger(r.evalVersion) && r.evalVersion >= 1, `${r.course}/${r.model}: eval version recorded`);
  }
});
