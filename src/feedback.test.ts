import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BODY_MAX, NUDGE_LESSONS, OPTION_MAX, OPTIONS_MAX, QUESTION_MAX, ApiError, cleanBody, doneIds, feedbackProblem, idValue,
  nudgeEligible, pendingSurveys, pickSurvey, refused, surveyCheckOn, surveyList, surveyOf, withDone,
} from "./feedback.ts";

const map = (o: unknown) => JSON.stringify(o);

test("feedbackProblem: empty, at the limit, and one past it", () => {
  assert.equal(feedbackProblem(""), "empty");
  assert.equal(feedbackProblem("  \n\t "), "empty");
  assert.equal(feedbackProblem("a".repeat(BODY_MAX)), null);
  assert.equal(feedbackProblem("a".repeat(BODY_MAX + 1)), "tooLong");
  // The field's own length is what the counter shows; only the sent body is trimmed.
  assert.equal(feedbackProblem(` ${"a".repeat(BODY_MAX)}\n\n`), "tooLong");
  assert.equal(cleanBody("  hello \n\n"), "hello");
  assert.equal(cleanBody("x".repeat(BODY_MAX + 5)).length, BODY_MAX + 5, "trimming does not shorten a long body's middle");
});

test("surveyCheckOn: on by default, off only after the opt-out is stored", () => {
  assert.equal(surveyCheckOn(null), true);
  assert.equal(surveyCheckOn("1"), true);
  assert.equal(surveyCheckOn("0"), false);
});

test("nudgeEligible: after three lessons on Learn, once, with surveys on and nothing else asking", () => {
  const base = { flag: null, lessons: NUDGE_LESSONS, surveyActive: false, route: "learn", surveysOn: true };
  assert.equal(nudgeEligible(base), true);
  assert.equal(nudgeEligible({ ...base, lessons: NUDGE_LESSONS + 4 }), true, "more lessons still eligible until done");
  assert.equal(nudgeEligible({ ...base, flag: "done" }), false, "any action on the device ends it");
  assert.equal(nudgeEligible({ ...base, flag: "" }), false, "only an unset flag qualifies");
  assert.equal(nudgeEligible({ ...base, lessons: NUDGE_LESSONS - 1 }), false);
  assert.equal(nudgeEligible({ ...base, lessons: 0 }), false);
  assert.equal(nudgeEligible({ ...base, surveyActive: true }), false, "never beside a survey");
  assert.equal(nudgeEligible({ ...base, surveysOn: false }), false, "surveys off in Settings also silences it");
  for (const route of ["practice", "league", "profile", "settings", "garden", "shop", ""]) {
    assert.equal(nudgeEligible({ ...base, route }), false, route);
  }
});

test("doneIds and withDone: tolerate junk, stay ordered and capped", () => {
  assert.deepEqual(doneIds(null), []);
  assert.deepEqual(doneIds("not json"), []);
  assert.deepEqual(doneIds('{"a":1}'), []);
  assert.deepEqual(doneIds("[7, \"8\", null, {}]"), ["7", "8"]);
  assert.equal(withDone(null, "3"), '["3"]');
  assert.equal(withDone('["3"]', "3"), '["3"]', "no duplicate");
  assert.equal(withDone('["1","2"]', "3"), '["1","2","3"]');
  const full = JSON.stringify(Array.from({ length: 50 }, (_, i) => String(i)));
  assert.deepEqual(doneIds(withDone(full, "50")).length, 50, "capped");
  assert.equal(doneIds(withDone(full, "50")).at(-1), "50", "newest kept");
});

test("surveyOf: locale maps from JSON text or objects, en as the fallback", () => {
  const raw = {
    id: 4,
    question_json: map({ en: "How is it going?", tr: "Nasıl gidiyor?", de: "Wie läuft es?" }),
    options_json: map({ en: ["Great", "Fine", "Rough"], tr: ["Harika", "İyi", "Zor"] }),
    allow_comment: 1,
  };
  assert.deepEqual(surveyOf(raw, "tr"), {
    id: "4", question: "Nasıl gidiyor?", options: ["Harika", "İyi", "Zor"], optionKeys: ["Great", "Fine", "Rough"], allowComment: true,
  });
  assert.deepEqual(surveyOf(raw, "tr-TR"), surveyOf(raw, "tr"), "base tag");
  assert.deepEqual(surveyOf(raw, "ru"), {
    id: "4", question: "How is it going?", options: ["Great", "Fine", "Rough"], optionKeys: ["Great", "Fine", "Rough"], allowComment: true,
  }, "en fallback");
  assert.deepEqual(surveyOf({ ...raw, allow_comment: false }, "en")!.allowComment, false);
  assert.deepEqual(surveyOf({ ...raw, allow_comment: "1" }, "en")!.allowComment, true);
  // Parsed columns (a proxy that decodes JSON) and a bare question string.
  const parsed = { id: "s1", question_json: { en: "Question?" }, options_json: ["One", "Two"], allow_comment: true };
  assert.deepEqual(surveyOf(parsed, "en"), {
    id: "s1", question: "Question?", options: ["One", "Two"], optionKeys: ["One", "Two"], allowComment: true,
  });
});

test("optionKeys: the en label at each index, whatever the learner sees", () => {
  const row = (options: unknown) => ({ id: 1, question_json: map({ en: "Q?" }), options_json: options });
  // Drawn in Turkish, answered in English: the server validates the en text.
  assert.deepEqual(surveyOf(row(map({ en: ["Yes", "No"], tr: ["Evet", "Hayır"] })), "tr")!.optionKeys, ["Yes", "No"]);
  // No en column at all: the drawn label is the only key there is.
  assert.deepEqual(surveyOf(row(map({ tr: ["Evet", "Hayır"] })), "tr")!.optionKeys, ["Evet", "Hayır"]);
  // A short en list falls back per index instead of shifting the mapping.
  assert.deepEqual(surveyOf(row(map({ en: ["Yes"], tr: ["Evet", "Hayır"] })), "tr")!.optionKeys, ["Yes", "Hayır"]);
});

test("surveyOf: a broken row is skipped, never drawn half", () => {
  const ok = { id: 1, question_json: map({ en: "Q?" }), options_json: map({ en: ["A", "B"] }) };
  assert.equal(surveyOf({ ...ok, id: undefined }, "en"), null);
  assert.equal(surveyOf({ ...ok, question_json: map({ tr: "Soru?" }) }, "en")!.question, "Soru?", "falls back to the only text");
  assert.equal(surveyOf({ ...ok, question_json: "" }, "en"), null);
  assert.equal(surveyOf({ ...ok, options_json: map({ en: ["only one"] }) }, "en"), null, "needs two options");
  assert.equal(surveyOf({ ...ok, options_json: "oops" }, "en"), null);
  assert.deepEqual(surveyOf({ ...ok, options_json: map({ en: [" A ", "", "B"] }) }, "en")!.options, ["A", "B"], "blank options dropped");
});

test("surveyOf: oversized server text drops the survey instead of drawing it", () => {
  const row = (question: string, options: string[]) => ({ id: 1, question_json: map({ en: question }), options_json: map({ en: options }) });
  assert.ok(surveyOf(row("q".repeat(QUESTION_MAX), ["A", "B"]), "en"), "at the caps");
  assert.equal(surveyOf(row("q".repeat(QUESTION_MAX + 1), ["A", "B"]), "en"), null);
  assert.ok(surveyOf(row("Q?", Array.from({ length: OPTIONS_MAX }, (_, i) => `O${i}`)), "en"), "ten options");
  assert.equal(surveyOf(row("Q?", Array.from({ length: OPTIONS_MAX + 1 }, (_, i) => `O${i}`)), "en"), null);
  assert.ok(surveyOf(row("Q?", ["A", "b".repeat(OPTION_MAX)]), "en"), "an option at the cap");
  assert.equal(surveyOf(row("Q?", ["A", "b".repeat(OPTION_MAX + 1)]), "en"), null);
});

test("refused: a 4xx is the server refusing, a 5xx or a network failure is not", () => {
  assert.equal(refused(new ApiError("/api/feedback", 400)), true);
  assert.equal(refused(new ApiError("/api/feedback", 413)), true);
  assert.equal(refused(new ApiError("/api/feedback", 500)), false);
  assert.equal(refused(new TypeError("Failed to fetch")), false);
  assert.equal(refused(new Error("boom")), false);
});

test("pickSurvey: the first survey this device has not answered", () => {
  const rows = [
    { id: 1, question_json: map({ en: "First" }), options_json: map({ en: ["A", "B"] }) },
    { id: 2, question_json: map({ en: "Second" }), options_json: map({ en: ["A", "B"] }) },
  ];
  assert.equal(pickSurvey(rows, [], "en")!.question, "First");
  assert.equal(pickSurvey(rows, ["1"], "en")!.question, "Second");
  assert.equal(pickSurvey(rows, ["1", "2"], "en"), null);
  const incomplete = [{ id: 3 }, { id: 4, question_json: map({ en: "Q" }), options_json: map({ en: ["A", "B"] }) }];
  assert.equal(pickSurvey(incomplete, [], "en")!.id, "4", "an incomplete row does not hide the next one");
});

test("surveyList: both envelopes accepted, junk ignored", () => {
  const row = { id: 1 };
  assert.deepEqual(surveyList({ data: [row] }), [row]);
  assert.deepEqual(surveyList([row]), [row]);
  assert.deepEqual(surveyList({ data: "nope" }), []);
  assert.deepEqual(surveyList(null), []);
  assert.deepEqual(surveyList([row, null, 7]), [row]);
});

test("idValue: the integer key when it is one", () => {
  assert.equal(idValue("12"), 12);
  assert.equal(idValue("abc"), "abc");
  assert.equal(idValue("01a"), "01a");
});

test("pendingSurveys: every unanswered survey, in order, without duplicates", () => {
  const row = (id: number) => ({ id, question_json: JSON.stringify({ en: `Q${id}` }), options_json: JSON.stringify({ en: ["A", "B"] }) });
  const rows = [row(1), row(2), row(2), row(3)];
  assert.deepEqual(pendingSurveys(rows, [], "en").map((s) => s.id), ["1", "2", "3"]);
  assert.deepEqual(pendingSurveys(rows, ["2"], "en").map((s) => s.id), ["1", "3"]);
  assert.deepEqual(pendingSurveys(rows, ["1", "2", "3"], "en"), []);
});
