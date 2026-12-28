// Graded listening episodes (#47): a 3–5 minute two-voice episode at the learner's level, built from
// cached parts so a slow small model never has to write the whole thing in one 180 s call.
// Pure module, tested by src/episodes.test.ts; the AI calls live in src/lessons.ts, the screen in src/Episode.tsx.
import { z } from "zod";
import { cleanLines, cleanQuestions, QUESTIONS_MAX, QUESTIONS_MIN, type ListeningLine, type ListeningQuestion } from "./listening.ts";
import type { Cefr } from "./course.ts";

export const EPISODE_PARTS = 4; // sequential parts; each is cached, so a timeout retry resumes where it stopped
export const EPISODE_PART_LINES_MIN = 4;
export const EPISODE_PART_LINES_MAX = 14;
export const EPISODE_LINES_MAX = EPISODE_PARTS * EPISODE_PART_LINES_MAX;
/** Playback speeds offered by the episode player (0.7×, 1×, 1.2×), within the speech engines' range (src/tts.ts SPEED). */
export const EPISODE_SPEEDS = [0.7, 1, 1.2] as const;

/** Cache key and lesson id: `episode:<level>:<unit>`, like story/guide/practice/listen keys. */
export const episodeId = (level: Cefr, unit: string) => `episode:${level}:${unit}`;
export function parseEpisodeId(id: string): { level: Cefr; unit: string } | null {
  const m = /^episode:([A-C][12]):(.+)$/.exec(id);
  return m ? { level: m[1] as Cefr, unit: m[2] } : null;
}

/** Clamps a requested playback speed to the offered speeds, rounding to the nearest one. */
export function episodeSpeed(rate: number): number {
  return EPISODE_SPEEDS.reduce((best, r) => (Math.abs(r - rate) < Math.abs(best - rate) ? r : best), EPISODE_SPEEDS[1]);
}

const line = z.object({ speaker: z.string(), gender: z.enum(["f", "m"]).optional(), text: z.string(), translation: z.string() });
const question = z.object({ prompt: z.string(), options: z.array(z.string()).min(3).max(4), answer: z.int() });

export const episodePartSchema = z.object({
  title: z.string(),
  lines: z.array(line).min(EPISODE_PART_LINES_MIN).max(EPISODE_PART_LINES_MAX),
});
export const episodeQuizSchema = z.object({
  questions: z.array(question).min(QUESTIONS_MIN).max(QUESTIONS_MAX),
});

const looseLine = z.object({ speaker: z.string().catch(""), gender: z.enum(["f", "m"]).optional().catch(undefined), text: z.string().catch(""), translation: z.string().catch("") });
const looseQuestion = z.object({ prompt: z.string().catch(""), options: z.array(z.string()).catch([]), answer: z.int().catch(-1) });
export const looseEpisodePartSchema = z.object({
  title: z.string().catch(""),
  lines: z.array(looseLine).catch([]),
});
export const looseEpisodeQuizSchema = z.object({
  questions: z.array(looseQuestion).catch([]),
});

export type EpisodeLine = ListeningLine;
export type EpisodeQuestion = ListeningQuestion;
export type ListeningEpisode = { title: string; lines: EpisodeLine[]; questions: EpisodeQuestion[] };
export type EpisodePart = { title: string; lines: EpisodeLine[] };
/** Cached generation state: completed line parts and, once written, the questions.
 *  `partLines` keeps how many lines each completed part added, so a corrupt row can be validated and resume missing parts. */
export type EpisodeCache = EpisodePart & { questions: EpisodeQuestion[]; parts: number; partLines: number[] };

export const emptyEpisode = (): EpisodeCache => ({ title: "", lines: [], questions: [], parts: 0, partLines: [] });

export function episodePartPrompt(
  level: Cefr, unitTitle: string, vocabulary: string[], grammar: string[],
  part: number, total: number, title: string, previous: string[],
): string {
  return [
    `Write part ${part} of ${total} of a longer listening episode (a short podcast-style story or conversation between exactly two speakers, one woman and one man) at CEFR level ${level}, on the theme of the unit "${unitTitle}".`,
    vocabulary.length ? `Use vocabulary from: ${vocabulary.join(", ")}` : "",
    grammar.length ? `Grammar: ${grammar.join(" | ")}` : "",
    `This part is about one minute of speech: 8–12 natural lines of 8–16 words (roughly 110–160 words). Continue the story from the previous part; do not repeat lines that were already written.`,
    part === 1
      ? `\`title\`: a short title in the target language.`
      : title ? `\`title\`: repeat the same title: "${title}".` : `\`title\`: a short title in the target language.`,
    previous.length ? `What happened so far:\n${previous.join("\n")}` : "",
    `Each line has \`speaker\` (one of the two common names that speak in the whole episode), \`gender\` (\`"f"\` for the woman, \`"m"\` for the man), \`text\` in the target language, and \`translation\` (that line in the learner's language). Keep the same two speaker names and the same gender for each speaker in every part.`,
  ].filter(Boolean).join("\n");
}

export function episodeQuizPrompt(level: Cefr, unitTitle: string, transcript: string): string {
  return [
    `Here is the complete transcript of a listening episode for a CEFR ${level} learner, on the theme of the unit "${unitTitle}":`,
    transcript,
    `Write ${QUESTIONS_MIN}–${QUESTIONS_MAX} comprehension questions about what the whole episode said. \`prompt\` in the learner's language, \`options\` in the target language (3–4 choices, exactly one correct), \`answer\` its 0-based index. Ask about facts and meaning the episode states; use simple, natural wording.`,
  ].join("\n");
}

/** Drops unusable lines; null when nothing playable is left. */
export function cleanEpisodePart(raw: z.infer<typeof looseEpisodePartSchema>): EpisodePart | null {
  const lines = cleanLines(raw.lines ?? [], EPISODE_PART_LINES_MAX);
  if (!lines.length) return null;
  return { title: String(raw.title ?? "").trim(), lines };
}

/** Drops unusable questions and shuffles options so position gives no hint. */
export const cleanEpisodeQuestions = (raw: z.infer<typeof looseEpisodeQuizSchema>): EpisodeQuestion[] =>
  cleanQuestions(raw.questions ?? [], QUESTIONS_MAX);

export function addEpisodePart(state: EpisodeCache, part: EpisodePart): EpisodeCache {
  const added = part.lines.slice(0, Math.max(0, EPISODE_LINES_MAX - state.lines.length));
  const partLines = added.length ? [...state.partLines, added.length] : state.partLines;
  return {
    title: state.title || part.title,
    lines: [...state.lines, ...added],
    questions: state.questions,
    parts: partLines.length,
    partLines,
  };
}

export const withEpisodeQuestions = (state: EpisodeCache, questions: EpisodeQuestion[]): EpisodeCache => ({ ...state, questions });
export const episodeComplete = (state: EpisodeCache) => state.parts >= EPISODE_PARTS && state.lines.length > 0 && state.questions.length > 0;
export const toEpisode = (state: EpisodeCache): ListeningEpisode => ({ title: state.title, lines: state.lines, questions: state.questions });

const cacheSchema = z.object({
  title: z.string().catch(""),
  lines: z.array(looseLine).catch([]),
  questions: z.array(looseQuestion).catch([]),
  partLines: z.array(z.number()).catch([]),
});

/** Runs the remaining generation steps from `state`: each completed part is saved at once, then the quiz.
 *  Shared by src/lessons.ts and the unit tests so a timeout retry resumes from the cached parts. */
export async function resumeEpisode(
  state: EpisodeCache,
  nextPart: (index: number, state: EpisodeCache) => Promise<EpisodePart>,
  quiz: (state: EpisodeCache) => Promise<EpisodeQuestion[]>,
  save: (state: EpisodeCache) => Promise<void>,
): Promise<ListeningEpisode> {
  for (let i = state.parts; i < EPISODE_PARTS; i++) {
    const part = await nextPart(i, state);
    state = addEpisodePart(state, part);
    await save(state);
  }
  if (!state.questions.length) {
    const questions = await quiz(state);
    if (!questions.length) throw new Error("The model returned no usable questions.");
    state = withEpisodeQuestions(state, questions);
    await save(state);
  }
  return toEpisode(state);
}

/** Reads a cached generation state defensively: only parts supported by their stored line counts count as done,
 *  so a corrupt row resumes missing parts instead of skipping them. */
export function readEpisodeCache(raw: unknown): EpisodeCache | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = cacheSchema.safeParse(raw);
  if (!parsed.success) return null;
  const lines = cleanLines(parsed.data.lines, EPISODE_LINES_MAX);
  const questions = cleanQuestions(parsed.data.questions, QUESTIONS_MAX, false);
  let parts = 0, used = 0;
  for (const n of parsed.data.partLines) {
    if (parts >= EPISODE_PARTS) break;
    if (!Number.isInteger(n) || n < 1 || n > EPISODE_PART_LINES_MAX) break;
    if (used + n > lines.length) break;
    used += n;
    parts++;
  }
  const kept = lines.slice(0, used);
  return {
    title: parsed.data.title.trim(),
    lines: kept,
    questions: kept.length ? questions : [],
    parts,
    partLines: parsed.data.partLines.slice(0, parts),
  };
}
