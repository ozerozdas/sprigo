import { test } from "node:test";
import assert from "node:assert/strict";
import { AMBIGUITY_CLAUSE, appealPrompt, judgePrompt } from "./judge.ts";

test("judge and appeal prompts accept every reading of an unmarked source (#266)", () => {
  const q = "Translate — او دوست من است";
  const judged = judgePrompt(q, "He is my friend.", "She is my friend.");
  const appealed = appealPrompt(q, "He is my friend.", "She is my friend.", "او is gender-neutral.", "Persian (Farsi)");
  for (const p of [judged, appealed]) {
    assert.ok(p.includes(AMBIGUITY_CLAUSE));
    assert.match(p, /gender-neutral pronoun/);
    assert.match(p, /even if it differs from the expected answer/);
    assert.match(p, /Only for a translation whose source sentence leaves a distinction open/);
    assert.match(p, /Do not apply this to word-tile or ordering exercises\./);
  }
  assert.ok(judged.includes(`Exercise: ${q}\nExpected answer: He is my friend.\nLearner's answer: She is my friend.\n`));
  assert.ok(judged.endsWith("`feedback`: one short sentence."));
  assert.ok(appealed.includes("The answer was marked wrong. The learner appeals: او is gender-neutral."));
  assert.ok(appealed.endsWith("`reason`: one sentence in Persian (Farsi) explaining the decision."));
});
