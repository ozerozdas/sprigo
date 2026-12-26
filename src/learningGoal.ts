// Learning goal per enrollment (#283): why the learner studies, which shapes turn scoring only (src/turnScore.ts).
// Pure and tested by src/learningGoal.test.ts. Not the weekly XP goals of src/goals.ts.
export type LearningGoal = "general" | "everyday" | "travel" | "work" | "exam";

/** The goals a learner can pick. "general" is the neutral default that keeps the original scoring prompt. */
export const LEARNING_GOALS = ["everyday", "travel", "work", "exam"] as const satisfies readonly LearningGoal[];

/** Every stored goal value, "general" first; the gold eval schema validates `goal` against this list. */
export const GOALS = ["general", ...LEARNING_GOALS] as const satisfies readonly LearningGoal[];

export const isLearningGoal = (v: unknown): v is LearningGoal =>
  v === "general" || (typeof v === "string" && (LEARNING_GOALS as readonly string[]).includes(v));

const GOAL_LINES: Record<LearningGoal, string> = {
  general: "",
  everyday: "The learner's goal is everyday conversation: intelligibility comes first. Leave errors that do not hurt meaning (small article, inflection or register slips) uncorrected; mention at most one gently in the note.",
  travel: "The learner's goal is travel: practical phrases and being understood matter most. Correct what would block communication or sound impolite, and prefer useful set phrases and polite forms.",
  work: "The learner's goal is work: expect a professional register, clear wording and formal address. Correct informal wording, slang and register slips strictly.",
  exam: "The learner's goal is an exam: be strict about grammar, spelling and accuracy. Correct every error, however small.",
};

/** The scoring instruction for a goal; "" for "general", which keeps the original scoring prompt unchanged. */
export const goalSystemLine = (goal: LearningGoal): string => GOAL_LINES[goal] ?? "";
