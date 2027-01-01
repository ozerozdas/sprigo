import assert from "node:assert/strict";
import { test } from "node:test";
import { assignedVoice, characterVoice, languageVoices, LOCAL_SPEECH_DEFAULTS as defaults, localSpeechConfig, localSpeechEndpoint, openAiSpeechVoices, readVoiceAssignments, resolvedLocalVoice, restoreWyomingSpeech, selectLocalVoice, speechVoiceOrder, voiceAssignmentsSetting, wyomingSpeechVoices, type LocalSpeechConfig } from "./localSpeech.ts";

test("opens older OpenAI-compatible and Wyoming settings with their existing voice behavior", () => {
  assert.deepEqual(localSpeechConfig(null), defaults);
  assert.deepEqual(localSpeechConfig("bad"), defaults);
  const old = localSpeechConfig(JSON.stringify({ baseURL: "http://host:8880", model: "kokoro", voice: "custom" }));
  assert.equal(old.baseURL, "http://host:8880");
  assert.equal(selectLocalVoice(old, "f")?.name, "custom");
  assert.equal(selectLocalVoice(old, "m")?.name, "custom");
  assert.equal(selectLocalVoice(localSpeechConfig('{"voice":"af_heart"}'), "m")?.name, "am_michael");
  assert.equal(selectLocalVoice(localSpeechConfig('{"voiceMale":"another"}'), "m")?.name, "another");

  const wyoming = localSpeechConfig(null, '{"address":"tcp://host:10210","name":"ef_dora"}');
  assert.equal(wyoming.protocol, "wyoming");
  assert.equal(wyoming.baseURL, "host:10210");
  assert.equal(selectLocalVoice(wyoming, "f")?.name, "ef_dora");
  assert.equal(selectLocalVoice(wyoming, "m")?.name, "ef_dora");
  assert.equal(selectLocalVoice(localSpeechConfig(null, '{"address":"host:10210","name":""}')), null);
});

test("saved Wyoming connections take precedence over legacy settings", () => {
  const legacy = '{"address":"old-speaker:10210","name":"old-voice"}';
  const saved = localSpeechConfig('{"protocol":"wyoming","baseURL":"new-speaker:10200","femaleVoice":{"name":"new-voice","speaker":"F"}}');
  const savedRaw = JSON.stringify(saved);
  assert.deepEqual(restoreWyomingSpeech(defaults, savedRaw, legacy), saved);
  assert.deepEqual(restoreWyomingSpeech(saved, null, legacy), saved);
  assert.deepEqual(restoreWyomingSpeech(defaults, '{"protocol":"openai"}', legacy), localSpeechConfig(null, legacy));
  assert.deepEqual(restoreWyomingSpeech(defaults, null, null), defaults);
});

test("per-character voices apply only when enabled, with gender defaults for other speech", () => {
  const cfg: LocalSpeechConfig = {
    ...defaults,
    useAllVoices: true,
    characterVoices: { "custom:my-tutor": { name: "english", program: "piper", speaker: "speaker" } },
  };
  const reopened = localSpeechConfig(JSON.stringify(cfg));
  assert.deepEqual(reopened, cfg);
  assert.deepEqual(selectLocalVoice(reopened, "f", "custom:my-tutor"), cfg.characterVoices["custom:my-tutor"]);
  assert.equal(selectLocalVoice(reopened, "m", "kai")?.name, "am_michael");
  assert.equal(selectLocalVoice(reopened)?.name, "af_heart");
  assert.equal(selectLocalVoice({ ...reopened, maleVoice: null }, "m")?.name, "af_heart");
  assert.equal(selectLocalVoice({ ...reopened, useAllVoices: false }, "f", "custom:my-tutor")?.name, "af_heart");
});

test("a new connection with empty assignments uses the protocol's automatic voice", () => {
  const cfg = { ...defaults, femaleVoice: null, maleVoice: null };
  assert.equal(resolvedLocalVoice(cfg, null)?.name, "af_heart");
  assert.equal(resolvedLocalVoice(cfg, readVoiceAssignments(null), "m")?.name, "am_michael");
  assert.equal(resolvedLocalVoice({ ...cfg, protocol: "wyoming" }, null), null);
});

test("character assignments take priority, with one distinct default and Wyoming automatic selection as a fallback", () => {
  const character = { name: "voice", program: "Kokoro" };
  const fallback = { name: "voice", program: "Piper" };
  const assignments = readVoiceAssignments({ femaleVoice: fallback, characterVoices: { "custom:new-tutor": character } });
  assert.deepEqual(speechVoiceOrder(assignedVoice(assignments, "f"), characterVoice(assignments, "custom:new-tutor")), [character, fallback]);
  assert.deepEqual(speechVoiceOrder(fallback, characterVoice(assignments, "custom:another-tutor")), [fallback]);
  assert.deepEqual(speechVoiceOrder(fallback, { ...fallback, label: "same voice" }), [fallback]);
  assert.deepEqual(speechVoiceOrder(null, character), [character, null]);
});

test("validates endpoints according to the selected protocol", () => {
  assert.equal(localSpeechEndpoint({ ...defaults, baseURL: " https://host:8880/prefix/v1/ " }), "https://host:8880/prefix");
  assert.equal(localSpeechEndpoint({ ...defaults, baseURL: "http://key@host:8880" }), null);
  assert.equal(localSpeechEndpoint({ ...defaults, baseURL: "localhost:10210" }), null);
  assert.equal(localSpeechEndpoint({ ...defaults, protocol: "wyoming", baseURL: "tcp://[::1]:10210" }), "[::1]:10210");
});

test("discovers voice strings and labelled IDs from OpenAI-compatible servers", () => {
  assert.deepEqual(openAiSpeechVoices({ voices: [
    "af_heart", "af_heart", { id: "bf_emma", name: "Emma" }, { id: "offline", installed: false }, null,
  ] }), [
    { name: "af_heart" }, { name: "bf_emma", label: "Emma" },
  ]);
  assert.deepEqual(openAiSpeechVoices(null), []);
});

test("discovers Wyoming voices and speakers across programs without conflating duplicate names", () => {
  assert.deepEqual(wyomingSpeechVoices({
    tts: [
      { name: "kokoro", voices: [{ name: "shared" }, { name: "offline", installed: false }] },
      { name: "piper", models: [{ name: "shared", speakers: [{ name: "M" }, { name: "F" }, { name: "offline", installed: false }] }] },
      { name: "offline", installed: false, models: [{ name: "offline" }] },
    ],
  }), [
    { name: "shared" },
    { name: "shared", program: "piper", speaker: "M" },
    { name: "shared", program: "piper", speaker: "F" },
  ]);
  assert.deepEqual(wyomingSpeechVoices({ asr: [] }), []);
});

test("voice assignments isolate language, provider, device and server, and resolve stable character IDs", () => {
  const spanish = voiceAssignmentsSetting("tts", "local", "es", "wyoming:host:10210");
  const others = [
    voiceAssignmentsSetting("tts", "local", "en", "wyoming:host:10210"),
    voiceAssignmentsSetting("tts", "local", "es", "openai:http://host:8880"),
    voiceAssignmentsSetting("tts", "elevenlabs", "es"),
    voiceAssignmentsSetting("tts.phone", "local", "es", "wyoming:host:10210"),
  ];
  assert.ok(others.every((key) => key !== spanish));
  assert.equal(voiceAssignmentsSetting("tts", "system", "EN_us"), voiceAssignmentsSetting("tts", "system", "en-GB"));
  const assignment = readVoiceAssignments({
    femaleVoice: { name: "dora" }, maleVoice: { name: "default-male" }, characterVoices: { mia: { name: "custom" } },
  });
  assert.deepEqual(assignedVoice(assignment, "f", "mia"), { name: "custom" });
  assert.deepEqual(assignedVoice(assignment, "f"), { name: "dora" });
  assert.deepEqual(assignedVoice(assignment, "m", "kai"), { name: "default-male" });
});

test("catalog filters known languages, preserves unknown voices and exposes gender when known", () => {
  const kokoro = openAiSpeechVoices({ voices: ["af_heart", "ef_dora", "em_alex", "custom"] }, true);
  assert.deepEqual(languageVoices(kokoro, "es-MX"), [
    { name: "ef_dora", gender: "f", languages: ["es"] }, { name: "em_alex", gender: "m", languages: ["es"] }, { name: "custom" },
  ]);
  const english = openAiSpeechVoices({ voices: ["af_heart", "bf_isabella", "ef_dora"] }, true);
  assert.deepEqual(languageVoices(english, "en_GB").map(({ name }) => name), ["af_heart", "bf_isabella"]);
  const piper = wyomingSpeechVoices({ tts: [{ voices: [{ name: "sharvard", languages: ["es_ES"], speakers: [{ name: "second", gender: "male" }] }] }] });
  assert.deepEqual(piper[1], { name: "sharvard", speaker: "second", languages: ["es_ES"], gender: "m" });
});
