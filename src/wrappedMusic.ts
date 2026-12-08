// Music for the Year in Review, generated locally with the Web Audio API: no audio files, no dependencies, no
// network. An upbeat, original eight-bar loop at 118 BPM in C major over a I–V–vi–IV progression: a bright plucked
// hook, offbeat chord stabs, a bouncing eighth-note bass, and a light synthesized kit (kick, clap, hats). Mastered
// quietly through a lowpass and a compressor. Fully deterministic: the same loop on every launch. The deck calls
// start() on open and stop() on close; this module owns the graph, the scheduler and the visibility/gesture
// listeners. Every Web Audio call is guarded, so a webview without sound cannot break the deck.

const BPM = 118;
const BEAT = 60 / BPM; // 0.508s
const STEP = BEAT / 2; // one eighth note
const BAR = BEAT * 4;
const BARS = 8;
const LOOP = BAR * BARS; // 16.3s
const MASTER = 0.14; // the quiet ceiling: the lowpass and compressor keep everything under it gentle
const SILENT = 0.0001; // exponential ramps cannot reach 0
const FADE_IN = 1.2;
const FADE_OUT = 0.8;
const LOOKAHEAD = 2; // seconds of audio kept scheduled ahead of the clock
const MUTE_KEY = "sprigo.wrappedMuted";

/** One chord per bar, I–V–vi–IV twice: C, G, Am, F. Mid-register triads for the stabs, roots for the bass. */
const CHORDS = [[60, 64, 67], [59, 62, 67], [57, 60, 64], [57, 60, 65]];
const ROOTS = [36, 43, 45, 41];

/** The hook, written by hand: [eighth slot, MIDI note] per bar. Bars 4–7 answer bars 0–3 and climb to a top C. */
const HOOK: [number, number][][] = [
  [[0, 76], [1, 76], [2, 79], [4, 76], [6, 74]],
  [[0, 74], [2, 71], [3, 74], [4, 79], [6, 74]],
  [[0, 72], [1, 72], [2, 76], [4, 81], [5, 79], [6, 76]],
  [[0, 77], [2, 76], [4, 72], [6, 74]],
  [[0, 76], [1, 76], [2, 79], [4, 76], [6, 74]],
  [[0, 74], [2, 79], [3, 81], [4, 79], [6, 74]],
  [[0, 76], [2, 72], [4, 76], [5, 79], [6, 81]],
  [[0, 84], [2, 81], [3, 79], [4, 77], [6, 76]],
];

const midiHz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

/** One shared second of white noise per context, for the clap and the hats. */
const noiseOf = new WeakMap<AudioContext, AudioBuffer>();
function noise(ctx: AudioContext): AudioBuffer {
  let b = noiseOf.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = b.getChannelData(0);
    let x = 0x2f6b1d;
    for (let i = 0; i < d.length; i++) { x = (x * 1664525 + 1013904223) >>> 0; d[i] = x / 2147483648 - 1; }
    noiseOf.set(ctx, b);
  }
  return b;
}

/** A tone with a shaped envelope; every node disconnects itself when it ends. */
function tone(ctx: AudioContext, dest: AudioNode, at: number, hz: number, type: OscillatorType, peak: number, attack: number, decay: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(hz, at);
  gain.gain.setValueAtTime(SILENT, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + attack);
  gain.gain.exponentialRampToValueAtTime(SILENT, at + attack + decay);
  osc.connect(gain).connect(dest);
  osc.start(at);
  osc.stop(at + attack + decay + 0.02);
  osc.onended = () => { gain.disconnect(); osc.disconnect(); };
  return osc;
}

/** The hook: a bright pluck (square, softened by the master lowpass) doubled an octave down in triangle. */
function lead(ctx: AudioContext, dest: AudioNode, at: number, midi: number) {
  tone(ctx, dest, at, midiHz(midi), "square", 0.09, 0.008, 0.32);
  tone(ctx, dest, at, midiHz(midi - 12), "triangle", 0.16, 0.008, 0.36);
}

/** A short offbeat chord stab. */
function stab(ctx: AudioContext, dest: AudioNode, at: number, chord: number[]) {
  for (const m of chord) tone(ctx, dest, at, midiHz(m), "triangle", 0.07, 0.006, 0.16);
}

function bass(ctx: AudioContext, dest: AudioNode, at: number, midi: number) {
  tone(ctx, dest, at, midiHz(midi), "triangle", 0.34, 0.01, 0.2);
}

/** Kick: a sine that drops from 140 Hz to 45 Hz. */
function kick(ctx: AudioContext, dest: AudioNode, at: number) {
  const osc = tone(ctx, dest, at, 140, "sine", 0.6, 0.004, 0.24);
  osc.frequency.exponentialRampToValueAtTime(45, at + 0.18);
}

/** Filtered noise for the clap (band) and the hats (high). */
function hiss(ctx: AudioContext, dest: AudioNode, at: number, type: BiquadFilterType, hz: number, peak: number, decay: number) {
  const src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = hz;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(SILENT, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.003);
  gain.gain.exponentialRampToValueAtTime(SILENT, at + decay);
  src.connect(filter).connect(gain).connect(dest);
  src.start(at);
  src.stop(at + decay + 0.02);
  src.onended = () => { gain.disconnect(); filter.disconnect(); src.disconnect(); };
}

function scheduleLoop(ctx: AudioContext, dest: AudioNode, t0: number) {
  for (let bar = 0; bar < BARS; bar++) {
    const b = t0 + bar * BAR;
    const chord = CHORDS[bar % CHORDS.length];
    const root = ROOTS[bar % ROOTS.length];
    for (let s = 0; s < 8; s++) {
      const at = b + s * STEP;
      if (s === 0 || s === 4 || (s === 7 && bar % 2 === 1)) kick(ctx, dest, at);
      if (s === 2 || s === 6) hiss(ctx, dest, at, "bandpass", 1500, 0.32, 0.14);
      hiss(ctx, dest, at, "highpass", 7000, s % 2 ? 0.09 : 0.05, 0.05);
      if (s % 2 === 1) stab(ctx, dest, at, chord);
      if (s !== 1 && s !== 5) bass(ctx, dest, at, s === 3 || s === 7 ? root + 12 : root);
    }
    for (const [slot, midi] of HOOK[bar]) lead(ctx, dest, b + slot * STEP, midi);
  }
}

/** The master chain: soften the highs, tame the peaks, then the quiet ceiling. */
function makeGraph(ctx: AudioContext) {
  const input = ctx.createBiquadFilter();
  input.type = "lowpass";
  input.frequency.value = 6000;
  input.Q.value = 0.7;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12;
  comp.knee.value = 20;
  comp.ratio.value = 2.5;
  comp.attack.value = 0.01;
  comp.release.value = 0.3;
  const out = ctx.createGain();
  out.gain.value = SILENT;
  input.connect(comp).connect(out).connect(ctx.destination);
  return { input, out };
}

type Engine = {
  ctx: AudioContext;
  input: AudioNode;
  out: GainNode;
  /** Context time the next loop will be scheduled at. */
  until: number;
  timer: ReturnType<typeof setTimeout> | null;
  fade: ReturnType<typeof setTimeout> | null;
  gestureOff: (() => void) | null;
  visOff: (() => void) | null;
};

let engine: Engine | null = null;
let started = false;
let mutedPref: boolean | null = null;

type AudioCtor = new () => AudioContext;

function readMuted(): boolean {
  try { return localStorage.getItem(MUTE_KEY) === "1"; } catch { return false; }
}

/** The saved preference; sound is on unless the reader muted it. */
export function isMuted(): boolean {
  if (mutedPref === null) mutedPref = readMuted();
  return mutedPref;
}

/** Keep the loop scheduled ahead of the clock; one loop is queued at a time (its tail overlaps the next start). */
function pump(e: Engine) {
  if (!started || engine !== e || e.ctx.state === "closed") return;
  if (e.timer) { clearTimeout(e.timer); e.timer = null; }
  try {
    const now = e.ctx.currentTime;
    if (e.until < now) e.until = now + 0.05; // a throttled background tab may have missed its slot
    while (e.until < now + LOOKAHEAD) {
      scheduleLoop(e.ctx, e.input, e.until);
      e.until += LOOP;
    }
  } catch (err) {
    console.warn("wrapped music", err);
  }
  e.timer = setTimeout(() => pump(e), 1000);
}

/** Autoplay policy: a context made outside a gesture stays suspended, so the next tap or key resumes it. */
function armGesture(e: Engine) {
  if (e.gestureOff) return;
  const resume = () => {
    if (engine !== e || !started) { disarm(); return; }
    void e.ctx.resume().then(() => { if (e.ctx.state === "running") disarm(); }).catch(() => {});
  };
  const disarm = () => {
    window.removeEventListener("pointerdown", resume, true);
    window.removeEventListener("keydown", resume, true);
    if (e.gestureOff) e.gestureOff = null;
  };
  e.gestureOff = disarm;
  window.addEventListener("pointerdown", resume, true);
  window.addEventListener("keydown", resume, true);
}

/** Hidden document = paused audio: suspend the clock (and the scheduler) until the app is back. */
function watchVisibility(e: Engine) {
  const onChange = () => {
    if (engine !== e || !started) return;
    if (document.hidden) {
      if (e.timer) { clearTimeout(e.timer); e.timer = null; }
      void e.ctx.suspend().catch(() => {});
    } else {
      void e.ctx.resume().then(() => pump(e), () => pump(e));
    }
  };
  document.addEventListener("visibilitychange", onChange);
  e.visOff = () => document.removeEventListener("visibilitychange", onChange);
}

/** Fade in and begin the loop; safe to call twice (the graph and the schedule are reused). */
export function start() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  started = true;
  try {
    if (engine && engine.ctx.state !== "closed") {
      if (engine.fade) { clearTimeout(engine.fade); engine.fade = null; }
    } else {
      const W = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
      const Ctor = W.AudioContext ?? W.webkitAudioContext;
      if (!Ctor) { started = false; return; }
      const ctx = new Ctor();
      const { input, out } = makeGraph(ctx);
      const e: Engine = { ctx, input, out, until: ctx.currentTime + 0.05, timer: null, fade: null, gestureOff: null, visOff: null };
      engine = e;
      watchVisibility(e);
    }
    const e = engine!;
    const now = e.ctx.currentTime;
    const target = isMuted() ? SILENT : MASTER;
    e.out.gain.cancelScheduledValues(now);
    e.out.gain.setValueAtTime(Math.max(SILENT, e.out.gain.value), now);
    e.out.gain.linearRampToValueAtTime(target, now + FADE_IN);
    void e.ctx.resume().catch(() => {});
    if (e.ctx.state !== "running") armGesture(e);
    pump(e);
  } catch (err) {
    started = false;
    console.warn("wrapped music", err);
  }
}

/** Fade out, then close the context and drop every listener and timer. */
export function stop() {
  started = false;
  const e = engine;
  if (!e) return;
  if (e.timer) { clearTimeout(e.timer); e.timer = null; }
  e.gestureOff?.();
  e.gestureOff = null;
  e.visOff?.();
  e.visOff = null;
  try {
    const now = e.ctx.currentTime;
    e.out.gain.cancelScheduledValues(now);
    e.out.gain.setValueAtTime(Math.max(SILENT, e.out.gain.value), now);
    e.out.gain.linearRampToValueAtTime(SILENT, now + FADE_OUT);
  } catch { /* a closed context has nothing to fade */ }
  if (e.fade) clearTimeout(e.fade);
  e.fade = setTimeout(() => {
    e.fade = null;
    if (engine !== e) return; // start() took it back while it was fading
    engine = null;
    try { void e.ctx.close().catch(() => {}); } catch { /* already closed */ }
  }, FADE_OUT * 1000 + 80);
}

/** Mute or unmute without tearing the loop down; the choice is remembered across launches. */
export function setMuted(muted: boolean) {
  mutedPref = muted;
  try { localStorage.setItem(MUTE_KEY, muted ? "1" : "0"); } catch { /* private mode */ }
  const e = engine;
  if (!e || !started) return;
  try {
    const now = e.ctx.currentTime;
    const target = muted ? SILENT : MASTER;
    e.out.gain.cancelScheduledValues(now);
    e.out.gain.setValueAtTime(Math.max(SILENT, e.out.gain.value), now);
    e.out.gain.linearRampToValueAtTime(target, now + (muted ? 0.25 : 0.6));
  } catch { /* the context went away */ }
}
