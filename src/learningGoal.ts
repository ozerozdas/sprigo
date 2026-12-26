// Learning goal per enrollment (#283): why the learner studies, which shapes turn scoring only (src/turnScore.ts).
// Pure and tested by src/learningGoal.test.ts. Not the weekly XP goals of src/goals.ts.
export type LearningGoal = "general" | "everyday" | "travel" | "work" | "exam";

/** The goals a learner can pick. "general" is the neutral default that keeps the original scoring prompt. */
export const LEARNING_GOALS = ["everyday", "travel", "work", "exam"] as const satisfies readonly LearningGoal[];

export const isLearningGoal = (v: unknown): v is LearningGoal =>
  v === "general" || (typeof v === "string" && (LEARNING_GOALS as readonly string[]).includes(v));
