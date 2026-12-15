// Background playback for listening episodes (#47): the playlist lives outside React (a module singleton in
// src/episodePlayback.ts), so audio keeps playing while the learner closes the episode screen and navigates elsewhere
// in the app. The mini-bar reads this store; the episode screen only calls these controls. Playback is stoppable and
// pauses if another screen's speech cuts in. The speech adapter is injected so the store is unit-testable without TTS.
import { useSyncExternalStore } from "react";
import { episodeSpeed } from "./episodes.ts";
import { speakerVoices, type ListeningLine } from "./listening.ts";
import type { Cefr } from "./course.ts";

export type EpisodeTrack = {
  id: string;
  level: Cefr;
  unit: string;
  title: string;
  lang: string;
  lines: ListeningLine[];
};
export type EpisodePlayback = EpisodeTrack & { voices: Record<string, "f" | "m">; index: number; playing: boolean; rate: number };

/** The TTS calls the player needs; src/episodePlayback.ts wires src/tts.ts, tests inject a fake. */
export type EpisodeSpeech = {
  speak: (text: string, lang: string, voice: { gender: "f" | "m" }, started: undefined, rate: number) => Promise<void>;
  stop: () => void;
  token: () => number;
};

export function createEpisodePlayer(speech: EpisodeSpeech) {
  let state: EpisodePlayback | null = null;
  let run = 0; // bumps on every control action so an older async loop exits
  const subs = new Set<() => void>();
  const update = (next: EpisodePlayback | null) => { state = next; subs.forEach((f) => f()); };

  const episodePlayback = () => state;
  const useEpisodePlayback = () => useSyncExternalStore(
    (f) => { subs.add(f); return () => { subs.delete(f); }; },
    () => state,
  );

  async function cycle(mine: number) {
    while (mine === run && state?.playing) {
      const line = state.lines[state.index];
      if (!line) { update({ ...state, playing: false }); return; }
      const gender = state.voices[line.speaker] ?? "f";
      const voice = { gender };
      const p = speech.speak(line.text, state.lang, voice, undefined, state.rate);
      const spoke = speech.token(); // captured after `speak` (it starts synchronously)
      try { await p; } catch { /* speak falls back on its own */ }
      if (mine !== run) return;
      if (speech.token() !== spoke) { // another screen spoke or stopped TTS: pause here instead of skipping
        if (state) update({ ...state, playing: false });
        return;
      }
      if (!state?.playing) return;
      const index = state.index + 1;
      update({ ...state, index, playing: index < state.lines.length });
    }
  }

  /** Starts or resumes an episode; `from` replays from a line, and a finished episode starts over. */
  function playEpisode(track: EpisodeTrack, opts: { from?: number; rate?: number } = {}) {
    const same = state?.id === track.id;
    const rate = episodeSpeed(opts.rate ?? state?.rate ?? 1);
    const current = same ? state!.index : 0;
    const from = opts.from ?? (current < track.lines.length ? current : 0);
    run++;
    speech.stop();
    if (!track.lines.length) { update(null); return; }
    const index = Math.max(0, Math.min(Math.floor(from), track.lines.length - 1));
    update({ ...track, voices: speakerVoices(track.lines), index, playing: true, rate });
    void cycle(run);
  }

  function pauseEpisode() {
    if (!state?.playing) return;
    run++;
    speech.stop();
    update({ ...state, playing: false });
  }

  /** Changes speed mid-playback by replaying the current line at the new rate. */
  function setEpisodeRate(rate: number) {
    if (!state) return;
    const r = episodeSpeed(rate);
    if (state.rate === r) return;
    if (!state.playing) { update({ ...state, rate: r }); return; }
    run++;
    speech.stop();
    const mine = run;
    update({ ...state, rate: r, playing: true });
    void cycle(mine);
  }

  /** Stops playback and removes the mini-bar. */
  function stopEpisode() {
    run++;
    speech.stop();
    update(null);
  }

  return { episodePlayback, useEpisodePlayback, playEpisode, pauseEpisode, setEpisodeRate, stopEpisode };
}
