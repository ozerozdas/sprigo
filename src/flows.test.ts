import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FLOW_IDEAS_MAX, FLOW_LINES_MAX, cleanCaught, cleanFlow, flowGems, flowGradePrompt, flowId, flowPrompt, flowSchema, flowXp,
  looseFlowSchema, mergeCaught, parseFlowId,
} from "./flows.ts";

const l = (speaker: string, text: string, translation = "x") => ({ speaker, text, translation });
const idea = (text: string, translation = "y") => ({ text, translation });

const raw = {
  title: "En el mercado",
  lines: [l("Ana", "Hola, Luis."), l("Luis", "¿Qué tomas?"), l("Ana", "Un café, por favor."), l("Luis", "Enseguida.")],
  ideas: [idea("Ana pide un café."), idea("Luis trabaja allí."), idea("Ana saluda a Luis.")],
};

test("flow cache keys carry the level and unit, like stories and guides", () => {
  assert.equal(flowId("A1", "greetings"), "flow:A1:greetings");
  assert.notEqual(flowId("B1", "greetings"), flowId("B2", "greetings"));
  assert.notEqual(flowId("A1", "greetings"), flowId("A1", "food"));
  assert.deepEqual(parseFlowId("flow:B2:travel"), { level: "B2", unit: "travel" });
  assert.deepEqual(parseFlowId("flow:A1:greetings"), { level: "A1", unit: "greetings" });
  assert.equal(parseFlowId("flow:A1"), null);
  assert.equal(parseFlowId("flow:greetings"), null);
  assert.equal(parseFlowId("episode:A1:greetings"), null);
});

test("the strict schema takes a full exercise and rejects under-sized or oversized ones", () => {
  const parsed = flowSchema.parse(raw);
  assert.equal(parsed.lines.length, 4);
  assert.equal(parsed.ideas.length, 3);
  assert.ok(!flowSchema.safeParse({ ...raw, lines: raw.lines.slice(0, 3) }).success);
  assert.ok(!flowSchema.safeParse({ ...raw, lines: [...raw.lines, ...raw.lines, ...raw.lines] }).success);
  assert.ok(!flowSchema.safeParse({ ...raw, ideas: raw.ideas.slice(0, 2) }).success);
  assert.ok(!flowSchema.safeParse({ ...raw, ideas: [...raw.ideas, ...raw.ideas, ...raw.ideas] }).success);
});

test("the loose schema fills what a small model dropped", () => {
  const out = looseFlowSchema.parse({ lines: [{ text: "Hola." }, { speaker: "Luis", text: "¿Qué tomas?" }], ideas: [{ text: "Ana pide un café." }] });
  assert.equal(out.title, "");
  assert.equal(out.lines[0].speaker, "");
  assert.equal(out.lines[0].translation, "");
  assert.deepEqual(out.ideas[0], { text: "Ana pide un café.", translation: "" });
  assert.deepEqual(looseFlowSchema.parse({}), { title: "", lines: [], ideas: [] });
});

test("cleanFlow drops unusable lines and ideas, caps length, and trims text", () => {
  const bad = {
    title: " T ",
    lines: [l("Ana", "Hola."), l("", "x"), l("Luis", " "), l("Luis", "Buenos días."), ...Array.from({ length: 12 }, (_, i) => l("Ana", `L${i}`))],
    ideas: [idea("  "), idea(" Primera idea ", " primera "), idea("Segunda idea"), idea("Tercera idea"), idea("Cuarta idea"), idea("Quinta idea"), idea("Sexta idea"), idea("Séptima idea")],
  };
  const out = cleanFlow(bad)!;
  assert.equal(out.title, "T");
  assert.equal(out.lines.length, FLOW_LINES_MAX);
  assert.deepEqual(out.lines.slice(0, 2).map((x) => [x.speaker, x.text]), [["Ana", "Hola."], ["Luis", "Buenos días."]]);
  assert.equal(out.ideas.length, FLOW_IDEAS_MAX);
  assert.deepEqual(out.ideas[0], { text: "Primera idea", translation: "primera" });
});

test("cleanFlow rejects a single-speaker conversation, fewer than four lines or fewer than three ideas", () => {
  assert.equal(cleanFlow({ title: "x", lines: [l("Ana", "a"), l("Ana", "b"), l("Ana", "c"), l("Ana", "d")], ideas: raw.ideas }), null);
  assert.equal(cleanFlow({ title: "x", lines: raw.lines.slice(0, 3), ideas: raw.ideas }), null);
  assert.equal(cleanFlow({ title: "x", lines: raw.lines.slice(0, 2), ideas: raw.ideas }), null);
  assert.equal(cleanFlow({ title: "x", lines: raw.lines, ideas: raw.ideas.slice(0, 2) }), null);
  assert.equal(cleanFlow({ title: "x", lines: raw.lines, ideas: [idea("a"), idea(""), idea("b")] }), null);
});

test("cleanCaught keeps in-range whole numbers (including numeric strings) once, sorted, and drops everything else", () => {
  assert.deepEqual(cleanCaught([2, 0, 2, 5, -1, 1.5, "1", " 3 ", "2.5", "", null, true, 3], 4), [0, 1, 2, 3]);
  assert.deepEqual(cleanCaught([], 3), []);
  assert.deepEqual(cleanCaught([0, 1, 2], 0), []);
});

test("mergeCaught keeps every idea caught in either round, sorted and unique", () => {
  assert.deepEqual(mergeCaught([2, 0], [0, 1]), [0, 1, 2]);
  assert.deepEqual(mergeCaught([], [1]), [1]);
  assert.deepEqual(mergeCaught([2], []), [2]);
});

test("the prompt asks for two speakers, 4–10 lines of 8–16 words, 3–6 covering ideas, the level and the unit's material", () => {
  const p = flowPrompt("A2", "At the café", ["café", "leche"], ["ser vs estar"], "en");
  assert.ok(p.includes("A2"));
  assert.ok(p.includes("At the café"));
  assert.ok(p.includes("café, leche"));
  assert.ok(p.includes("ser vs estar"));
  assert.ok(p.includes("exactly two speakers"));
  assert.ok(p.includes("4–10"));
  assert.ok(p.includes("8–16 words"));
  assert.ok(p.includes("3–6 key ideas"));
  assert.ok(p.includes("main point"));
  assert.ok(p.includes("cover the whole conversation"));
  assert.ok(p.includes("in English"));
  assert.ok(flowPrompt("A2", "Unit").includes("the learner's language"));
});

test("the grade prompt lists ideas with translations and asks to match meaning in any language", () => {
  const p = flowGradePrompt(raw.ideas, "Ana asked for coffee");
  assert.ok(p.includes("0. Ana pide un café. (y)"));
  assert.ok(p.includes("2. Ana saluda a Luis. (y)"));
  assert.ok(p.includes("Ana asked for coffee"));
  assert.ok(p.includes("0-based indexes"));
  assert.ok(/any language/i.test(p));
  assert.ok(flowGradePrompt(raw.ideas, "  ").includes("(nothing)"));
});

test("XP and gems scale with the ideas caught", () => {
  assert.equal(flowXp(0), 10);
  assert.equal(flowXp(3), 40);
  assert.equal(flowGems(0), 0);
  assert.equal(flowGems(3), 6);
});
