// Ambient music for the Year in Review, generated locally with the Web Audio API: no audio files, no dependencies,
// no network. A calm eight-bar loop at 84 BPM in C major pentatonic (soft plucked lead, warm pad, light low pulse),
// mastered quietly through a lowpass and a compressor. Deterministic: a seeded walk over the scale, the same on every
// launch. The deck calls start() on open and stop() on close; this module owns the graph, the scheduler and the
// visibility/gesture listeners. Every Web Audio call is guarded, so a webview without sound cannot break the deck.

const BPM = 84;
const BEAT = 60 / BPM; // 0.714s
const BAR = BEAT * 4; // 2.857s
const BARS = 8;
const LOOP = BAR * BARS; // 22.86s
const MASTER = 0.12; // the quiet ceiling: the lowpass and compressor keep everything under it gentle
const SILENT = 0.0001; // exponential ramps cannot reach 0
const FADE_IN = 1.5;
const FADE_OUT = 0.8;
const LOOKAHEAD = 2; // seconds of audio kept scheduled ahead of the clock
const MUTE_KEY = "sprigo.wrappedMuted";

/** C major pentatonic over an octave and a half: C4, D4, E4, G4, A4, C5, D5, E5. */
const LEAD_SCALE = [60, 62, 64, 67, 69, 72, 74, 76];
/** Open-voiced sevenths, one bar each: Cmaj7, Am7, Fmaj7, G7 (MIDI notes, low register). */
const CHORDS = [
  [48, 55, 64],
  [45, 52, 60],
  [41, 48, 57],
  [43, 50, 59],
];
/** The pad root, one light thump under each bar. */
const PULSE = [48, 45, 41, 43];
/** Chord tones as LEAD_SCALE indexes, so the phrases land on the harmony at the start of a bar. */
const ANCHORS = [
  [0, 2, 3, 5, 7],
  [4, 0, 2, 7],
  [4, 0, 2, 7],
  [3, 1, 6],
];

const midiHz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

/** mulberry32: a fixed seed gives the same melody every launch, without Math.random. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type LeadNote = { at: number; midi: number; vel: number };

/** The lead line, generated once: a stepwise walk, an anchor on beats 1 and 3, and a rest into the loop. */
function makeLead(): LeadNote[] {
  const rnd = seeded(0x5eed1e);
  const notes: LeadNote[] = [];
  let degree = 3; // G4
  for (let bar = 0; bar < BARS; bar++) {
    const slots = [0, 4];
    for (const slot of [2, 3, 5, 6, 7]) if (rnd() < 0.42) slots.push(slot);
    slots.sort((a, b) => a - b);
    for (const slot of slots) {
      if (bar === BARS - 1 && slot === 6) continue; // the last bar breathes before the loop turns over
      const step = Math.max(-2, Math.min(2, Math.round((rnd() - 0.5) * 4)));
      degree = Math.max(0, Math.min(LEAD_SCALE.length - 1, degree + step));
      if (slot === 0 || slot === 4) {
        const anchors = ANCHORS[bar % ANCHORS.length];
        degree = anchors.reduce((best, x) => (Math.abs(x - degree) < Math.abs(best - degree) ? x : best), anchors[0]);
      }
      notes.push({
        at: bar * BAR + (slot * BEAT) / 2,
        midi: LEAD_SCALE[degree],
        vel: (slot === 0 || slot === 4 ? 0.82 : 0.55) + rnd() * 0.16,
      });
    }
  }
  return notes;
}

const LEAD = makeLead();

/** A warm, slowly swelling pad note: sine with a soft attack and a release that spills into the next bar. */
function pad(ctx: AudioContext, dest: AudioNode, at: number, midi: number, hold: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(midiHz(midi), at);
  gain.gain.setValueAtTime(SILENT, at);
  gain.gain.linearRampToValueAtTime(0.06, at + 0.7);
  gain.gain.setValueAtTime(0.06, at + hold);
  gain.gain.linearRampToValueAtTime(SILENT, at + hold + 0.7);
  osc.connect(gain).connect(dest);
  osc.start(at);
  osc.stop(at + hold + 0.72);
  osc.onended = () => { gain.disconnect(); osc.disconnect(); };
}

/** A soft plucked note: triangle with a quick attack and a natural decay. */
function pluck(ctx: AudioContext, dest: AudioNode, at: number, midi: number, vel: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(midiHz(midi), at);
  gain.gain.setValueAtTime(SILENT, at);
  gain.gain.exponentialRampToValueAtTime(0.42 * vel, at + 0.012);
  gain.gain.exponentialRampToValueAtTime(SILENT, at + 0.8);
  osc.connect(gain).connect(dest);
  osc.start(at);
  osc.stop(at + 0.84);
  osc.onended = () => { gain.disconnect(); osc.disconnect(); };
}

/** One quiet low thump at the head of a bar. */
function thump(ctx: AudioContext, dest: AudioNode, at: number, midi: number) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(midiHz(midi), at);
  gain.gain.setValueAtTime(SILENT, at);
  gain.gain.linearRampToValueAtTime(0.22, at + 0.025);
  gain.gain.exponentialRampToValueAtTime(SILENT, at + 1.2);
  osc.connect(gain).connect(dest);
  osc.start(at);
  osc.stop(at + 1.24);
  osc.onended = () => { gain.disconnect(); osc.disconnect(); };
}

function scheduleLoop(ctx: AudioContext, dest: AudioNode, t0: number) {
  for (let bar = 0; bar < BARS; bar++) {
    const at = t0 + bar * BAR;
    for (const midi of CHORDS[bar % CHORDS.length]) pad(ctx, dest, at, midi, BAR);
    thump(ctx, dest, at, PULSE[bar % PULSE.length]);
  }
  for (const n of LEAD) pluck(ctx, dest, t0 + n.at, n.midi, n.vel);
}

/** The master chain: soften the highs, tame the peaks, then the quiet 0.12 ceiling. */
function makeGraph(ctx: AudioContext) {
  const input = ctx.createBiquadFilter();
  input.type = "lowpass";
  input.frequency.value = 2600;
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
