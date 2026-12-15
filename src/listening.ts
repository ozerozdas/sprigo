// Listening practice (#227): a short two-speaker dialogue at the learner's level, then a comprehension quiz.
// Pure module, tested by src/listening.test.ts; the AI call lives in src/lessons.ts, the screen in src/Listen.tsx.
import { z } from "zod";
import { shuffleAnswer, type Item } from "./activities.ts";
import type { Cefr } from "./course.ts";

export const LINES_MIN = 4;
export const LINES_MAX = 12;
export const QUESTIONS_MIN = 3;
export const QUESTIONS_MAX = 5;

/** Cache key and lesson id: `listen:<level>:<unit>`, like story/guide/practice keys. Course scoping relies on the cache row's enrollment_id. */
export const listeningId = (level: Cefr, unit: string) => `listen:${level}:${unit}`;
export function parseListeningId(id: string): { level: Cefr; unit: string } | null {
  const m = /^listen:([A-C][12]):(.+)$/.exec(id);
  return m ? { level: m[1] as Cefr, unit: m[2] } : null;
}

const line = z.object({ speaker: z.string(), text: z.string(), translation: z.string() });
const question = z.object({ prompt: z.string(), options: z.array(z.string()).min(3).max(4), answer: z.int() });

export const listeningSchema = z.object({
  title: z.string(),
  lines: z.array(line).min(LINES_MIN).max(LINES_MAX),
  questions: z.array(question).min(QUESTIONS_MIN).max(QUESTIONS_MAX),
});
export type ListeningLine = z.infer<typeof line>;
export type ListeningQuestion = z.infer<typeof question>;
export type ListeningDialogue = z.infer<typeof listeningSchema>;

// Small local models sometimes drop a field or a whole item; cleanListening drops what still cannot be used.
const looseLine = z.object({ speaker: z.string().catch(""), text: z.string().catch(""), translation: z.string().catch("") });
const looseQuestion = z.object({ prompt: z.string().catch(""), options: z.array(z.string()).catch([]), answer: z.int().catch(-1) });
export const looseListeningSchema = z.object({
  title: z.string().catch(""),
  lines: z.array(looseLine).catch([]),
  questions: z.array(looseQuestion).catch([]),
});

export function listeningPrompt(level: Cefr, unitTitle: string, vocabulary: string[] = [], grammar: string[] = []): string {
  return [
    `Write a short everyday dialogue between exactly two speakers at CEFR level ${level}, on the theme of the unit "${unitTitle}".`,
    vocabulary.length ? `Use vocabulary from: ${vocabulary.join(", ")}` : "",
    grammar.length ? `Grammar: ${grammar.join(" | ")}` : "",
    `\`title\`: a short title in the target language. \`lines\`: 6–10 short lines alternating between the two speakers; each has \`speaker\` (a common name used for one of the two people), \`text\` in the target language, and \`translation\` (that line in the learner's language).`,
    `\`questions\`: ${QUESTIONS_MIN}–${QUESTIONS_MAX} comprehension questions about what was said. \`prompt\` in the learner's language, \`options\` in the target language (3–4 choices, exactly one correct), \`answer\` its 0-based index. Ask about facts and meaning the dialogue states; use simple, natural wording.`,
  ].filter(Boolean).join("\n");
}

/** Drops unusable lines and keeps at most `max` usable ones (shared by dialogues and longer episodes). */
export function cleanLines(raw: { speaker?: unknown; text?: unknown; translation?: unknown }[], max = LINES_MAX): ListeningLine[] {
  const lines: ListeningLine[] = [];
  for (const l of raw) {
    const speaker = String(l.speaker ?? "").trim(), text = String(l.text ?? "").trim();
    if (!speaker || !text) continue;
    lines.push({ speaker, text, translation: String(l.translation ?? "").trim() });
    if (lines.length === max) break;
  }
  return lines;
}

/** Drops unusable questions and keeps at most `max`. Options are shuffled so position gives no hint,
 *  unless `shuffle` is false (reading back an already shuffled cached quiz). */
export function cleanQuestions(raw: { prompt?: unknown; options?: unknown; answer?: unknown }[], max = QUESTIONS_MAX, shuffle = true): ListeningQuestion[] {
  const questions: ListeningQuestion[] = [];
  for (const q of raw) {
    const prompt = String(q.prompt ?? "").trim();
    const options = ((q.options as unknown[] | undefined) ?? []).map((o) => String(o).trim()).filter(Boolean);
    const answer = q.answer;
    if (!prompt || options.length < 3 || options.length > 4 || new Set(options).size !== options.length) continue;
    if (!Number.isInteger(answer) || options[answer as number] === undefined) continue;
    const i = answer as number;
    questions.push({ prompt, ...(shuffle ? shuffleAnswer(options, i) : { options, answer: i }) });
    if (questions.length === max) break;
  }
  return questions;
}

/** Drops unusable lines and questions; null when nothing playable is left. Options are shuffled so position gives no hint. */
export function cleanListening(raw: z.infer<typeof looseListeningSchema>): ListeningDialogue | null {
  const lines = cleanLines(raw.lines);
  if (lines.length < 2 || new Set(lines.map((l) => l.speaker)).size < 2) return null;
  const questions = cleanQuestions(raw.questions);
  if (!questions.length) return null;
  return { title: String(raw.title ?? "").trim(), lines, questions };
}

// ---- Two local voices: the first speaker gets one, the second the other ----

export type LineVoice = "f" | "m";

/** Speakers get voices in order of first appearance (female, male), cycling if more than two names appear. */
export function speakerVoices(lines: { speaker: string }[]): Record<string, LineVoice> {
  const voices: Record<string, LineVoice> = {};
  let n = 0;
  for (const { speaker } of lines) if (!(speaker in voices)) voices[speaker] = n++ % 2 ? "m" : "f";
  return voices;
}

// ---- Quiz flow ----

export type Quiz = { index: number; selected: number | null; checked: boolean; correct: number };
export const openQuiz = (): Quiz => ({ index: 0, selected: null, checked: false, correct: 0 });
export const selectOption = (q: Quiz, option: number): Quiz => (q.checked ? q : { ...q, selected: option });

/** Grades the current question once; an ungradable or repeated check changes nothing. */
export function checkAnswer(q: Quiz, question: ListeningQuestion): Quiz {
  if (q.checked || q.selected === null || question.options[q.selected] === undefined) return q;
  return { ...q, checked: true, correct: q.correct + +(q.selected === question.answer) };
}

export const nextQuestion = (q: Quiz): Quiz => ({ ...q, index: q.index + 1, selected: null, checked: false });
export const lastQuestion = (q: Quiz, total: number) => q.index + 1 >= total;

export const listeningXp = (correct: number) => 10 + correct * 10;
export const listeningGems = (correct: number) => correct * 2;

/** A wrong quiz answer becomes a choice item in the practice queue; the transcript is its context so it still works there. */
export function mistakeItem(dialogue: { lines: { speaker: string; text: string }[] }, question: ListeningQuestion): Item {
  return {
    kind: "choice", prompt: question.prompt,
    context: dialogue.lines.map((l) => `${l.speaker}: ${l.text}`).join("\n"),
    big: false, listen: "", options: question.options, answer: question.answer,
  };
}
