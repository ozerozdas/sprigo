// Shared listening helpers: line and question schemas, cleaning, two-voice speaker voices and the comprehension
// quiz flow. Used by listening episodes (#47, src/episodes.ts) and uninterrupted listening (#280, src/flows.ts),
// and by the episode screen (src/Episode.tsx) and player (src/episodePlayer.ts). Pure, tested by src/listening.test.ts.
import { z } from "zod";
import { shuffleAnswer, type Item } from "./activities.ts";

export const QUESTIONS_MIN = 3;
export const QUESTIONS_MAX = 5;

const line = z.object({ speaker: z.string(), gender: z.enum(["f", "m"]).optional(), text: z.string(), translation: z.string() });
const question = z.object({ prompt: z.string(), options: z.array(z.string()).min(3).max(4), answer: z.int() });

export type ListeningLine = z.infer<typeof line>;
export type ListeningQuestion = z.infer<typeof question>;

/** Drops unusable lines and keeps at most `max` usable ones (shared by flows and episodes). */
export function cleanLines(raw: { speaker?: unknown; text?: unknown; translation?: unknown; gender?: unknown }[], max: number): ListeningLine[] {
  const lines: ListeningLine[] = [];
  for (const l of raw) {
    const speaker = String(l.speaker ?? "").trim(), text = String(l.text ?? "").trim();
    if (!speaker || !text) continue;
    const gender = String(l.gender ?? "").trim().toLowerCase();
    lines.push({
      speaker, text, translation: String(l.translation ?? "").trim(),
      ...(gender === "f" || gender === "m" ? { gender } : {}),
    });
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

// ---- Two local voices: each speaker gets the voice matching their gender ----

export type LineVoice = "f" | "m";

// Common given names across the app's course languages; only used when a dialogue states no (usable) gender.
const FEMALE_NAMES = new Set([
  "ana", "maria", "laura", "elena", "sofia", "lucia", "carmen", "marta", "isabel", "beatriz", "ines", "rita", "catalina",
  "sarah", "emma", "lucy", "anna", "kate", "claire", "sophie", "marie", "julie", "lena", "mia", "julia", "giulia",
  "chiara", "francesca", "olga", "svetlana", "fatima", "zeynep", "ayse", "ioana", "eva",
]);
const MALE_NAMES = new Set([
  "luis", "miguel", "carlos", "jose", "javier", "diego", "juan", "pedro", "tom", "tomas", "liam", "james", "john",
  "michael", "david", "peter", "thomas", "daniel", "hans", "lukas", "felix", "pierre", "jean", "luc", "marco",
  "paolo", "ali", "reza", "mehmet", "emre", "yusuf", "amir", "ivan", "dmitri", "boris", "jan", "andrei", "ion",
]);

/** Lowercased first name without diacritics, so "María" matches "maria". */
function nameVoice(speaker: string): LineVoice | undefined {
  const name = speaker.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase().split(/[\s._-]+/)[0];
  return FEMALE_NAMES.has(name) ? "f" : MALE_NAMES.has(name) ? "m" : undefined;
}

/** Judges each speaker by the majority of their lines' stated genders, else a common-name hint; with exactly two
 *  speakers the two voices are always different, finally falling back to first-appearance order (female, male). */
export function speakerVoices(lines: { speaker: string; gender?: string }[]): Record<string, LineVoice> {
  const order: string[] = [];
  const counts = new Map<string, { f: number; m: number }>();
  for (const { speaker, gender } of lines) {
    let c = counts.get(speaker);
    if (!c) { c = { f: 0, m: 0 }; counts.set(speaker, c); order.push(speaker); }
    if (gender === "f" || gender === "m") c[gender]++;
  }
  const stated = (s: string): LineVoice | undefined => {
    const c = counts.get(s)!;
    return c.f > c.m ? "f" : c.m > c.f ? "m" : undefined;
  };
  const voices: Record<string, LineVoice> = {};
  if (order.length === 2) {
    const [a, b] = order;
    const sa = stated(a), sb = stated(b);
    if (sa && sb && sa !== sb) return { [a]: sa, [b]: sb };
    const ha = sa ?? nameVoice(a), hb = sb ?? nameVoice(b);
    if (ha && hb && ha !== hb) return { [a]: ha, [b]: hb };
    const na = nameVoice(a), nb = nameVoice(b); // both stated the same gender: names may still tell them apart
    if (na && nb && na !== nb) return { [a]: na, [b]: nb };
    if (ha) return { [a]: ha, [b]: ha === "f" ? "m" : "f" };
    if (hb) return { [a]: hb === "f" ? "m" : "f", [b]: hb };
    return { [a]: "f", [b]: "m" };
  }
  for (const [i, speaker] of order.entries()) voices[speaker] = stated(speaker) ?? nameVoice(speaker) ?? (i % 2 ? "m" : "f");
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
