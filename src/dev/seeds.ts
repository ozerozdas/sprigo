// Dev-only scenario seeds (browser preview, run by src/dev/install.ts on an empty scenario DB).
// Pure SQL over SqlDb (the same helpers wrapSqlJs gives node tests), no src/db.ts import so node --test can load it.
// Seeds are idempotent: applyScenario refuses a DB that already has profiles.
import type { Cefr, Course } from "../course.ts";
import type { SqlDb } from "../migrate.ts";
import { NEW_STATS, addDays, lastDays, today, type Stats } from "../progress.ts";
import { newCard } from "../srs.ts";
import type { ScenarioId } from "./registry.ts";

export const BASE_COURSE = "es";
export const MOCK_AI = { provider: "ollama", baseURL: "http://localhost:11434", model: "mock:latest" } as const;
/** ai-nokey: a provider requiring a key, with no dev key in localStorage (real 401 path). */
export const OPENAI_NO_KEY = { provider: "openai", model: "gpt-4o-mini" } as const;

const BASE_PROFILE = { name: "Dev", color: "#467e39", uiLang: "en", nativeLang: "en", theme: "system" };

const PROGRESS_IDS: ScenarioId[] = ["progress-new", "progress-streak", "progress-level", "progress-achievements", "progress-roll"];
const DROPS_IDS: ScenarioId[] = ["drops-empty", "drops-off", "drops-rich"];
const GAME_IDS: ScenarioId[] = ["game-off"];
const COURSE_IDS: ScenarioId[] = ["course-none", "course-picker", "course-midlesson"];
const AI_IDS: ScenarioId[] = ["ai-none", "ai-ok", "ai-error", "ai-slow", "ai-nokey"];
const TTS_IDS: ScenarioId[] = ["tts-nokey", "tts-slow"];
const NET_IDS: ScenarioId[] = ["net-offline", "net-online"];
const SEEDED = new Set<ScenarioId>([...PROGRESS_IDS, ...DROPS_IDS, ...GAME_IDS, ...COURSE_IDS, ...AI_IDS, ...TTS_IDS, ...NET_IDS]);

/** True when the scenario DB has no profiles yet (the seed-on-empty guard). */
export async function isDevDbEmpty(sql: SqlDb): Promise<boolean> {
  const [row] = await sql.select<{ n: number }>("SELECT count(*) AS n FROM profiles");
  return Number(row?.n ?? 0) === 0;
}

export async function setSetting(sql: SqlDb, key: string, value: string | null) {
  await sql.execute("INSERT INTO device_settings(key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = $2", [key, value]);
}

const baseStats = (patch: Partial<Stats> = {}): Stats => ({ ...NEW_STATS, gameAsked: true, day: today(), hearts: 5, ...patch });

export async function createProfile(
  sql: SqlDb,
  stats: Stats,
  opts: { name?: string; color?: string; courseIso?: string | null; level?: Cefr } = {},
) {
  const { lastInsertId: id } = await sql.execute(
    "INSERT INTO profiles(name, color, pin_hash, ui_lang, theme, native_lang, stats) VALUES ($1, $2, NULL, $3, $4, $5, $6)",
    [opts.name ?? BASE_PROFILE.name, opts.color ?? BASE_PROFILE.color, BASE_PROFILE.uiLang, BASE_PROFILE.theme, BASE_PROFILE.nativeLang, JSON.stringify(stats)],
  );
  const profileId = id!;
  let enrollmentId: number | null = null;
  if (opts.courseIso !== null && opts.courseIso !== undefined) {
    await sql.execute("INSERT INTO enrollments(profile_id, course_iso, level) VALUES ($1, $2, $3) ON CONFLICT(profile_id, course_iso) DO NOTHING", [profileId, opts.courseIso, opts.level ?? "A1"]);
    const [row] = await sql.select<{ id: number }>("SELECT id FROM enrollments WHERE profile_id = $1 AND course_iso = $2", [profileId, opts.courseIso]);
    enrollmentId = row!.id;
    await sql.execute("UPDATE profiles SET active_enrollment_id = $1 WHERE id = $2", [enrollmentId, profileId]);
  }
  return { profileId, enrollmentId };
}

export async function enroll(sql: SqlDb, profileId: number, courseIso: string, level: Cefr = "A1") {
  await sql.execute("INSERT INTO enrollments(profile_id, course_iso, level) VALUES ($1, $2, $3) ON CONFLICT(profile_id, course_iso) DO NOTHING", [profileId, courseIso, level]);
  const [row] = await sql.select<{ id: number }>("SELECT id FROM enrollments WHERE profile_id = $1 AND course_iso = $2", [profileId, courseIso]);
  await sql.execute("UPDATE profiles SET active_enrollment_id = $1 WHERE id = $2", [row!.id, profileId]);
  return row!.id;
}

export async function setStats(sql: SqlDb, profileId: number, patch: Partial<Stats>) {
  const [row] = await sql.select<{ stats: string }>("SELECT stats FROM profiles WHERE id = $1", [profileId]);
  const stats = { ...NEW_STATS, ...JSON.parse(row!.stats), ...patch };
  await sql.execute("UPDATE profiles SET stats = $1 WHERE id = $2", [JSON.stringify(stats), profileId]);
}

export async function setXp(sql: SqlDb, enrollmentId: number, xp: number) {
  await sql.execute("UPDATE enrollments SET xp = $1 WHERE id = $2", [xp, enrollmentId]);
}

export async function markDone(sql: SqlDb, enrollmentId: number, stepId: string) {
  await sql.execute("INSERT INTO step_progress(enrollment_id, step_id, state) VALUES ($1, $2, 'done') ON CONFLICT(enrollment_id, step_id) DO UPDATE SET state = 'done'", [enrollmentId, stepId]);
}

export async function markLegendary(sql: SqlDb, enrollmentId: number, stepId: string) {
  await markDone(sql, enrollmentId, stepId);
  await sql.execute("UPDATE step_progress SET legendary = 1 WHERE enrollment_id = $1 AND step_id = $2", [enrollmentId, stepId]);
}

const COMMON_WORDS: [string, string][] = [
  ["hola", "hello"], ["adiós", "goodbye"], ["gracias", "thank you"], ["por favor", "please"],
  ["buenos días", "good morning"], ["buenas noches", "good night"], ["agua", "water"], ["comida", "food"],
  ["casa", "house"], ["amigo", "friend"], ["trabajo", "work"], ["tiempo", "time"],
];

/** Inserts `count` word rows; the first few are real Spanish pairs, the rest deterministic placeholders. */
export async function seedWords(sql: SqlDb, enrollmentId: number, count: number) {
  const c = newCard(new Date());
  for (let i = 0; i < count; i++) {
    const [word, translation] = i < COMMON_WORDS.length ? COMMON_WORDS[i] : [`palabra-${i + 1}`, `word ${i + 1}`];
    await sql.execute(
      `INSERT INTO words(enrollment_id, word, translation, strength, due, stability, difficulty, reps, lapses, state, last_review, created_at)
       VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP)
       ON CONFLICT(enrollment_id, word) DO UPDATE SET translation = $3`,
      [enrollmentId, word, translation, c.due, c.stability, c.difficulty, c.reps, c.lapses, c.state, c.last_review],
    );
  }
}

function courseOf(courses: Course[], iso: string): Course {
  const c = courses.find((x) => x.iso === iso);
  if (!c) throw new Error(`dev seed: course "${iso}" not found`);
  return c;
}

function stepIds(course: Course, level: Cefr): string[] {
  return (course.levels[level]?.units ?? []).flatMap((u) => u.steps.map((s) => s.id));
}

function storyIds(course: Course, level: Cefr): string[] {
  return (course.levels[level]?.units ?? []).map((u) => `story:${level}:${u.id}`); // same shape as course.ts storyId
}

/** One base profile (course es, native en) with the mock AI config so first-run onboarding stays out of the way. */
async function baseProfile(
  sql: SqlDb, courses: Course[], statsPatch: Partial<Stats> = {},
  opts: { name?: string; color?: string; level?: Cefr; courseIso?: string | null; ai?: unknown; tts?: string } = {},
) {
  const courseIso = opts.courseIso === null ? null : (opts.courseIso ?? BASE_COURSE);
  const { profileId, enrollmentId } = await createProfile(sql, baseStats(statsPatch), {
    name: opts.name, color: opts.color, courseIso, level: opts.level ?? "A1",
  });
  if (opts.ai !== false) await setSetting(sql, "ai", JSON.stringify(opts.ai ?? MOCK_AI));
  if (opts.tts) await setSetting(sql, "tts", opts.tts);
  await setSetting(sql, "last_profile", String(profileId));
  const course = courseIso ? courseOf(courses, courseIso) : null;
  return { profileId, enrollmentId, course };
}

const xpDaysBack = (n: number, xpOf: (i: number) => number) =>
  Object.fromEntries(lastDays(today(), n).map((d, i) => [d, xpOf(i)]));

export async function seedProgress(sql: SqlDb, courses: Course[], id: ScenarioId) {
  if (id === "progress-new") {
    await baseProfile(sql, courses);
    return;
  }
  if (id === "progress-streak") {
    const day = today();
    const { enrollmentId } = await baseProfile(sql, courses, {
      streak: 30, bestStreak: 45, lastActive: day, day, bestDayXp: 80, todayXp: 60, xpDays: xpDaysBack(30, (i) => 50 + (i % 4) * 10),
    });
    await setXp(sql, enrollmentId!, 1800);
    return;
  }
  if (id === "progress-level") {
    const day = today();
    const { enrollmentId, course } = await baseProfile(sql, courses, {
      streak: 4, bestStreak: 12, lastActive: day, day, bestDayXp: 120, todayXp: 40, xpDays: xpDaysBack(14, (i) => 40 + (i % 5) * 15),
    }, { level: "B1" });
    const a1 = stepIds(course!, "A1"), a2 = stepIds(course!, "A2");
    for (const stepId of a1.slice(0, 32)) await markDone(sql, enrollmentId!, stepId);
    for (const stepId of a2.slice(0, 28)) await markDone(sql, enrollmentId!, stepId);
    for (const stepId of a1.slice(0, 3)) await markLegendary(sql, enrollmentId!, stepId);
    await seedWords(sql, enrollmentId!, 24);
    await setXp(sql, enrollmentId!, 3000);
    return;
  }
  if (id === "progress-achievements") {
    const day = today();
    const { enrollmentId, course } = await baseProfile(sql, courses, {
      streak: 12, bestStreak: 120, lastActive: day, day, bestDayXp: 300, todayXp: 150,
      xpDays: xpDaysBack(30, (i) => 120 + (i % 6) * 30),
    }, { level: "B1" });
    for (const lv of ["A1", "A2", "B1"] as const) {
      for (const stepId of stepIds(course!, lv)) await markDone(sql, enrollmentId!, stepId);
    }
    const stories = [...storyIds(course!, "A1"), ...storyIds(course!, "A2"), ...storyIds(course!, "B1").slice(0, 2)];
    for (const stepId of stories) await markDone(sql, enrollmentId!, stepId);
    for (const stepId of stepIds(course!, "A1").slice(0, 12)) await markLegendary(sql, enrollmentId!, stepId);
    await seedWords(sql, enrollmentId!, 200);
    await setXp(sql, enrollmentId!, 5200);
    return;
  }
  if (id === "progress-roll") {
    const day = today(), yesterday = addDays(day, -1);
    const { enrollmentId } = await baseProfile(sql, courses, {
      streak: 5, bestStreak: 8, lastActive: yesterday, day: yesterday, hearts: 2, todayXp: 20, xpDays: { [yesterday]: 20 },
    });
    await setXp(sql, enrollmentId!, 300);
    return;
  }
  throw new Error(`dev seed: unknown progress scenario ${id}`);
}

export async function seedDrops(sql: SqlDb, courses: Course[], id: ScenarioId) {
  if (id === "drops-empty") {
    await baseProfile(sql, courses, { hearts: 0, heartsOn: true, gems: 0 });
    return;
  }
  if (id === "drops-off") {
    await baseProfile(sql, courses, { heartsOn: false });
    return;
  }
  if (id === "drops-rich") {
    await baseProfile(sql, courses, { gems: 1000, chests: 3, legendTickets: 2, hearts: 5 });
    return;
  }
  throw new Error(`dev seed: unknown drops scenario ${id}`);
}

export async function seedGame(sql: SqlDb, courses: Course[], id: ScenarioId) {
  if (id === "game-off") {
    await baseProfile(sql, courses, { gameOn: false, gameAsked: true, streak: 12, bestStreak: 20, gems: 250, chests: 2, hearts: 5 });
    return;
  }
  throw new Error(`dev seed: unknown game scenario ${id}`);
}

export async function seedCourse(sql: SqlDb, courses: Course[], id: ScenarioId) {
  if (id === "course-none") {
    await baseProfile(sql, courses, {}, { courseIso: null });
    return;
  }
  if (id === "course-picker") {
    // Profiles exist, no auto sign-in: the app opens on the profile gate.
    await baseProfile(sql, courses, {}, { name: "Dev" });
    await baseProfile(sql, courses, {}, { name: "Alex", color: "#3d7a99" });
    await setSetting(sql, "last_profile", null);
    return;
  }
  if (id === "course-midlesson") {
    const day = today();
    const { enrollmentId, course } = await baseProfile(sql, courses, {
      streak: 3, bestStreak: 3, lastActive: day, day, bestDayXp: 60, todayXp: 30, xpDays: { [day]: 30 },
    });
    for (const stepId of stepIds(course!, "A1").slice(0, 5)) await markDone(sql, enrollmentId!, stepId);
    await setXp(sql, enrollmentId!, 150);
    return;
  }
  throw new Error(`dev seed: unknown course scenario ${id}`);
}

export async function seedAi(sql: SqlDb, courses: Course[], id: ScenarioId) {
  if (id === "ai-none") {
    await baseProfile(sql, courses, {}, { ai: false });
    return;
  }
  if (id === "ai-nokey") {
    await baseProfile(sql, courses, {}, { ai: OPENAI_NO_KEY });
    return;
  }
  if (id === "ai-ok" || id === "ai-error" || id === "ai-slow") {
    // The fetch shim's behavior comes from the scenario id (src/dev/netShim.ts behaviorForScenario).
    await baseProfile(sql, courses);
    return;
  }
  throw new Error(`dev seed: unknown ai scenario ${id}`);
}

export async function seedTts(sql: SqlDb, courses: Course[], id: ScenarioId) {
  if (id === "tts-nokey") {
    await baseProfile(sql, courses, {}, { tts: "elevenlabs" });
    return;
  }
  if (id === "tts-slow") {
    await baseProfile(sql, courses, {}, { tts: "local" });
    return;
  }
  throw new Error(`dev seed: unknown tts scenario ${id}`);
}

export async function seedNet(sql: SqlDb, courses: Course[], id: ScenarioId) {
  if (id === "net-offline" || id === "net-online") {
    await baseProfile(sql, courses);
    return;
  }
  throw new Error(`dev seed: unknown net scenario ${id}`);
}

/** Seeds one M2/M3 scenario. Returns false (and writes nothing) for unknown/boot ids or a DB that already has profiles. */
export async function applyScenario(sql: SqlDb, courses: Course[], id: ScenarioId): Promise<boolean> {
  if (!SEEDED.has(id)) return false;
  if (!(await isDevDbEmpty(sql))) return false;
  if (PROGRESS_IDS.includes(id)) await seedProgress(sql, courses, id);
  else if (DROPS_IDS.includes(id)) await seedDrops(sql, courses, id);
  else if (GAME_IDS.includes(id)) await seedGame(sql, courses, id);
  else if (COURSE_IDS.includes(id)) await seedCourse(sql, courses, id);
  else if (AI_IDS.includes(id)) await seedAi(sql, courses, id);
  else if (TTS_IDS.includes(id)) await seedTts(sql, courses, id);
  else await seedNet(sql, courses, id);
  return true;
}
