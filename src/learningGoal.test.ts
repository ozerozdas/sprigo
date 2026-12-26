// Learning goal per enrollment (#283): the goal list and the scoring line each goal adds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { GOALS, LEARNING_GOALS, goalSystemLine } from "./learningGoal.ts";

test("the four selectable goals plus the neutral general make up the stored values", () => {
  assert.deepEqual([...LEARNING_GOALS], ["everyday", "travel", "work", "exam"]);
  assert.deepEqual([...GOALS], ["general", "everyday", "travel", "work", "exam"]);
});

test("general has no scoring line; each goal has its own single-line instruction", () => {
  assert.equal(goalSystemLine("general"), "");
  const lines = LEARNING_GOALS.map((g) => goalSystemLine(g));
  for (const [i, line] of lines.entries()) {
    assert.ok(line.length > 20, LEARNING_GOALS[i]);
    assert.equal(line.includes("\n"), false, "one line");
  }
  assert.equal(new Set(lines).size, lines.length, "each goal reads differently");
  assert.match(goalSystemLine("everyday"), /intelligib/i);
  assert.match(goalSystemLine("everyday"), /uncorrected/i);
  assert.match(goalSystemLine("travel"), /polite/i);
  assert.match(goalSystemLine("travel"), /unchanged/i);
  assert.match(goalSystemLine("work"), /register/i);
  assert.match(goalSystemLine("work"), /minimal fix/i);
  assert.match(goalSystemLine("exam"), /every error/i);
  assert.match(goalSystemLine("exam"), /minimal fix/i);
});

test("each goal line stays inside the base correction contract: minimal fixes, no rewriting", () => {
  for (const goal of LEARNING_GOALS) {
    const line = goalSystemLine(goal);
    assert.match(line, /(minimal fix|leave (them|it) uncorrected|leave it unchanged)/i, goal);
    assert.doesNotMatch(line, /rewrite|rephrase|set phrases|strictly/i, `${goal} asks for more than a minimal fix`);
  }
});
