// Per-course accuracy scores for the course picker (v1.20): runs the lesson eval pipeline (scripts/eval.ts) over each
// course's sample steps and writes src/courseScoresData.ts. A step is sampled once per CEFR level: the first step of
// the level's first unit, so a score covers every level without generating a whole course. Rule checks are automatic
// (src/evalRules.ts), never human grading.
//
// pnpm course-scores [--models a,b,c] [--courses es,ro]
//   --models   Ollama model names (default: qwen3:8b, qwen3.5:4b(-mlx), gemma4:e2b(-mlx) and the recommended model)
//   --courses  course iso codes (default: every bundled course)
// Env: OLLAMA=<url> (default http://localhost:11434)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { plannedActivities } from "../src/activities.ts";
import { levelsOf, parseCourse, type Course } from "../src/course.ts";
import { EVAL_VERSION, type CourseScore } from "../src/courseScores.ts";
import { checkItem, type Lang } from "../src/evalRules.ts";
import { modelKey, RECOMMENDED_OLLAMA } from "../src/modelGuide.ts";
import { generateLesson, stepContext, warm } from "./eval.ts";

const BASE = process.env.OLLAMA ?? "http://localhost:11434";
const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const dedupe = (xs: string[]) => [...new Map(xs.map((m) => [modelKey(m), m])).values()];

type Tag = { name: string };
const tags: string[] = (await (await fetch(`${BASE}/api/tags`)).json()).models.map((m: Tag) => m.name);
const resolveModel = (m: string) => tags.find((t) => t === m) ?? tags.find((t) => modelKey(t) === modelKey(m)) ?? null;

// The machine's build decides the variant: the Apple-only -mlx build when Ollama has it, else the plain tag.
const variant = (base: string) => (tags.includes(`${base}-mlx`) ? `${base}-mlx` : base);
const defaultModels = ["qwen3:8b", variant("qwen3.5:4b"), variant("gemma4:e2b"), RECOMMENDED_OLLAMA.model];
const requestedModels = dedupe(list(flag("models")).length ? list(flag("models")) : defaultModels);

const dir = fileURLToPath(new URL("../courses/", import.meta.url));
const allCourses = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))
  .map((f) => parseCourse(readFileSync(dir + f, "utf8"), f)).sort((a, b) => a.iso.localeCompare(b.iso));
const wanted = list(flag("courses"));
const missingCourses = wanted.filter((iso) => !allCourses.some((c) => c.iso === iso));
if (missingCourses.length) throw new Error(`no such course in courses/: ${missingCourses.join(", ")}`);
const courses = wanted.length ? allCourses.filter((c) => wanted.includes(c.iso)) : allCourses;

/** One sample step per CEFR level: the first step of the level's first unit. */
const samplesOf = (c: Course) => levelsOf(c).map((level) => {
  const levelDef = c.levels[level]!, unit = levelDef.units[0];
  return { level, step: unit.steps[0]!, expected: plannedActivities(unit.steps[0]!.activities).reduce((n, a) => n + a.count, 0) };
});

const date = new Date().toISOString().slice(0, 10);
const measured: CourseScore[] = [];

for (const requested of requestedModels) {
  const model = resolveModel(requested);
  if (!model) { console.error(`skipped ${requested}: not installed in Ollama`); continue; }
  console.error(`\n${model}`);
  await warm(model);
  for (const course of courses) {
    const t0 = performance.now();
    const samples = samplesOf(course);
    const native = course.iso === "en" ? "tr" : "en"; // same native convention as the eval cases
    let expected = 0, passed = 0;
    for (const { level, step, expected: n } of samples) {
      expected += n;
      try {
        const ctx = stepContext(course.iso, step.id, native);
        const { raws } = await generateLesson(model, ctx);
        if (!raws.length) throw new Error("the model returned no usable exercises");
        // Rule checks know the course languages they have markers for; other languages get the lenient path.
        const items = raws.map((r) => ({ ...r, failed: checkItem(r.type, r.raw, { target: course.iso as Lang, native: native as Lang }) }));
        const ok = items.filter((it) => !it.failed.length).length;
        passed += ok;
        console.error(`  ${course.iso}/${level}/${step.id}: ${ok}/${items.length} pass (${n} expected)`);
      } catch (e) {
        console.error(`  ${course.iso}/${level}/${step.id}: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
      }
    }
    if (!expected) { console.error(`  ${course.iso}: no sample items, skipped`); continue; }
    const accuracy = Math.round((passed / expected) * 100);
    measured.push({ course: course.iso, model, accuracy, items: expected, date, evalVersion: EVAL_VERSION });
    console.error(`  → ${course.iso}: ${accuracy}% of ${expected} exercises passed (${Math.round(performance.now() - t0)} ms)`);
  }
}

if (!measured.length) throw new Error("no course score was measured; check the model names and Ollama");

// Keep scores measured earlier for courses or models this run did not cover; a measured pair replaces its old row.
const dataUrl = new URL("../src/courseScoresData.ts", import.meta.url);
let existing: CourseScore[] = [];
try {
  const mod = await import(dataUrl.href) as { COURSE_SCORES?: CourseScore[] };
  existing = mod.COURSE_SCORES ?? [];
} catch { /* first generation: the data file may not exist yet */ }
const merged = new Map<string, CourseScore>();
for (const r of [...existing, ...measured]) merged.set(`${r.course}|${modelKey(r.model)}`, r);
const rows = [...merged.values()].sort((a, b) => a.course.localeCompare(b.course) || a.model.localeCompare(b.model));

const out = `// Generated by \`pnpm course-scores\` from the eval pipeline over each course's sample steps. Do not edit by hand.
// Each row keeps the model, date and eval version behind its number; an empty list means no course was measured yet.
import type { CourseScore } from "./courseScores";

export const COURSE_SCORES: CourseScore[] = [${rows.length ? "\n" + rows.map((r) =>
  `  { course: ${JSON.stringify(r.course)}, model: ${JSON.stringify(r.model)}, accuracy: ${r.accuracy}, items: ${r.items}, date: ${JSON.stringify(r.date)}, evalVersion: ${r.evalVersion} },`).join("\n") + "\n" : ""}];
`;
writeFileSync(fileURLToPath(dataUrl), out);
console.log(`src/courseScoresData.ts: ${rows.length} course score rows (${measured.length} written this run)`);
