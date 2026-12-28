import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCourse } from "./course.ts";
import { JOURNAL_MAX, NOTE_MAX } from "./notes.ts";
import { appendText, resolveQuickNoteTarget } from "./quickNote.ts";

const course = parseCourse(`
name: Test
native_name: Test
iso: es
levels:
  A1:
    title: Beginner
    units:
      - id: greetings
        title: Greetings & Introductions
        steps:
          - { id: basic-greetings, title: Basic Greetings, activities: [{ type: learn }] }
      - id: numbers
        title: Numbers & Colors
        steps:
          - { id: numbers-1-10, title: Numbers 1–10, activities: [{ type: learn }] }
  A2:
    title: Elementary
    units:
      - id: greetings
        title: A2 Greetings
        steps:
          - { id: a2-step, title: A2 Step, activities: [{ type: learn }] }
`, "test.yml");

const unit = (target: ReturnType<typeof resolveQuickNoteTarget>) => target.kind === "unit" ? target : assert.fail("expected a unit target");

test("append keeps existing text and separates the new note with a blank line", () => {
  assert.deepEqual(appendText("", "hola", 100), { ok: true, text: "hola" });
  assert.deepEqual(appendText("  hola  ", "  amigo\r\n", 100), { ok: true, text: "hola\n\namigo" });
});

test("append refuses empty and over-limit notes instead of truncating", () => {
  assert.deepEqual(appendText("hola", "  \n ", 100), { ok: false, reason: "empty" });
  assert.deepEqual(appendText("hola", "amigo", "hola\n\namigo".length), { ok: true, text: "hola\n\namigo" });
  assert.deepEqual(appendText("hola", "amigo", "hola\n\namigo".length - 1), { ok: false, reason: "full" });
  assert.deepEqual(appendText("x".repeat(NOTE_MAX), "more", NOTE_MAX), { ok: false, reason: "full" });
  assert.deepEqual(appendText("", "x".repeat(JOURNAL_MAX + 1), JOURNAL_MAX), { ok: false, reason: "full" });
});

test("no lesson, or no course, saves to today's journal", () => {
  const day = "2026-06-15";
  assert.deepEqual(resolveQuickNoteTarget({ course, level: "A1", lessonId: null, day }), { kind: "journal", day });
  assert.deepEqual(resolveQuickNoteTarget({ course: null, level: "A1", lessonId: "basic-greetings", day }), { kind: "journal", day });
});

test("a step or unit lesson resolves to its own unit and title", () => {
  const t = unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: "numbers-1-10", day: "2026-06-15" }));
  assert.equal(t.ref, "A1:numbers");
  assert.equal(t.title, "Numbers & Colors");
  const legend = unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: "legend:basic-greetings", day: "2026-06-15" }));
  assert.equal(legend.ref, "A1:greetings");
  assert.equal(legend.title, "Greetings & Introductions");
});

test("story, write, listen and episode ids use their own level:unit, even when the id repeats across levels", () => {
  const day = "2026-06-15";
  for (const id of ["story:A2:greetings", "write:A2:greetings", "listen:A2:greetings", "episode:A2:greetings"]) {
    const t = unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: id, day }));
    assert.equal(t.ref, "A2:greetings", id);
    assert.equal(t.title, "A2 Greetings", id);
  }
  // A story for a unit not in the course falls back to the current unit rather than a missing title.
  assert.equal(unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: "story:A1:missing", day })).title, "Greetings & Introductions");
});

test("unit test and chest ids find the unit, preferring the learner's level", () => {
  assert.equal(unit(resolveQuickNoteTarget({ course, level: "A2", lessonId: "unit-test:greetings", day: "2026-06-15" })).title, "A2 Greetings");
  assert.equal(unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: "greetings:chest", day: "2026-06-15" })).title, "Greetings & Introductions");
});

test("lessons without a unit id use the first unfinished unit of the learner's level", () => {
  const day = "2026-06-15";
  const done = new Set(["basic-greetings"]);
  assert.equal(unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: "tutor:mia", done, day })).title, "Numbers & Colors");
  assert.equal(unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: "practice-conjugate", done, day })).title, "Numbers & Colors");
  // Everything done: the last unit.
  const all = new Set(["basic-greetings", "numbers-1-10"]);
  assert.equal(unit(resolveQuickNoteTarget({ course, level: "A1", lessonId: "A1:checkpoint", done: all, day })).title, "Numbers & Colors");
});
