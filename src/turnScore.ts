// Per-sentence scoring (#223): rates one learner sentence on grammar, vocabulary and fluency, with a minimal
// correction and a short note in the learner's language.
// Pure prompts, schema and cleaning, tested by src/turnScore.test.ts; the model call is scoreTurn below, which
// imports ./ai lazily so the tests run in node (ai.ts touches window/Tauri at module load).
import { z } from "zod";
import { langEn } from "./activities.ts";
import { goalSystemLine, type LearningGoal } from "./learningGoal.ts";

export const SCORE_GOOD = 85; // at or above: "good"; below: "needs-work". Tuned to the gold eval: correct sentences average
// ~94 grammar, incorrect ones ~72–80, so 85 separates them without calling a clean simple sentence a failure.
export const SCORE_TEXT_MAX = 300; // a spoken sentence is short; a longer "correction" replaced the text instead of fixing it
export const SCORE_NOTE_MAX = 140;
export const SCORE_SECONDS = 20; // a background call: one try, no provider switch, and it gives up fast

// All fields required so OpenAI's strict mode accepts it; integer scores in one shared 0–100 scale.
export const scoreSchema = z.object({
  grammar: z.int().min(0).max(100),
  vocab: z.int().min(0).max(100),
  fluency: z.int().min(0).max(100),
  corrected: z.string(),
  note: z.string(),
});
export type TurnScore = z.infer<typeof scoreSchema>;
export type ScoreLabel = "good" | "needs-work";

// Small models answer "85", "85/100" or "85%" and drop fields: read the number out of the string here, clamp it in
// cleanScore, and turn a missing or unusable value into null instead of failing the whole reply.
const looseNumber = z.preprocess((v) => {
  const m = typeof v === "string" ? /-?\d+(?:[.,]\d+)?/.exec(v) : null;
  return m ? Number(m[0].replace(",", ".")) : v;
}, z.number().nullable().catch(null));

export const looseScore = z.object({
  grammar: looseNumber,
  vocab: looseNumber,
  fluency: looseNumber,
  corrected: z.string().nullable().catch(null),
  note: z.string().nullable().catch(null),
});

/** Everything one score needs. `target`/`native` are the app's course name and ISO code ("Spanish", "tr"). */
export type ScoreInput = {
  text: string; // the learner's sentence, as transcribed or typed
  target: string; // language being learned
  native: string; // learner's native language, ISO code
  level: string; // CEFR level of the course ("A2")
  before?: string; // the tutor's previous line, short context only
  goal?: LearningGoal; // the enrollment's learning goal (#283); omitted or "general" keeps the original prompt
};

export function scoreSystem(target: string, native: string, goal?: LearningGoal): string {
  const goalLine = goal ? goalSystemLine(goal) : "";
  return [
    `You score one sentence a learner wrote or said in ${target} during a lesson.`,
    "`grammar`: correctness of forms, agreement and word order. `vocab`: range and fit of the words. `fluency`: how natural, smooth and easy to follow the sentence is.",
    "All three are whole numbers 0–100, judged against the learner's level: honest, but a correct simple sentence is not 100.",
    "`corrected`: the sentence with only real mistakes fixed — same meaning, length and register, in the same language. Change nothing that is already acceptable; if there is nothing to fix, repeat the sentence exactly.",
    `\`note\`: one short sentence in ${langEn(native)}, concrete and warm: the one thing to improve or what was done well. No numbers or scores in the note.`,
    ...(goalLine ? [goalLine] : []),
    "Respond only with JSON matching the schema.",
  ].join("\n");
}

export function scorePrompt(i: ScoreInput): string {
  return [
    i.before ? `Previous tutor line: ${i.before}` : "",
    `Learner's level: ${i.level}.`,
    `Learner's sentence:\n"""\n${i.text}\n"""`,
    "Score this sentence.",
  ].filter(Boolean).join("\n\n");
}

const pct = (n: number | null) => (n === null || !Number.isFinite(n) ? null : Math.min(100, Math.max(0, Math.round(n))));

/** Model output made safe to show: scores clamped and rounded, blank or unchanged corrections mean "nothing to fix". */
export function cleanScore(raw: z.infer<typeof looseScore>, original = ""): TurnScore | null {
  const grammar = pct(raw.grammar), vocab = pct(raw.vocab), fluency = pct(raw.fluency);
  if (grammar === null || vocab === null || fluency === null) return null; // a card missing a dimension is not a score
  const corrected = (raw.corrected ?? "").trim().slice(0, SCORE_TEXT_MAX);
  return {
    grammar, vocab, fluency,
    corrected: corrected && corrected !== original.trim() ? corrected : "",
    note: (raw.note ?? "").trim().slice(0, SCORE_NOTE_MAX),
  };
}

/** The sentence's single 0–100 score: the three dimensions averaged. */
export const overallScore = (s: Pick<TurnScore, "grammar" | "vocab" | "fluency">) =>
  Math.round((s.grammar + s.vocab + s.fluency) / 3);

export const scoreLabel = (score: number): ScoreLabel => (score >= SCORE_GOOD ? "good" : "needs-work");

/** One short model call; never throws, so a failed score only leaves the sentence unrated. */
export async function scoreTurn(i: ScoreInput): Promise<TurnScore | null> {
  try {
    const { generate } = await import("./ai");
    const raw = await generate(scoreSchema, scoreSystem(i.target, i.native, i.goal), scorePrompt(i), "score", undefined, looseScore, SCORE_SECONDS);
    return cleanScore(raw, i.text);
  } catch (e) {
    console.debug("turn score: the AI call failed", e);
    return null;
  }
}
