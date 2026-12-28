// A fake Ollama for the e2e tests: one model, and chat replies built from the JSON schema the app asks for.
// Lesson fields get fixed Spanish values (FIELDS) so a test knows the right answers; anything else gets the
// smallest value the schema accepts.
import type { Page } from "@playwright/test";

/** The correct answer everywhere: choices, typed answers and heard audio are all "hola". */
export const ANSWER = "hola";
export const PAIRS = [["hola", "hello"], ["adiós", "goodbye"], ["gracias", "thank you"]] as const;
export const BANK = ["Buenos", "días"];
/** Every verb form in a conjugation drill (both blind answers agree, so all 8 are asked). */
export const FORM = "hablamos";

const FIELDS: Record<string, unknown> = {
  phrase: "hola", sentence: "Buenos días", translation: "hello", note: "A friendly greeting.", lemma: "hablar", pos: "verb",
  prompt: "Which word means “hello”?", options: ["hola", "adiós", "gracias"], answer_index: 0,
  audio_text: "hola", emoji: "👋", sentence_with_blank: "___, amigo.", sentence_start: "Hola,", wrong_sentence: "Hola amigo es.",
  dialogue_lines: ["Ana: ¡Hola!", "Luis: ¿Qué tal?"], source_sentence: "hello", answer: "hola", accepted_answers: [],
  text: "¡Hola, Ana!", answer_words: BANK, say: "hola",
  // Scoring (#223): all three dimensions above the "good" threshold and nothing to correct, so a chat badge reads Good.
  grammar: 95, vocab: 95, fluency: 95, corrected: "",
  task: "Write two sentences about yourself.", corrections: [{ original: "Yo es", corrected: "Yo soy", why: "With yo, ser is soy." }], rewritten: "Yo soy Ana.", distractor_words: ["noches"], forms: Array(8).fill(FORM), pairs: PAIRS.map(([target, native]) => ({ target, native })),
};

const jsonType = (v: unknown) => Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v;

// #227: a two-speaker listening dialogue. Its quiz questions have no `after_line` (stories do), which tells it apart.
const LISTENING = {
  title: "En el café",
  lines: [
    { speaker: "Ana", gender: "f", text: "Hola, Luis.", translation: "Hi, Luis." },
    { speaker: "Luis", gender: "m", text: "Hola, Ana. ¿Qué tomas?", translation: "Hi, Ana. What will you have?" },
    { speaker: "Ana", gender: "f", text: "Un café con leche, por favor.", translation: "A coffee with milk, please." },
    { speaker: "Luis", gender: "m", text: "Enseguida.", translation: "Right away." },
  ],
  questions: Array.from({ length: 3 }, () => ({ prompt: "What does Ana order?", options: ["hola", "adiós", "gracias"], answer: 0 })),
};
const isListening = (s: any) =>
  s?.type === "object" && s.properties?.lines?.type === "array" && s.properties?.questions?.type === "array"
  && !("after_line" in (s.properties.questions.items?.properties ?? {}));

// #280: an uninterrupted listening exercise (title + lines + key ideas) and its grader (idea indexes caught).
const FLOW = {
  title: "En el mercado",
  lines: [
    { speaker: "Ana", gender: "f", text: "Hola, Luis.", translation: "Hi, Luis." },
    { speaker: "Luis", gender: "m", text: "Hola, Ana. ¿Qué tomas?", translation: "Hi, Ana. What will you have?" },
    { speaker: "Ana", gender: "f", text: "Un café con leche, por favor.", translation: "A coffee with milk, please." },
    { speaker: "Luis", gender: "m", text: "Enseguida.", translation: "Right away." },
  ],
  ideas: [
    { text: "Ana pide un café.", translation: "Ana orders a coffee." },
    { text: "Luis trabaja en el café.", translation: "Luis works at the café." },
    { text: "Ana saluda a Luis.", translation: "Ana greets Luis." },
  ],
};
const isFlow = (s: any) => s?.type === "object" && s.properties?.lines?.type === "array" && s.properties?.ideas?.type === "array";
const isFlowGrade = (s: any) => s?.type === "object" && s.properties?.caught?.type === "array";

// #47: one cached part of a longer listening episode (title + lines, no questions yet).
const EPISODE_PART = {
  title: "Un paseo por Sevilla",
  lines: [
    { speaker: "Ana", gender: "f", text: "Hola, Luis.", translation: "Hi, Luis." },
    { speaker: "Luis", gender: "m", text: "Hola, Ana. ¿Qué tomas?", translation: "Hi, Ana. What will you have?" },
    { speaker: "Ana", gender: "f", text: "Un café con leche, por favor.", translation: "A coffee with milk, please." },
    { speaker: "Luis", gender: "m", text: "Enseguida.", translation: "Right away." },
  ],
};
const isEpisodePart = (s: any) =>
  s?.type === "object" && s.properties?.title?.type === "string" && s.properties?.lines?.type === "array"
  && !("questions" in s.properties);

function fill(s: any, key = ""): unknown {
  if (isFlow(s)) return FLOW;
  if (isFlowGrade(s)) return { caught: [0] }; // the learner caught the first idea only
  if (isEpisodePart(s)) return EPISODE_PART;
  if (isListening(s)) return LISTENING;
  if (key in FIELDS && jsonType(FIELDS[key]) === s.type) return FIELDS[key]; // `answer` is a string in translate, an index in stories
  if (key === "answer" && s.type === "integer") return 0; // stories: a 0-based index; z.int()'s min would point past the options
  if (s.anyOf) return fill(s.anyOf[0], key);
  switch (s.type) {
    case "object": return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fill(v, k)]));
    case "array": return Array.from({ length: s.minItems ?? 0 }, () => fill(s.items));
    case "string": return s.enum?.[0] ?? "ok";
    case "integer": case "number": return s.minimum ?? 0;
    case "boolean": return false;
    default: return null;
  }
}

const json = (body: unknown) => ({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify(body) });
const failed = (error: string) => ({ status: 500, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ error }) });

/** OpenAI-style SSE for a streaming request: the reply text arrives as content deltas, then `[DONE]`. One response body is
 *  enough — the app's stream parser reads it like any streamed completion. */
function sse(content: string) {
  const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({
    id: "mock", object: "chat.completion.chunk", created: 0, model: "mock:latest",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
  // Split the reply into small deltas, as a model would stream it, so the call's sentence-by-sentence speech is exercised.
  const pieces = content.match(/[\s\S]{1,8}/g) ?? [""];
  return {
    status: 200,
    headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
    contentType: "text/event-stream",
    body: chunk({ role: "assistant", content: "" }) + pieces.map((p) => chunk({ content: p })).join("") + chunk({}, "stop") + "data: [DONE]\n\n",
  };
}

/** `failScore`: the score-schema call answers 500, so a test can prove the chat carries on without a badge.
 *  `onChat`: every chat completion request body, so a test can count turns and read the prompt it produced. */
export async function mockOllama(page: Page, { failScore = false, onChat }: { failScore?: boolean; onChat?: (body: any) => void } = {}) {
  await page.route("http://localhost:11434/**", async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: {
      "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST" } });
    if (path === "/api/tags") return route.fulfill(json({ models: [{ name: "mock:latest" }] }));
    if (path !== "/v1/chat/completions") return route.fulfill(json({})); // warm-up and the rest
    const body = req.postDataJSON();
    onChat?.(body);
    const schema = body.response_format?.json_schema?.schema;
    if (failScore && schema?.properties?.grammar) return route.fulfill(failed("the scorer is down")); // #223: no grammar elsewhere
    const turn = schema ? fill(schema) as Record<string, unknown> : null;
    // A roleplay turn without `translation`: the reply must still arrive, with its translation filled in afterwards.
    if (turn && "goal_reached" in turn) delete turn.translation;
    const content = turn ? JSON.stringify(turn) : "ok";
    if (body.stream) return route.fulfill(sse(content)); // the tutor call and chat stream their replies
    return route.fulfill(json({
      id: "mock", object: "chat.completion", created: 0, model: "mock:latest",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
  });
}
