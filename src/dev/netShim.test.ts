import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SLOW_DELAY_MS, behaviorForScenario, fillSchema, getNetBehavior, routeOf, setNetBehavior, shimFetch, sseReply, wavBytes,
  type NetBehavior, type ShimRequest,
} from "./netShim.ts";

const json = (body: unknown) => ({ url: "http://localhost:11434/v1/chat/completions", method: "POST", body: JSON.stringify(body) });
const chatBody = {
  model: "mock:latest",
  response_format: { json_schema: { schema: { type: "object", properties: { phrase: { type: "string" }, options: { type: "array", items: { type: "string" } } } } } },
};

test("routes the mocked endpoints and passes everything else through", () => {
  assert.deepEqual(routeOf("http://localhost:11434/api/tags"), { kind: "ollama-tags" });
  assert.deepEqual(routeOf("http://localhost:11434/v1/chat/completions"), { kind: "chat" });
  assert.deepEqual(routeOf("http://localhost:1234/v1/chat/completions"), { kind: "chat" });
  assert.deepEqual(routeOf("http://localhost:1234/v1/models"), { kind: "models" });
  assert.deepEqual(routeOf("http://localhost:1234/models"), { kind: "models" });
  assert.deepEqual(routeOf("http://localhost:11434/api/generate"), { kind: "ollama-other" });
  assert.deepEqual(routeOf("http://localhost:11434/api/pull"), { kind: "ollama-other" });
  assert.deepEqual(routeOf("https://api.elevenlabs.io/v1/text-to-speech/abc123"), { kind: "tts-eleven" });
  assert.deepEqual(routeOf("http://localhost:8880/v1/audio/speech"), { kind: "tts-local" });
  assert.deepEqual(routeOf("https://api.deepgram.com/v1/listen?model=nova-3"), { kind: "stt-deepgram" });
  assert.deepEqual(routeOf("https://api.groq.com/openai/v1/audio/transcriptions"), { kind: "stt-custom" });
  // Cloud chat hosts are answered locally with a 401 (never sent over the network).
  assert.deepEqual(routeOf("https://api.openai.com/v1/chat/completions"), { kind: "cloud-chat", provider: "openai" });
  assert.deepEqual(routeOf("https://api.anthropic.com/v1/messages"), { kind: "cloud-chat", provider: "anthropic" });
  assert.deepEqual(routeOf("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent"), { kind: "cloud-chat", provider: "gemini" });
  assert.deepEqual(routeOf("https://openrouter.ai/api/v1/chat/completions"), { kind: "cloud-chat", provider: "openrouter" });
  assert.deepEqual(routeOf("https://llm.example.com/v1/chat/completions"), { kind: "cloud-chat", provider: "openai" });
  // Ollama's local API is only mocked on local hosts.
  assert.deepEqual(routeOf("https://ollama.example.com/api/tags"), { kind: "pass" });
  assert.deepEqual(routeOf("https://ollama.example.com/api/generate"), { kind: "pass" });
  assert.deepEqual(routeOf("https://ollama.example.com/api/pull"), { kind: "pass" });
  // Non-AI hosts still pass through.
  assert.deepEqual(routeOf("https://sprigo.mehmetozer.dev/feedback"), { kind: "pass" });
  assert.deepEqual(routeOf("/web-config"), { kind: "pass" });
});

test("cloud chat hosts answer locally with a realistic 401 no-key error", async () => {
  const openai = await shimFetch({ url: "https://api.openai.com/v1/chat/completions", method: "POST", body: JSON.stringify(chatBody) }, { mode: "ok" });
  assert.equal(openai.kind, "reply");
  if (openai.kind !== "reply") return;
  assert.equal(openai.reply.status, 401);
  assert.equal(openai.reply.contentType, "application/json");
  const body = JSON.parse(openai.reply.body as string);
  assert.equal(body.error.type, "invalid_request_error");
  assert.equal(body.error.code, "invalid_api_key");
  assert.match(body.error.message, /Incorrect API key provided/);

  const anthropic = await shimFetch({ url: "https://api.anthropic.com/v1/messages", method: "POST" }, { mode: "ok" });
  assert.equal(anthropic.kind, "reply");
  if (anthropic.kind === "reply") {
    assert.equal(anthropic.reply.status, 401);
    assert.equal(JSON.parse(anthropic.reply.body as string).error.type, "authentication_error");
  }
  const gemini = await shimFetch({ url: "https://generativelanguage.googleapis.com/v1beta/models/x:generateContent", method: "POST" }, { mode: "ok" });
  assert.equal(gemini.kind, "reply");
  if (gemini.kind === "reply") assert.equal(JSON.parse(gemini.reply.body as string).error.status, "UNAUTHENTICATED");
  const openrouter = await shimFetch({ url: "https://openrouter.ai/api/v1/chat/completions", method: "POST" }, { mode: "ok" });
  assert.equal(openrouter.kind, "reply");
  if (openrouter.kind === "reply") assert.equal(openrouter.reply.status, 401);
});

test("fillSchema fills fixed lesson fields and generic schemas", () => {
  const schema = {
    type: "object",
    properties: {
      phrase: { type: "string" }, prompt: { type: "string" }, options: { type: "array", items: { type: "string" } },
      count: { type: "integer", minimum: 2 }, mode: { type: "string", enum: ["x", "y"] },
      flag: { type: "boolean" }, maybe: { anyOf: [{ type: "string", enum: ["a"] }] },
      items: { type: "array", minItems: 2, items: { type: "object", properties: { n: { type: "number" } } } },
    },
  };
  const out = fillSchema(schema) as any;
  assert.equal(out.phrase, "hola");
  assert.equal(out.prompt, "Which word means “hello”?");
  assert.deepEqual(out.options, ["hola", "adiós", "gracias"]);
  assert.equal(out.count, 2);
  assert.equal(out.mode, "x");
  assert.equal(out.flag, false);
  assert.equal(out.maybe, "a");
  assert.deepEqual(out.items, [{ n: 0 }, { n: 0 }]);
  // stories: an integer answer is 0, not min (which points past the options)
  assert.equal(fillSchema({ type: "object", properties: { answer: { type: "integer", minimum: 1 } } } as any).answer, 0);
});

test("fillSchema recognises episode-part schemas", () => {
  const episode = fillSchema({
    type: "object",
    properties: { title: { type: "string" }, lines: { type: "array", items: { type: "object" } } },
  }) as any;
  assert.equal(episode.title, "Un paseo por Sevilla");
  assert.equal(episode.lines.length, 4);
});

test("ok mode: chat JSON fills from the request schema; roleplay drops translation", async () => {
  const out = await shimFetch(json(chatBody), { mode: "ok" });
  assert.equal(out.kind, "reply");
  if (out.kind !== "reply") return;
  assert.equal(out.reply.status, 200);
  assert.equal(out.reply.contentType, "application/json");
  const body = JSON.parse(out.reply.body as string);
  assert.equal(body.model, "mock:latest");
  const content = JSON.parse(body.choices[0].message.content);
  assert.equal(content.phrase, "hola");
  assert.deepEqual(content.options, ["hola", "adiós", "gracias"]);

  const role = json({
    model: "mock:latest",
    response_format: { json_schema: { schema: { type: "object", properties: { goal_reached: { type: "boolean" }, translation: { type: "string" } } } } },
  });
  const roleOut = await shimFetch(role, { mode: "ok" });
  assert.equal(roleOut.kind, "reply");
  if (roleOut.kind !== "reply") return;
  const roleContent = JSON.parse(JSON.parse(roleOut.reply.body as string).choices[0].message.content);
  assert.equal(roleContent.goal_reached, false);
  assert.equal("translation" in roleContent, false);
});

test("ok mode: streaming chat returns SSE and non-chat endpoints answer their shapes", async () => {
  const stream = await shimFetch(json({ ...chatBody, stream: true }), { mode: "ok" });
  assert.equal(stream.kind, "reply");
  if (stream.kind !== "reply") return;
  assert.equal(stream.reply.contentType, "text/event-stream");
  assert.match(stream.reply.body as string, /^data: \{/);
  assert.match(stream.reply.body as string, /"content":"ok"|"content":"/);
  assert.ok((stream.reply.body as string).endsWith("data: [DONE]\n\n"));

  const sse = sseReply("hello world");
  assert.equal(sse.contentType, "text/event-stream");
  assert.match(sse.body as string, /hello/);

  const tags = await shimFetch({ url: "http://localhost:11434/api/tags" }, { mode: "ok" });
  assert.equal(tags.kind, "reply");
  if (tags.kind === "reply") assert.deepEqual(JSON.parse(tags.reply.body as string), { models: [{ name: "mock:latest" }] });

  const models = await shimFetch({ url: "http://localhost:1234/v1/models" }, { mode: "ok" });
  assert.equal(models.kind, "reply");
  if (models.kind === "reply") assert.equal(JSON.parse(models.reply.body as string).data[0].id, "mock:latest");

  const pull = await shimFetch({ url: "http://localhost:11434/api/pull" }, { mode: "ok" });
  assert.equal(pull.kind, "reply");
  if (pull.kind === "reply") assert.equal(JSON.parse((pull.reply.body as string).trim()).status, "success");

  for (const url of ["https://api.elevenlabs.io/v1/text-to-speech/abc", "http://localhost:8880/v1/audio/speech"]) {
    const tts = await shimFetch({ url, method: "POST" }, { mode: "ok" });
    assert.equal(tts.kind, "reply");
    if (tts.kind === "reply") {
      assert.equal(tts.reply.contentType, "audio/wav");
      const bytes = tts.reply.body as Uint8Array;
      assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), "RIFF");
    }
  }
  assert.equal(new TextDecoder().decode(wavBytes(0.01).slice(8, 12)), "WAVE");

  const deepgram = await shimFetch({ url: "https://api.deepgram.com/v1/listen", method: "POST" }, { mode: "ok" });
  assert.equal(deepgram.kind, "reply");
  if (deepgram.kind === "reply") assert.equal(JSON.parse(deepgram.reply.body as string).results.channels[0].alternatives[0].transcript, "hola");

  const custom = await shimFetch({ url: "https://api.groq.com/openai/v1/audio/transcriptions", method: "POST" }, { mode: "ok" });
  assert.equal(custom.kind, "reply");
  if (custom.kind === "reply") assert.equal(JSON.parse(custom.reply.body as string).text, "hola");
});

test("error mode returns 500 only for mocked endpoints; unknown URLs still pass", async () => {
  const chat = await shimFetch(json(chatBody), { mode: "error" });
  assert.equal(chat.kind, "reply");
  if (chat.kind === "reply") {
    assert.equal(chat.reply.status, 500);
    assert.equal(JSON.parse(chat.reply.body as string).error, "dev shim: simulated server error");
  }
  const tts = await shimFetch({ url: "http://localhost:8880/v1/audio/speech" }, { mode: "error" });
  assert.equal(tts.kind, "reply");
  if (tts.kind === "reply") assert.equal(tts.reply.status, 500);
  const pass = await shimFetch({ url: "https://sprigo.mehmetozer.dev/feedback" }, { mode: "error" });
  assert.deepEqual(pass, { kind: "pass" });
});

test("offline mode rejects every request", async () => {
  for (const url of ["http://localhost:11434/api/tags", "https://sprigo.mehmetozer.dev/feedback", "https://api.openai.com/v1/chat/completions"]) {
    const out = await shimFetch({ url } as ShimRequest, { mode: "offline" });
    assert.equal(out.kind, "reject");
    if (out.kind === "reject") {
      assert.ok(out.error instanceof TypeError);
      assert.match(out.error.message, /offline/);
    }
  }
});

test("slow mode waits the configured delay (default 5 s) then answers ok; passes through unknown URLs", async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  const slowDefault = await shimFetch(json(chatBody), { mode: "slow" }, wait);
  assert.equal(slowDefault.kind, "reply");
  assert.deepEqual(waits, [SLOW_DELAY_MS]);
  const slowCustom = await shimFetch(json(chatBody), { mode: "slow", delayMs: 123 }, wait);
  assert.equal(slowCustom.kind, "reply");
  assert.deepEqual(waits, [SLOW_DELAY_MS, 123]);
  const pass = await shimFetch({ url: "https://example.com/x" }, { mode: "slow" }, wait);
  assert.deepEqual(pass, { kind: "pass" });
  assert.deepEqual(waits, [SLOW_DELAY_MS, 123], "no delay for pass-through requests");
});

test("slow mode aborts when the request signal aborts", async () => {
  const ctrl = new AbortController();
  const p = shimFetch({ ...json(chatBody), signal: ctrl.signal }, { mode: "slow", delayMs: 60_000 });
  ctrl.abort();
  await assert.rejects(p, /abort|aborted/i);
});

test("behaviorForScenario maps the M3 presets; setNetBehavior updates live state", () => {
  assert.deepEqual(behaviorForScenario("ai-ok"), { mode: "ok" });
  assert.deepEqual(behaviorForScenario("ai-error"), { mode: "error" });
  assert.deepEqual(behaviorForScenario("ai-slow"), { mode: "slow", delayMs: 5000 });
  assert.deepEqual(behaviorForScenario("tts-slow"), { mode: "slow", delayMs: 5000 });
  assert.deepEqual(behaviorForScenario("net-offline"), { mode: "offline" });
  assert.deepEqual(behaviorForScenario("net-online"), { mode: "ok" });

  const before = getNetBehavior();
  try {
    setNetBehavior({ mode: "offline" });
    assert.deepEqual(getNetBehavior(), { mode: "offline" });
    setNetBehavior({ mode: "slow", delayMs: 42 });
    assert.deepEqual(getNetBehavior(), { mode: "slow", delayMs: 42 });
    setNetBehavior({ mode: "ok" } as NetBehavior);
    assert.deepEqual(getNetBehavior(), { mode: "ok" });
  } finally {
    setNetBehavior(before);
  }
});
