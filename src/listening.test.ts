import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cleanLines, checkAnswer, lastQuestion, mistakeItem, nextQuestion, openQuiz, selectOption, speakerVoices,
} from "./listening.ts";

const l = (speaker: string, text: string, translation = "x") => ({ speaker, text, translation });

test("speaker voices follow stated genders, even when the man speaks first", () => {
  const g = (speaker: string, gender: string, text = "x") => ({ speaker, gender, text, translation: "x" });
  assert.deepEqual(speakerVoices([g("Tom", "m"), g("Sarah", "f"), g("Tom", "m")]), { Tom: "m", Sarah: "f" });
  assert.deepEqual(speakerVoices([g("Sarah", "f"), g("Tom", "m")]), { Sarah: "f", Tom: "m" });
  // One stray wrong gender does not flip a speaker: the majority of their lines wins.
  assert.deepEqual(speakerVoices([g("Tom", "m"), g("Sarah", "f"), g("Tom", "m"), g("Tom", "f")]), { Tom: "m", Sarah: "f" });
});

test("speaker voices fall back to common names when no gender is stated, then to first-appearance order", () => {
  assert.deepEqual(speakerVoices([l("Tom", "a"), l("Sarah", "b"), l("Tom", "c")]), { Tom: "m", Sarah: "f" });
  assert.deepEqual(speakerVoices([l("Luis", "a"), l("Ana", "b")]), { Luis: "m", Ana: "f" });
  assert.deepEqual(speakerVoices([l("Zed", "a"), l("Qiu", "b"), l("Zed", "c")]), { Zed: "f", Qiu: "m" });
  assert.deepEqual(speakerVoices([l("Qiu", "a"), l("Zed", "b")]), { Qiu: "f", Zed: "m" });
});

test("speaker voices stay distinct with conflicting or same stated genders", () => {
  const g = (speaker: string, gender: string) => ({ speaker, gender, text: "x", translation: "x" });
  const distinct = (lines: { speaker: string; gender?: string }[]) => {
    const v = speakerVoices(lines);
    assert.equal(new Set(Object.values(v)).size, 2);
    return v;
  };
  assert.deepEqual(distinct([g("Tom", "m"), g("Sarah", "m")]), { Tom: "m", Sarah: "f" });
  assert.deepEqual(distinct([g("Zed", "f"), g("Qiu", "f")]), { Zed: "f", Qiu: "m" });
  assert.deepEqual(distinct([g("Zed", "m"), g("Qiu", "m")]), { Zed: "m", Qiu: "f" });
  assert.deepEqual(distinct([g("Ana", "m"), g("Maria", "m")]), { Ana: "m", Maria: "f" });
});

test("speaker voices stay stable over an episode-length line list", () => {
  const lines = Array.from({ length: 48 }, (_, i) => (
    i % 2 ? { speaker: "Tom", gender: i % 4 === 1 ? "m" : undefined, text: "T" } : { speaker: "Sarah", gender: "f", text: "S" }
  ));
  const voices = speakerVoices(lines);
  assert.deepEqual(voices, { Sarah: "f", Tom: "m" });
  assert.deepEqual(speakerVoices([...lines, { speaker: "Tom", text: "T" }]), voices, "a line without gender does not change the mapping");
});

test("speaker voices cycle extra unknown names as before", () => {
  assert.deepEqual(speakerVoices([l("Zed", "a"), l("Qiu", "b"), l("Xan", "c")]), { Zed: "f", Qiu: "m", Xan: "f" });
});

test("cleanLines keeps a stated gender, drops values outside f/m and caps the line count", () => {
  const raw = [
    { speaker: "Tom", gender: "m", text: "Hi" }, { speaker: "Sarah", gender: " female ", text: "Hey" }, { speaker: "Ana", gender: "F", text: "Hola" },
  ];
  assert.deepEqual(cleanLines(raw, 12), [
    { speaker: "Tom", text: "Hi", translation: "", gender: "m" },
    { speaker: "Sarah", text: "Hey", translation: "" },
    { speaker: "Ana", text: "Hola", translation: "", gender: "f" },
  ]);
  assert.equal(cleanLines(raw, 2).length, 2);
  assert.deepEqual(cleanLines([{ speaker: "", text: "x" }, { speaker: "Ana", text: " " }], 12), []);
});

test("quiz flow grades once and moves to the next question", () => {
  const question = { prompt: "Who?", options: ["Luis", "Ana", "Miguel"], answer: 0 };
  let state = openQuiz();
  assert.equal(checkAnswer(state, question), state, "nothing selected");
  state = selectOption(state, 1);
  state = checkAnswer(state, question);
  assert.deepEqual([state.checked, state.correct], [true, 0]);
  assert.equal(checkAnswer(state, question), state, "already graded");
  assert.equal(selectOption(state, 0), state, "locked after checking");
  state = nextQuestion(state);
  assert.deepEqual(state, { index: 1, selected: null, checked: false, correct: 0 });
  state = checkAnswer(selectOption(state, 0), question);
  assert.equal(state.correct, 1);
  assert.equal(lastQuestion(state, 2), true);
  assert.equal(lastQuestion(openQuiz(), 3), false);
});

test("a wrong answer becomes a practice-queue choice item with the transcript as context", () => {
  const d = { lines: [l("Ana", "Hola."), l("Luis", "¿Qué tomas?"), l("Ana", "Un café."), l("Luis", "Enseguida.")] };
  const item = mistakeItem(d, { prompt: "What does Ana want?", options: ["café", "té", "agua"], answer: 0 });
  assert.deepEqual(item, {
    kind: "choice", prompt: "What does Ana want?",
    context: "Ana: Hola.\nLuis: ¿Qué tomas?\nAna: Un café.\nLuis: Enseguida.",
    big: false, listen: "", options: ["café", "té", "agua"], answer: 0,
  });
});
