// Run: pnpm test  (node --test, native TS type stripping)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bandOf, BANDS, correctionMatch, editDistance, isCorrectItem, itemKey, levelMeans, mean, median, metricsOf, monotonicity,
  NEAR, rate, stddev, verdictOf, verdictReasons, VERDICT, type EvalMetrics, type GoldItem, type ScoreRow,
} from "./scoreMetrics.ts";
import type { TurnScore } from "./turnScore.ts";

const correct: GoldItem = { level: "A1", text: "I am fine.", corrected: "I am fine.", bands: { grammar: "high", vocab: "high", fluency: "high" } };
const wrong: GoldItem = { level: "A2", text: "I has a dog.", corrected: "I have a dog.", bands: { grammar: "mid", vocab: "high", fluency: "mid" } };
const score = (grammar: number, vocab: number, fluency: number, corrected = ""): TurnScore => ({ grammar, vocab, fluency, corrected, note: "" });

test("a score on a band boundary belongs to the higher band", () => {
  assert.equal(bandOf(0), "low");
  assert.equal(bandOf(49), "low");
  assert.equal(bandOf(50), "mid");
  assert.equal(bandOf(74), "mid");
  assert.equal(bandOf(75), "high");
  assert.equal(bandOf(100), "high");
  assert.deepEqual(BANDS, ["low", "mid", "high"]);
});

test("corrections: exact, near after normalising or one typo, otherwise miss", () => {
  assert.equal(correctionMatch("I have a dog.", "I have a dog."), "exact");
  assert.equal(correctionMatch("  I have a dog.  ", "I have a dog."), "exact");
  assert.equal(correctionMatch("i have a dog", "I have a dog."), "near");
  assert.equal(correctionMatch("I have a dogg.", "I have a dog."), "near");
  assert.equal(correctionMatch("I have a cat.", "I have a dog."), "miss");
  assert.equal(correctionMatch("", "I have a dog."), "miss");
  assert.equal(editDistance("kitten", "sitting"), 3);
  assert.equal(editDistance("", "abc"), 3);
  assert.equal(editDistance("abc", ""), 3);
  assert.equal(NEAR, 0.1);
});

test("averages, spreads and medians ignore missing data", () => {
  assert.equal(mean([]), null);
  assert.equal(mean([1, 2, 3]), 2);
  assert.equal(stddev([80]), null);
  assert.equal(stddev([80, 80]), 0);
  assert.ok(Math.abs(stddev([70, 90])! - 10) < 1e-9);
  assert.equal(median([]), null);
  assert.equal(median([3]), 3);
  assert.equal(median([400, 100, 300, 200]), 250);
  assert.equal(rate(0, 0), null);
  assert.equal(rate(3, 4), 0.75);
});

test("a correct gold item is one whose correction is the sentence itself", () => {
  assert.equal(isCorrectItem(correct), true);
  assert.equal(isCorrectItem(wrong), false);
  assert.equal(isCorrectItem({ text: " Hola. ", corrected: "Hola." }), true);
  assert.equal(itemKey(correct), "A1|I am fine.");
});

test("the same sentence under two goals is two gold items, not one item's repeats", () => {
  const everyday: GoldItem = { ...correct, goal: "everyday" };
  const exam: GoldItem = { ...correct, goal: "exam" };
  assert.equal(itemKey(everyday), "A1|everyday|I am fine.");
  assert.notEqual(itemKey(everyday), itemKey(exam));
  assert.notEqual(itemKey(everyday), itemKey(correct));
});

test("level means keep CEFR order and drop empty levels", () => {
  assert.deepEqual(levelMeans([{ level: "B1", score: 80 }, { level: "A1", score: 60 }, { level: "A1", score: 70 }]),
    [{ level: "A1", n: 2, mean: 65 }, { level: "B1", n: 1, mean: 80 }]);
});

test("monotonicity counts adjacent pairs that do not fall, within the noise tolerance", () => {
  assert.equal(monotonicity([{ level: "A1", n: 5, mean: 60 }, { level: "A2", n: 5, mean: 64 }, { level: "B1", n: 5, mean: 63 }]), 1);
  assert.equal(monotonicity([{ level: "A1", n: 5, mean: 70 }, { level: "A2", n: 5, mean: 60 }]), 0);
  // A level with too few calls cannot shape the number, and one level alone cannot have a trend.
  assert.equal(monotonicity([{ level: "A1", n: 1, mean: 90 }, { level: "A2", n: 5, mean: 50 }]), null);
  assert.equal(monotonicity([{ level: "A1", n: 5, mean: 50 }]), null);
  assert.equal(monotonicity([]), null);
});

test("metricsOf combines parse rate, bands, stability, corrections, latency and levels", () => {
  const rows: ScoreRow[] = [
    { item: correct, score: score(90, 85, 90), ms: 100 },
    { item: correct, score: score(80, 80, 80), ms: 200 },
    { item: wrong, score: score(60, 80, 65, "I have a dog."), ms: 300 },
    { item: wrong, score: null, ms: 400 }, // an unusable reply still counts against every rate
  ];
  const m = metricsOf(rows);
  assert.equal(m.calls, 4);
  assert.equal(m.parsed, 3);
  assert.equal(m.parseRate, 0.75);
  assert.deepEqual(m.bands, { grammar: 0.75, vocab: 0.75, fluency: 0.75 });
  assert.ok(Math.abs(m.stability! - 25 / 6) < 1e-9, String(m.stability)); // one item has two scores: 80 vs 88⅓
  assert.equal(m.monotonicity, null); // only A1 has correct items, so no pair
  assert.deepEqual({ exact: m.exact, near: m.near, miss: m.miss }, { exact: 3, near: 0, miss: 1 });
  assert.equal(m.correctionRate, 0.75);
  assert.equal(m.medianMs, 250);
  assert.equal(m.levels.length, 1);
  assert.equal(m.levels[0].level, "A1");
  assert.equal(m.levels[0].n, 2);
  assert.ok(Math.abs(m.levels[0].mean - 505 / 6) < 1e-9);
});

test("an empty run is not a passing run", () => {
  const m = metricsOf([]);
  assert.equal(m.parseRate, null);
  assert.equal(m.stability, null);
  assert.equal(m.medianMs, null);
  assert.equal(verdictOf(m), "labels");
});

const passing: EvalMetrics = {
  calls: 10, parsed: 10, parseRate: 1,
  bands: { grammar: 0.8, vocab: 0.7, fluency: 0.7 },
  stability: 5, monotonicity: 1, exact: 5, near: 3, miss: 2, correctionRate: 0.8, medianMs: 900, levels: [],
};

test("the verdict needs every threshold: parse, bands, stability and monotonicity", () => {
  assert.equal(verdictOf(passing), "numbers");
  assert.equal(verdictOf({ ...passing, monotonicity: null }), "numbers"); // too little data does not block
  assert.equal(verdictOf({ ...passing, parseRate: VERDICT.parse - 0.01 }), "labels");
  assert.equal(verdictOf({ ...passing, bands: { grammar: 0.5, vocab: 0.5, fluency: 0.5 } }), "labels");
  assert.equal(verdictOf({ ...passing, stability: VERDICT.stability + 0.1 }), "labels");
  assert.equal(verdictOf({ ...passing, monotonicity: VERDICT.monotonicity - 0.01 }), "labels");
});

test("the verdict reasons name the failing measures", () => {
  assert.deepEqual(verdictReasons(passing), []);
  const reasons = verdictReasons({ ...passing, parseRate: 0.5, stability: 20 });
  assert.equal(reasons.length, 2);
  assert.ok(reasons[0].startsWith("parse 50%"));
  assert.ok(reasons[1].startsWith("stability 20.0"));
});
