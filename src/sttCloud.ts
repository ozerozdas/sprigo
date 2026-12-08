// Custom speech recognition: an OpenAI-compatible `/v1/audio/transcriptions` endpoint, so one request works for a
// cloud vendor (OpenAI, Groq, SiliconFlow…) and for a server the learner runs themselves. Pure (no Tauri, no DOM),
// tested by src/sttCloud.test.ts.

/** What the learner saved in Settings > AI and voice: the server address and the model it serves. */
export type CustomStt = { baseURL: string; model: string };
export const CUSTOM_STT: CustomStt = { baseURL: "", model: "whisper-1" };

/** A WAV take plus the form fields, ready to send as multipart/form-data. */
export type WavUpload = { body: Uint8Array; contentType: string };

const enc = new TextEncoder();

/** `base[/v1]` → the endpoint; a pasted `/v1` is kept once, not doubled, and a missing scheme becomes https. */
export function transcribeUrl(baseURL: string): string {
  const base = baseURL.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  if (!base) return "";
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(base) ? base : `https://${base}`;
  return `${url}/v1/audio/transcriptions`;
}

/** The multipart body `/v1/audio/transcriptions` expects: model, language, a JSON reply and the WAV itself. */
export function transcribeMultipart(wav: Uint8Array, model: string, lang: string, boundary = "----sprigo-stt"): WavUpload {
  const field = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const head = [
    field("model", model.trim()),
    field("language", lang.slice(0, 2).toLowerCase()),
    field("response_format", "json"),
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
  ].map((s) => enc.encode(s));
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.reduce((n, p) => n + p.length, 0) + wav.length + tail.length);
  let at = 0;
  for (const part of head) { body.set(part, at); at += part.length; }
  body.set(wav, at); at += wav.length;
  body.set(tail, at);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/** The transcript out of the usual `{ "text": "…" }` reply; empty when the server answered something else. */
export function transcribeText(reply: unknown): string {
  const text = (reply as { text?: unknown } | null)?.text;
  return typeof text === "string" ? text : "";
}
