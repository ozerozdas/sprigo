// Uninterrupted listening (#280): a short two-speaker conversation heard in rounds without pausing,
// graded by how many key ideas the learner caught. Pure module, tested by src/flows.test.ts;
// the AI calls live in src/lessons.ts, the screen in src/Flow.tsx.
import { z } from "zod";
import { langEn } from "./activities.ts";
import { cleanLines, type ListeningLine } from "./listening.ts";
import type { Cefr } from "./course.ts";

export const FLOW_LINES_MIN = 4;
export const FLOW_LINES_MAX = 10;
export const FLOW_IDEAS_MIN = 3;
export const FLOW_IDEAS_MAX = 6;

/** Cache key and lesson id: `flow:<level>:<unit>`, like story/guide/practice/listen keys. Course scoping relies on the cache row's enrollment_id. */
export const flowId = (level: Cefr, unit: string) => `flow:${level}:${unit}`;
export function parseFlowId(id: string): { level: Cefr; unit: string } | null {
  const m = /^flow:([A-C][12]):(.+)$/.exec(id);
  return m ? { level: m[1] as Cefr, unit: m[2] } : null;
}

const line = z.object({ speaker: z.string(), gender: z.enum(["f", "m"]).optional(), text: z.string(), translation: z.string() });
const idea = z.object({ text: z.string(), translation: z.string() });

export const flowSchema = z.object({
  title: z.string(),
  lines: z.array(line).min(FLOW_LINES_MIN).max(FLOW_LINES_MAX),
  ideas: z.array(idea).min(FLOW_IDEAS_MIN).max(FLOW_IDEAS_MAX),
});
export type FlowIdea = { text: string; translation: string };
export type FlowExercise = { title: string; lines: ListeningLine[]; ideas: FlowIdea[] };

// Small local models sometimes drop a field or a whole item; cleanFlow drops what still cannot be used.
const looseLine = z.object({ speaker: z.string().catch(""), gender: z.enum(["f", "m"]).optional().catch(undefined), text: z.string().catch(""), translation: z.string().catch("") });
const looseIdea = z.object({ text: z.string().catch(""), translation: z.string().catch("") });
export const looseFlowSchema = z.object({
  title: z.string().catch(""),
  lines: z.array(looseLine).catch([]),
  ideas: z.array(looseIdea).catch([]),
});

export function flowPrompt(level: Cefr, unitTitle: string, vocabulary: string[] = [], grammar: string[] = [], native = ""): string {
  const nativeLang = native ? langEn(native) : "the learner's language";
  return [
    `Write a short natural conversation between exactly two speakers, one woman and one man, at CEFR level ${level}, on the theme of the unit "${unitTitle}".`,
    vocabulary.length ? `Use vocabulary from: ${vocabulary.join(", ")}` : "",
    grammar.length ? `Grammar: ${grammar.join(" | ")}` : "",
    `\`title\`: a short title in the target language.`,
    `\`lines\`: ${FLOW_LINES_MIN}–${FLOW_LINES_MAX} lines of 8–16 words each, alternating between the two speakers. Each line has \`speaker\` (a common name of one of the two people), \`gender\` (\`"f"\` for the woman, \`"m"\` for the man — always the same gender for the same speaker), \`text\` in the target language, and \`translation\` (that line in ${nativeLang}).`,
    `\`ideas\`: ${FLOW_IDEAS_MIN}–${FLOW_IDEAS_MAX} key ideas. Each idea must be a main point the conversation actually states, and together the ideas must cover the whole conversation. Each idea has \`text\` (one short sentence in the target language stating that idea) and \`translation\` (that idea in ${nativeLang}).`,
  ].filter(Boolean).join("\n");
}

/** Drops unusable lines and ideas; null when no playable two-speaker conversation with enough lines and ideas is left. */
export function cleanFlow(raw: z.infer<typeof looseFlowSchema>): FlowExercise | null {
  const lines = cleanLines(raw.lines, FLOW_LINES_MAX);
  if (lines.length < FLOW_LINES_MIN || new Set(lines.map((l) => l.speaker)).size < 2) return null;
  const ideas: FlowIdea[] = [];
  for (const it of raw.ideas) {
    const text = String(it.text ?? "").trim();
    if (!text) continue;
    ideas.push({ text, translation: String(it.translation ?? "").trim() });
    if (ideas.length === FLOW_IDEAS_MAX) break;
  }
  if (ideas.length < FLOW_IDEAS_MIN) return null;
  return { title: String(raw.title ?? "").trim(), lines, ideas };
}

// ---- Grading: the indexes of key ideas the learner's notes mention ----

export const gradeSchema = z.object({ caught: z.array(z.int()) });
export const looseGradeSchema = z.object({ caught: z.array(z.unknown()).catch([]) });

export function flowGradePrompt(ideas: FlowIdea[], text: string): string {
  const list = ideas.map((it, i) => `${i}. ${it.text} (${it.translation})`).join("\n");
  return [
    `A learner listened to a short conversation and wrote notes about it. Here are the key ideas:`,
    list,
    `The learner's notes (in any language; the wording may differ from the ideas):`,
    text.trim() || "(nothing)",
    `Return \`caught\`: the 0-based indexes of the ideas whose meaning the learner's notes mention, even in different words or another language. Do not include ideas the notes do not mention.`,
  ].join("\n");
}

/** Keeps valid idea indexes only: whole numbers (or numeric strings) in range, no duplicates, ascending. */
export function cleanCaught(caught: unknown[], total: number): number[] {
  const out = new Set<number>();
  for (const c of caught) {
    const n = typeof c === "number" ? c : typeof c === "string" && c.trim() !== "" ? Number(c) : NaN;
    if (Number.isInteger(n) && n >= 0 && n < total) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/** Monotonic round score: ideas caught in earlier rounds stay caught. */
export function mergeCaught(first: number[], second: number[]): number[] {
  return [...new Set([...first, ...second])].sort((a, b) => a - b);
}

export const flowXp = (caught: number) => 10 + caught * 10;
export const flowGems = (caught: number) => caught * 2;
