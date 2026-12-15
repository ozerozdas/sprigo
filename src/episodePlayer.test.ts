import { test } from "node:test";
import assert from "node:assert/strict";
import { createEpisodePlayer, type EpisodeSpeech, type EpisodeTrack } from "./episodePlayer.ts";

const track: EpisodeTrack = {
  id: "episode:A1:greetings",
  level: "A1",
  unit: "greetings",
  title: "Un paseo",
  lang: "es",
  lines: [
    { speaker: "Ana", text: "Hola.", translation: "Hi." },
    { speaker: "Luis", text: "¿Qué tal?", translation: "How are you?" },
    { speaker: "Ana", text: "Bien.", translation: "Fine." },
  ],
};

function harness() {
  let token = 0;
  let pending: (() => void) | null = null;
  const calls: { text: string; lang: string; gender: string; rate: number }[] = [];
  const speech: EpisodeSpeech = {
    speak(text, lang, voice, _started, rate) {
      token++;
      calls.push({ text, lang, gender: voice.gender, rate });
      return new Promise<void>((ok) => { pending = ok; });
    },
    stop() {
      token++;
      const ok = pending;
      pending = null;
      ok?.();
    },
    token: () => token,
  };
  return {
    player: createEpisodePlayer(speech),
    calls,
    finish() { const ok = pending; pending = null; ok?.(); },
    externalCut() { token++; const ok = pending; pending = null; ok?.(); },
  };
}

const flush = () => new Promise<void>((ok) => setImmediate(ok));

test("play speaks each line in turn with speaker voices and stops at the end", async () => {
  const h = harness();
  h.player.playEpisode(track);
  assert.equal(h.player.episodePlayback()?.playing, true);
  assert.equal(h.player.episodePlayback()?.index, 0);
  assert.deepEqual(h.calls, [{ text: "Hola.", lang: "es", gender: "f", rate: 1 }]);
  h.finish();
  await flush();
  assert.equal(h.player.episodePlayback()?.index, 1);
  assert.deepEqual(h.calls[1], { text: "¿Qué tal?", lang: "es", gender: "m", rate: 1 });
  h.finish();
  await flush();
  h.finish();
  await flush();
  assert.equal(h.player.episodePlayback()?.playing, false);
  assert.equal(h.player.episodePlayback()?.index, track.lines.length);
  assert.equal(h.calls.length, track.lines.length);
});

test("pause stops speech and play resumes from the paused line; a finished episode starts over", async () => {
  const h = harness();
  h.player.playEpisode(track);
  h.finish();
  await flush();
  assert.equal(h.player.episodePlayback()?.index, 1);
  h.player.pauseEpisode();
  assert.equal(h.player.episodePlayback()?.playing, false);
  assert.equal(h.player.episodePlayback()?.index, 1);
  h.finish();
  await flush();
  assert.equal(h.calls.length, 2, "a paused line does not advance");
  h.player.playEpisode(track);
  assert.equal(h.player.episodePlayback()?.index, 1);
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[2].text, "¿Qué tal?");
  h.player.playEpisode(track, { from: 0 });
  assert.equal(h.player.episodePlayback()?.index, 0);
  h.player.stopEpisode();
  h.player.playEpisode(track, { from: track.lines.length });
  assert.equal(h.player.episodePlayback()?.index, track.lines.length - 1);
});

test("speed changes restart the current line at the new rate, and clamp to an offered speed", async () => {
  const h = harness();
  h.player.playEpisode(track);
  h.player.setEpisodeRate(0.7);
  assert.equal(h.player.episodePlayback()?.rate, 0.7);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].rate, 0.7);
  assert.equal(h.calls[1].text, "Hola.", "the current line is replayed");
  h.player.setEpisodeRate(1.25);
  await flush();
  assert.equal(h.player.episodePlayback()?.rate, 1.2);
  assert.equal(h.calls[2].rate, 1.2);
  h.finish();
  await flush();
  assert.equal(h.player.episodePlayback()?.index, 1);
  assert.equal(h.calls[3].rate, 1.2, "the next line keeps the new speed");
});

test("rate changes while paused apply to the next play without speaking", () => {
  const h = harness();
  h.player.playEpisode(track);
  h.player.pauseEpisode();
  const before = h.calls.length;
  h.player.setEpisodeRate(1.2);
  assert.equal(h.player.episodePlayback()?.rate, 1.2);
  assert.equal(h.player.episodePlayback()?.playing, false);
  assert.equal(h.calls.length, before);
});

test("stop clears the player and silences the current line", async () => {
  const h = harness();
  h.player.playEpisode(track);
  h.player.stopEpisode();
  assert.equal(h.player.episodePlayback(), null);
  await flush();
  assert.equal(h.calls.length, 1);
});

test("another screen's speech cuts in: the episode pauses instead of skipping its line", async () => {
  const h = harness();
  h.player.playEpisode(track);
  h.externalCut();
  await flush();
  assert.equal(h.player.episodePlayback()?.playing, false);
  assert.equal(h.player.episodePlayback()?.index, 0);
  assert.equal(h.calls.length, 1);
  h.player.playEpisode(track);
  assert.equal(h.player.episodePlayback()?.playing, true);
  assert.equal(h.player.episodePlayback()?.index, 0);
  assert.equal(h.calls.length, 2);
});

test("an empty track clears any current playback", () => {
  const h = harness();
  h.player.playEpisode(track);
  h.player.playEpisode({ ...track, lines: [] });
  assert.equal(h.player.episodePlayback(), null);
});
