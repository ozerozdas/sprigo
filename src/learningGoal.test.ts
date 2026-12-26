// Learning goal per enrollment (#283): the goal list, validation and the scoring line each goal adds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LEARNING_GOALS, goalSystemLine, isLearningGoal } from "./learningGoal.ts";

test("the four selectable goals are valid, general is valid too, anything else is not", () => {
  assert.deepEqual([...LEARNING_GOALS], ["everyday", "travel", "work", "exam"]);
  for (const g of [...LEARNING_GOALS, "general"]) assert.equal(isLearningGoal(g), true, g);
  for (const v of ["", "General", "business", null, undefined, 1, {}]) assert.equal(isLearningGoal(v), false, String(v));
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
  assert.match(goalSystemLine("travel"), /polite/i);
  assert.match(goalSystemLine("work"), /register/i);
  assert.match(goalSystemLine("exam"), /every error/i);
});
