// Dev-only fetch shim (browser preview): answers AI, TTS and STT HTTP calls with canned replies so every provider
// state (ok / error / slow / offline) can be exercised without a real model or speech server. The schema-filling
// logic mirrors e2e/mockAi.ts. Pure helpers are tested by src/dev/netShim.test.ts; installNetShim patches
// window.fetch only in the browser dev preview (never shipped).
import type { ScenarioId } from "./registry.ts";

export type NetMode = "ok" | "error" | "slow" | "offline";
export type NetBehavior = { mode: NetMode; delayMs?: number };
export const SLOW_DELAY_MS = 5000;

// ---- schema filling (ported from e2e/mockAi.ts) ----
// Lesson fields get fixed Spanish values so every exercise can be answered; anything else gets the smallest value
// the schema accepts.
const FIELDS: Record<string, unknown> = {
  phrase: "hola", sentence: "Buenos días", translation: "hello", note: "A friendly greeting.",
  prompt: "Which word means “hello”?", options: ["hola", "adiós", "gracias"], answer_index: 0,
  audio_text: "hola", emoji: "👋", sentence_with_blank: "___, amigo.", sentence_start: "Hola,", wrong_sentence: "Hola amigo es.",
  dialogue_lines: ["Ana: ¡Hola!", "Luis: ¿Qué tal?"], source_sentence: "hello", answer: "hola", accepted_answers: [],
  text: "¡Hola, Ana!", answer_words: ["Buenos", "días"], say: "hola",
  grammar: 95, vocab: 95, fluency: 95, corrected: "",
  task: "Write two sentences about yourself.", corrections: [{ original: "Yo es", corrected: "Yo soy", why: "With yo, ser is soy." }],
  rewritten: "Yo soy Ana.", distractor_words: ["noches"], forms: Array(8).fill("hablamos"),
  pairs: [["hola", "hello"], ["adiós", "goodbye"], ["gracias", "thank you"]].map(([target, native]) => ({ target, native })),
};

const jsonType = (v: unknown) => Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v;

// One cached part of a longer listening episode (title + lines, no questions yet).
const EPISODE_PART = {
  title: "Un paseo por Sevilla",
  lines: [
    { speaker: "Ana", text: "Hola, Luis.", translation: "Hi, Luis." },
    { speaker: "Luis", text: "Hola, Ana. ¿Qué tomas?", translation: "Hi, Ana. What will you have?" },
    { speaker: "Ana", text: "Un café con leche, por favor.", translation: "A coffee with milk, please." },
    { speaker: "Luis", text: "Enseguida.", translation: "Right away." },
  ],
};
const isEpisodePart = (s: any) =>
  s?.type === "object" && s.properties?.title?.type === "string" && s.properties?.lines?.type === "array"
  && !("questions" in s.properties);

/** Smallest value accepted by a JSON schema, with the fixed lesson fields from e2e/mockAi.ts. Exported for tests. */
export function fillSchema(s: any, key = ""): unknown {
  if (isEpisodePart(s)) return EPISODE_PART;
  if (key in FIELDS && jsonType(FIELDS[key]) === s.type) return FIELDS[key]; // `answer` is a string in translate, an index in stories
  if (key === "answer" && s.type === "integer") return 0; // stories: a 0-based index; z.int()'s min would point past the options
  if (s.anyOf) return fillSchema(s.anyOf[0], key);
  switch (s.type) {
    case "object": return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, fillSchema(v, k)]));
    case "array": return Array.from({ length: s.minItems ?? 0 }, () => fillSchema(s.items));
    case "string": return s.enum?.[0] ?? "ok";
    case "integer": case "number": return s.minimum ?? 0;
    case "boolean": return false;
    default: return null;
  }
}

// ---- URL routing ----

export type CloudProvider = "openai" | "anthropic" | "gemini" | "openrouter";

export type ShimRoute =
  | { kind: "ollama-tags" }
  | { kind: "models" }
  | { kind: "chat" }
  | { kind: "cloud-chat"; provider: CloudProvider }
  | { kind: "ollama-other" }
  | { kind: "tts-eleven" }
  | { kind: "tts-local" }
  | { kind: "stt-deepgram" }
  | { kind: "stt-custom" }
  | { kind: "pass" };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const isLocal = (hostname: string) => LOCAL_HOSTS.has(hostname) || hostname.endsWith(".localhost");
const CLOUD_AI_HOSTS = new Set(["api.openai.com", "api.anthropic.com", "generativelanguage.googleapis.com", "openrouter.ai"]);

/** A cloud chat host gets a local 401 in dev: requests never leave the browser for a provider. */
export function cloudProviderOf(hostname: string, path: string): CloudProvider {
  if (hostname.endsWith("anthropic.com") || path.endsWith("/messages")) return "anthropic";
  if (hostname.endsWith("googleapis.com") || path.includes(":generateContent")) return "gemini";
  if (hostname.endsWith("openrouter.ai")) return "openrouter";
  return "openai";
}

/** Which mocked endpoint a URL hits; anything else (cloud chat providers, app fetches) passes through. */
export function routeOf(url: string): ShimRoute {
  let u: URL;
  try { u = new URL(url, "http://localhost"); } catch { return { kind: "pass" }; }
  const path = u.pathname.replace(/\/+$/, "");
  const local = isLocal(u.hostname);
  if (local && path.endsWith("/api/tags")) return { kind: "ollama-tags" };
  if (local && (path.endsWith("/api/generate") || path.endsWith("/api/pull"))) return { kind: "ollama-other" };
  if (local && path.endsWith("/chat/completions")) return { kind: "chat" };
  if (local && path.endsWith("/models")) return { kind: "models" };
  if (!local && (path.endsWith("/chat/completions") || path.endsWith("/responses") || path.endsWith("/messages") || path.includes(":generateContent"))) {
    return { kind: "cloud-chat", provider: cloudProviderOf(u.hostname, path) };
  }
  if (!local && CLOUD_AI_HOSTS.has(u.hostname)) return { kind: "cloud-chat", provider: cloudProviderOf(u.hostname, path) };
  if (path.includes("/v1/text-to-speech/")) return { kind: "tts-eleven" };
  if (path.endsWith("/v1/audio/speech")) return { kind: "tts-local" };
  if (path.endsWith("/v1/listen")) return { kind: "stt-deepgram" };
  if (path.endsWith("/v1/audio/transcriptions")) return { kind: "stt-custom" };
  return { kind: "pass" };
}

// ---- canned replies ----

export type ShimReply = { status: number; contentType: string; body: string | Uint8Array };
export type ShimRequest = { url: string; method?: string; body?: string | null; signal?: AbortSignal | null };
export type ShimOutcome = { kind: "pass" } | { kind: "reject"; error: Error } | { kind: "reply"; reply: ShimReply };
export type Wait = (ms: number, signal?: AbortSignal | null) => Promise<void>;

const jsonReply = (body: unknown, status = 200): ShimReply => ({ status, contentType: "application/json", body: JSON.stringify(body) });

/** OpenAI-style SSE for a streaming request; one response body is enough for the app's stream parser. */
export function sseReply(content: string, model = "mock:latest"): ShimReply {
  const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({
    id: "mock", object: "chat.completion.chunk", created: 0, model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
  const pieces = content.match(/[\s\S]{1,8}/g) ?? [""];
  return {
    status: 200, contentType: "text/event-stream",
    body: chunk({ role: "assistant", content: "" }) + pieces.map((p) => chunk({ content: p })).join("") + chunk({}, "stop") + "data: [DONE]\n\n",
  };
}

/** A tiny silent 16-bit mono WAV, decodable by Web Audio so TTS playback works in the browser preview. */
export function wavBytes(seconds = 0.1, rate = 8000): Uint8Array {
  const dataLen = Math.floor(seconds * rate) * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  const str = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(i + at, s.charCodeAt(i)); };
  str(0, "RIFF"); view.setUint32(4, 36 + dataLen, true); str(8, "WAVE");
  str(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, "data"); view.setUint32(40, dataLen, true);
  return new Uint8Array(buf);
}

function chatReply(bodyText: string | null | undefined): ShimReply {
  let body: any = null;
  try { body = bodyText ? JSON.parse(bodyText) : null; } catch { /* not JSON: answer "ok" */ }
  const schema = body?.response_format?.json_schema?.schema;
  const turn = schema ? fillSchema(schema) as Record<string, unknown> : null;
  // A roleplay turn without `translation`: the reply must still arrive, with its translation filled in afterwards.
  if (turn && "goal_reached" in turn) delete turn.translation;
  const content = turn ? JSON.stringify(turn) : "ok";
  const model = typeof body?.model === "string" ? body.model : "mock:latest";
  if (body?.stream) return sseReply(content, model);
  return jsonReply({
    id: "mock", object: "chat.completion", created: 0, model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
}

/** A realistic no-key 401 in each provider's own error shape, answered locally (no cloud request is sent). */
export function cloudNoKeyReply(provider: CloudProvider): ShimReply {
  switch (provider) {
    case "anthropic":
      return jsonReply({ type: "error", error: { type: "authentication_error", message: "x-api-key header is required" }, request_id: "dev-shim" }, 401);
    case "gemini":
      return jsonReply({ error: { code: 401, message: "API key not valid. Please pass a valid API key.", status: "UNAUTHENTICATED" } }, 401);
    case "openrouter":
      return jsonReply({ error: { message: "No auth credentials found", code: 401 } }, 401);
    case "openai":
      return jsonReply({
        error: {
          message: "Incorrect API key provided: ''. You can find your API key at https://platform.openai.com/account/api-keys.",
          type: "invalid_request_error", param: null, code: "invalid_api_key",
        },
      }, 401);
  }
}

function replyFor(route: Exclude<ShimRoute, { kind: "pass" }>, req: ShimRequest): ShimReply {
  switch (route.kind) {
    case "ollama-tags": return jsonReply({ models: [{ name: "mock:latest" }] });
    case "models": return jsonReply({ object: "list", data: [{ id: "mock:latest", object: "model" }] });
    case "chat": return chatReply(req.body);
    case "cloud-chat": return cloudNoKeyReply(route.provider);
    case "ollama-other":
      return new URL(req.url, "http://localhost").pathname.replace(/\/+$/, "") === "/api/pull"
        ? { status: 200, contentType: "application/x-ndjson", body: JSON.stringify({ status: "success" }) + "\n" }
        : jsonReply({ model: "mock:latest", response: "", done: true });
    case "tts-eleven":
    case "tts-local": return { status: 200, contentType: "audio/wav", body: wavBytes() };
    case "stt-deepgram": return jsonReply({ results: { channels: [{ alternatives: [{ transcript: "hola" }] }] } });
    case "stt-custom": return jsonReply({ text: "hola" });
  }
}

export function offlineError(url: string): TypeError {
  return new TypeError(`Failed to fetch (dev net shim: offline) ${url}`);
}

/** Default wait: real timer, abortable like fetch. */
export const sleep: Wait = (ms, signal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
  const fail = () => { clearTimeout(timer); reject(signal?.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" })); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", fail); resolve(); }, ms);
  signal?.addEventListener("abort", fail, { once: true });
});

/** The request's canned outcome under `behavior`; `pass` means run the real fetch. */
export async function shimFetch(req: ShimRequest, behavior: NetBehavior, wait: Wait = sleep): Promise<ShimOutcome> {
  if (behavior.mode === "offline") return { kind: "reject", error: offlineError(req.url) };
  const route = routeOf(req.url);
  if (route.kind === "pass") return { kind: "pass" };
  if (behavior.mode === "slow") await wait(behavior.delayMs ?? SLOW_DELAY_MS, req.signal);
  if (behavior.mode === "error") return { kind: "reply", reply: jsonReply({ error: "dev shim: simulated server error" }, 500) };
  return { kind: "reply", reply: replyFor(route, req) };
}

/** Net behavior seeded for each scenario (installNetShim receives this). */
export function behaviorForScenario(id: ScenarioId | string): NetBehavior {
  if (id === "ai-error") return { mode: "error" };
  if (id === "ai-slow" || id === "tts-slow") return { mode: "slow", delayMs: SLOW_DELAY_MS };
  if (id === "net-offline") return { mode: "offline" };
  return { mode: "ok" };
}

// ---- browser installation ----

let current: NetBehavior = { mode: "ok" };
let patched = false;
let originalFetch: typeof fetch | null = null;

export function getNetBehavior(): NetBehavior {
  return current;
}

/** Updates the mode read on the next fetch (live toggle; no reload). */
export function setNetBehavior(next: NetBehavior) {
  current = { mode: next.mode, ...(next.delayMs === undefined ? {} : { delayMs: next.delayMs }) };
}

/** Installs the window.fetch wrapper once; `initial` is the scenario's starting behavior. */
export function installNetShim(initial: NetBehavior = { mode: "ok" }) {
  setNetBehavior(initial);
  if (patched || typeof window === "undefined") return;
  patched = true;
  originalFetch = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let body: string | null = null;
    if (typeof init?.body === "string") body = init.body;
    else if (typeof Request !== "undefined" && input instanceof Request && input.body) body = await input.clone().text().catch(() => null);
    const req: ShimRequest = {
      url,
      method: init?.method ?? (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET"),
      body,
      signal: init?.signal ?? (typeof Request !== "undefined" && input instanceof Request ? input.signal : null),
    };
    const out = await shimFetch(req, current);
    if (out.kind === "pass") return originalFetch!(input, init);
    if (out.kind === "reject") throw out.error;
    return new Response(out.reply.body as BodyInit, { status: out.reply.status, headers: { "Content-Type": out.reply.contentType } });
  }) as typeof fetch;
}
