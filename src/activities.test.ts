import { test } from "node:test";
import assert from "node:assert/strict";
import { MATCH_START, REGISTRY, faLetters, givesAway, hasArabicInPersian, hideAnswer, matchesAnswer, persianItem, persianText, pickMatch, plannedActivities, lessonSchema, checkPrompt, rejected, sameWords, solvePrompt, toItems, translationFor, validTranslation, isEchoCorrection, speechMisses, type Item } from "./activities.ts";

test("answer check ignores case, punctuation and curly quotes; accepts variants", () => {
  const item = { answer: "I'm fine, thank you.", accepted: ["I am fine, thanks"] };
  assert.ok(matchesAnswer("im fine thank you", item) === false); // apostrophe is meaningful
  assert.ok(matchesAnswer("i’m FINE thank you!", item));
  assert.ok(matchesAnswer("I am fine thanks", item));
  assert.ok(!matchesAnswer("I'm fine", item));
});

test("lesson plan skips v1-unsupported types, applies default count, validates and maps output", () => {
  const acts = plannedActivities([{ type: "video_call" }, { type: "word_select", count: 1 }, { type: "match" }]);
  assert.deepEqual(acts.map((a) => [a.key, a.type, a.count]), [["a0", "word_select", 1], ["a1", "match", 2]]);
  const out = lessonSchema(acts).parse({
    a0: [{ prompt: "Hello?", options: ["Merhaba", "Hoşça kal", "Evet", "Hayır"], answer_index: 0 }],
    a1: [{ pairs: [{ target: "hi", native: "selam" }, { target: "bye", native: "güle güle" }, { target: "yes", native: "evet" }] }],
  });
  const items = toItems(acts, out as any, ["en", "tr"]);
  assert.equal(items.length, 2);
  assert.ok(items[0].kind === "choice" && items[0].options[items[0].answer] === "Merhaba");
  assert.throws(() => lessonSchema(acts).parse({ a0: [{ prompt: "x", options: ["a", "b", "c"], answer_index: 7 }], a1: [] }));
  // Out-of-range index slips past the schema when options < 4: toItems drops it instead of crashing.
  assert.equal(toItems(acts, { a0: [{ prompt: "x", options: ["a", "b", "c"], answer_index: 3 }], a1: [] }, ["en", "tr"]).length, 0);
});

test("translate guide asks for every valid reading when the source leaves a distinction unmarked (#266)", () => {
  const guide = REGISTRY.translate!.guide;
  assert.match(guide, /gender or number/);
  assert.match(guide, /Persian او or Turkish o/);
  assert.match(guide, /formal vs informal you/);
  assert.match(guide, /every valid reading is correct: list each in `accepted_answers`, or make the source unambiguous/);
});

test("an item with a letter from an alphabet neither language uses is dropped", () => {
  const acts = plannedActivities([{ type: "translate", count: 3 }]);
  const item = (answer: string, prompt = "Translate") => ({ prompt, source_sentence: "In ten minutes.", answer, accepted_answers: [] });
  const kept = (items: object[], langs: string[]) => toItems(acts, { a0: items }, langs).length;
  assert.equal(kept([item("Tíz perccel後に."), item("Az emiatt késett."), item("Az емiatt késett.")], ["hu", "en"]), 1);
  assert.equal(kept([item("Tíz perc múlva.", "Переведите"), item("Tíz perc múlva.", "翻訳してください")], ["hu", "ru"]), 1);
  assert.equal(kept([item("Tíz perc múlva.", "次の文を翻訳してください")], ["hu", "ja"]), 1);
});

test("the second look checks every exercise with its answer, and solves choice questions without the key", () => {
  const items: Item[] = [
    { kind: "learn", phrase: "Örülök!", translation: "Miło mi!", note: "Przy poznaniu kogoś." },
    { kind: "choice", prompt: "Wybierz:", context: "Köszönöm, ___ vagyok.", big: false, listen: "", options: ["enél", "jól", "hogy"], answer: 0 },
    { kind: "bank", prompt: "Miło mi", answer: ["Örülök", "nek"], bank: ["hogy", "nek", "Örülök", "vagyok"] },
  ];
  const c = { course: { name: "Hungarian" }, level: "A1", native: "pl", step: { title: "Introduce Yourself" } } as Parameters<typeof checkPrompt>[0];
  const check = checkPrompt(c, items, "Anna Budapesten lakik.");
  assert.match(check, /^Step: Introduce Yourself\nSome questions are about this text: Anna Budapesten lakik\./);
  assert.match(check, /\n1\. Teaches: Örülök! = Miło mi!/);
  assert.match(check, /\n2\. Wybierz: Köszönöm, ___ vagyok\. Options: enél \(correct\) \| jól \| hogy$/m);
  assert.match(check, /\n3\. Build from word tiles: Miło mi Answer: Örülök nek \(wrong tiles: hogy, vagyok\)$/);
  assert.doesNotMatch(checkPrompt(c, items), /about this text/);
  const solve = solvePrompt(c, items);
  assert.match(solve, /\nQuestion 2: Wybierz: Köszönöm, ___ vagyok\.\n  1\) enél\n  2\) jól\n  3\) hogy$/);
  assert.doesNotMatch(solve, /correct\)|Question [13]/);
  assert.equal(solvePrompt(c, [items[0], items[2]]), "");
});

test("the second look keeps a translate item that lists several correct readings (#266)", () => {
  const c = { course: { name: "English" }, level: "A1", native: "fa", step: { title: "Introduce Yourself" } } as Parameters<typeof checkPrompt>[0];
  const item: Item = { kind: "input", prompt: "Translate", context: "او دوست من است.", listen: "", answer: "He is my friend.", accepted: ["She is my friend."] };
  const check = checkPrompt(c, [item]);
  assert.match(check, /\n1\. Translate او دوست من است\. Answer: He is my friend\. \/ She is my friend\.$/m);
  assert.ok(check.includes("\nA translate item may legitimately list several correct readings in its answers (e.g. he/she for an unmarked pronoun): they are all right, and that alone is not \"another option also fits\".\n"));
});

test("an exercise is rejected when its check fails or its right options are not just its key", () => {
  const q = (answer: number): Item => ({ kind: "choice", prompt: "?", context: "", big: false, listen: "", options: ["a", "b", "c"], answer });
  const items: Item[] = [q(0), q(1), q(2), { kind: "speak", phrase: "Jó napot!", translation: "Dzień dobry!" }, q(0)];
  const ok = (exercise: number, fine = true) => ({ exercise, check: "", ok: fine });
  const right = (question: number, ...r: number[]) => ({ question, reasoning: "", right: r });
  assert.deepEqual([...rejected(items, { checks: [ok(1), ok(4, false)] }, null)], [3]);
  assert.deepEqual([...rejected(items, null, { answers: [right(1, 1), right(2, 1, 2), right(3, 1), right(4, 1), right(5)] })].sort(), [1, 2, 4]);
  assert.equal(rejected(items, null, null).size, 0);
});

test("listening practice picks the weakest words with 4 distinct options", async () => {
  const { listenItems } = await import("./activities.ts");
  const words = ["a", "b", "c", "d", "e"].map((w, i) => ({ word: w, translation: w.toUpperCase(), strength: i }));
  assert.deepEqual(listenItems(words.slice(0, 3), "?"), []);
  const items = listenItems(words, "?", 2);
  assert.deepEqual(items.map((i) => i.kind === "choice" && i.listen).sort(), ["a", "b"]);
  for (const it of items) {
    assert.ok(it.kind === "choice");
    assert.equal(new Set(it.options).size, 4);
    assert.equal(it.options[it.answer], it.listen);
  }
});

test("recent mistakes reach the lesson prompt as one line each", async () => {
  const { mistakeLine, lessonPrompt } = await import("./activities.ts");
  assert.equal(mistakeLine({ kind: "choice", prompt: "Hi?", context: "", big: false, listen: "", options: ["a", "b"], answer: 1 }), "Hi? → b");
  assert.equal(mistakeLine({ kind: "bank", prompt: "p", answer: ["I", "am"], bank: [] }), "p → I am");
  assert.equal(mistakeLine({ kind: "match", pairs: [] }), null);
  const c = { unitTitle: "U", step: { title: "S", vocabulary: [], grammar: [] } } as any;
  assert.ok(lessonPrompt(c, [], ["Hi? → b"]).includes("- Hi? → b"));
  assert.ok(!lessonPrompt(c, []).includes("got these wrong"));
});

test("what is known about the learner reaches the lesson prompt only when there is some", async () => {
  const { lessonPrompt } = await import("./activities.ts");
  const c = { unitTitle: "U", step: { title: "S", vocabulary: [], grammar: [] } } as any;
  assert.ok(lessonPrompt(c, [], [], ["Prefers DC to Marvel."]).includes("About the learner: Prefers DC to Marvel."));
  assert.ok(!lessonPrompt(c, []).includes("About the learner"));
});

test("word rush boards have 5 pairs and need 5 words", async () => {
  const { madnessItems } = await import("./activities.ts");
  const words = Array.from({ length: 12 }, (_, i) => ({ word: `w${i}`, translation: `t${i}`, strength: 1 }));
  const items = madnessItems(words, 3);
  assert.equal(items.length, 3);
  for (const it of items) assert.ok(it.kind === "match" && new Set(it.pairs.map((p) => p[0])).size === 5 && it.pairs.every(([w, t]) => t === w.replace("w", "t")));
  assert.equal(madnessItems(words.slice(0, 4)).length, 0);
  // Repeated translations stay on the board: matching by index makes both words winnable (#269).
  const dup = [...words.slice(0, 4), { word: "w0b", translation: "t0", strength: 1 }];
  const board = madnessItems(dup, 1)[0];
  assert.ok(board.kind === "match");
  assert.equal(board.pairs.length, 5);
  assert.deepEqual(new Set(board.pairs.map((p) => p[0])), new Set(dup.map((w) => w.word)));
});

test("speaking check forgives order, case and punctuation but not missing words", async () => {
  const { speechScore, SPEECH_PASS } = await import("./activities.ts");
  assert.equal(speechScore("Nice to meet you!", " nice to meet you."), 1);
  assert.ok(speechScore("I'm fine, thank you.", "I'm fine thank you") >= SPEECH_PASS);
  assert.ok(speechScore("Good morning, how are you?", "good morning") < SPEECH_PASS);
  assert.equal(speechScore("thank thank", "thank"), 0.5, "each heard word counts once");
});

test("speaking check names the words it didn't catch", async () => {
  const { speechMisses } = await import("./activities.ts");
  assert.deepEqual(speechMisses("Good morning, how are you?", "good morning"), ["how", "are", "you"]);
  assert.deepEqual(speechMisses("I'm fine, thank you.", "you thank fine I'm"), []);
  assert.deepEqual(speechMisses("thank thank", "thank"), ["thank"]);
  assert.deepEqual(speechMisses("Hello!", ""), ["hello"]);
  assert.deepEqual(speechMisses("Jó napot kívánok!", "Jónapot kívánok."), [], "words the transcript joined still count");
  assert.deepEqual(speechMisses("Jó napot kívánok!", "Jónapot."), ["kívánok"]);
  assert.deepEqual(speechMisses("Guten Tag", "gutentag morgen"), []);
});

test("Turkish İ/I match their lowercase forms, ı and i stay different (#96)", async () => {
  const { speechMisses, normalize } = await import("./activities.ts");
  assert.deepEqual(speechMisses("İstanbul'da", "istanbul'da", "tr"), []);
  assert.deepEqual(speechMisses("İstanbul'da", "istanbul'da"), [], "no locale: the stray dot is dropped");
  assert.ok(matchesAnswer("ışık", { answer: "Işık", accepted: [] }, "tr"));
  assert.ok(matchesAnswer("iyi", { answer: "İyi", accepted: [] }, "tr"));
  assert.ok(!matchesAnswer("isik", { answer: "Işık", accepted: [] }, "tr"), "ı vs i is a real mistake");
  assert.ok(matchesAnswer("i like it", { answer: "I like it", accepted: [] }, "en"), "English I is still i");
  assert.equal(normalize("Işık", "en"), "işık");
});

test("Persian: Arabic letter shapes, tatweel, ZWNJ and harakat match the plain spelling (#235)", () => {
  const fa = { answer: "میروم", accepted: [] };
  assert.ok(matchesAnswer("میروم", fa, "fa"), "ZWNJ is not part of the word");
  assert.ok(!matchesAnswer("می روم", fa, "fa"), "a space is a word break, not a ZWNJ");
  assert.ok(matchesAnswer("كتاب", { answer: "کتاب", accepted: [] }, "fa"), "Arabic kaf");
  assert.ok(matchesAnswer("مصطفى", { answer: "مصطفی", accepted: [] }, "fa"), "Arabic alef maqsura / yeh");
  assert.ok(matchesAnswer("کــتاب", { answer: "کتاب", accepted: [] }, "fa"), "tatweel");
  assert.ok(matchesAnswer("کِتاب", { answer: "کتاب", accepted: [] }, "fa"), "harakat");
  assert.ok(matchesAnswer("کِتَاب", { answer: "کتاب", accepted: [] }, "fa"), "all harakat");
  assert.ok(!matchesAnswer("کتوب", { answer: "کتاب", accepted: [] }, "fa"), "a real vowel mistake still fails");
  assert.ok(!matchesAnswer("كتاب", { answer: "کتاب", accepted: [] }), "without the language, the letters stay different");
});

test("Persian model output: Arabic yeh/kaf become Persian, ZWNJ and harakat stay for display (#235)", () => {
  assert.equal(faLetters("كتاب"), "کتاب");
  assert.equal(faLetters("مصطفى"), "مصطفی");
  assert.equal(faLetters("مي‌روم"), "می‌روم");
  assert.equal(faLetters("كِتاب"), "کِتاب");
});

test("clearly Arabic text in a Persian field is detected, shared loanwords and Persian are not (#235)", () => {
  for (const arabic of ["هذا كتاب جديد", "هذه فتاة", "المدرسة جميلة", "الذي تفعله", "هو في البيت", "فِي البيت"])
    assert.ok(hasArabicInPersian(arabic), arabic);
  for (const persian of ["این یک کتاب جدید است", "کتاب، معلم، سلام و ممنون", "می‌روم خانه", "حال شما چطور است؟",
    "هیچ", "فی‌الواقع", "فی‌مابین", "انشاالله", "علی‌رغم", "ماشاءالله"])
    assert.ok(!hasArabicInPersian(persian), persian);
});

test("persianText folds Persian look-alikes, leaves other languages alone and rejects Arabic (#235)", () => {
  assert.equal(persianText("كتاب مصطفى", ["fa", "en"]), "کتاب مصطفی");
  assert.equal(persianText("هذا كتاب", ["fa", "en"]), null);
  assert.equal(persianText("Hello", ["en", "fa"]), "Hello");
  assert.equal(persianText("Hello", ["en", "tr"]), "Hello");
  assert.equal(persianText("كتاب", ["en", "tr"]), "كتاب");
  assert.deepEqual(persianItem({ phrase: "كتاب", note: "کتاب" }, ["en", "fa"]), { phrase: "کتاب", note: "کتاب" });
  assert.equal(persianItem({ phrase: "هذا كتاب" }, ["en", "fa"]), null);
});

test("Persian lesson items drop Arabic text and normalize Arabic letter shapes (#235)", () => {
  const acts = plannedActivities([{ type: "learn", count: 6 }, { type: "translate", count: 1 }]);
  const learn = (phrase: string, translation: string, note: string) => ({ phrase, translation, note });
  const fa = toItems(acts, {
    a0: [
      learn("كتاب", "book", "A book."), learn("هذه كتاب", "This is a book.", "Arabic."), learn("مدرسة", "school", "A school."),
      learn("سلام", "hello", "A greeting."), learn("مي‌روم", "I go", "ZWNJ."), learn("كِتاب", "book", "Harakat."),
    ],
    a1: [{ prompt: "Translate", source_sentence: "Hello", answer: "سلام", accepted_answers: [] }],
  }, ["fa", "en"]);
  assert.deepEqual(fa.map((it) => (it.kind === "learn" ? it.phrase : it.kind === "input" ? `input:${it.answer}` : it.kind)),
    ["کتاب", "سلام", "می‌روم", "کِتاب", "input:سلام"]);
  const en = plannedActivities([{ type: "learn", count: 2 }]);
  const out = toItems(en, { a0: [learn("Hello", "هذا", "Arabic."), learn("Book", "كتاب", "A book.")] }, ["en", "fa"]);
  assert.equal(out.length, 1);
  assert.ok(out[0].kind === "learn" && out[0].translation === "کتاب");
});

test("fa prompts name Persian (Farsi) and warn against Arabic (#235)", async () => {
  const { langEn, systemPrompt, courseName } = await import("./activities.ts");
  assert.equal(langEn("fa"), "Persian (Farsi)");
  assert.equal(courseName({ iso: "fa", name: "Persian" }), "Persian (Farsi)");
  for (const c of [
    { course: { iso: "fa", name: "Persian" }, level: "A1", native: "en" },
    { course: { iso: "en", name: "English" }, level: "A1", native: "fa" },
  ] as any[]) {
    const p = systemPrompt(c);
    assert.match(p, /Persian \(Farsi\)/);
    assert.match(p, /never Arabic/);
  }
  assert.doesNotMatch(systemPrompt({ course: { iso: "en", name: "English" }, level: "A1", native: "tr" } as any), /Arabic/);
});

test("Russian ё and е match in translate, word_bank and dictation", () => {
  assert.ok(matchesAnswer("Еще раз, пожалуйста.", { answer: "Ещё раз, пожалуйста.", accepted: [] }, "ru"));
  assert.ok(matchesAnswer("ЕЩЁ", { answer: "ещё", accepted: [] }, "ru"));
  assert.ok(sameWords("Еще один раз", "Ещё один раз.", "ru"));
  assert.ok(!matchesAnswer("уж", { answer: "ёж", accepted: [] }, "ru"), "other letters still differ");
  assert.ok(!matchesAnswer("еще", { answer: "ещё", accepted: [] }), "without the language, ё stays ё");
  assert.deepEqual(speechMisses("Ещё раз, пожалуйста.", "Еще раз пожалуйста", "ru"), []);
  // Tradeoff: folding ё also merges homographs (все/всё, мед/мёд).
  assert.ok(matchesAnswer("все", { answer: "всё", accepted: [] }, "ru"));
  assert.ok(matchesAnswer("мед", { answer: "мёд", accepted: [] }, "ru"));
});

test("choice questions check for leaked answers with the course language", () => {
  const item = { prompt: "'more' значит «Еще»?", options: ["Ещё", "Да", "Нет", "Все"], answer_index: 0 };
  assert.equal(REGISTRY.word_select!.toItem(item, "ru"), null);
  assert.ok(REGISTRY.word_select!.toItem(item, "en"));
});

test("sameWords: the answer's words in any order, nothing more or less", () => {
  assert.ok(sameWords("Anna a nevem", "A nevem Anna."));
  assert.ok(!sameWords("A nevem Anna Anna", "A nevem Anna"));
  assert.ok(!sameWords("A nevem Péter", "A nevem Anna"));
});

test("hideAnswer keeps only the meaning of a word-tile prompt", () => {
  const a = "They played football in the park yesterday.";
  assert.equal(hideAnswer(`'${a}' (Dün parkta futbol oynadılar.)`, a), "Dün parkta futbol oynadılar.");
  assert.equal(hideAnswer(`Dün parkta futbol oynadılar: "they played football in the park yesterday"`, a), "Dün parkta futbol oynadılar");
  assert.equal(hideAnswer("Dün parkta futbol oynadılar.", a), "Dün parkta futbol oynadılar.");
});

test("a choice question that names its own answer is dropped", () => {
  const opts = ["morning", "afternoon", "night", "evening"];
  assert.equal(givesAway('"evening" İngilizcede hangi kelimeye karşılık gelir?', opts, 3), true);
  assert.equal(givesAway('"Akşam" İngilizcede hangisidir?', opts, 3), false);
  assert.equal(givesAway("Which is right: morning or evening?", opts, 3), false); // both named: still a real choice
  assert.equal(REGISTRY.word_select!.toItem({ prompt: "'evening' means?", options: opts, answer_index: 3 }), null);
});

test("listening practice can ask a few words and draw wrong options from a larger pool", async () => {
  const { listenItems } = await import("./activities.ts");
  const pool = ["a", "b", "c", "d", "e"].map((w, i) => ({ word: w, translation: w.toUpperCase(), strength: i }));
  const items = listenItems([pool[4]], "?", 10, pool);
  assert.equal(items.length, 1);
  const it = items[0];
  assert.ok(it.kind === "choice");
  assert.equal(it.listen, "e");
  assert.equal(new Set(it.options).size, 4);
  assert.equal(it.options[it.answer], "e");
  assert.deepEqual(listenItems([], "?", 10, pool), []);
  assert.deepEqual(listenItems([pool[0]], "?", 10, pool.slice(0, 3)), []);
});

test("cedilla spellings match only in Romanian", async () => {
  const { speechMisses } = await import("./activities.ts");
  const item = { answer: "Și în țară", accepted: [] };
  assert.equal(matchesAnswer("Şi în ţară", item, "ro"), true);
  assert.equal(matchesAnswer("Si în tara", item, "ro"), false);
  assert.equal(matchesAnswer("șey", { answer: "şey", accepted: [] }, "tr"), false);
  assert.equal(matchesAnswer("șey", { answer: "şey", accepted: [] }), false);
  assert.deepEqual(speechMisses("Ce țară?", "Ce ţară?", "ro"), []);
  assert.deepEqual(speechMisses("şey", "șey", "tr"), ["şey"]);
});

test("a translation is usable unless it is empty or repeats the reply", () => {
  assert.equal(validTranslation("Sigur, vă ajut.", "Конечно, помогу."), true);
  assert.equal(validTranslation("Sigur, vă ajut.", ""), false);
  assert.equal(validTranslation("Sigur, vă ajut.", "  SIGUR, VĂ AJUT.  "), false);
  // "Taxi" is "Taxi" in both languages, so an identical text is a real translation there.
  assert.equal(validTranslation("Taxi", "Taxi", true), true);
});

test("an echo of the reply is retried, and the retry's wording is kept even when it repeats it", async () => {
  let calls = 0;
  assert.equal(await translationFor("Bună", " Hello ", async () => { calls++; return "Hi"; }), "Hello");
  assert.equal(calls, 0); // already usable
  assert.equal(await translationFor("Taxi", "Taxi", async () => "Taxi"), "Taxi"); // the model insists: "Taxi" is right
  assert.equal(await translationFor("Bună", "Bună", async () => "Hello"), "Hello");
  assert.equal(await translationFor("Bună", "", async () => { throw new Error("offline"); }), "");
});

test("a correction that repeats the learner's sentence, even with an explanation, is an echo", () => {
  const said = "Da, am o rezervare.";
  assert.equal(isEchoCorrection(said, said), true);
  assert.equal(isEchoCorrection("Da,  am   o rezervare.", "da, am o rezervare."), true);
  assert.equal(isEchoCorrection(said, "Da, am o rezervare. This sentence is correct."), true);
  assert.equal(isEchoCorrection(said, "Da, am o rezervare — all correct."), true);
  assert.equal(isEchoCorrection(said, "Da, am o rezervare (correct as written)."), true);
  assert.equal(isEchoCorrection("Şi în ţară", "Și în țară.", "ro"), true);
});

test("isEchoCorrection preserves genuine corrections and needs a learner message", () => {
  assert.equal(isEchoCorrection("Da, am o rezervare pentru un noapte.", "Da, am o rezervare pentru o noapte. “Noapte” is feminine."), false);
  assert.equal(isEchoCorrection("Rezervare am.", "Am o rezervare."), false);
  assert.equal(isEchoCorrection("Bună", "Bună ziua! “Bună” alone is casual."), false);
  assert.equal(isEchoCorrection("", "Anything."), false); // empty history, or the last message is the AI's
  assert.equal(isEchoCorrection("anything", ""), false);
});

test("match items drop repeated targets or translations after normalization (#269)", () => {
  const pair = (target: string, native: string) => ({ target, native });
  const toItem = (pairs: object[]) => REGISTRY.match!.toItem({ pairs }, "en");
  assert.equal(toItem([pair("good evening", "buenas noches"), pair("good night", "buenas noches"), pair("hello", "hola")]), null);
  assert.equal(toItem([pair("hello", "hola"), pair("hello", "saludos"), pair("bye", "adiós")]), null);
  assert.equal(toItem([pair("good evening", "Buenas noches."), pair("good night", "buenas  noches"), pair("hello", "hola")]), null);
  const clean = toItem([pair("good evening", "buenas tardes"), pair("good night", "buenas noches"), pair("hello", "hola")]);
  assert.deepEqual(clean, { kind: "match", pairs: [["good evening", "buenas tardes"], ["good night", "buenas noches"], ["hello", "hola"]] });
});

test("match clicks work by index so repeated translations can both be matched (#269)", () => {
  const pairs: [string, string][] = [["good evening", "buenas noches"], ["good night", "buenas noches"], ["hello", "hola"]];
  const right = [1, 2, 0]; // rendered right column: pair 1, pair 2, pair 0
  let m = pickMatch(MATCH_START, pairs, right, "l", 0);
  assert.equal(m.left, 0);
  m = pickMatch(m, pairs, right, "r", 0); // pair 1's text equals pair 0's native text
  assert.deepEqual(m.doneL, [0]);
  assert.deepEqual(m.doneR, [0]); // only the clicked right button is disabled; position 2 (also "buenas noches") stays open
  m = pickMatch(m, pairs, right, "l", 1);
  m = pickMatch(m, pairs, right, "r", 2); // pair 0's text equals pair 1's native text
  assert.deepEqual(m.doneR, [0, 2]);
  m = pickMatch(m, pairs, right, "l", 2);
  m = pickMatch(m, pairs, right, "r", 1);
  assert.equal(m.doneL.length, pairs.length);
  assert.deepEqual(m.doneR, [0, 2, 1]);
  assert.equal(pickMatch(m, pairs, right, "l", 2), m, "a done left button ignores clicks");
  assert.equal(pickMatch(m, pairs, right, "r", 0), m, "a done right button ignores clicks");

  let w = pickMatch(MATCH_START, pairs, right, "l", 0);
  w = pickMatch(w, pairs, right, "r", 1); // hola is not buenas noches
  assert.equal(w.left, null);
  assert.equal(w.misses, 1);
  assert.deepEqual([w.wrongL, w.wrongR], [0, 1]);
  assert.equal(pickMatch(MATCH_START, pairs, right, "r", 0), MATCH_START, "right click with no left selected is ignored");
});

test("a Word Rush board whose words share a translation can still be completed (#269)", async () => {
  const { madnessItems } = await import("./activities.ts");
  const words = [
    { word: "hello", translation: "hola", strength: 1 },
    { word: "hi", translation: "hola", strength: 1 },
    { word: "bye", translation: "adiós", strength: 1 },
    { word: "please", translation: "por favor", strength: 1 },
    { word: "thanks", translation: "gracias", strength: 1 },
  ];
  const board = madnessItems(words, 1)[0];
  assert.ok(board.kind === "match");
  const right = [...board.pairs.keys()].reverse(); // rendered right column: last pair first
  let m = MATCH_START;
  for (const li of board.pairs.keys()) {
    m = pickMatch(m, board.pairs, right, "l", li);
    const ri = right.findIndex((pairIndex, pos) => !m.doneR.includes(pos) && board.pairs[pairIndex][1] === board.pairs[li][1]);
    assert.ok(ri >= 0, `pair ${li} has a right tile left to match`);
    m = pickMatch(m, board.pairs, right, "r", ri);
  }
  assert.equal(m.doneL.length, board.pairs.length);
  assert.equal(m.doneR.length, board.pairs.length);
  assert.equal(m.misses, 0);
});
