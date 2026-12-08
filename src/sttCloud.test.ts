import { test } from "node:test";
import assert from "node:assert/strict";
import { transcribeMultipart, transcribeText, transcribeUrl } from "./sttCloud.ts";

test("transcribeUrl keeps one /v1 and adds a scheme when it is missing", () => {
  assert.equal(transcribeUrl("https://api.openai.com/v1"), "https://api.openai.com/v1/audio/transcriptions");
  assert.equal(transcribeUrl("https://api.groq.com/openai"), "https://api.groq.com/openai/v1/audio/transcriptions");
  assert.equal(transcribeUrl(" http://localhost:8000/ "), "http://localhost:8000/v1/audio/transcriptions");
  assert.equal(transcribeUrl("api.example.com/v1/"), "https://api.example.com/v1/audio/transcriptions");
  assert.equal(transcribeUrl("   "), "");
});

test("transcribeMultipart carries the model, the language and the WAV", () => {
  const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 1, 2, 3]);
  const { body, contentType } = transcribeMultipart(wav, " whisper-1 ", "fr-FR", "X");
  assert.equal(contentType, "multipart/form-data; boundary=X");
  const text = new TextDecoder("latin1").decode(body); // one char per byte, so offsets are byte offsets
  assert.match(text, /name="model"\r\n\r\nwhisper-1\r\n/);
  assert.match(text, /name="language"\r\n\r\nfr\r\n/);
  assert.match(text, /name="response_format"\r\n\r\njson\r\n/);
  assert.match(text, /name="file"; filename="speech.wav"\r\nContent-Type: audio\/wav\r\n\r\n/);
  const at = text.indexOf('name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n') + 'name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n'.length;
  assert.deepEqual([...body.slice(at, at + wav.length)], [...wav]);
  assert.ok(text.endsWith("--X--\r\n"));
});

test("transcribeText reads the OpenAI reply and tolerates others", () => {
  assert.equal(transcribeText({ text: "bonjour" }), "bonjour");
  assert.equal(transcribeText({}), "");
  assert.equal(transcribeText(null), "");
  assert.equal(transcribeText({ text: 3 }), "");
});
