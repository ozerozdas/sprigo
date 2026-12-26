// Learning goal per enrollment (#283): why the learner studies, which shapes turn scoring only (src/turnScore.ts).
// Pure and tested by src/learningGoal.test.ts. Not the weekly XP goals of src/goals.ts.
export type LearningGoal = "general" | "everyday" | "travel" | "work" | "exam";

/** The goals a learner can pick. "general" is the neutral default that keeps the original scoring prompt. */
export const LEARNING_GOALS = ["everyday", "travel", "work", "exam"] as const satisfies readonly LearningGoal[];

/** Every stored goal value, "general" first; the gold eval schema validates `goal` against this list. */
export const GOALS = ["general", ...LEARNING_GOALS] as const satisfies readonly LearningGoal[];

// Each line works inside the base `corrected` contract in src/turnScore.ts: only real mistakes are fixed, the
// correction keeps the same meaning, length and register and never rewrites a sentence that is acceptable as it is.
const GOAL_LINES: Record<LearningGoal, string> = {
  general: "",
  everyday: "The learner's goal is everyday conversation: intelligibility comes first. Treat small article or inflection slips that do not change the meaning as acceptable: leave them uncorrected and mention at most one gently in the note.",
  travel: "The learner's goal is travel: practical phrases and being understood matter most. Correct only what would block communication or sound impolite; where the sentence is already acceptable, leave it unchanged, and when correcting prefer the natural, polite form of the same sentence.",
  work: "The learner's goal is work: expect a professional register and clear wording. Treat informal wording, slang and register slips as mistakes worth fixing, with a minimal fix to the same sentence.",
  exam: "The learner's goal is an exam: be strict about grammar, spelling and accuracy. Treat every error, however small, as a mistake worth fixing, with a minimal fix to the same sentence.",
};

/** The scoring instruction for a goal; "" for "general", which keeps the original scoring prompt unchanged. */
export const goalSystemLine = (goal: LearningGoal): string => GOAL_LINES[goal] ?? "";
