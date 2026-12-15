// The app's episode player: the pure store from src/episodePlayer.ts wired to the real speech engines in src/tts.ts.
import { createEpisodePlayer } from "./episodePlayer";
import { speak, speechToken, stopSpeaking } from "./tts";

export const {
  episodePlayback, useEpisodePlayback, playEpisode, pauseEpisode, setEpisodeRate, stopEpisode,
} = createEpisodePlayer({
  speak: (text, lang, voice, started, rate) => speak(text, lang, voice, started, rate),
  stop: stopSpeaking,
  token: speechToken,
});
export type { EpisodeTrack, EpisodePlayback } from "./episodePlayer";
