// Pure audio helpers (tested by src/audio.test.ts).

/** Linear-interpolation resample to `to` Hz; whisper wants 16 kHz mono. */
export function resample(input: Float32Array, from: number, to = 16000): Float32Array {
  if (from === to) return input;
  const out = new Float32Array(Math.floor((input.length * to) / from));
  const step = from / to;
  for (let i = 0; i < out.length; i++) {
    const x = i * step, j = Math.floor(x), f = x - j;
    out[i] = input[j] * (1 - f) + (input[j + 1] ?? input[j]) * f;
  }
  return out;
}

/** Map as a small most-recent-first cache: re-inserts `k` and drops the oldest past `max`. */
export function remember<K, V>(m: Map<K, V>, k: K, v: V, max = 20) {
  m.delete(k);
  m.set(k, v);
  if (m.size > max) m.delete(m.keys().next().value as K);
}

/** Like `remember`, also bounded by the summed `weight` of its values (e.g. seconds of audio): drops oldest until
 *  both `max` entries and `maxWeight` hold. One value heavier than `maxWeight` stays as the only entry. */
export function rememberBounded<K, V>(m: Map<K, V>, k: K, v: V, weight: (v: V) => number, max: number, maxWeight: number) {
  m.delete(k);
  m.set(k, v);
  let total = 0;
  for (const x of m.values()) total += weight(x);
  while (m.size > max || (total > maxWeight && m.size > 1)) {
    const oldest = m.keys().next().value as K;
    total -= weight(m.get(oldest)!);
    m.delete(oldest);
  }
}

/** Speech loudness (RMS of the last audio frame) → mouth openness 0..1. Opens fast, closes slower so it doesn't flicker. */
export function mouthLevel(prev: number, rms: number, dt: number): number {
  const target = Math.min(1, Math.max(0, (rms - 0.02) / 0.22)) ** 0.8; // ~0.02 is silence, ~0.24 a loud syllable
  const tau = target > prev ? 0.07 : 0.11; // seconds: a slower attack keeps quiet syllables from snapping fully open
  return prev + (target - prev) * (1 - Math.exp(-dt / tau));
}

/** Zero-crossing rate of the frame (crossings per sample): high for hissy sounds like "s" and "ee", low for "o" and "a". */
export function zcr(frame: Float32Array): number {
  let n = 0;
  for (let i = 1; i < frame.length; i++) if ((frame[i - 1] < 0) !== (frame[i] < 0)) n++;
  return n / frame.length;
}

/** Zero-crossing rate → mouth shape 0..1, smoothed: 0 = round and deep ("o"), 1 = wide and shallow with teeth showing ("ee", "s"). */
export function mouthBright(prev: number, rate: number, dt: number): number {
  const target = Math.min(1, Math.max(0, (rate - 0.03) / 0.12));
  return prev + (target - prev) * (1 - Math.exp(-dt / 0.08));
}

/** Voice detector knobs (tutor call). RMS is after the browser's noise suppression; raise `threshold` if a noisy room keeps triggering it.
 *  `endMs` is added to every turn's wait (SPR-15: 1200 → 800). ponytail: one value; a "wait for me: short/normal/long"
 *  setting if learners who pause mid-sentence get cut off. */
export const VAD = { threshold: 0.015, startMs: 150, endMs: 800, maxMs: 15000 };
export type Vad = { speaking: boolean; voiced: number; quiet: number; length: number };
export type VadEvent = "start" | "end" | null;
export const VAD_IDLE: Vad = { speaking: false, voiced: 0, quiet: 0, length: 0 };

/** One mic frame through the voice detector: "start" after `startMs` of sound, "end" after `endMs` of quiet or at `maxMs`. */
export function vadStep(v: Vad, level: number, ms: number, k = VAD): [Vad, VadEvent] {
  const loud = level >= k.threshold;
  if (!v.speaking) {
    const voiced = loud ? v.voiced + ms : 0;
    return voiced >= k.startMs ? [{ speaking: true, voiced, quiet: 0, length: voiced }, "start"] : [{ ...VAD_IDLE, voiced }, null];
  }
  const length = v.length + ms, quiet = loud ? 0 : v.quiet + ms;
  return quiet >= k.endMs || length >= k.maxMs ? [VAD_IDLE, "end"] : [{ ...v, quiet, length }, null];
}

export const rms = (d: Float32Array) => Math.sqrt(d.reduce((s, x) => s + x * x, 0) / (d.length || 1));

export function concat(parts: Float32Array[]): Float32Array {
  const all = new Float32Array(parts.reduce((n, c) => n + c.length, 0));
  parts.reduce((o, c) => (all.set(c, o), o + c.length), 0);
  return all;
}

const FADE_S = 0.01;
/** `x` cut to `span` (seconds) widened by `before`/`after` and kept inside the take, with 10 ms fades so neither cut
 *  clicks. A null span keeps the whole take (still faded). */
export function cutTo(x: Float32Array, rate: number, span: [number, number] | null, before = 0.15, after = 0.3): Float32Array {
  const from = span ? Math.max(0, Math.floor((span[0] - before) * rate)) : 0;
  const to = span ? Math.min(x.length, Math.ceil((span[1] + after) * rate)) : x.length;
  const y = x.slice(from, Math.max(from, to));
  const f = Math.min(Math.round(FADE_S * rate), Math.floor(y.length / 2));
  for (let i = 0; i < f; i++) { const g = i / f; y[i] *= g; y[y.length - 1 - i] *= g; }
  return y;
}

/** Playback level: the speech (20 ms frames within 20 dB of the loudest) brought to `target` RMS (0.1 ≈ -20 dBFS),
 *  by at most `maxGain` (×10 = +20 dB, so a near-silent take stays quiet instead of turning into hiss), and never
 *  past a -1 dBFS peak. Loud takes are turned down the same way. Playback only: whisper does not need it. */
export function loudness(x: Float32Array, rate = 16000, target = 0.1, maxGain = 10): Float32Array {
  const n = Math.max(1, Math.round(0.02 * rate));
  const frames: number[] = [];
  for (let i = 0; i < x.length; i += n) frames.push(rms(x.subarray(i, i + n)));
  const loudest = Math.max(0, ...frames);
  if (!loudest) return x;
  const speech = frames.filter((r) => r >= loudest / 10);
  const level = Math.sqrt(speech.reduce((s, r) => s + r * r, 0) / speech.length);
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const gain = Math.min(target / level, maxGain, 0.89 / peak);
  return x.map((v) => v * gain);
}
