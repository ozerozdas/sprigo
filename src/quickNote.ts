// Quick note (#272): where the floating widget saves and how it appends, without losing text.
// Pure (no React, Tauri or DB imports), tested by src/quickNote.test.ts; the UI is src/QuickNoteWidget.tsx.
import { CEFR, levelsOf, parseStoryId, unitRef, type Cefr, type Course } from "./course.ts";
import { parseEpisodeId } from "./episodes.ts";
import { parseListeningId } from "./listening.ts";
import { parseWriteId } from "./writing.ts";
import { currentUnit } from "./tutor.ts";

export type QuickNoteTarget =
  | { kind: "unit"; ref: string; level: Cefr; unitId: string; title: string }
  | { kind: "journal"; day: string };

export type AppendResult =
  | { ok: true; text: string }
  | { ok: false; reason: "empty" | "full" | "noteFull" };

/** Appends a new note to `existing`; never truncates. `empty` when there is nothing to add, `noteFull` when even a
 *  one-character note would not fit beside the existing text, `full` when the draft itself is too long. */
export function appendText(existing: string, addition: string, max: number): AppendResult {
  const add = addition.replace(/\r\n?/g, "\n").trim();
  if (!add) return { ok: false, reason: "empty" };
  const base = existing.replace(/\r\n?/g, "\n").trim();
  const text = base ? `${base}\n\n${add}` : add;
  if (text.length > max) {
    const minNeeded = base.length + (base ? 2 : 0) + 1;
    return { ok: false, reason: minNeeded > max ? "noteFull" : "full" };
  }
  return { ok: true, text };
}

const levelOf = (value: string) => ((CEFR as readonly string[]).includes(value) ? value as Cefr : null);

/** `write:<level>:<unit>` with a real CEFR level (parseWriteId keeps level as a plain string). */
function parseWriteTarget(id: string) {
  const w = parseWriteId(id);
  const level = w ? levelOf(w.level) : null;
  return w && level ? { level, unit: w.unit } : null;
}

/**
 * The note target for the current context: a lesson tied to a unit saves to that unit's note (unit_notes),
 * any other lesson falls back to the current unit, and everywhere else saves to today's journal entry.
 */
export function resolveQuickNoteTarget(input: {
  course: Course | null | undefined;
  level?: Cefr | null;
  /** The level open on the Learn path, which may be an earlier level than the active enrollment. */
  viewLevel?: Cefr | null;
  lessonId?: string | null;
  done?: Set<string>;
  day: string;
}): QuickNoteTarget {
  const { course, level, viewLevel, lessonId, done = new Set<string>(), day } = input;
  const journal: QuickNoteTarget = { kind: "journal", day };
  if (!lessonId || !course) return journal;

  const unitAt = (lv: Cefr, unitId: string): QuickNoteTarget | null => {
    const unit = course.levels[lv]?.units.find((u) => u.id === unitId);
    return unit ? { kind: "unit", ref: unitRef(lv, unitId), level: lv, unitId, title: unit.title } : null;
  };
  const findUnit = (unitId: string): QuickNoteTarget | null => {
    const preferred = viewLevel ?? level;
    const order = preferred ? [preferred, ...CEFR.filter((l) => l !== preferred)] : CEFR;
    for (const lv of order) {
      const target = unitAt(lv, unitId);
      if (target) return target;
    }
    return null;
  };

  // story / listen / episode / write ids carry their level and unit explicitly.
  const direct = parseStoryId(lessonId) ?? parseListeningId(lessonId) ?? parseEpisodeId(lessonId) ?? parseWriteTarget(lessonId);
  if (direct) {
    const target = unitAt(direct.level, direct.unit);
    if (target) return target;
  }

  // Step ids (and a Mastery lesson's `legend:<step>`) are unique across the course.
  const stepId = lessonId.startsWith("legend:") ? lessonId.slice(7) : lessonId;
  for (const lv of levelsOf(course)) {
    const lvl = course.levels[lv]!;
    const unit = lvl.units.find((u) => u.steps.some((s) => s.id === stepId));
    if (unit) return { kind: "unit", ref: unitRef(lv, unit.id), level: lv, unitId: unit.id, title: unit.title };
  }

  if (lessonId.startsWith("unit-test:")) return findUnit(lessonId.slice(10)) ?? journal;
  if (lessonId.endsWith(":chest")) return findUnit(lessonId.slice(0, -6)) ?? journal;
  if (lessonId.startsWith("cards:")) {
    const deck = lessonId.slice(6);
    // Named decks (all words, due only) have no unit; a unit id opens that unit's deck.
    if (deck !== "due" && deck !== "all") {
      const target = findUnit(deck);
      if (target) return target;
    }
  }

  // Practice, checkpoints and live lessons have no unit in their id: use the learner's current unit.
  if (!level) return journal;
  const lvl = course.levels[level];
  if (!lvl?.units.length) return journal;
  const unit = currentUnit(lvl, done);
  return unit ? { kind: "unit", ref: unitRef(level, unit.id), level, unitId: unit.id, title: unit.title } : journal;
}
