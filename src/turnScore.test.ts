// Run: pnpm test  (node --test, native TS type stripping)
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanScore, looseScore, overallScore, scoreLabel, scorePrompt, scoreSchema, scoreSystem, scoreTurn, SCORE_GOOD, SCORE_NOTE_MAX, SCORE_TEXT_MAX } from "./turnScore.ts";
import { extractJson } from "./json.ts";
import { LEARNING_GOALS, goalSystemLine } from "./learningGoal.ts";

const ok = { grammar: 80, vocab: 65, fluency: 90, corrected: "Yo fui al mercado.", note: "Bien." };
const input = { text: "Yo tengo un perro.", target: "Spanish", native: "tr", level: "A2", before: "¿Tienes mascotas?" };

test("the strict schema takes whole scores 0–100 and every field", () => {
  assert.deepEqual(scoreSchema.parse(ok), ok);
  assert.throws(() => scoreSchema.parse({ ...ok, grammar: "80" }), "string score");
  assert.throws(() => scoreSchema.parse({ ...ok, vocab: 101 }), "over 100");
  assert.throws(() => scoreSchema.parse({ ...ok, fluency: -1 }), "below 0");
  assert.throws(() => scoreSchema.parse({ ...ok, fluency: 79.6 }), "not whole");
  assert.throws(() => scoreSchema.parse({ grammar: 70, vocab: 70, fluency: 70, corrected: "x" }), "note missing");
});

test("a broken reply is read leniently: string numbers, percentages and dropped fields", () => {
  const all = cleanScore(looseScore.parse({ grammar: "85", vocab: "90/100", fluency: "72%", corrected: "Ich habe einen Hund.", note: "  Gut!  " }));
  assert.deepEqual(all, { grammar: 85, vocab: 90, fluency: 72, corrected: "Ich habe einen Hund.", note: "Gut!" });
  // One dimension unusable: no card rather than an invented number.
  assert.equal(cleanScore(looseScore.parse({ grammar: 70, vocab: "good", fluency: 70, corrected: "Hola.", note: "Bien." })), null);
  assert.equal(cleanScore(looseScore.parse({ grammar: 70, vocab: 70, corrected: "Hola.", note: "Bien." })), null);
  assert.equal(cleanScore(looseScore.parse({})), null);
  assert.throws(() => looseScore.parse("not an object"), "nothing to read");
});

test("cleanScore clamps out-of-range scores and rounds decimals", () => {
  assert.deepEqual(cleanScore(looseScore.parse({ grammar: 140, vocab: -5, fluency: 79.6, corrected: "Hola.", note: "" }), "Adios."),
    { grammar: 100, vocab: 0, fluency: 80, corrected: "Hola.", note: "" });
});

test("a correction equal to the sentence (or blank) means nothing to fix", () => {
  const same = cleanScore(looseScore.parse({ ...ok, corrected: "  Yo fui al mercado.  " }), "Yo fui al mercado.");
  assert.equal(same?.corrected, "");
  assert.equal(cleanScore(looseScore.parse({ ...ok, corrected: null }))?.corrected, "");
  assert.equal(cleanScore(looseScore.parse({ ...ok, corrected: "  " }))?.corrected, "");
  assert.equal(cleanScore(looseScore.parse({ ...ok, corrected: "Yo fui al mercado ayer." }), "Yo fui al mercado.")?.corrected, "Yo fui al mercado ayer.");
});

test("cleanScore clips runaway corrections and notes", () => {
  const r = cleanScore(looseScore.parse({ grammar: 50, vocab: 50, fluency: 50, corrected: "x".repeat(400), note: "n".repeat(200) }), "y");
  assert.equal(r?.corrected.length, SCORE_TEXT_MAX);
  assert.equal(r?.note.length, SCORE_NOTE_MAX);
});

test("a fenced, chatty reply is unpacked with extractJson", () => {
  const reply = 'Sure — here is the score:\n```json\n{ "grammar": "70", "vocab": 82, "fluency": "88%", "corrected": "Jag har en hund.", "note": "Bra!" }\n```\nAnything else?';
  assert.deepEqual(cleanScore(looseScore.parse(extractJson(reply))), { grammar: 70, vocab: 82, fluency: 88, corrected: "Jag har en hund.", note: "Bra!" });
  assert.throws(() => extractJson("no braces here"));
});

test("the system prompt is short, names both languages and asks for 0–100", () => {
  const s = scoreSystem("Spanish", "tr");
  for (const x of ["Spanish", "Turkish", "0–100", "corrected", "note", "JSON"]) assert.ok(s.includes(x), x);
  assert.ok(s.includes("No numbers or scores"), "the note stays free of scores and numbers");
  assert.ok(s.split("\n").length <= 8, "short enough for small local models");
});

test("no goal and general give the same prompt as before, byte for byte", () => {
  const base = scoreSystem("Spanish", "tr");
  assert.equal(scoreSystem("Spanish", "tr", undefined), base);
  assert.equal(scoreSystem("Spanish", "tr", "general"), base);
  assert.equal(base.split("\n").length, 6, "the original six lines, no goal line");
  for (const goal of LEARNING_GOALS) assert.ok(!base.includes(goalSystemLine(goal)), goal);
});

test("each goal adds its own line and stays within the line budget", () => {
  const base = scoreSystem("Spanish", "tr");
  for (const goal of LEARNING_GOALS) {
    const s = scoreSystem("Spanish", "tr", goal);
    assert.equal(s, base.replace("Respond only with JSON matching the schema.", `${goalSystemLine(goal)}\nRespond only with JSON matching the schema.`), goal);
    assert.ok(s.split("\n").length <= 8, `${goal} stays short enough for small local models`);
  }
});

test("the user prompt carries the sentence, level and the tutor's previous line", () => {
  const p = scorePrompt(input);
  assert.ok(p.includes('"""\nYo tengo un perro.\n"""'));
  assert.ok(p.includes("A2"));
  assert.ok(p.includes("Previous tutor line: ¿Tienes mascotas?"));
  assert.ok(!scorePrompt({ ...input, before: "" }).includes("Previous tutor line"));
  assert.ok(!scorePrompt({ ...input, before: undefined }).includes("Previous tutor line"));
});

test("one threshold decides the label", () => {
  assert.equal(SCORE_GOOD, 85);
  assert.equal(scoreLabel(100), "good");
  assert.equal(scoreLabel(SCORE_GOOD), "good");
  assert.equal(scoreLabel(SCORE_GOOD - 1), "needs-work");
  assert.equal(scoreLabel(0), "needs-work");
});

test("the overall score averages the three dimensions", () => {
  assert.equal(overallScore({ grammar: 70, vocab: 80, fluency: 90 }), 80);
  assert.equal(overallScore({ grammar: 70, vocab: 70, fluency: 79 }), 73);
});

test("scoreTurn never throws: a failed call is simply no score", async () => {
  // In node the AI module cannot load (it touches window/Tauri); in the app any provider error lands here too.
  const debug = console.debug;
  console.debug = () => {};
  try { assert.equal(await scoreTurn(input), null); } finally { console.debug = debug; }
});
