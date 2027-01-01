// Speech-to-text (DECISIONS D2): microphone in the webview, bundled whisper.cpp in Rust (src-tauri/src/lib.rs).
import { mark } from "./latency";
import { Channel, invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { isTauri, isCompanion, isWeb, getSetting, setSetting } from "./db";
import { VAD, VAD_IDLE, concat, cutTo, loudness, resample, rms, vadStep, type VadEvent } from "./audio";
import { wav16 } from "./wav";
import { rootLanguage } from "./localSpeech";
import { CUSTOM_STT, transcribeMultipart, transcribeText, transcribeUrl, type CustomStt } from "./sttCloud";
import { companionTranscribeUrl, savedCustomSttProtocol, sttCard, sttTransport, transcribeRoute, type CustomSttProtocol, type SttMode } from "./sttRoute";
import { speechMetrics, type Utterance } from "./speech";
import { wyomingConfig, wyomingSetting } from "./wyoming";
import { transcribeWyoming, webWyomingAvailable } from "./wyomingClient";

/** Where the app runs, for `transcribeRoute`: the phone companion has no keychain, so its takes go to the desktop. */
const mode: SttMode = isTauri ? "desktop" : isWeb ? "web" : isCompanion ? "phone" : "browser";
export type { SttProvider } from "./sttRoute";
const selectedTransport = async () => {
  const provider = await getSetting("stt");
  return sttTransport(provider, mode, provider === "wyoming" && await webWyomingAvailable("stt"));
};
export const sttProvider = async () => sttCard(await selectedTransport());

export async function customSttProtocol(): Promise<CustomSttProtocol> {
  if (mode !== "desktop" && mode !== "web") return "openai";
  const [saved, preference] = await Promise.all([getSetting("stt"), getSetting("stt.custom.protocol")]);
  return savedCustomSttProtocol(saved, preference, mode, await webWyomingAvailable("stt"));
}

export async function selectCustomStt(protocol: CustomSttProtocol) {
  // The companion uses this transport marker to decide where it may send the microphone audio.
  if (mode === "desktop" || mode === "web") {
    if (protocol === "wyoming" && mode === "web" && !await webWyomingAvailable("stt")) throw new Error("Wyoming relay is unavailable");
    await setSetting("stt.custom.protocol", protocol);
    if (protocol === "wyoming") return setSetting("stt", "wyoming");
  }
  await setSetting("stt", "custom");
}

export async function selectSttProvider(provider: "whisper" | "deepgram") {
  if (mode === "desktop" || mode === "web") {
    const active = await selectedTransport();
    if (active === "wyoming" || active === "custom") {
      await setSetting("stt.custom.protocol", active === "wyoming" ? "wyoming" : "openai");
    }
  }
  await setSetting("stt", provider);
}

// Desktop uses the OS keychain, the phone uses the desktop relay, and standalone web/dev use origin-local storage.
const DEV_KEY = "sprigo.devkey.deepgram", DEV_CUSTOM_KEY = "sprigo.devkey.custom";
/** The desktop's answer when its keychain has no key (src-tauri/src/companion.rs); also the phone guard below. */
export const NO_DEEPGRAM_KEY = "No Deepgram key on this computer";
export const getDeepgramKey = () => (isTauri ? invoke<string | null>("secret_get", { key: "stt-key.deepgram" }) : mode === "phone" ? Promise.resolve(null) : Promise.resolve(localStorage.getItem(DEV_KEY)));
export async function setDeepgramKey(value: string | null) {
  if (isTauri) return invoke("secret_set", { key: "stt-key.deepgram", value });
  if (mode === "phone") throw new Error(NO_DEEPGRAM_KEY); // never store a secret on the phone
  value ? localStorage.setItem(DEV_KEY, value) : localStorage.removeItem(DEV_KEY);
}

/** A recognizer the learner set up (DECISIONS D2): any vendor or local server with an OpenAI-compatible API. */
export const customStt = async (): Promise<CustomStt> => {
  try { return { ...CUSTOM_STT, ...JSON.parse((await getSetting("stt.custom")) ?? "{}") }; }
  catch { return CUSTOM_STT; } // a corrupt setting must not break every utterance
};
export const saveCustomStt = (c: CustomStt) => setSetting("stt.custom", JSON.stringify(c));
export const getCustomSttKey = () => (isTauri ? invoke<string | null>("secret_get", { key: "stt-key.custom" }) : mode === "phone" ? Promise.resolve(null) : Promise.resolve(localStorage.getItem(DEV_CUSTOM_KEY)));
/** Empty/null: the server needs no key (a local one usually doesn't), so no Authorization header is sent. */
export async function setCustomSttKey(value: string | null) {
  if (isTauri) return invoke("secret_set", { key: "stt-key.custom", value });
  if (mode === "phone") throw new Error("Set the speech key on the computer"); // never store a secret on the phone
  value ? localStorage.setItem(DEV_CUSTOM_KEY, value) : localStorage.removeItem(DEV_CUSTOM_KEY);
}

// Read window.fetch lazily so the browser-dev fetch shim (src/dev/netShim.ts) takes effect; identical in the app.
const http = (isTauri ? tauriFetch : ((...a: Parameters<typeof fetch>) => window.fetch(...a))) as typeof fetch;
/** Deepgram nova-3 transcript of a 16 kHz WAV; throws with the server's message on HTTP errors. */
export async function deepgramTranscribe(wav: Uint8Array, lang: string, key?: string | null): Promise<string> {
  key ??= await getDeepgramKey();
  if (!key) throw new Error("No Deepgram key");
  const r = await http(`https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&language=${encodeURIComponent(lang.slice(0, 2))}`, {
    method: "POST", headers: { Authorization: `Token ${key}`, "Content-Type": "audio/wav" }, body: wav as BodyInit,
  });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json()).results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";
}

/** OpenAI-compatible transcription (`POST /v1/audio/transcriptions`) of a 16 kHz WAV; throws with the server's reply. */
export async function customTranscribe(wav: Uint8Array, lang: string, cfg?: CustomStt, key?: string | null): Promise<string> {
  const c = cfg ?? (await customStt());
  key ??= await getCustomSttKey().catch(() => null);
  const upload = transcribeMultipart(wav, c.model, lang);
  const r = await http(transcribeUrl(c.baseURL), {
    method: "POST",
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": upload.contentType },
    body: upload.body as BodyInit,
  });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return transcribeText(await r.json());
}

/** Whisper model sizes (src-tauri/src/lib.rs `stt_file`): "base" ships with the app, the others are downloaded on demand. */
export type WhisperModel = "base" | "small" | "turbo" | "large";
/** [model in use, downloaded models] */
export const whisperModels = () => invoke<[WhisperModel, WhisperModel[]]>("stt_models");
export const pickWhisper = (name: WhisperModel) => invoke("stt_use", { name });
export const removeWhisper = (name: WhisperModel) => invoke("stt_remove", { name });
export function downloadWhisper(name: WhisperModel, onProgress: (p: number) => void) {
  const progress = new Channel<number>();
  progress.onmessage = onProgress;
  return invoke("stt_download", { name, progress });
}

let ready: Promise<boolean> | undefined;
/** Speaking available? Phone: yes, the desktop owns the key and the model. Deepgram: key present. Custom: address
 *  and model set. Whisper: model present in this build (always false in the browser preview). */
export const sttReady = () => (ready ??= (async () => {
  if (mode === "phone") return true;
  const p = await selectedTransport();
  if (p === "deepgram") return !!(await getDeepgramKey().catch(() => null));
  if (p === "wyoming") return mode === "web" || !!wyomingConfig(await getSetting(wyomingSetting("stt"))).address;
  if (p === "custom") {
    const c = await customStt();
    return !!(c.baseURL.trim() && c.model.trim());
  }
  return isTauri ? invoke<boolean>("stt_ready").catch(() => false) : isCompanion;
})());
/** Call after the provider or the key changes. */
export const resetSttReady = () => { ready = undefined; };

export const MAX_RECORD_S = 15;

/** An open microphone. A screen with a mic button opens it once, when it appears, and closes it when it goes away: a
 *  freshly opened mic is not usable straight away (measured in the macOS webview: ~0.7 s of digital silence, and up to
 *  ~4 s at -30 dB without voice processing), so opening it on each tap cut off the start of what the learner said. */
export type Mic = { rate: number; alive(): boolean; start(): void; take(): Float32Array; close(): Promise<void> };
/** Resolves once the mic delivers anything but digital silence (at most ~1.5 s), so a take started after it has no
 *  dead opening. */
export async function openMic(): Promise<Mic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true } });
  let ctx: AudioContext;
  try { ctx = new AudioContext(); }
  catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e; } // don't leave the mic on
  // Created after an await (and when the screen opens, not in a tap), so it may start suspended; iOS Safari only
  // resumes it from a tap, which ends in pointerup / touchend.
  const wake = () => void ctx.resume().catch(() => {});
  const taps = ["pointerup", "touchend"] as const;
  wake();
  taps.forEach((k) => document.addEventListener(k, wake, { passive: true }));
  const src = ctx.createMediaStreamSource(stream);
  // ponytail: ScriptProcessor is deprecated but works everywhere without a worklet file
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  // `last`: the newest buffer from before the tap (~85 ms at 48 kHz). The learner often starts speaking as they tap,
  // so a take starts with it, the way listen() keeps its `pre` buffers; the detector trims what isn't speech.
  let chunks: Float32Array[] | null = null, last: Float32Array | undefined, live!: () => void;
  const sounding = new Promise<void>((r) => (live = r));
  proc.onaudioprocess = (e) => {
    const d = new Float32Array(e.inputBuffer.getChannelData(0));
    if (d.some((x) => x !== 0)) live();
    if (chunks) chunks.push(d);
    else last = d;
  };
  src.connect(proc);
  proc.connect(ctx.destination);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([sounding, new Promise((r) => (timer = setTimeout(r, 1500)))]);
  clearTimeout(timer);
  let closed = false;
  return {
    rate: ctx.sampleRate,
    /** False once the device is gone (unplugged, switched, the OS took it): the caller opens a new one. */
    alive: () => !closed && ctx.state !== "closed" && stream.getAudioTracks().some((t) => t.readyState === "live"),
    start() { wake(); chunks = last ? [last] : []; },
    take() { const all = concat(chunks ?? []); chunks = null; return all; },
    async close() {
      if (closed) return;
      closed = true;
      taps.forEach((k) => document.removeEventListener(k, wake));
      proc.disconnect(); src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
    },
  };
}

const SILENT = 1e-4; // -80 dBFS: below any real mic, even in a quiet room (measured: -44 dBFS peak for a silent take)

/** Where the learner spoke in 16 kHz `x` (seconds), by the speech detector in Rust (Silero, through whisper.cpp): null
 *  when it heard no speech, undefined when there is no detector (browser preview, phone companion, model missing). */
async function speechSpan(x: Float32Array): Promise<[number, number] | null | undefined> {
  if (!isTauri || isCompanion) return undefined;
  return invoke<[number, number] | null>("speech_span", { samples: Array.from(x) }).catch(() => undefined);
}

/** Starts a take on an open `mic`; `stop()` returns the transcript (`stop(false)` just drops the take). Auto-stops after
 *  MAX_RECORD_S (onAutoStop fires). With `native` the transcript also gets its speech signals; there is no tutor turn
 *  to time, so `latencyMs` is null. */
/** `playback`: also return the take as a WAV blob URL, for the learner to hear (the caller revokes it). */
export function startRecording(mic: Mic, lang: string, onAutoStop?: () => void, native?: string, playback = false) {
  mic.start();
  const timer = setTimeout(() => onAutoStop?.(), MAX_RECORD_S * 1000);
  let stopped = false;
  return {
    async stop(transcribe = true): Promise<{ text: string; m?: Utterance; audio?: string }> {
      if (stopped) return { text: "" };
      stopped = true;
      clearTimeout(timer);
      const raw = mic.take();
      if (!transcribe) return { text: "" };
      // Only the speech, plus a margin: drops the taps on the button and the silence around them. No speech at all
      // (silence, a tap, a disconnected mic): nothing was said, and whisper is not asked to make words out of it.
      const x = resample(raw, mic.rate);
      // Digital silence (no mic connected: the webview delivers zeros) is nothing said, with or without the detector.
      if (!x.some((v) => Math.abs(v) > SILENT)) return { text: "" };
      const span = await speechSpan(x);
      if (span === null) return { text: "" };
      const all = cutTo(x, 16000, span ?? null);
      const text = await transcribeSamples(all, 16000, lang);
      // The learner's own take, to play back next to the model voice, at a steady level (blob URL; the caller revokes it).
      // Made only once transcription has succeeded, so a failed one leaves nothing to release.
      const audio = playback && all.length ? URL.createObjectURL(new Blob([wav16(loudness(all)) as BlobPart], { type: "audio/wav" })) : undefined;
      return { text, m: native && text ? speechMetrics(all, 16000, text, { latencyMs: null }, native, lang) : undefined, audio };
    },
  };
}
export type Recording = ReturnType<typeof startRecording>;

/** Transcript of raw mic samples at `rate` Hz; under 0.3 s counts as nothing said. */
async function transcribeSamples(all: Float32Array, rate: number, lang: string): Promise<string> {
  if (all.length < rate * 0.3) return "";
  const provider = await selectedTransport();
  switch (transcribeRoute(provider, mode)) {
    case "desktop": { // phone: the desktop's recognizer (src-tauri/src/companion.rs), raw f32 samples
      const r = await fetch(companionTranscribeUrl(provider, lang), { method: "POST", headers: { "X-Sprigo": "1" }, body: resample(all, rate) as BodyInit });
      if (!r.ok) throw new Error(await r.text());
      return r.text();
    }
    case "deepgram": return deepgramTranscribe(wav16(resample(all, rate)), lang);
    case "custom": return customTranscribe(wav16(resample(all, rate)), lang);
    case "wyoming": {
      const { address, name } = wyomingConfig(await getSetting(wyomingSetting("stt")));
      return transcribeWyoming(resample(all, rate), rootLanguage(lang), name, address);
    }
    default:
      // ponytail: samples go over IPC as JSON numbers (~1 MB for 15 s); raw bytes if it ever feels slow
      return invoke<string>("transcribe", { samples: Array.from(resample(all, rate)), lang });
  }
}

/** `pause(true)`: the tutor is talking but the learner may cut in (SPR-17); only clearly louder, longer speech counts. */
export type Listener = { pause(bargeIn?: boolean): void; resume(): void; stop(): Promise<void> };
// ponytail: 3× threshold, 300 ms start, guessed; raise if the tutor's own voice through the speakers still cuts her off
const STRICT = { ...VAD, threshold: VAD.threshold * 3, startMs: 300 };

/** Hands-free listening (tutor call): the voice detector cuts the mic stream into utterances and each one is transcribed.
 *  With `native` each utterance also gets its speech signals (SPR-25), measured here so the phone companion gets them too. */
export async function listen(lang: string, on: { utterance: (text: string, m?: Utterance) => void; speech?: () => void; level?: (rms: number) => void; error?: (e: Error) => void }, native?: string): Promise<Listener> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 }, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  void ctx.resume().catch(() => {}); // created after an await, so it may start suspended
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1); // ponytail: same deprecated node as startRecording
  let v = VAD_IDLE, e: VadEvent, paused = false, strict = false, stopped = false, pre: Float32Array[] = [], chunks: Float32Array[] = [];
  // When the mic re-opened after the tutor spoke; the first utterance after it gets the reply latency.
  // ponytail: measured from resume(), which TutorCall delays 400 ms past the tutor's last word, so it reads ~400 ms short.
  let armed: number | null = null, latency: number | null = null;
  const reset = () => { v = VAD_IDLE; pre = []; chunks = []; };
  proc.onaudioprocess = (ev) => {
    if (paused) return;
    const d = new Float32Array(ev.inputBuffer.getChannelData(0));
    const r = rms(d);
    on.level?.(r);
    [v, e] = vadStep(v, r, (d.length / ctx.sampleRate) * 1000, strict ? STRICT : VAD);
    if (e === "start") {
      chunks = [...pre]; on.speech?.();
      latency = armed === null ? null : Math.max(0, performance.now() - armed - VAD.startMs); armed = null;
    }
    if (v.speaking || e === "end") chunks.push(d);
    else { pre.push(d); if (pre.length > 3) pre.shift(); } // ~250 ms before the detector fired, so the first syllable is kept
    if (e !== "end") return;
    mark("vad");
    const all = concat(chunks), rate = ctx.sampleRate, timing = { latencyMs: latency };
    reset();
    transcribeSamples(all, rate, lang).then(
      (x) => { mark("stt"); if (!stopped) on.utterance(x.trim(), native ? speechMetrics(all, rate, x, timing, native, lang) : undefined); }, // empty too: the caller re-arms its silence timer
      (x) => { if (!stopped) on.error?.(x instanceof Error ? x : new Error(String(x))); }, // Tauri invoke rejects with strings
    );
  };
  src.connect(proc);
  proc.connect(ctx.destination);
  return {
    pause(bargeIn = false) { armed = null; if (bargeIn) { strict = true; return; } paused = true; reset(); on.level?.(0); },
    resume() { paused = strict = false; armed = performance.now(); },
    async stop() {
      if (stopped) return;
      stopped = paused = true;
      proc.disconnect(); src.disconnect();
      stream.getTracks().forEach((x) => x.stop());
      await ctx.close();
    },
  };
}
