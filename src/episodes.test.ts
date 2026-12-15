import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EPISODE_LINES_MAX, EPISODE_PARTS, EPISODE_SPEEDS, addEpisodePart, cleanEpisodePart, cleanEpisodeQuestions, emptyEpisode,
  episodeComplete, episodeId, episodePartPrompt, episodePartSchema, episodeQuizPrompt, episodeQuizSchema, episodeSpeed,
  looseEpisodePartSchema, looseEpisodeQuizSchema, parseEpisodeId, readEpisodeCache, resumeEpisode, toEpisode, withEpisodeQuestions,
  type EpisodeCache, type EpisodePart, type ListeningEpisode,
} from "./episodes.ts";
import { mistakeItem } from "./listening.ts";

const l = (speaker: string, text: string, translation = "x") => ({ speaker, text, translation });
const q = (prompt: string, options: string[], answer = 0) => ({ prompt, options, answer });

test("episode ids carry level and unit, like story/guide/practice/listen keys", () => {
  assert.equal(episodeId("A1", "greetings"), "episode:A1:greetings");
  assert.notEqual(episodeId("B1", "greetings"), episodeId("B2", "greetings"));
  assert.deepEqual(parseEpisodeId("episode:B2:travel"), { level: "B2", unit: "travel" });
  assert.equal(parseEpisodeId("episode:A1"), null);
  assert.equal(parseEpisodeId("episode:greetings"), null);
  assert.equal(parseEpisodeId("listen:A1:greetings"), null);
});

test("episode schemas take a part and a quiz, and reject empty ones", () => {
  const part = episodePartSchema.parse({ title: "T", lines: [l("Ana", "Hola."), l("Luis", "¿Qué tal?"), l("Ana", "Bien."), l("Luis", "Adiós.")] });
  assert.equal(part.lines.length, 4);
  assert.ok(!episodePartSchema.safeParse({ title: "T", lines: part.lines.slice(0, 1) }).success);
  const quiz = episodeQuizSchema.parse({ questions: [
    q("Who?", ["Ana", "Luis", "Miguel"]), q("Where?", ["café", "casa", "tren"]), q("When?", ["hoy", "ayer", "mañana"]),
  ] });
  assert.equal(quiz.questions.length, 3);
  assert.ok(!episodeQuizSchema.safeParse({ questions: [q("Who?", ["Ana", "Luis", "Miguel"])] }).success);
  assert.ok(!episodeQuizSchema.safeParse({ questions: [] }).success);
});

test("loose schemas fill dropped fields and defaults", () => {
  assert.deepEqual(looseEpisodePartSchema.parse({}), { title: "", lines: [] });
  assert.deepEqual(looseEpisodePartSchema.parse({ lines: [{ text: "Hola." }] }).lines[0], { speaker: "", text: "Hola.", translation: "" });
  assert.deepEqual(looseEpisodeQuizSchema.parse({ questions: [{ prompt: "Who?" }] }).questions[0], { prompt: "Who?", options: [], answer: -1 });
  assert.deepEqual(looseEpisodeQuizSchema.parse({}), { questions: [] });
});

test("cleanEpisodePart drops unusable lines, caps a part and rejects an empty part", () => {
  const part = cleanEpisodePart({
    title: " T ",
    lines: [l("Ana", "Hola."), l("", "x"), l("Luis", " "), l("Luis", "Buenos días."), { speaker: "Ana", text: "Adiós." },
      ...Array.from({ length: 20 }, (_, i) => l("Ana", `Line ${i}`))],
  })!;
  assert.equal(part.title, "T");
  assert.equal(part.lines.length, 14);
  assert.deepEqual(part.lines.slice(0, 3).map((x) => [x.speaker, x.text]), [["Ana", "Hola."], ["Luis", "Buenos días."], ["Ana", "Adiós."]]);
  assert.equal(cleanEpisodePart({ title: "T", lines: [l("", "x"), l("Luis", " ")] }), null);
  assert.equal(cleanEpisodePart({ title: "T", lines: [] }), null);
});

test("cleanEpisodeQuestions drops unusable questions, shuffles options and keeps the right answer", () => {
  const out = cleanEpisodeQuestions({
    questions: [
      q("", ["a", "b", "c"]),
      q("bad index", ["a", "b", "c"], 4),
      q("dupes", ["a", "a", "b"]),
      q("good", ["hola", "adiós", "gracias"], 0),
      ...Array.from({ length: 8 }, (_, i) => q(`q${i}`, ["x", "y", "z"], 0)),
    ],
  });
  assert.equal(out.length, 5);
  assert.equal(out[0].prompt, "good");
  assert.equal(out[0].options[out[0].answer], "hola");
});

test("parts assemble into one episode; title comes from the first non-empty part and lines are capped", () => {
  let state = emptyEpisode();
  assert.equal(episodeComplete(state), false);
  state = addEpisodePart(state, { title: "", lines: [l("Ana", "Uno.")] });
  state = addEpisodePart(state, { title: "Título", lines: [l("Luis", "Dos.")] });
  assert.equal(state.title, "Título");
  assert.equal(state.parts, 2);
  assert.deepEqual(state.partLines, [1, 1]);
  assert.equal(episodeComplete(state), false);
  state = withEpisodeQuestions(state, [q("Who?", ["Ana", "Luis", "Miguel"])]);
  for (let i = state.parts; i < EPISODE_PARTS; i++) state = addEpisodePart(state, { title: "Otro", lines: [l("Ana", `Parte ${i}.`)] });
  assert.equal(state.title, "Título");
  assert.equal(state.parts, EPISODE_PARTS);
  assert.equal(episodeComplete(state), true);
  assert.deepEqual(toEpisode(state).title, "Título");
  const many = addEpisodePart({ ...emptyEpisode(), lines: Array.from({ length: EPISODE_LINES_MAX }, (_, i) => l("Ana", `L${i}`)) }, { title: "T", lines: [l("Luis", "extra.")] });
  assert.equal(many.lines.length, EPISODE_LINES_MAX);
});

test("a cached state is read defensively: corrupt rows restart, partial rows keep what is usable", () => {
  assert.equal(readEpisodeCache(null), null);
  assert.equal(readEpisodeCache("nope"), null);
  assert.deepEqual(readEpisodeCache({ lines: "oops" }), emptyEpisode(), "a malformed row restarts from nothing");
  assert.deepEqual(readEpisodeCache({}), emptyEpisode());
  const partial = readEpisodeCache({
    title: " T ",
    lines: [l("Ana", "Hola."), { speaker: "Luis", text: "" }],
    questions: [q("Who?", ["Ana", "Luis", "Miguel"], 2)],
    parts: 99,
    partLines: [1],
  })!;
  assert.equal(partial.title, "T");
  assert.equal(partial.lines.length, 1);
  assert.equal(partial.questions.length, 1);
  assert.equal(partial.questions[0].options[partial.questions[0].answer], "Miguel");
  assert.equal(partial.parts, 1, "part count comes from the stored per-part line counts, not a claimed total");
  assert.deepEqual(partial.partLines, [1]);
  // A row claiming every part but missing the lines of later parts counts only the parts actually stored.
  const short = readEpisodeCache({
    title: "T", lines: [l("Ana", "a"), l("Luis", "b"), l("Ana", "c")], questions: [], parts: 4, partLines: [2, 2, 2, 2],
  })!;
  assert.equal(short.parts, 1);
  assert.equal(short.lines.length, 2);
  assert.deepEqual(short.partLines, [2]);
  const noCounts = readEpisodeCache({ lines: [l("Ana", "Hola.")], parts: 4 })!;
  assert.equal(noCounts.parts, 0, "without per-part counts the cached lines cannot be trusted");
  assert.equal(noCounts.lines.length, 0);
  const badCount = readEpisodeCache({ lines: [l("Ana", "a"), l("Luis", "b"), l("Ana", "c")], partLines: [2, 0, 1], parts: 3 })!;
  assert.equal(badCount.parts, 1);
  assert.deepEqual(badCount.partLines, [2]);
  const noLines = readEpisodeCache({ parts: 3, lines: [], questions: [], title: "x" })!;
  assert.equal(noLines.parts, 0, "no cached lines means no completed part");
});

test("episode generation resumes from the saved parts after a timeout, without regenerating them", async () => {
  const part = (i: number): EpisodePart => ({ title: "T", lines: [l("Ana", `A${i}`), l("Luis", `L${i}`)] });
  const saves: EpisodeCache[] = [];
  const asked: number[] = [];
  await assert.rejects(resumeEpisode(
    emptyEpisode(),
    async (i) => { asked.push(i); if (i === 2) throw new Error("timeout"); return part(i); },
    async () => [q("Who?", ["Ana", "Luis", "Miguel"])],
    async (s) => { saves.push(JSON.parse(JSON.stringify(s))); },
  ), /timeout/);
  assert.deepEqual(asked, [0, 1, 2]);
  assert.equal(saves.length, 2);
  const cached = readEpisodeCache(saves[saves.length - 1])!;
  assert.equal(cached.parts, 2);
  assert.equal(cached.lines.length, 4);
  const resumed: number[] = [];
  let quizCalls = 0;
  const episode = await resumeEpisode(
    cached,
    async (i) => { resumed.push(i); return part(i); },
    async () => { quizCalls++; return [q("Who?", ["Ana", "Luis", "Miguel"])]; },
    async (s) => { saves.push(JSON.parse(JSON.stringify(s))); },
  );
  assert.deepEqual(resumed, [2, 3], "only the missing parts are generated");
  assert.equal(quizCalls, 1);
  assert.equal(episode.lines.length, 8);
  assert.equal(episode.questions.length, 1);
  const full = readEpisodeCache(saves[saves.length - 1])!;
  assert.equal(full.parts, EPISODE_PARTS);
  assert.deepEqual(full.partLines, [2, 2, 2, 2]);
});

test("the part prompt asks for the part, level, unit material and continuation; the quiz prompt gets the transcript", () => {
  const p = episodePartPrompt("B1", "At the market", ["precio", "fruta"], ["comparatives"], 2, EPISODE_PARTS, "El mercado", ["Ana: Hola."]);
  assert.ok(p.includes("part 2 of 4"));
  assert.ok(p.includes("B1"));
  assert.ok(p.includes("At the market"));
  assert.ok(p.includes("precio, fruta"));
  assert.ok(p.includes("comparatives"));
  assert.ok(p.includes("El mercado"));
  assert.ok(p.includes("Ana: Hola."));
  assert.ok(p.includes("two speakers"));
  assert.ok(p.includes("8–12"));
  assert.ok(!episodePartPrompt("A1", "x", [], [], 1, EPISODE_PARTS, "", []).includes("What happened so far"));
  const qp = episodeQuizPrompt("A2", "At the café", "Ana: Hola.\nLuis: ¿Qué tomas?");
  assert.ok(qp.includes("A2"));
  assert.ok(qp.includes("Ana: Hola."));
  assert.ok(qp.includes("3–5"));
  assert.ok(qp.includes("0-based index"));
});

test("speeds are 0.7, 1 and 1.2 (the engines' maximum), and an odd request snaps to the nearest offered speed", () => {
  assert.deepEqual([...EPISODE_SPEEDS], [0.7, 1, 1.2]);
  assert.equal(episodeSpeed(1), 1);
  assert.equal(episodeSpeed(0.7), 0.7);
  assert.equal(episodeSpeed(1.2), 1.2);
  assert.equal(episodeSpeed(1.25), 1.2);
  assert.equal(episodeSpeed(0.74), 0.7);
  assert.equal(episodeSpeed(1.15), 1.2);
});

test("a wrong episode answer reuses mistakeItem with the episode transcript as context", () => {
  const ep: ListeningEpisode = {
    title: "T",
    lines: [l("Ana", "Hola."), l("Luis", "¿Qué tomas?")],
    questions: [q("What does Ana want?", ["café", "té", "agua"], 0)],
  };
  assert.deepEqual(mistakeItem(ep, ep.questions[0]), {
    kind: "choice", prompt: "What does Ana want?",
    context: "Ana: Hola.\nLuis: ¿Qué tomas?",
    big: false, listen: "", options: ["café", "té", "agua"], answer: 0,
  });
});
