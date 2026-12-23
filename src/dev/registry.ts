// Dev-only scenario catalogue (browser preview). Pure data: no app imports, so tests and the panel can both use it.
export type ScenarioGroup = "boot" | "progress" | "drops" | "game" | "ai" | "tts" | "course" | "net";

export type ScenarioId =
  | "boot-future" | "boot-corrupt" | "boot-locked" | "boot-unreachable"
  | "progress-new" | "progress-streak" | "progress-level" | "progress-achievements" | "progress-roll"
  | "drops-empty" | "drops-off" | "drops-rich" | "game-off"
  | "ai-none" | "ai-ok" | "ai-error" | "ai-slow" | "ai-nokey"
  | "tts-nokey" | "tts-slow"
  | "course-none" | "course-picker" | "course-midlesson"
  | "net-offline" | "net-online";

export type ScenarioDef = { id: ScenarioId; group: ScenarioGroup; label: string; hint: string };

export const GROUPS: { id: ScenarioGroup; label: string }[] = [
  { id: "boot", label: "Boot / error" },
  { id: "progress", label: "Progress" },
  { id: "drops", label: "Drops / economy" },
  { id: "game", label: "Game elements" },
  { id: "ai", label: "AI" },
  { id: "tts", label: "Speech (TTS)" },
  { id: "course", label: "Course / content" },
  { id: "net", label: "Network" },
];

export const SCENARIOS: ScenarioDef[] = [
  { id: "boot-future", group: "boot", label: "Future schema", hint: "user_version 999999 → FutureSchemaError" },
  { id: "boot-corrupt", group: "boot", label: "Corrupt DB", hint: "Garbage bytes → open failure (failed)" },
  { id: "boot-locked", group: "boot", label: "Locked (mock)", hint: "Boot override: data folder locked on another device" },
  { id: "boot-unreachable", group: "boot", label: "Unreachable (mock)", hint: "Boot override: data folder not found" },

  { id: "progress-new", group: "progress", label: "New user", hint: "Fresh profile, 0 XP, no done steps" },
  { id: "progress-streak", group: "progress", label: "Streak 30", hint: "30-day streak, best 45, xpDays backfilled" },
  { id: "progress-level", group: "progress", label: "B1 level", hint: "~3000 XP, A1/A2 done, some legendary, words" },
  { id: "progress-achievements", group: "progress", label: "Achievements", hint: "High streak/XP, many lessons and stories, 200+ words" },
  { id: "progress-roll", group: "progress", label: "Streak roll", hint: "Last active yesterday, streak 5 → rollDay miss/refill" },

  { id: "drops-empty", group: "drops", label: "Out of drops", hint: "hearts 0, drops on, gems 0" },
  { id: "drops-off", group: "drops", label: "Drops off", hint: "heartsOn false" },
  { id: "drops-rich", group: "drops", label: "Drops rich", hint: "1000 gems, 3 chests, 2 legend tickets, 5 hearts" },
  { id: "game-off", group: "game", label: "Game elements off", hint: "gameOn false; XP, roots and quests kept" },

  { id: "ai-none", group: "ai", label: "No AI setup", hint: "No ai setting → first-run setup flow" },
  { id: "ai-ok", group: "ai", label: "AI ok", hint: "Mock Ollama config, shim answers ok" },
  { id: "ai-error", group: "ai", label: "AI error", hint: "Mock Ollama config, shim answers 500" },
  { id: "ai-slow", group: "ai", label: "AI slow", hint: "Mock Ollama config, 5 s shim delay" },
  { id: "ai-nokey", group: "ai", label: "AI no key", hint: "OpenAI provider without a key" },

  { id: "tts-nokey", group: "tts", label: "TTS no key", hint: "ElevenLabs selected, no key" },
  { id: "tts-slow", group: "tts", label: "TTS slow", hint: "Local TTS, shim delay" },

  { id: "course-none", group: "course", label: "No course", hint: "Profile with zero enrollments" },
  { id: "course-picker", group: "course", label: "Course picker", hint: "Profiles exist, last_profile cleared" },
  { id: "course-midlesson", group: "course", label: "Mid-lesson", hint: "Done steps + mock AI, lesson in progress" },

  { id: "net-offline", group: "net", label: "Offline", hint: "Fetch shim rejects everything" },
  { id: "net-online", group: "net", label: "Online", hint: "Default, shim answers ok" },
];
