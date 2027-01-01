import type { CharacterId } from "./characters";
import { LOCAL_TTS, localVoice } from "./ttsCloud.ts";
import { objectRecord as record, objectRecords as records, stringField as field, wyomingAddress, wyomingConfig } from "./wyoming.ts";

export type LocalSpeechVoice = { name: string; program?: string; speaker?: string; label?: string; gender?: "f" | "m"; languages?: string[] };
export type VoiceAssignments = {
  femaleVoice: LocalSpeechVoice | null;
  maleVoice: LocalSpeechVoice | null;
  characterVoices: Partial<Record<CharacterId, LocalSpeechVoice>>;
};
export type LocalSpeechConfig = VoiceAssignments & {
  protocol: "openai" | "wyoming";
  baseURL: string;
  model: string;
  useAllVoices: boolean; // Older settings stored tutor assignments with the connection.
};

export const LOCAL_SPEECH_DEFAULTS: LocalSpeechConfig = {
  protocol: "openai", baseURL: LOCAL_TTS.baseURL, model: LOCAL_TTS.model,
  femaleVoice: { name: LOCAL_TTS.voice }, maleVoice: { name: localVoice(LOCAL_TTS, "m") },
  useAllVoices: false, characterVoices: {},
};


function voiceRef(value: unknown): LocalSpeechVoice | null {
  const obj = record(value);
  const name = field(obj?.name);
  if (!name) return null;
  const program = field(obj?.program), speaker = field(obj?.speaker), label = field(obj?.label);
  return { name, ...(program && { program }), ...(speaker && { speaker }), ...(label && { label }) };
}

export function readVoiceAssignments(value: unknown): VoiceAssignments {
  const saved = record(value);
  const characterVoices = Object.fromEntries(Object.entries(record(saved?.characterVoices) ?? {})
    .flatMap(([id, value]) => { const voice = voiceRef(value); return voice ? [[id, voice]] : []; }));
  return { femaleVoice: voiceRef(saved?.femaleVoice), maleVoice: voiceRef(saved?.maleVoice), characterVoices };
}

export const rootLanguage = (lang: string) => lang.split(/[-_]/)[0].toLowerCase();

export function voiceAssignmentsSetting(deviceKey: string, provider: string, lang: string, connection?: string): string {
  return `${deviceKey}.voices.${provider}.${rootLanguage(lang)}${connection ? `.${encodeURIComponent(connection)}` : ""}`;
}

/** Read the two older settings as well as the unified format. A separate Wyoming setting matters only when selected. */
export function localSpeechConfig(raw: string | null, legacyWyoming?: string | null): LocalSpeechConfig {
  if (legacyWyoming !== undefined) {
    const { address, name } = wyomingConfig(legacyWyoming);
    const voice = name ? { name } : null;
    return { ...LOCAL_SPEECH_DEFAULTS, protocol: "wyoming", baseURL: address, femaleVoice: voice, maleVoice: voice };
  }
  let saved: Record<string, unknown> | undefined;
  try { saved = record(JSON.parse(raw ?? "null")); } catch { /* use the defaults */ }
  if (!saved) return LOCAL_SPEECH_DEFAULTS;
  if (saved.protocol !== "openai" && saved.protocol !== "wyoming") {
    const voice = field(saved.voice) || LOCAL_TTS.voice;
    return {
      ...LOCAL_SPEECH_DEFAULTS, baseURL: field(saved.baseURL) || LOCAL_TTS.baseURL, model: field(saved.model) || LOCAL_TTS.model,
      femaleVoice: { name: voice }, maleVoice: { name: localVoice({ ...LOCAL_TTS, voice, voiceMale: field(saved.voiceMale) }, "m") },
    };
  }
  return {
    ...readVoiceAssignments(saved),
    protocol: saved.protocol, baseURL: field(saved.baseURL), model: field(saved.model),
    useAllVoices: saved.useAllVoices === true,
  };
}

/** The old Wyoming provider marker can survive after its connection moves to the unified settings. */
export function restoreWyomingSpeech(active: LocalSpeechConfig, saved: string | null, legacy: string | null): LocalSpeechConfig {
  if (active.protocol === "wyoming") return active;
  const previous = localSpeechConfig(saved);
  if (previous.protocol === "wyoming") return previous;
  return legacy ? localSpeechConfig(null, legacy) : active;
}

export function localSpeechEndpoint(cfg: LocalSpeechConfig): string | null {
  if (cfg.protocol === "wyoming") return wyomingAddress(cfg.baseURL);
  try {
    const url = new URL(cfg.baseURL.trim());
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && !url.search && !url.hash) {
      return url.href.replace(/\/+$/, "").replace(/\/v1$/, "");
    }
  } catch { /* invalid URL */ }
  return null;
}

export function selectLocalVoice(cfg: LocalSpeechConfig, gender: "f" | "m" = "f", characterId?: CharacterId): LocalSpeechVoice | null {
  return assignedVoice(cfg, gender, cfg.useAllVoices ? characterId : undefined)
    ?? (gender === "m" && cfg.protocol === "openai" ? cfg.femaleVoice : null);
}

export function resolvedLocalVoice(cfg: LocalSpeechConfig, assignments: VoiceAssignments | null, gender: "f" | "m" = "f", characterId?: CharacterId) {
  const selected = assignments
    ? assignedVoice(assignments, gender, characterId) ?? (cfg.protocol === "openai" ? assignments.femaleVoice : null)
    : selectLocalVoice(cfg, gender, characterId);
  return selected ?? (cfg.protocol === "openai" ? selectLocalVoice(LOCAL_SPEECH_DEFAULTS, gender) : null);
}

export function assignedVoice(cfg: VoiceAssignments, gender: "f" | "m" = "f", characterId?: CharacterId): LocalSpeechVoice | null {
  return characterVoice(cfg, characterId) ?? (gender === "m" ? cfg.maleVoice : cfg.femaleVoice);
}

export function characterVoice(cfg: VoiceAssignments, characterId?: CharacterId): LocalSpeechVoice | null {
  return characterId && Object.prototype.hasOwnProperty.call(cfg.characterVoices, characterId)
    ? cfg.characterVoices[characterId] ?? null : null;
}

export const localSpeechVoiceKey = ({ name, program, speaker }: LocalSpeechVoice) => JSON.stringify([name, program, speaker]);

/** Try a character's explicit assignment first, with one distinct default to retry if it cannot speak. */
export function speechVoiceOrder(defaultVoice: LocalSpeechVoice | null, assigned: LocalSpeechVoice | null) {
  if (!assigned || (defaultVoice && localSpeechVoiceKey(assigned) === localSpeechVoiceKey(defaultVoice))) return [defaultVoice];
  return [assigned, defaultVoice];
}

function unique(voices: LocalSpeechVoice[]): LocalSpeechVoice[] {
  return [...new Map(voices.map((voice) => [localSpeechVoiceKey(voice), voice])).values()];
}

const languageCodes = (value: unknown): string[] => Array.isArray(value) ? value.map(field).filter(Boolean) : [];
const voiceGender = (gender: unknown) => gender === "male" || gender === "m" ? "m" : gender === "female" || gender === "f" ? "f" : undefined;
const KOKORO_LANGUAGES: Record<string, string> = { a: "en-US", b: "en-GB", e: "es", f: "fr", h: "hi", i: "it", j: "ja", p: "pt-BR", z: "zh" };

export function kokoroVoiceMetadata(name: string): Pick<LocalSpeechVoice, "gender" | "languages"> {
  const code = /^[abefhijpz]([fm])_/.exec(name);
  return code ? { gender: voiceGender(code[1]), languages: [KOKORO_LANGUAGES[name[0]]] } : {};
}

function catalogMetadata(value: Record<string, unknown> | undefined, fallback: Pick<LocalSpeechVoice, "gender" | "languages"> = {}) {
  const languages = [...languageCodes(value?.languages), field(value?.language)].filter(Boolean);
  const gender = voiceGender(value?.gender) ?? fallback.gender;
  return { ...(gender && { gender }), ...(languages.length ? { languages } : fallback.languages ? { languages: fallback.languages } : {}) };
}

export const languageVoices = (voices: LocalSpeechVoice[], lang: string) =>
  voices.filter(({ languages }) => !languages?.length || languages.some((language) => rootLanguage(language) === rootLanguage(lang)));

export function openAiSpeechVoices(info: unknown, kokoro = false): LocalSpeechVoice[] {
  const voices = record(info)?.voices;
  if (!Array.isArray(voices)) return [];
  return unique(voices.flatMap((voice) => {
    const obj = record(voice);
    if (obj?.installed === false) return [];
    const name = field(voice) || field(obj?.id) || field(obj?.name);
    const label = field(obj?.name);
    return name ? [{ name, ...(label && label !== name && { label }), ...catalogMetadata(obj, kokoro ? kokoroVoiceMetadata(name) : {}) }] : [];
  }));
}

/** Wyoming v1 used voices, v2 uses models. A voice can additionally expose multiple speakers. */
export function wyomingSpeechVoices(info: unknown): LocalSpeechVoice[] {
  const programs = records(record(info)?.tts);
  return unique(programs.flatMap((item, index) => {
    const programName = field(item.name);
    if (item.installed === false || (index > 0 && !programName)) return [];
    const program = index > 0 ? programName : undefined;
    return [...records(item.models), ...records(item.voices)].flatMap((voice) => {
      const name = field(voice.name);
      if (!name || voice.installed === false) return [];
      const base = { name, ...(program && { program }), ...catalogMetadata(voice, /kokoro/i.test(programName) ? kokoroVoiceMetadata(name) : {}) };
      const speakers = records(voice.speakers).flatMap((entry) => {
        const speaker = field(entry.name);
        return entry.installed !== false && speaker ? [{ ...base, speaker, ...catalogMetadata(entry, base) }] : [];
      });
      // Piper's unnamed speaker uses its default speaker, already represented by a named choice.
      if (programName.toLowerCase() === "piper" && speakers.length) return speakers;
      return [base, ...speakers];
    });
  }));
}
