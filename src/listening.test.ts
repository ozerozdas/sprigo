import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LINES_MAX, cleanLines, cleanListening, checkAnswer, lastQuestion, listeningId, listeningPrompt, listeningSchema, looseListeningSchema,
  mistakeItem, nextQuestion, openQuiz, parseListeningId, selectOption, speakerVoices,
  type ListeningDialogue,
} from "./listening.ts";

const l = (speaker: string, text: string, translation = "x") => ({ speaker, text, translation });
const q = (prompt: string, options: string[], answer = 0) => ({ prompt, options, answer });

const raw = {
  title: "En el café",
  lines: [l("Ana", "Hola."), l("Luis", "¿Qué tomas?"), l("Ana", "Un café."), l("Luis", "Enseguida.")],
  questions: [q("What does Ana want?", ["café", "té", "agua"]), q("Who asks?", ["Luis", "Ana", "Miguel"], 0), q("Where are they?", ["café", "casa", "tren"], 0)],
};

test("listening cache keys carry the level and unit, like stories and guides", () => {
  assert.equal(listeningId("A1", "greetings"), "listen:A1:greetings");
  assert.notEqual(listeningId("B1", "greetings"), listeningId("B2", "greetings"));
  assert.notEqual(listeningId("A1", "greetings"), listeningId("A1", "food"));
  assert.deepEqual(parseListeningId("listen:B2:travel"), { level: "B2", unit: "travel" });
  assert.deepEqual(parseListeningId("listen:A1:greetings"), { level: "A1", unit: "greetings" });
  assert.equal(parseListeningId("listen:A1"), null);
  assert.equal(parseListeningId("listen:greetings"), null);
  assert.equal(parseListeningId("story:A1:greetings"), null);
});

test("the strict schema takes a full dialogue and quiz, and rejects under-sized ones", () => {
  const parsed = listeningSchema.parse(raw);
  assert.equal(parsed.lines.length, 4);
  assert.equal(parsed.questions.length, 3);
  assert.ok(!listeningSchema.safeParse({ ...raw, questions: raw.questions.slice(0, 2) }).success);
  assert.ok(!listeningSchema.safeParse({ ...raw, lines: raw.lines.slice(0, 1) }).success);
  assert.ok(!listeningSchema.safeParse({ ...raw, questions: [...raw.questions, ...raw.questions, ...raw.questions] }).success);
});

test("the loose schema fills what a small model dropped", () => {
  const out = looseListeningSchema.parse({ lines: [{ text: "Hola." }, { speaker: "Luis", text: "¿Qué tomas?" }], questions: [{ prompt: "Who?" }] });
  assert.deepEqual(out.title, "");
  assert.equal(out.lines[0].speaker, "");
  assert.equal(out.lines[0].translation, "");
  assert.deepEqual(out.questions[0], { prompt: "Who?", options: [], answer: -1 });
  assert.deepEqual(looseListeningSchema.parse({}), { title: "", lines: [], questions: [] });
});

test("cleanListening drops unusable lines and questions, caps length, and keeps the right answer after shuffling", () => {
  const bad = {
    title: " T ",
    lines: [l("Ana", "Hola."), l("", "x"), l("Luis", " "), l("Luis", "Buenos días."), { speaker: "Ana", text: "Adiós." }],
    questions: [
      q("", ["a", "b", "c"]),
      q("bad index", ["a", "b", "c"], 3),
      q("dupes", ["a", "a", "b"]),
      q("too few", ["a", "b"]),
      q("good", ["hola", "adiós", "gracias"], 0),
      ...Array.from({ length: 8 }, (_, i) => q(`q${i}`, ["x", "y", "z"], 0)),
    ],
  };
  const out = cleanListening(bad)!;
  assert.equal(out.title, "T");
  assert.deepEqual(out.lines.map((x) => [x.speaker, x.text]), [["Ana", "Hola."], ["Luis", "Buenos días."], ["Ana", "Adiós."]]);
  assert.equal(out.questions.length, 5);
  const first = out.questions[0];
  assert.equal(first.prompt, "good");
  assert.equal(first.options.length, 3);
  assert.equal(first.options[first.answer], "hola");
});

test("cleanListening rejects a single-speaker dialogue or a quiz with no usable question", () => {
  assert.equal(cleanListening({ title: "x", lines: [l("Ana", "a"), l("Ana", "b")], questions: [q("p", ["a", "b", "c"])] }), null);
  assert.equal(cleanListening({ title: "x", lines: raw.lines, questions: [q("p", ["a", "a", "b"])] }), null);
  assert.equal(cleanListening({ title: "x", lines: raw.lines, questions: [] }), null);
});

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

test("cleanLines keeps a stated gender and drops values outside f/m", () => {
  assert.deepEqual(cleanLines([{ speaker: "Tom", gender: "m", text: "Hi" }, { speaker: "Sarah", gender: " female ", text: "Hey" }, { speaker: "Ana", gender: "F", text: "Hola" }]), [
    { speaker: "Tom", text: "Hi", translation: "", gender: "m" },
    { speaker: "Sarah", text: "Hey", translation: "" },
    { speaker: "Ana", text: "Hola", translation: "", gender: "f" },
  ]);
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
  const d: ListeningDialogue = { ...raw, lines: raw.lines, questions: raw.questions };
  const item = mistakeItem(d, { prompt: "What does Ana want?", options: ["café", "té", "agua"], answer: 0 });
  assert.deepEqual(item, {
    kind: "choice", prompt: "What does Ana want?",
    context: "Ana: Hola.\nLuis: ¿Qué tomas?\nAna: Un café.\nLuis: Enseguida.",
    big: false, listen: "", options: ["café", "té", "agua"], answer: 0,
  });
});

test("the prompt asks for two speakers, 3–5 questions, the level and the unit's material", () => {
  const p = listeningPrompt("A2", "At the café", ["café", "leche"], ["ser vs estar"]);
  assert.ok(p.includes("A2"));
  assert.ok(p.includes("At the café"));
  assert.ok(p.includes("café, leche"));
  assert.ok(p.includes("ser vs estar"));
  assert.ok(p.includes("exactly two speakers"));
  assert.ok(p.includes("one woman and one man"));
  assert.ok(p.includes("gender"));
  assert.ok(p.includes("3–5"));
  assert.ok(p.includes("0-based index"));
  assert.ok(LINES_MAX >= 4);
});
