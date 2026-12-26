// Answer judging prompts (DECISIONS C4, F): pure, tested by src/judge.test.ts. The AI calls live in lessons.ts.

/** Unmarked distinctions in the source (pronoun gender/number, formal vs informal you) make every valid reading correct (#266).
 *  Scoped to translations: judge() also grades word tiles, where a reading of the source does not apply. */
export const AMBIGUITY_CLAUSE =
  "Only for a translation whose source sentence leaves a distinction open (for example a gender-neutral pronoun like Persian او or Turkish o, or an unmarked number or formal vs informal you): " +
  "accept any answer that is correct for one valid reading, even if it differs from the expected answer. " +
  "Do not apply this to word-tile or ordering exercises.";

export const judgePrompt = (question: string, expected: string, given: string) =>
  `Exercise: ${question}\nExpected answer: ${expected}\nLearner's answer: ${given}\n` +
  "Mark it correct if it conveys the same meaning and is grammatical — other wording, word order, synonyms or contractions are fine; " +
  "the expected answer is only one example. British and American usage are both correct. " +
  "Capitalization and punctuation (including a missing final period) never make an answer wrong; accept a single-letter typo but mention it. " +
  `${AMBIGUITY_CLAUSE} ` +
  "`feedback`: one short sentence.";

export const appealPrompt = (question: string, expected: string, given: string, reason: string, native: string) =>
  `Exercise: ${question}\nExpected answer: ${expected}\nLearner's answer: ${given}\nThe answer was marked wrong. The learner appeals: ${reason}\n` +
  "Be fair but not a pushover: accept only if the learner's answer is genuinely correct or acceptable for this exercise " +
  "(same meaning, grammatical, natural); reject if it is wrong, off-topic, or the argument is merely persuasive. " +
  `${AMBIGUITY_CLAUSE} ` +
  `\`reason\`: one sentence in ${native} explaining the decision.`;
