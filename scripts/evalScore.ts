// Gold-set eval for sentence scoring (#223): asks each model the same question scoreTurn asks, on hand-written
// sentences with a known correction and an expected score band, then decides whether its numbers are consistent
// enough for the UI or whether it should show labels instead.
//
// pnpm eval:score [model…]          (default: every model Ollama lists)
//   --repeats <n>   runs per sentence (default 3)
//   --lang <en,es>  gold files to use (default: all in scripts/scoreGold/)
//   --limit <n>     first n sentences per CEFR level, for a quick smoke run
// Env: OLLAMA=<url> (default http://localhost:11434), NATIVE=<iso> for the note's language (default tr)
// Every repeat is ONE try: a broken reply is measured, not retried away (the app itself retries bad replies).
// Reports go to eval/ (gitignored). This script is read-only: it never changes the database or settings.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { langEn } from "../src/activities.ts";
import { extractJson } from "../src/json.ts";
import { cleanScore, looseScore, scorePrompt, scoreSchema, scoreSystem, type TurnScore } from "../src/turnScore.ts";
import {
  AXES, goldItemSchema, LEVELS, metricsOf, verdictOf, verdictReasons, VERDICT,
  type EvalMetrics, type GoldItem, type ScoreRow,
} from "../src/scoreMetrics.ts";
import { hardwareName } from "./hardware.ts";

const BASE = process.env.OLLAMA ?? "http://localhost:11434";
const NATIVE = process.env.NATIVE ?? "tr";
const CALL_TIMEOUT_MS = 60_000; // longer than the app's 20 s scoreTurn: the eval is allowed to be slower than the lesson
const SCHEMA = z.toJSONSchema(scoreSchema); // the same JSON schema the app sends

// ---- options ----
const argv = process.argv.slice(2);
const OPTIONS = new Set(["--repeats", "--lang", "--limit"]);
const flag = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const models: string[] = argv.filter((a, i) => !a.startsWith("--") && !OPTIONS.has(argv[i - 1] ?? ""));
const REPEATS = Math.max(1, Number(flag("repeats") ?? 3) || 3);
const LIMIT = Math.max(0, Number(flag("limit") ?? 0) || 0);
const LANGS = (flag("lang") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
// Same rule as `reasoning` in src/ai.ts.
const effort = (m: string) => (m.startsWith("glm-5.3-flash") ? "low" : "none");

const goldDir = fileURLToPath(new URL("./scoreGold/", import.meta.url));
const langs = (LANGS.length ? LANGS : readdirSync(goldDir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5))).sort();
if (!langs.length) throw new Error(`no gold files in ${goldDir}`);
const sets = langs.map((lang) => {
  const all = z.array(goldItemSchema).parse(JSON.parse(readFileSync(`${goldDir}${lang}.json`, "utf8")));
  const items: GoldItem[] = LIMIT ? LEVELS.flatMap((level) => all.filter((i) => i.level === level).slice(0, LIMIT)) : all;
  return { lang, target: langEn(lang), items };
});
const itemCount = sets.reduce((n, s) => n + s.items.length, 0);
const targets = models.length ? models
  : (await (await fetch(`${BASE}/api/tags`)).json()).models.map((m: { name: string }) => m.name).filter((n: string) => !/embed|ocr/.test(n));

/** Loads a cold model before the first timed call, like warmUp in src/ai.ts. Errors are ignored. */
const warmed = new Set<string>();
async function warm(model: string) {
  if (warmed.has(model)) return;
  warmed.add(model);
  await fetch(`${BASE}/api/generate`, { method: "POST", body: JSON.stringify({ model, keep_alive: "10m" }), signal: AbortSignal.timeout(180_000) })
    .then((r) => r.arrayBuffer()).catch(() => {});
}

type Attempt = { score: TurnScore | null; ms: number; error?: string };

/** One call, sent the way src/ai.ts sends it; a strict parse first, then the loose fallback generate uses. */
async function ask(model: string, system: string, prompt: string, original: string): Promise<Attempt> {
  const t0 = performance.now();
  let score: TurnScore | null = null, error: string | undefined;
  try {
    const r = await fetch(`${BASE}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      body: JSON.stringify({ model, reasoning_effort: effort(model),
        response_format: { type: "json_schema", json_schema: { name: "response", schema: SCHEMA, strict: true } },
        messages: [{ role: "system", content: `${system}\n\nJSON schema of the reply:\n${JSON.stringify(SCHEMA)}` }, { role: "user", content: prompt }] }) });
    if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
    const text: string = (await r.json()).choices?.[0]?.message?.content ?? "";
    const obj = extractJson(text);
    try { score = cleanScore(scoreSchema.parse(obj), original); }
    catch { score = cleanScore(looseScore.parse(obj), original); }
  } catch (e) {
    error = String((e as Error)?.message ?? e).slice(0, 200);
  }
  return { score, ms: Math.round(performance.now() - t0), error };
}

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
const fixed = (v: number | null, d = 1) => (v === null ? "–" : v.toFixed(d));
const table: Record<string, unknown>[] = [], reports: { model: string; metrics: EvalMetrics; verdict: string; rows: ScoreRow[] }[] = [];

for (const model of targets) {
  console.error(`\n${model} (reasoning ${effort(model)})`);
  await warm(model);
  const rows: ScoreRow[] = [];
  let done = 0, failures = 0, firstError = "";
  const total = itemCount * REPEATS;
  for (const set of sets) {
    for (const item of set.items) {
      const system = scoreSystem(set.target, NATIVE, item.goal);
      const prompt = scorePrompt({ text: item.text, target: set.target, native: NATIVE, level: item.level, goal: item.goal });
      for (let k = 0; k < REPEATS; k++) {
        const a = await ask(model, system, prompt, item.text);
        rows.push({ item, score: a.score, ms: a.ms });
        if (!a.score) { failures++; if (!firstError) firstError = a.error ?? "unusable reply"; }
        if (++done % 40 === 0 || done === total) process.stderr.write(`\r  ${done}/${total} calls`);
      }
    }
  }
  process.stderr.write("\n");
  const metrics = metricsOf(rows), verdict = verdictOf(metrics), reasons = verdictReasons(metrics);
  if (failures) console.error(`  ${failures}/${total} unusable replies; first: ${firstError}`);
  console.error(`  ${model}: ${verdict}${reasons.length ? ` — ${reasons.join("; ")}` : " — all thresholds met"}`);
  console.error(`  levels: ${metrics.levels.map((l) => `${l.level} ${l.mean.toFixed(1)} (n=${l.n})`).join(" · ") || "no correct items"}`);

  table.push({
    model, parse: pct(metrics.parseRate),
    "band g/v/f": AXES.map((a) => pct(metrics.bands[a])).join(" / "),
    stability: fixed(metrics.stability), monotonicity: pct(metrics.monotonicity),
    corrections: `${pct(metrics.correctionRate)} (${metrics.exact} exact, ${metrics.near} near)`,
    "median ms": metrics.medianMs === null ? "–" : Math.round(metrics.medianMs), verdict,
  });
  reports.push({ model, metrics, verdict, rows });
  save({ model, metrics, verdict, rows });
}

console.log(`\nGold set: ${itemCount} sentences (${langs.join(", ")}), ${REPEATS} repeats, native ${NATIVE}.`);
console.table(table);
console.log(`Verdict thresholds: parse ≥ ${pct(VERDICT.parse)} · bands ≥ ${pct(VERDICT.bands)} · stability ≤ ${VERDICT.stability} · monotonicity ≥ ${pct(VERDICT.monotonicity)}`);
for (const r of reports) console.log(`${r.model}: ${r.verdict}`);

// Keep the run: the metrics and every call, so a surprising verdict can be inspected without repeating the eval.
// Each model is saved as soon as it finishes, so an interrupted run keeps the models already done.
function save(r: { model: string; metrics: EvalMetrics; verdict: string; rows: ScoreRow[] }) {
  const date = new Date().toISOString(), meta = { date, hardware: hardwareName(), base: BASE, native: NATIVE, repeats: REPEATS, langs, itemCount };
  const stamp = date.slice(0, 16).replace("T", "-").replace(":", "");
  const dir = fileURLToPath(new URL("../eval/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  const file = `${dir}${stamp}-score-${r.model.replace(/[:/]/g, "-")}`;
  writeFileSync(`${file}.json`, JSON.stringify({ meta, model: r.model, metrics: r.metrics, verdict: r.verdict, rows: r.rows }, null, 2));
  console.error(`→ ${file}.json`);
}
