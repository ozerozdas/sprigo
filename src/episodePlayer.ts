// Background playback for listening episodes (#47): the playlist lives outside React (a module singleton), so audio
// keeps playing while the learner closes the episode screen and navigates elsewhere in the app. The mini-bar reads
// this store; the episode screen only calls these controls. Playback is stoppable and pauses if another screen's
// speech cuts in. System/Piper/Kokoro/cloud engines all speak through src/tts.ts as before.
import { useSyncExternalStore } from "react";
import { episodeSpeed } from "./episodes";
import { speakerVoices, type ListeningLine } from "./listening";
import { speak, speechToken, stopSpeaking } from "./tts";
import type { Cefr } from "./course";

export type EpisodeTrack = {
  id: string;
  level: Cefr;
  unit: string;
  title: string;
  lang: string;
  lines: ListeningLine[];
};
export type EpisodePlayback = EpisodeTrack & { voices: Record<string, "f" | "m">; index: number; playing: boolean; rate: number };

let state: EpisodePlayback | null = null;
let run = 0; // bumps on every control action so an older async loop exits
const subs = new Set<() => void>();
const update = (next: EpisodePlayback | null) => { state = next; subs.forEach((f) => f()); };

export const episodePlayback = () => state;
export const useEpisodePlayback = () => useSyncExternalStore(
  (f) => { subs.add(f); return () => { subs.delete(f); }; },
  () => state,
);

async function cycle(mine: number) {
  while (mine === run && state?.playing) {
    const line = state.lines[state.index];
    if (!line) { update({ ...state, playing: false }); return; }
    const voice = { gender: state.voices[line.speaker] ?? "f" };
    const p = speak(line.text, state.lang, voice, undefined, state.rate);
    const spoke = speechToken(); // captured after `speak` (it starts synchronously)
    try { await p; } catch { /* speak falls back on its own */ }
    if (mine !== run) return;
    if (speechToken() !== spoke) { // another screen spoke or stopped TTS: pause here instead of skipping
      if (state) update({ ...state, playing: false });
      return;
    }
    if (!state?.playing) return;
    const index = state.index + 1;
    update({ ...state, index, playing: index < state.lines.length });
  }
}

/** Starts or resumes an episode; `from` replays from a line, and a finished episode starts over. */
export function playEpisode(track: EpisodeTrack, opts: { from?: number; rate?: number } = {}) {
  const same = state?.id === track.id;
  const rate = episodeSpeed(opts.rate ?? state?.rate ?? 1);
  const current = same ? state!.index : 0;
  const from = opts.from ?? (current < track.lines.length ? current : 0);
  run++;
  stopSpeaking();
  if (!track.lines.length) { update(null); return; }
  const index = Math.max(0, Math.min(Math.floor(from), track.lines.length - 1));
  update({ ...track, voices: speakerVoices(track.lines), index, playing: true, rate });
  void cycle(run);
}

export function pauseEpisode() {
  if (!state?.playing) return;
  run++;
  stopSpeaking();
  update({ ...state, playing: false });
}

/** Changes speed mid-playback by replaying the current line at the new rate. */
export function setEpisodeRate(rate: number) {
  if (!state) return;
  const r = episodeSpeed(rate);
  if (state.rate === r) return;
  if (!state.playing) { update({ ...state, rate: r }); return; }
  run++;
  stopSpeaking();
  const mine = run;
  update({ ...state, rate: r, playing: true });
  void cycle(mine);
}

/** Stops playback and removes the mini-bar. */
export function stopEpisode() {
  run++;
  stopSpeaking();
  update(null);
}
