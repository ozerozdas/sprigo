// Per-course accuracy scores for the course picker (v1.20): runs the lesson eval pipeline (scripts/eval.ts) over each
// course's sample steps and writes src/courseScoresData.ts. Each CEFR level samples 3 steps: the first step of units
// at roughly the start, middle and end of the level. Rule checks are automatic (src/evalRules.ts), never human grading.
//
// pnpm course-scores [--models a,b,c] [--courses es,ro]
//   --models   Ollama model names (default: qwen3:8b, qwen3.5:4b(-mlx), gemma4:e2b(-mlx) and the recommended model)
//   --courses  course iso codes (default: every bundled course that has eval rules)
// Env: OLLAMA=<url> (default http://localhost:11434)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { plannedActivities } from "../src/activities.ts";
import { levelsOf, parseCourse, type Course } from "../src/course.ts";
import { EVAL_VERSION, scoreModelKey, type CourseScore } from "../src/courseScores.ts";
import { checkItem, LANGS, type Lang } from "../src/evalRules.ts";
import { RECOMMENDED_OLLAMA } from "../src/modelGuide.ts";
import { generateLesson, stepContext, warm } from "./eval.ts";

const BASE = process.env.OLLAMA ?? "http://localhost:11434";
const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

type Tag = { name: string };
async function ollamaTags(): Promise<string[]> {
  try {
    const res = await fetch(`${BASE}/api/tags`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json() as { models?: Tag[] };
    return (body.models ?? []).map((m) => m.name);
  } catch (e) {
    console.error(`Could not reach Ollama at ${BASE}: ${(e as Error).message}. Start Ollama (ollama serve) or set OLLAMA=<url>.`);
    process.exit(1);
  }
}

const tags = await ollamaTags();
const dedupe = (xs: string[]) => [...new Map(xs.map((m) => [scoreModelKey(m), m])).values()];
const resolveModel = (m: string) => tags.find((t) => t === m) ?? tags.find((t) => scoreModelKey(t) === scoreModelKey(m)) ?? null;

// The machine's build decides the variant: the Apple-only -mlx build when Ollama has it, else the plain tag.
const variant = (base: string) => (tags.includes(`${base}-mlx`) ? `${base}-mlx` : base);
const defaultModels = ["qwen3:8b", variant("qwen3.5:4b"), variant("gemma4:e2b"), variant(RECOMMENDED_OLLAMA.model)];
const requestedModels = dedupe(list(flag("models")).length ? list(flag("models")) : defaultModels);

const dir = fileURLToPath(new URL("../courses/", import.meta.url));
const allCourses = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))
  .map((f) => parseCourse(readFileSync(dir + f, "utf8"), f)).sort((a, b) => a.iso.localeCompare(b.iso));
const wanted = list(flag("courses"));
const missingCourses = wanted.filter((iso) => !allCourses.some((c) => c.iso === iso));
if (missingCourses.length) throw new Error(`no such course in courses/: ${missingCourses.join(", ")}`);
const courses = wanted.length ? allCourses.filter((c) => wanted.includes(c.iso)) : allCourses;
const baseIso = (iso: string) => iso.split("-")[0]!.toLowerCase();
const supported = courses.filter((c) => {
  if ((LANGS as readonly string[]).includes(baseIso(c.iso))) return true;
  console.error(`not measured: no eval rules for ${baseIso(c.iso)}`);
  return false;
});

/** 3 sample steps per CEFR level: the first step of units at the start, middle and end of the level. */
const samplesOf = (c: Course) => levelsOf(c).flatMap((level) => {
  const units = c.levels[level]!.units;
  const indexes = [...new Set([0, Math.floor(units.length / 2), units.length - 1])].filter((i) => i >= 0 && i < units.length);
  return indexes.map((i) => {
    const step = units[i]!.steps[0]!;
    return { level, step, expected: plannedActivities(step.activities).reduce((n, a) => n + a.count, 0) };
  });
});

const date = new Date().toISOString().slice(0, 10);
const measured: CourseScore[] = [];

for (const requested of requestedModels) {
  const model = resolveModel(requested);
  if (!model) { console.error(`skipped ${requested}: not installed in Ollama`); continue; }
  const modelName = scoreModelKey(model);
  console.error(`\n${model}`);
  await warm(model);
  for (const course of supported) {
    const t0 = performance.now();
    const samples = samplesOf(course);
    const native = course.iso === "en" ? "tr" : "en"; // same native convention as the eval cases
    const target = baseIso(course.iso) as Lang;
    let expected = 0, passed = 0;
    for (const { level, step, expected: n } of samples) {
      expected += n;
      try {
        const ctx = stepContext(course.iso, step.id, native);
        const { raws } = await generateLesson(model, ctx);
        if (!raws.length) throw new Error("the model returned no usable exercises");
        const items = raws.map((r) => ({ ...r, failed: checkItem(r.type, r.raw, { target, native: native as Lang }) }));
        const ok = items.filter((it) => !it.failed.length).length;
        passed += ok;
        console.error(`  ${course.iso}/${level}/${step.id}: ${ok}/${items.length} pass (${n} expected)`);
      } catch (e) {
        console.error(`  ${course.iso}/${level}/${step.id}: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
      }
    }
    if (!expected) { console.error(`  ${course.iso}: no sample items, skipped`); continue; }
    const accuracy = Math.round((passed / expected) * 100);
    measured.push({ course: course.iso, model: modelName, accuracy, items: expected, steps: samples.length, date, evalVersion: EVAL_VERSION });
    console.error(`  → ${course.iso}: ${accuracy}% of ${expected} exercises in ${samples.length} steps passed (${Math.round(performance.now() - t0)} ms)`);
  }
}

if (!measured.length) throw new Error("no course score was measured; check the model names, Ollama and that the chosen courses have eval rules");

// Keep scores measured earlier for courses or models this run did not cover; a measured pair replaces its old row.
const dataUrl = new URL("../src/courseScoresData.ts", import.meta.url);
let existing: CourseScore[] = [];
try {
  const mod = await import(dataUrl.href) as { COURSE_SCORES?: CourseScore[] };
  existing = mod.COURSE_SCORES ?? [];
} catch { /* first generation: the data file may not exist yet */ }
const merged = new Map<string, CourseScore>();
for (const r of existing.filter((r) => r.evalVersion === EVAL_VERSION)) merged.set(`${r.course}|${scoreModelKey(r.model)}`, r);
for (const r of measured) merged.set(`${r.course}|${scoreModelKey(r.model)}`, r);
const rows = [...merged.values()].sort((a, b) => a.course.localeCompare(b.course) || a.model.localeCompare(b.model));

const out = `// Generated by \`pnpm course-scores\` from the eval pipeline over each course's sample steps. Do not edit by hand.
// Each row keeps the model, date, sample steps and eval version behind its number; an empty list means no course was measured yet.
import type { CourseScore } from "./courseScores";

export const COURSE_SCORES: CourseScore[] = [${rows.length ? "\n" + rows.map((r) =>
  `  { course: ${JSON.stringify(r.course)}, model: ${JSON.stringify(r.model)}, accuracy: ${r.accuracy}, items: ${r.items}, steps: ${r.steps}, date: ${JSON.stringify(r.date)}, evalVersion: ${r.evalVersion} },`).join("\n") + "\n" : ""}];
`;
writeFileSync(fileURLToPath(dataUrl), out);
console.log(`src/courseScoresData.ts: ${rows.length} course score rows (${measured.length} written this run)`);
