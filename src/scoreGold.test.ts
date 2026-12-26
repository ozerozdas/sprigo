// Guardrails for the hand-written gold set in scripts/scoreGold/: shape, level coverage and the correct/incorrect mix.
// Run: pnpm test. Adding a language is fine; every file must still pass the same contract.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { goldItemSchema, isCorrectItem, LEVELS, type GoldItem } from "./scoreMetrics.ts";

const dir = new URL("../scripts/scoreGold/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();

const load = (file: string): GoldItem[] => {
  const raw: unknown = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  assert.ok(Array.isArray(raw), `${file}: an array of items`);
  return raw.map((item, i) => {
    const parsed = goldItemSchema.safeParse(item);
    assert.ok(parsed.success, `${file}[${i}]: ${parsed.error?.message}`);
    return parsed.data;
  });
};

test("the gold set has English and Spanish", () => {
  assert.ok(files.includes("en.json"), "English gold set");
  assert.ok(files.includes("es.json"), "Spanish gold set");
});

for (const file of files) {
  test(`${file}: every CEFR level has enough items and both kinds`, () => {
    const items = load(file);
    for (const level of LEVELS) {
      const at = items.filter((i) => i.level === level);
      assert.ok(at.length >= 25, `${level}: ${at.length} items (want 25+)`);
      const correct = at.filter(isCorrectItem).length;
      assert.ok(correct >= 10, `${level}: ${correct} correct items (want 10+)`);
      assert.ok(at.length - correct >= 10, `${level}: ${at.length - correct} incorrect items (want 10+)`);
    }
  });

  test(`${file}: no duplicate sentences within a goal, and every correction differs or repeats the text exactly`, () => {
    const items = load(file);
    assert.equal(new Set(items.map((i) => `${i.goal ?? ""}|${i.text}`)).size, items.length, "duplicate text");
    for (const i of items) {
      // A correct item repeats the sentence; an incorrect one must actually change something.
      if (!isCorrectItem(i)) assert.notEqual(i.text.trim(), i.corrected.trim(), i.text);
    }
  });

  test(`${file}: has per-goal pairs — the same sentence, a different goal, a different correction`, () => {
    const items = load(file);
    const paired = items.filter((a) => items.some((b) =>
      b.text === a.text && a.goal && b.goal && a.goal !== b.goal && a.corrected.trim() !== b.corrected.trim()));
    assert.ok(paired.length >= 2, `no per-goal pair found (${paired.length} paired items)`);
  });
}
