import { tensesFor } from "../conjugation";
import { ProgressCharts } from "../ProgressCharts";
import { CEFR_WINDOW, type ScoredTurn } from "../cefr";
import { GoalsCard } from "../GoalsCard";
import { goalsOf } from "../goals";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "../icons";
import { useApp } from "../store";
import { log } from "../devlog";
import { useStartLesson } from "../Lesson";
import { CardsSheet } from "../Flashcards";
import { WriteSheet } from "../Write";
import { episodeId } from "../episodes";
import { flowId } from "../flows";
import { useSpeakBlock } from "../Mic";
import { SpeakButton } from "../SpeakButton";
import type { Item } from "../activities";
import { msLeft, rivalXp, zones, PROMOTE, DEMOTE, TIERS } from "../league";
import * as db from "../db";
import { dueToday } from "../srs";
import { parseWords, toCsv, type CsvError } from "../wordsCsv";
import { LISTEN_MIN_WORDS, MADNESS_MIN_WORDS } from "../activities";
import { DOUBLE_XP_MS, rollDay, today } from "../progress";
import { LEGEND_PRICE, unitGrammar } from "../lessons";
import { CHARACTERS, talkId, type BuiltinId, type Character, type CharacterId } from "../characters";
import { isTutorId, toCharacter, type CustomTutor } from "../tutors";
import {
  REFERENCE_INPUT_MAX, REFERENCE_MAX, referenceLength, referenceOverCap, rehearseId, trimReference, type Formality,
} from "../rehearsal";
import { extractPdfText, pdfExtractionSupported } from "../pdftotext";
import { currentUnit } from "../tutor";
import { DRILL_MINUTES, FOUR_THREE_TWO_MINUTES, type Drill, drillId, goalToName, ladderDrill, nextPlanningSec, planningHistory, structureDrill } from "../drills";
import { levelOf, nextMoment, unlockedMoments, xpForLevel } from "../relationship";
import { Face } from "../face/Face";
import { MemoryCard } from "./Memory";
import { CoachCard } from "./Coach";
import { achievements, nearest, roman, type Achievement } from "../achievements";
import { levelsOf, parseStoryId, parseUnitRef, storyId, type Cefr } from "../course";
import { BOOKMARKS_CHANGED, BookmarkButton } from "../BookmarkButton";
import { GuideSheet, jumpTo } from "./Learn";
import { TutorsSheet } from "./Tutors";
import { dirOf, nativeDir } from "../textDir";
import { EmptyState } from "../EmptyState";

const iconBox = (bg: string, fg: string, size = 48, radius: number | string = "var(--r)"): React.CSSProperties => ({
  width: size, height: size, flex: "none", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: radius, background: bg, color: fg,
});

/** The built-in cast plus this profile's custom tutors (#167). */
const castOf = (tutors: CustomTutor[]) => [
  ...(Object.keys(CHARACTERS) as BuiltinId[]).map((id) => ({ id: id as CharacterId, ch: CHARACTERS[id] as Character, tutor: undefined })),
  ...tutors.map((tutor) => ({ id: tutor.id as CharacterId, ch: toCharacter(tutor), tutor })),
];

/** The eye-catching entry to a tutor call: top of the sidebar, and top of Learn on phones. */
export function LiveButton({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  const { openSheet } = useApp();
  return (
    <button className={`nav-live ${className}`} onClick={() => openSheet(<TutorSheet />)}>
      <Icon name="video" /><span>{t("nav.live")}</span>
    </button>
  );
}

/** Picks the tutor for a video lesson; also opened from the live lesson button. */
export function TutorSheet() {
  const { t } = useTranslation();
  const { closeSheet, tutors } = useApp();
  const start = useStartLesson();
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{t("tutor.pick")}</h3>
      {castOf(tutors).map(({ id, ch }) => (
        <button key={id} className="tutor-pick" onClick={() => { closeSheet(); start(`tutor:${id}`); }}>
          <Face spec={ch.face} color={ch.color} label={ch.name} scene={id} image={ch.avatar} sceneImage={ch.scene} art={ch.art} />
          <b className="call-name">{ch.name}</b>
        </button>
      ))}
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

/** This week's standings: simulated rivals + the learner (weekly XP). */
export function useLeague() {
  const { t } = useTranslation();
  const { s, profile } = useApp();
  const l = s.league, now = Date.now();
  const rows = (l?.rivals ?? []).map((r) => ({ n: r.n, c: r.c, xp: rivalXp(r, l!.week, now), me: false }))
    .concat({ n: profile?.name ?? "", c: profile?.color ?? "#f5b014", xp: s.weekXp, me: true })
    .sort((a, b) => b.xp - a.xp || +b.me - +a.me); // ties go to the learner, as in rankOf
  return { rows, name: t(`league.tier${l?.tier ?? 0}`), left: l ? Math.max(0, msLeft(l, now)) : 0, last: l?.last };
}

export function useBuy() {
  const { t } = useTranslation();
  const { s, setS, toast, closeSheet } = useApp();
  return (item: "refill" | "freeze" | "doubleXp" | "legendary", price: number) => {
    if (s.gems < price) return toast(t("shop.notEnough"));
    setS((s) => ({
      ...s, gems: s.gems - price,
      hearts: item === "refill" ? s.maxHearts : s.hearts,
      streakFreeze: item === "freeze" ? s.streakFreeze + 1 : s.streakFreeze,
      doubleXpUntil: item === "doubleXp" ? Math.max(Date.now(), s.doubleXpUntil) + DOUBLE_XP_MS : s.doubleXpUntil,
      legendTickets: item === "legendary" ? s.legendTickets + 1 : s.legendTickets,
    }));
    closeSheet();
    toast(t("shop.bought", { name: t(`shop.${item}`) }));
  };
}

export function Practice() {
  const { t } = useTranslation();
  const { toast, enrollment, lessonId, openSheet, course, go, setViewLevel, done } = useApp();
  const start = useStartLesson();
  const [data, setData] = useState<{ mistakes: number; words: db.Word[]; timed: number; saved: db.Bookmark[]; cached: Item[] }>({ mistakes: 0, words: [], timed: 0, saved: [], cached: [] });
  const [loaded, reload] = useState(0);
  const [tab, setTab] = useState<"activities" | "saved" | "words">("activities");
  // Reloads when a practice session closes (lessonId → null) or words were imported.
  useEffect(() => {
    if (!enrollment || lessonId) return;
    Promise.all([db.listMistakes(enrollment.id), db.listWords(enrollment.id), db.cachedLessonItems<Item>(enrollment.id), db.listBookmarks(enrollment.id)])
      .then(([m, words, cached, saved]) => setData({ mistakes: m.length, words, timed: cached.length, saved, cached }));
  }, [enrollment?.id, lessonId, loaded]);
  useEffect(() => { const r = () => reload((n) => n + 1); addEventListener(BOOKMARKS_CHANGED, r); return () => removeEventListener(BOOKMARKS_CHANGED, r); }, []);
  const { mistakes, words, timed, saved, cached } = data;
  // Bookmarked targets are ids only; one whose unit no longer exists is not shown.
  const savedItems = saved.flatMap((b) => {
    const at = b.kind === "story" ? parseStoryId(b.ref) : parseUnitRef(b.ref);
    const unit = at && course?.levels[at.level]?.units.find((u) => u.id === at.unit);
    return at && unit ? [{ key: `${b.kind}:${b.ref}`, kind: b.kind, ref: b.ref, level: at.level, unitId: unit.id, title: unit.title }] : [];
  });
  const due = dueToday(words, new Date()).length;
  const speakBlock = useSpeakBlock();
  const conjTenses = course && enrollment ? tensesFor(course.iso, enrollment.level) : [];
  const listenLevel = enrollment ? course?.levels[enrollment.level] : undefined;
  const listenUnit = listenLevel ? currentUnit(listenLevel, done) : null;
  // One suggested next step: fix mistakes, then due words, else a tutor lesson.
  const hero = mistakes
    ? { icon: "refresh" as IconName, title: t("practice.mistakes"), desc: t("practice.mistakesCount", { count: mistakes }), run: () => start("practice-mistakes") }
    : due && words.length >= LISTEN_MIN_WORDS
    ? { icon: "refresh" as IconName, title: t("practice.due"), desc: t("practice.dueDesc", { count: due }), run: () => start("practice-due") }
    : { icon: "video" as IconName, title: t("tutor.card"), desc: t("tutor.cardDesc"), run: () => openSheet(<TutorSheet />) };
  // A tile per activity; `locked` = its prerequisite is missing. Tiles always describe the activity; the click toasts why it's locked.
  const card = (onClick: () => void, icon: IconName, bg: string, fg: string, title: string, desc: string, locked = false) => (
    <button className="card practice-tile" data-locked={locked || undefined} onClick={onClick} title={`${title}\n${desc}`}>
      <span style={iconBox(bg, fg, 40, "var(--r-sm)")}><Icon name={icon} /></span>
      <b>{title}</b>
      <span className="muted small">{desc}</span>
      {locked && <span className="practice-lock" aria-hidden="true"><Icon name="lock" /></span>}
    </button>
  );
  const group = (title: string, tiles: React.ReactNode[]) => (
    <section className="practice-group">
      <h2 className="practice-group-title">{title}</h2>
      <div className="practice-tiles">{tiles}</div>
    </section>
  );
  const needWords = (n: number) => t("practice.needWords", { count: n });
  const tabs = [
    { k: "activities" as const, label: t("practice.tabs.activities") },
    { k: "saved" as const, label: t("practice.saved"), n: savedItems.length },
    { k: "words" as const, label: t("practice.myWords"), n: words.length },
  ];
  return (
    <>
      <h1 className="section-title" style={{ marginTop: "var(--s-6)" }}>{t("practice.title")}</h1>
      <p className="muted" style={{ marginBottom: "var(--s-5)" }}>{t("practice.subtitle")}</p>
      <div className="tabs" role="tablist" aria-label={t("practice.title")}>
        {tabs.map(({ k, label, n }) => (
          <button key={k} role="tab" id={`prac-tab-${k}`} aria-selected={tab === k} aria-controls="prac-panel" onClick={() => setTab(k)}>
            {label}{n !== undefined && <span className="tab-count">{n}</span>}
          </button>
        ))}
      </div>
      <div id="prac-panel" role="tabpanel" aria-labelledby={`prac-tab-${tab}`}>
        {tab === "activities" && <>
          <div className="card practice-hero">
            <span style={iconBox("var(--green-tint)", "var(--green)", 56, "var(--r)")}><Icon name={hero.icon} /></span>
            <span className="od-field od-fill"><span className="practice-hero-kicker">{t("practice.recommended")}</span><b>{hero.title}</b><span className="muted small">{hero.desc}</span></span>
            <button className="btn btn-primary" onClick={hero.run}>{t("learn.start")}</button>
          </div>
          {group(t("practice.groups.speak"), [
            <Fragment key="tutor">{card(() => openSheet(<TutorSheet />), "video", "var(--green-tint)", "var(--green)", t("tutor.card"), t("tutor.cardDesc"))}</Fragment>,
            /* Speaking: bundled Whisper (DECISIONS D2). */
            <Fragment key="speak">{card(() => speakBlock ? toast(t(speakBlock)) : words.length ? start("practice-speak") : toast(needWords(1)),
              "mic", "var(--sky)", "var(--blue)", t("practice.speak"), t("practice.speakDesc"), !!speakBlock || !words.length)}</Fragment>,
            <Fragment key="rehearse">{card(() => openSheet(<RehearseSheet />), "users", "var(--sky)", "var(--blue)", t("roleplay.rehearse"), t("roleplay.rehearseDesc"))}</Fragment>,
            <Fragment key="drills">{card(() => speakBlock ? toast(t(speakBlock)) : openSheet(<DrillsSheet />), "clock", "var(--sky)", "var(--blue)", t("practice.drills"), t("practice.drillsDesc"), !!speakBlock)}</Fragment>,
          ])}
          {group(t("practice.groups.review"), [
            <Fragment key="mistakes">{card(() => mistakes ? start("practice-mistakes") : toast(t("practice.noMistakes")), "refresh", "var(--red-tint)", "var(--red)", t("practice.mistakes"),
              mistakes ? t("practice.mistakesCount", { count: mistakes }) : t("practice.noMistakes"), !mistakes)}</Fragment>,
            <Fragment key="due">{card(() => words.length < LISTEN_MIN_WORDS ? toast(needWords(LISTEN_MIN_WORDS)) : due ? start("practice-due") : toast(t("practice.noDue")),
              "refresh", "var(--green-tint)", "var(--green)", t("practice.due"),
              words.length < LISTEN_MIN_WORDS ? t("practice.dueAbout") : due ? t("practice.dueDesc", { count: due }) : t("practice.noDue"), words.length < LISTEN_MIN_WORDS || !due)}</Fragment>,
            <Fragment key="cards">{card(() => words.length ? openSheet(<CardsSheet onAdded={() => reload((n) => n + 1)} />) : toast(needWords(1)),
              "story", "var(--gold-tint)", "var(--gold-dark)", t("cards.title"), words.length ? t("cards.desc", { count: due }) : t("practice.cardsAbout"), !words.length)}</Fragment>,
          ])}
          {group(t("practice.groups.skills"), [
            <Fragment key="write">{card(() => openSheet(<WriteSheet />), "pen", "var(--purple-tint)", "var(--purple-dark)", t("write.title"), t("write.cardDesc"))}</Fragment>,
            ...(listenUnit ? [<Fragment key="listening">{card(() => openSheet(<ListeningSheet level={enrollment!.level} unitId={listenUnit.id} />), "headphones", "var(--sky)", "var(--blue)", t("flow.cardTitle"), t("listening.bothDesc"))}</Fragment>] : []),
            ...(conjTenses.length > 0 ? [<Fragment key="conj">{card(() => start("practice-conjugate"), "dumbbell", "var(--gold-tint)", "var(--gold-dark)", t("conjugate.title"),
              t("conjugate.desc", { tenses: conjTenses.join(", ") }))}</Fragment>] : []),
            <Fragment key="listen">{card(() => words.length >= LISTEN_MIN_WORDS ? start("practice-listen") : toast(needWords(LISTEN_MIN_WORDS)),
              "headphones", "var(--purple-tint)", "var(--purple-dark)", t("practice.listen"),
              words.length >= LISTEN_MIN_WORDS ? t("practice.listenDesc", { count: Math.min(6, words.length) }) : t("practice.listenAbout"), words.length < LISTEN_MIN_WORDS)}</Fragment>,
          ])}
          {group(t("practice.groups.challenge"), [
            <Fragment key="madness">{card(() => words.length >= MADNESS_MIN_WORDS ? start("practice-madness") : toast(needWords(MADNESS_MIN_WORDS)),
              "bolt", "var(--gold-tint)", "var(--gold-dark)", t("league.matchName"), t("practice.madnessDesc"), words.length < MADNESS_MIN_WORDS)}</Fragment>,
            <Fragment key="timed">{card(() => timed ? start("practice-timed") : toast(t("practice.needLesson")),
              "clock", "var(--red-tint)", "var(--orange)", t("practice.timed"), t("practice.timedDesc"), !timed)}</Fragment>,
          ])}
        </>}
        {tab === "saved" && <>
          {!savedItems.length && <EmptyState text={t("practice.savedEmpty")} />}
          <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
            {savedItems.map((x) => (
              <div className="card row-item" key={x.key}>
                <button className="od-row od-fill" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties} onClick={() => {
                  if (x.kind === "story") return start(x.ref);
                  if (x.kind === "guide") return openSheet(<GuideSheet unitId={x.unitId} level={x.level} />);
                  Object.assign(jumpTo, { unit: x.unitId, until: Date.now() + 1000 }); setViewLevel(x.level); go("learn");
                }}>
                  <span style={iconBox("var(--gold-tint)", "var(--gold-dark)", 40, "var(--r-sm)")}><Icon name={x.kind === "story" ? "story" : x.kind === "guide" ? "book" : "star"} /></span>
                  <span className="od-field od-fill"><b>{x.title}</b><span className="muted small">{x.level} · {t(`bookmark.${x.kind}`)}</span></span>
                </button>
                <BookmarkButton kind={x.kind} target={x.ref} title={x.title} />
              </div>
            ))}
          </div>
        </>}
        {tab === "words" && <>
          {enrollment && <WordsFile enrollment={enrollment} words={words} onImported={() => reload((n) => n + 1)} />}
          {!words.length && <p className="muted small">{t("practice.noWords")}</p>}
          <div className="od-cluster" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
            {words.map((w) => {
              const col = w.strength >= 4 ? "var(--green)" : w.strength >= 2 ? "var(--gold)" : "var(--red)";
              return (
                <button className="word-chip" key={w.word} dir={dirOf(course?.iso)} onClick={() => openSheet(<WordSheet word={w} example={exampleFor(w.word, cached)} lang={course?.iso ?? "en"} />)} aria-label={t("practice.wordAria", { word: w.word, meaning: w.translation, strength: w.strength })}>
                  <span>{w.word}</span>
                  <span className="strength" aria-hidden="true"><i style={{ width: `${(w.strength / 5) * 100}%`, background: col }} /></span>
                </button>
              );
            })}
          </div>
        </>}
      </div>
    </>
  );
}

/** The one listening tile opens this chooser: a short conversation in rounds (Flow) or a longer episode (#47). */
function ListeningSheet({ level, unitId }: { level: Cefr; unitId: string }) {
  const { t } = useTranslation();
  const { closeSheet } = useApp();
  const start = useStartLesson();
  const options = [
    { key: "flow", icon: "chat" as IconName, bg: "var(--green-tint)", fg: "var(--green)", title: t("listening.flowOption"), desc: t("listening.flowDesc"), id: flowId(level, unitId) },
    { key: "episode", icon: "captions" as IconName, bg: "var(--purple-tint)", fg: "var(--purple-dark)", title: t("listening.episodeOption"), desc: t("listening.episodeDesc"), id: episodeId(level, unitId) },
  ];
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{t("flow.cardTitle")}</h3>
      {options.map((o) => (
        <button key={o.key} className="card row-item" onClick={() => { closeSheet(); start(o.id); }}>
          <span style={iconBox(o.bg, o.fg, 40, "var(--r-sm)")}><Icon name={o.icon} /></span>
          <span className="od-field od-fill"><b>{o.title}</b><span className="muted small">{o.desc}</span></span>
        </button>
      ))}
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

/** A sentence from the learner's cached lessons that uses `word` (whole word, case-insensitive); the shortest wins. */
export function exampleFor(word: string, items: Item[]): { text: string; translation?: string } | undefined {
  const re = new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}])`, "iu");
  const all: { text: string; translation?: string }[] = items.flatMap((it) => it.kind === "speak" ? [{ text: it.phrase, translation: it.translation }]
    : it.kind === "bank" ? [{ text: it.answer.join(" ") }] : it.kind === "input" && !it.cells ? [{ text: it.answer }] : []);
  // ponytail: a sentence, not the bare word; prefer ones with a translation, then the shortest.
  return all.filter((x) => x.text.trim().includes(" ") && re.test(x.text))
    .sort((a, b) => Number(!a.translation) - Number(!b.translation) || a.text.length - b.text.length)[0];
}

function WordSheet({ word: w, example, lang }: { word: db.Word; example?: { text: string; translation?: string }; lang: string }) {
  const { t } = useTranslation();
  const [hint, setHint] = useState(false);
  const { closeSheet, profile } = useApp();
  return (
    <div className="od-stack selectable" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3 style={{ margin: 0 }} dir={dirOf(lang)}>{w.word}</h3>
      <div className="od-row" style={{ "--od-gap": "var(--s-3)", justifyContent: "center" } as React.CSSProperties}>
        <span dir={nativeDir(profile?.native_lang)}>{w.translation}</span>
        <SpeakButton className="icon-btn" text={w.word} lang={lang} aria-label={t("lesson.listen")} title={t("lesson.listen")}><Icon name="headphones" /></SpeakButton>
      </div>
      {example && <section className="od-stack" style={{ "--od-gap": "var(--s-2)" } as React.CSSProperties}>
        <span className="practice-group-title" style={{ margin: 0 }}>{t("practice.wordExample")}</span>
        <div className="card od-row" style={{ "--od-gap": "var(--s-3)", padding: "var(--s-4)" } as React.CSSProperties}>
            <span className="od-field od-fill"><span dir={dirOf(lang)}>{example.text}</span>{example.translation && <span className="muted small" dir={nativeDir(profile?.native_lang)}>{example.translation}</span>}</span>
            <SpeakButton className="icon-btn" text={example.text} lang={lang} aria-label={t("lesson.listen")} title={t("lesson.listen")}><Icon name="headphones" /></SpeakButton>
          </div>
      </section>}
      <div className="od-row muted small" style={{ "--od-gap": "var(--s-2)", justifyContent: "center" } as React.CSSProperties}>
        <span>{t("practice.wordStrength", { n: w.strength })}</span>
        <button className="link-btn" style={{ display: "flex" }} aria-expanded={hint} aria-label={t("practice.wordStrengthHint")} title={t("practice.wordStrengthHint")} onClick={() => setHint((h) => !h)}><Icon name="info" /></button>
      </div>
      {hint && <p className="muted small" style={{ margin: 0 }}>{t("practice.wordStrengthHint")}</p>}
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
    </div>
  );
}

/** Export and import of the word list as CSV, Anki-compatible (#24). */
function WordsFile({ enrollment, words, onImported }: { enrollment: db.Enrollment; words: db.Word[]; onImported: () => void }) {
  const { t } = useTranslation();
  const { toast, openSheet } = useApp();
  const pick = useRef<HTMLInputElement>(null);
  const exportCsv = async () => {
    const csv = toCsv(words), name = `sprigo-words-${enrollment.course_iso}-${today()}.csv`;
    if (db.isTauri) {
      const to = await (await import("@tauri-apps/plugin-dialog")).save({ defaultPath: name, filters: [{ name: "CSV", extensions: ["csv"] }] });
      if (!to) return;
      await (await import("@tauri-apps/api/core")).invoke("write_text", { path: to, text: csv });
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = name;
      a.click();
      URL.revokeObjectURL(a.href);
    }
    toast(t("practice.wordsExported", { count: words.length }));
  };
  const importFile = async (file: File) => {
    const { words: found, errors } = parseWords(await file.text());
    const { added, updated } = await db.importWords(enrollment.id, found);
    onImported();
    const done = t("practice.wordsImported", { added, updated });
    if (errors.length) openSheet(<ImportErrors done={done} errors={errors} />);
    else toast(done);
  };
  return (
    <div className="words-toolbar">
      <span className="muted small od-fill">{t("practice.wordsHint")}</span>
      <button className="link-btn small" disabled={!words.length} title={t("practice.wordsExport")} onClick={() => exportCsv().catch((e) => { log.error("export words", "failed", e); toast(t("practice.wordsFileFailed")); })}>{t("practice.wordsExportShort")}</button>
      <button className="link-btn small" title={t("practice.wordsImport")} onClick={() => pick.current?.click()}>{t("practice.wordsImportShort")}</button>
      <input ref={pick} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" hidden
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) importFile(f).catch((err) => { log.error("import words", "failed", err); toast(t("practice.wordsFileFailed")); }); }} />
    </div>
  );
}

/** Rows an import skipped, with their line in the file. */
function ImportErrors({ done, errors }: { done: string; errors: CsvError[] }) {
  const { t } = useTranslation();
  const { closeSheet } = useApp();
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{done}</h3>
      <p className="small">{t("practice.wordsSkipped", { count: errors.length })}</p>
      <ul className="small" style={{ maxHeight: 240, overflow: "auto", margin: 0, textAlign: "left" }}>
        {errors.map((e) => <li key={e.line}>{t("practice.wordsLine", { line: e.line })}: {t(`practice.wordsError_${e.reason}`)}</li>)}
      </ul>
      <button className="btn btn-primary btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
    </div>
  );
}

/** All league tiers in a horizontal strip, current one centred: passed tiers on the left, locked ones on the right. */
function TierRail({ tier }: { tier: number }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { // scrollLeft instead of scrollIntoView so the page itself never jumps
    const el = ref.current, cur = el?.querySelector<HTMLElement>(".tier.current");
    if (el && cur) el.scrollLeft = cur.offsetLeft - (el.clientWidth - cur.clientWidth) / 2;
  }, [tier]);
  return (
    <div className="od-rail tier-rail" ref={ref}>
      {Array.from({ length: TIERS }, (_, i) => (
        <div key={i} className={`tier ${i < tier ? "passed" : i === tier ? "current" : "locked"}`} aria-current={i === tier ? "step" : undefined}>
          <span className="tier-badge"><Icon name={i > tier ? "lock" : "trophy"} size={i === tier ? 40 : 22} /></span>
          <span className="tier-name">{t(`league.tier${i}`)}</span>
        </div>
      ))}
    </div>
  );
}

export function League() {
  const { t } = useTranslation();
  const { toast, s, setS, enrollment } = useApp();
  const start = useStartLesson();
  const playMadness = async () => enrollment && (await db.listWords(enrollment.id)).length >= MADNESS_MIN_WORDS
    ? start("practice-madness") : toast(t("practice.needWords", { count: MADNESS_MIN_WORDS }));
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => { tick((n) => n + 1); setS((s) => (s.day === today() ? s : rollDay(s, today()))); }, 60_000); return () => clearInterval(id); }, [setS]); // rivals keep studying; a new week rolls while open
  const { rows, name, left, last } = useLeague();
  const { up, down } = zones(s.league?.tier ?? 0);
  const days = Math.floor(left / 86_400_000), hours = Math.floor((left % 86_400_000) / 3_600_000);
  return (
    <>
      {last && last !== "stay" && <div className={`guide-status ${last === "down" ? "bad" : ""}`} role="status" style={{ marginTop: "var(--s-4)" }}>
        <span className="guide-status-ico"><Icon name={last === "up" ? "trophy" : "x"} /></span>
        <span><b>{t(last === "up" ? "league.promoted" : "league.demoted", { name })}</b></span>
      </div>}
      <div className="card" style={{ marginTop: "var(--s-4)", textAlign: "center", padding: "var(--s-6)" }}>
        <TierRail tier={s.league?.tier ?? 0} />
        <h1 style={{ fontSize: "var(--fs-24)", fontWeight: 900, marginTop: "var(--s-3)" }}>{t("league.title", { name })}</h1>
        <p className="muted small">{t(!down ? "league.rulesSeed" : !up ? "league.rulesTop" : "league.rules", { up, down })}</p>
        <p style={{ marginTop: "var(--s-3)", fontWeight: 800, color: "var(--orange)" }}><Icon name="clock" /> {t("league.timeLeft", { days, hours })}</p>
      </div>
      <div className="card" style={{ marginTop: "var(--s-4)", padding: "var(--s-3)" }}>
        {rows.map((p, i) => (
          <div className={`league-row ${p.me ? "me" : ""} ${up && i === up - 1 ? "cut-up" : down && i === rows.length - down - 1 ? "cut-down" : ""}`} key={p.n}>
            <span className={`league-rank ${i < 3 ? "top" : ""}`}>{i + 1}</span>
            <span className="avatar" style={{ background: p.c }} aria-hidden="true">{p.n[0]}</span>
            <span className="league-name">{p.n}</span>
            <span className="league-xp od-nowrap">{p.xp} XP</span>
          </div>
        ))}
      </div>
      <h2 className="section-title">{t("league.matchSection")}</h2>
      <div className="card od-row" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        <span style={iconBox("var(--gold-tint)", "var(--gold-dark)")}><Icon name="bolt" /></span>
        <span className="od-field od-fill"><b>{t("league.matchName")}</b><span className="muted small">{t("league.matchBest", { count: s.madnessBest })}</span></span>
        <button className="btn btn-primary" onClick={playMadness}>{t("league.play")}</button>
      </div>
    </>
  );
}

export function Shop() {
  const { t } = useTranslation();
  const { s } = useApp();
  const buy = useBuy();
  const item = (id: "freeze" | "refill" | "doubleXp" | "legendary", ic: IconName, bg: string, fg: string, price: number, owned?: number) => (
    <div className="card shop-item">
      <span className="s-icon" style={{ background: bg, color: fg }}><Icon name={ic} /></span>
      <span className="s-body"><h4>{t(`shop.${id}`)}</h4><p className="muted small">{t(`shop.${id}Desc`)}</p></span>
      {owned ? <span className="price-tag owned">{t("shop.owned", { count: owned })}</span> : (
        <button className="btn btn-gold" onClick={() => buy(id, price)}>
          <span style={{ width: 20, height: 20, display: "inline-flex" }}><Icon name="gem" size={20} /></span>{price}
        </button>
      )}
    </div>
  );
  const boostMin = Math.ceil((s.doubleXpUntil - Date.now()) / 60_000);
  return (
    <>
      <h1 className="section-title" style={{ marginTop: "var(--s-6)" }}>{t("shop.title")}</h1>
      <div className="card od-row" style={{ marginBottom: "var(--s-5)", "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        <span style={{ width: 24, height: 24, display: "inline-flex" }}><Icon name="gem" size={24} /></span>
        <b style={{ fontSize: "var(--fs-20)" }}>{s.gems}</b><span className="muted">{t("shop.gemsHave")}</span>
        {boostMin > 0 && <span className="price-tag owned" style={{ marginLeft: "auto" }}>{t("shop.doubleXpActive", { count: boostMin })}</span>}
      </div>
      {item("freeze", "greenhouse", "var(--green-tint)", "var(--green-dark)", 200, s.streakFreeze)}
      {item("refill", "drop", "var(--sky)", "var(--blue-dark)", 350)}
      {item("doubleXp", "clock", "var(--sky)", "var(--blue-dark)", 120)}
      {item("legendary", "spark", "var(--purple-tint)", "var(--purple-dark)", LEGEND_PRICE)}
      {s.gameOn && s.legendTickets > 0 && <p className="muted small">{t("learn.legendTicket", { count: s.legendTickets })}</p>}
    </>
  );
}

/** Earned achievements are all one gold; the tier sits on the badge's corner. */
function AchBadge({ a, size = 52 }: { a: Achievement; size?: number }) {
  const { t } = useTranslation();
  const title = `${t(`profile.ach.${a.family}.title`)} ${roman(a.tier)}`;
  return (
    <span className={`ach-badge ${a.earned ? "earned" : ""}`} style={{ width: size, height: size }} title={title} role="img" aria-label={title}>
      <Icon name={a.icon} /><i>{roman(a.tier)}</i>
    </span>
  );
}

function AchRow({ a }: { a: Achievement }) {
  const { t } = useTranslation();
  const done = Math.min(a.cur, a.goal);
  return (
    <div className="card od-row" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties}>
      <AchBadge a={a} size={44} />
      <span className="od-field od-fill"><b>{t(`profile.ach.${a.family}.title`)} {roman(a.tier)}</b><span className="muted small">{t(`profile.ach.${a.family}.desc`, { count: a.goal })}</span>
        {!a.earned && <span className="progress-track" style={{ display: "block", height: 10, marginTop: "var(--s-3)" }}><i className="progress-fill" style={{ display: "block", width: `${(done / a.goal) * 100}%` }} /></span>}
      </span>
      {a.earned ? <span style={{ color: "var(--gold-dark)" }} role="img" aria-label={t("profile.achDone")}><Icon name="check" /></span> : <span className="od-nowrap muted small" style={{ fontWeight: 800 }}>{done}/{a.goal}</span>}
    </div>
  );
}

function AchievementsSheet({ list }: { list: Achievement[] }) {
  const { t } = useTranslation();
  const { closeSheet } = useApp();
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3>{t("profile.achAllTitle")}</h3>
      <span className="muted small">{t("profile.achEarned", { count: list.filter((a) => a.earned).length, total: list.length })}</span>
      {list.map((a) => <AchRow key={a.id} a={a} />)}
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
    </div>
  );
}

export function Profile() {
  const { t, i18n } = useTranslation();
  const { s, setS, xp, profile, done, legendary, enrollment, course, go, openSheet } = useApp();
  const [words, setWords] = useState(0);
  const [wordDays, setWordDays] = useState<Record<string, number>>({});
  const [profileWords, setProfileWords] = useState<Record<string, number>>({});
  const [speech, setSpeech] = useState<Record<string, number>>({});
  const [speechMs, setSpeechMs] = useState<Record<string, number>>({});
  const [scores, setScores] = useState<ScoredTurn[]>([]);
  useEffect(() => {
    db.speechWeeks(profile!.id).then(setSpeech);
    db.speechMsDays(profile!.id).then(setSpeechMs);
    db.profileWordDays(profile!.id).then(setProfileWords);
  }, [profile!.id]);
  useEffect(() => {
    // The level card (#224) is per course: another course's turns must not mix in, and no course means no turns.
    if (!enrollment) { setScores([]); return; }
    db.listTurnScores(profile!.id, enrollment.id, CEFR_WINDOW).then(setScores);
  }, [profile!.id, enrollment?.id]);
  useEffect(() => {
    if (!enrollment) return;
    db.listWords(enrollment.id).then((w) => setWords(w.length));
    db.wordDays(enrollment.id).then(setWordDays);
  }, [enrollment?.id]);
  const league = useLeague();
  const since = new Date(profile!.created_at.replace(" ", "T") + "Z").toLocaleDateString(i18n.language, { month: "long", year: "numeric" });
  const stat = (v: React.ReactNode, k: string, c: string, onClick?: () => void) => {
    const Tag = onClick ? "button" : "div";
    return (
      <Tag className="card od-stat profile-stat" onClick={onClick} title={onClick ? t("garden.open") : undefined}>
        <span className="profile-stat-value" style={{ color: c }}>{v}</span>
        <span className="profile-stat-label muted">{k}</span>
      </Tag>
    );
  };
  // Lessons are plain step ids; stories are `story:<unit>`. Course-bound counts are the current course's.
  const ach = achievements({
    bestStreak: s.bestStreak, bestDayXp: s.bestDayXp, xp, words, legendary: legendary.size,
    lessons: [...done].filter((d) => !d.includes(":")).length, stories: [...done].filter((d) => d.startsWith("story:")).length,
  });
  const earned = ach.filter((a) => a.earned);
  return (
    <>
      <div className="od-row profile-head" style={{ "--od-gap": "var(--s-5)", marginTop: "var(--s-6)" } as React.CSSProperties}>
        <span className="avatar" style={{ width: 72, height: 72, fontSize: "var(--fs-24)", background: profile!.color }}>{profile!.name[0]}</span>
        <span className="od-field od-fill"><b style={{ fontSize: "var(--fs-24)" }}>{profile!.name}</b><span className="muted small">{t("profile.since", { date: since })}</span></span>
        {/* The top bar's garden button is easy to miss and isn't there on phones. */}
        <button className="btn btn-ghost od-row od-nowrap profile-garden" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties} onClick={() => go("garden")}><Icon name="roots" />{t("profile.garden")}</button>
      </div>
      <div className="od-grid profile-stats" style={{ "--od-gap": "var(--s-3)", marginTop: "var(--s-5)" } as React.CSSProperties}>
        {stat(t("profile.streakDays", { count: s.streak }), t("profile.streak"), "var(--green)", () => go("garden"))}
        {stat(xp, t("profile.totalXp"), "var(--gold-dark)")}
        {s.gameOn && stat(league.name, t("profile.currentLeague"), "var(--blue)")}
        {s.gameOn && stat(t("profile.top3"), t("profile.bestLeague"), "var(--green-dark)")}
      </div>
      <h2 className="section-title">{t("goals.title")}</h2>
      <GoalsCard goals={goalsOf(s)} day={today()} xpDays={{ [s.day]: s.todayXp, ...s.xpDays }} wordDays={profileWords} speechMs={speechMs}
        onChange={(period, goal) => setS((x) => ({ ...x, goals: { ...goalsOf(x), [period]: goal } }))} />
      <h2 className="section-title">{t("progress.title")}</h2>
      {/* today from todayXp too: profiles from before #31 have no xpDays yet */}
      <ProgressCharts xpDays={{ [s.day]: s.todayXp, ...s.xpDays }} wordDays={wordDays} accuracy={s.accuracy} speech={speech}
        scores={scores} level={enrollment?.level} lang={enrollment?.course_iso ?? course?.iso}
        profileId={profile!.id} enrollmentId={enrollment?.id} />
      <h2 className="section-title">{t("profile.forYou")}</h2>
      <div className="od-grid profile-cards" style={{ "--od-cols": 2, "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        <CoachCard />
        <MemoryCard />
      </div>
      <div className="od-row section-title" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        <h2 className="od-fill" style={{ font: "inherit" }}>{t("profile.achievements")}</h2>
        <button className="small link-btn" onClick={() => openSheet(<AchievementsSheet list={ach} />)}>{t("profile.achAll")}</button>
      </div>
      {earned.length > 0 && <div className="ach-badges" aria-label={t("profile.achEarned", { count: earned.length, total: ach.length })}>
        {earned.map((a) => <AchBadge key={a.id} a={a} />)}
      </div>}
      <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        {nearest(ach).map((a) => <AchRow key={a.id} a={a} />)}
      </div>
    </>
  );
}

export function Stories() {
  const { t } = useTranslation();
  const { toast, course, enrollment, done } = useApp();
  const start = useStartLesson();
  // The current level and every one before it; earlier levels are open in full.
  const levels = course && enrollment ? levelsOf(course).slice(0, levelsOf(course).indexOf(enrollment.level) + 1) : [];
  const [level, setLevel] = useState(enrollment?.level);
  const lv = level && levels.includes(level) ? level : enrollment?.level;
  const units = (lv && course?.levels[lv]?.units) || [];
  return (
    <>
      <h1 className="section-title">{t("stories.title")}</h1>
      <p className="muted" style={{ marginBottom: "var(--s-5)" }}>{t("stories.subtitle")}</p>
      {levels.length > 1 && (
        <label className="od-field" style={{ marginBottom: "var(--s-4)", maxWidth: 200 }}><b>{t("learn.levels")}</b>
          <select className="select" value={lv} onChange={(e) => setLevel(e.target.value as Cefr)}>
            {levels.map((l) => <option key={l} value={l}>{l} · {t(`levels.${l}`, { defaultValue: course!.levels[l]!.title })}</option>)}
          </select>
        </label>
      )}
      <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        {units.map((u, ui) => {
          // A unit's story opens once the unit is started (the first one is always open); earlier levels are all open.
          const open = lv !== enrollment!.level || ui === 0 || u.steps.some((st) => done.has(st.id));
          const id = storyId(lv!, u.id);
          const read = done.has(id) || (lv === enrollment!.level && done.has(`story:${u.id}`)); // pre-1.9 id
          return (
            <div className="card row-item" key={u.id}>
              <button className="od-row od-fill" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties} onClick={() => open ? start(id) : toast(t("stories.lockedToast", { unit: ui }))}>
                <span style={iconBox(open ? "var(--sky)" : "var(--surface)", open ? "var(--blue)" : "var(--text-faint)")}><Icon name={read ? "check" : open ? "story" : "lock"} /></span>
                <span className="od-field od-fill"><b>{u.title}</b><span className="muted small">{t("learn.kicker", { level: lv, unit: ui + 1 })}{u.description ? ` · ${u.description}` : ""}</span></span>
                {open && <span className="btn btn-ghost pe-none">{t(read ? "stories.again" : "stories.read")}</span>}
              </button>
              {open && <BookmarkButton kind="story" target={id} title={u.title} />}
            </div>
          );
        })}
      </div>
    </>
  );
}

function TopicSheet({ who, voice }: { who: CharacterId; voice: boolean }) {
  const { t } = useTranslation();
  const { closeSheet, tutors } = useApp();
  const start = useStartLesson();
  const [own, setOwn] = useState("");
  const ch = castOf(tutors).find((c) => c.id === who)?.ch;
  if (!ch) return null;
  const custom = isTutorId(who);
  const go = (topic: string | { free: string }) => { closeSheet(); start(talkId(voice, who, topic)); };
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{t("roleplay.pickTopic", { name: ch.name })}</h3>
      {ch.topics.map((x) => (
        <button key={x.id} className="btn btn-ghost btn-block" onClick={() => go(x.id)}>{custom ? x.goal : t(`roleplay.topics.${who}.${x.id}`)}</button>
      ))}
      <label className="od-field" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
        <b>{t("roleplay.ownTopic")}</b>
        <input className="input" value={own} maxLength={120} placeholder={t("roleplay.ownTopicPlaceholder")}
          onChange={(e) => setOwn(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && own.trim()) go({ free: own.trim() }); }} />
      </label>
      <button className="btn btn-blue btn-block" disabled={!own.trim()} onClick={() => go({ free: own.trim() })}>{t("roleplay.start")}</button>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

/** The cast as a row of faces; one is picked. */
function CastPicker({ value, onChange }: { value: CharacterId; onChange: (c: CharacterId) => void }) {
  const { t } = useTranslation();
  const { tutors } = useApp();
  return (
    <div className="od-field" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
      <b id="cast-pick">{t("roleplay.briefCast")}</b>
      <div className="seg" role="radiogroup" aria-labelledby="cast-pick">
        {castOf(tutors).map(({ id, ch }) => (
          <button key={id} role="radio" aria-checked={value === id} aria-label={ch.name} title={ch.name} className={`btn ${value === id ? "btn-blue" : "btn-ghost"}`}
            style={{ padding: "var(--s-2)" }} onClick={() => onChange(id)}>
            <Face spec={ch.face} color={ch.color} size={44} label={ch.name} image={ch.avatar} art={ch.art} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** Rehearsal brief: who the character plays and what about; the cast member only lends a face and a voice. */
function RehearseSheet() {
  const { t } = useTranslation();
  const { closeSheet, toast } = useApp();
  const start = useStartLesson();
  const speakBlock = useSpeakBlock();
  const [who, setWho] = useState("");
  const [about, setAbout] = useState("");
  const [reference, setReference] = useState("");
  const [pdfErr, setPdfErr] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const referenceBox = useRef<HTMLTextAreaElement>(null);
  const pdfPick = useRef<HTMLInputElement>(null);
  const pdfSupported = pdfExtractionSupported();
  // A picked PDF is just another way to fill the box: its text goes through the same trim and bound path on `go`.
  const addPdf = async (file: File) => {
    setPdfErr("");
    setPdfBusy(true);
    try {
      setReference(await extractPdfText(file));
      referenceBox.current?.focus();
    } catch (e) {
      log.warn("rehearsal pdf", "failed", e);
      setPdfErr(e instanceof Error ? e.message : String(e));
    } finally { setPdfBusy(false); }
  };
  const [formality, setFormality] = useState<Formality>("neutral");
  const [cast, setCast] = useState<CharacterId>("tom");
  // The count is what the prompt gets; once the source runs past a cap (code points or bytes) the counter shows the
  // kept text and the note says so. Both read the same helper as `trimReference` itself.
  const referenceChars = referenceLength(reference);
  const referenceTrimmed = referenceOverCap(reference);
  const go = (voice: boolean) => {
    if (!who.trim()) return;
    if (voice && speakBlock) return toast(t(speakBlock));
    closeSheet();
    start(rehearseId(voice, cast, { who: who.trim(), about: about.trim() || undefined, formality, reference: trimReference(reference) || undefined }));
  };
  const field = { "--od-gap": "var(--s-3)" } as React.CSSProperties;
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{t("roleplay.rehearse")}</h3>
      <label className="od-field" style={field}>
        <b>{t("roleplay.briefWho")}</b>
        <input className="input" value={who} maxLength={80} autoFocus placeholder={t("roleplay.briefWhoPlaceholder")}
          onChange={(e) => setWho(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(false); }} />
      </label>
      <label className="od-field" style={field}>
        <b>{t("roleplay.briefAbout")}</b>
        <input className="input" value={about} maxLength={120} placeholder={t("roleplay.briefAboutPlaceholder")}
          onChange={(e) => setAbout(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(false); }} />
      </label>
      <div className="od-field" style={field}>
        <b id="rh-reference">{t("roleplay.briefReference")}</b>
        <textarea ref={referenceBox} className="input" rows={4} value={reference} maxLength={REFERENCE_INPUT_MAX} aria-labelledby="rh-reference"
          aria-describedby={referenceTrimmed ? "rh-reference-note rh-reference-trimmed" : "rh-reference-note"}
          placeholder={t("roleplay.briefReferencePlaceholder")}
          style={{ resize: "vertical", minHeight: 88 }} onChange={(e) => setReference(e.target.value)} />
        <span className="od-row muted small" style={{ ...field, flexWrap: "wrap" }}>
          <span id="rh-reference-note">{referenceChars} / {REFERENCE_MAX}</span>
          {referenceTrimmed && <span id="rh-reference-trimmed" role="status">{t("roleplay.referenceTrimmed", { max: referenceChars })}</span>}
          {reference && <button type="button" className="btn btn-ghost"
            onClick={() => { setReference(""); setPdfErr(""); referenceBox.current?.focus(); }}>{t("roleplay.referenceRemove")}</button>}
          {pdfSupported && <>
            <button type="button" className="link-btn small" disabled={pdfBusy} aria-busy={pdfBusy} onClick={() => pdfPick.current?.click()}>
              {t(pdfBusy ? "roleplay.referencePdfBusy" : "roleplay.referencePdf")}</button>
            <input ref={pdfPick} type="file" accept=".pdf,application/pdf" hidden
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void addPdf(f); }} />
          </>}
          {pdfErr && <span role="alert" style={{ color: "var(--red)" }}>{pdfErr}</span>}
        </span>
      </div>
      <div className="od-field" style={field}>
        <b id="rh-formality">{t("roleplay.briefFormality")}</b>
        <div className="seg" role="radiogroup" aria-labelledby="rh-formality">
          {(["casual", "neutral", "formal"] as const).map((f) => (
            <button key={f} role="radio" aria-checked={formality === f} className={`btn ${formality === f ? "btn-blue" : "btn-ghost"}`} onClick={() => setFormality(f)}>
              {t(`roleplay.formality${f[0].toUpperCase()}${f.slice(1)}`)}</button>
          ))}
        </div>
      </div>
      <CastPicker value={cast} onChange={setCast} />
      <span className="rp-actions sheet-actions">
        <button className="btn btn-ghost" disabled={!who.trim()} onClick={() => go(false)}>{t("roleplay.chat")}</button>
        <button className="btn btn-blue" disabled={!who.trim()} onClick={() => go(true)}><Icon name="video" /> {t("roleplay.call")}</button>
      </span>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
}

/** Fluency drills (epic #31): step 1 picks a drill, step 2 sets it up. Structure shows only when the current unit has a grammar pattern. */
function DrillsSheet() {
  const { t } = useTranslation();
  const { closeSheet, profile, course, enrollment, done, s, setS } = useApp();
  const start = useStartLesson();
  const level = course && enrollment ? course.levels[enrollment.level] : undefined;
  const [pick, setPick] = useState<Drill["kind"] | null>(null);
  const unit = level ? currentUnit(level, done) : undefined;
  const pattern = unit ? unitGrammar(unit)[0] : undefined; // ponytail: the unit's first pattern; a picker if learners want another
  const [topic, setTopic] = useState(unit?.title ?? "");
  const [cast, setCast] = useState<CharacterId>("leo");
  const [planSec, setPlanSec] = useState(60);
  const [rung, setRung] = useState(1);
  const [named, setNamed] = useState<string | null>(null);
  useEffect(() => {
    if (profile) db.listSpeechSessions(profile.id, 100).then((rows) => { setPlanSec(nextPlanningSec(planningHistory(rows))); setNamed(goalToName(rows.slice(-30))); }).catch(() => {});
  }, [profile?.id]);
  const list = [
    { id: "planning" as const, icon: "clock" as IconName, title: t("practice.planning"), desc: planSec ? t("practice.planningDesc", { sec: planSec, min: DRILL_MINUTES }) : t("practice.planningDescNone", { min: DRILL_MINUTES }) },
    { id: "432" as const, icon: "refresh" as IconName, title: t("practice.fourThreeTwo"), desc: t("practice.fourThreeTwoDesc") },
    { id: "ladder" as const, icon: "bolt" as IconName, title: t("practice.ladder"), desc: t("practice.ladderDesc") },
    ...(pattern ? [{ id: "structure" as const, icon: "book" as IconName, title: t("practice.structure"), desc: t("practice.structureDesc", { pattern }) }] : []),
  ];
  const go = (analysis = false) => {
    if ((!topic.trim() && !(pick === "ladder" && rung === 3)) || !pick) return;
    if (analysis) setS((s) => ({ ...s, speechOn: true }));
    closeSheet();
    start(drillId(cast, pick === "structure" ? structureDrill(topic.trim(), pattern!, named)
      : pick === "ladder" ? ladderDrill(rung, topic.trim())
      : pick === "432" ? { kind: "432", topic: topic.trim(), planningSec: 0, minutes: FOUR_THREE_TWO_MINUTES[0], round: 1, prev: [] }
      : { kind: "planning", topic: topic.trim(), planningSec: planSec, minutes: DRILL_MINUTES }));
  };
  if (!pick) return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{t("practice.drills")}</h3>
      {list.map((d) => (
        <button key={d.id} className="card row-item" onClick={() => setPick(d.id)}>
          <span style={iconBox("var(--sky)", "var(--blue)", 40, "var(--r-sm)")}><Icon name={d.icon} /></span>
          <span className="od-field od-fill"><b>{d.title}</b><span className="muted small">{d.desc}</span></span>
        </button>
      ))}
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  );
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)", textAlign: "left" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{list.find((d) => d.id === pick)!.title}</h3>
      {pick === "ladder" && <div className="od-field" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
        <b id="rung-pick">{t("practice.ladderRung")}</b>
        <div className="seg" role="radiogroup" aria-labelledby="rung-pick">
          {[1, 2, 3].map((r) => (
            <button key={r} role="radio" aria-checked={rung === r} className={`btn ${rung === r ? "btn-blue" : "btn-ghost"}`} onClick={() => setRung(r)}>{r}</button>
          ))}
        </div>
        <span className="muted small">{t(`practice.rung${rung}`)}</span>
      </div>}
      {!(pick === "ladder" && rung === 3) && <label className="od-field" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
        <b>{t("practice.drillTopic")}</b>
        <input className="input" value={topic} maxLength={120} placeholder={t("practice.drillTopicPlaceholder")}
          onChange={(e) => setTopic(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(); }} />
      </label>}
      <CastPicker value={cast} onChange={setCast} />
      {pick !== "ladder" && !s.speechOn && <p className="muted small">{t(pick === "432" ? "practice.needAnalysis" : pick === "structure" ? "practice.needAnalysisStructure" : "practice.needAnalysisPlanning")}</p>}
      <span className="rp-actions sheet-actions">
        <button className="btn btn-ghost" onClick={() => setPick(null)}>{t("voice.back")}</button>
        {pick !== "ladder" && !s.speechOn
          ? <><button className="btn btn-ghost" disabled={!topic.trim()} onClick={() => go()}>{t("practice.start")}</button>
            <button className="btn btn-blue" disabled={!topic.trim()} onClick={() => go(true)}>{t("practice.enableAndStart")}</button></>
          : <button className="btn btn-blue" disabled={!topic.trim() && !(pick === "ladder" && rung === 3)} onClick={() => go()}>{t("practice.start")}</button>}
      </span>
    </div>
  );
}

/** #225: XP progress within the character's current level, as a ring on the card; hidden until the first finished talk. */
function LevelRing({ rel, color, name }: { rel?: db.CharacterRelationship; color: string; name: string }) {
  const { t } = useTranslation();
  if (!rel || rel.xp <= 0) return null;
  const level = levelOf(rel.xp), floor = xpForLevel(level), span = xpForLevel(level + 1) - floor;
  const into = Math.min(span, Math.max(0, rel.xp - floor));
  const pct = span > 0 ? into / span : 1;
  const C = 2 * Math.PI * 15.5;
  return (
    <svg className="rp-ring" viewBox="0 0 40 40" role="progressbar"
      aria-label={t("roleplay.levelRing", { name, level })}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct * 100)}
      aria-valuetext={t("roleplay.levelRingProgress", { xp: into, need: span })}>
      <circle className="rp-ring-track" cx="20" cy="20" r="15.5" />
      <circle className="rp-ring-fill" cx="20" cy="20" r="15.5" stroke={color}
        strokeDasharray={`${Math.max(0.001, pct) * C} ${C}`} transform="rotate(-90 20 20)" />
      <text className="rp-ring-num" x="20" y="24" textAnchor="middle">{level}</text>
    </svg>
  );
}

/** #225: the moments a character has unlocked. It only lists them: a moment is seen once a talk shares it (storyCue). */
function StoryList({ id, ch }: { id: CharacterId; ch: Character }) {
  const { t } = useTranslation();
  const { relationships, closeSheet } = useApp();
  const rel = relationships[id];
  const moments = unlockedMoments(levelOf(rel?.xp ?? 0), ch.story);
  const seen = Math.min(rel?.seen ?? 0, moments.length); // the moments already shared in a talk, in this list's order
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{t("roleplay.storyTitle", { name: ch.name })}</h3>
      {moments.length
        ? <ol className="story-list">
            {moments.map((m, i) => (
              <li key={m.level} className="story-moment">
                <span>{m.text}</span>{i >= seen && <span className="rp-story-new">{t("roleplay.storyNew")}</span>}
              </li>
            ))}
          </ol>
        : <p className="muted">{t("roleplay.storyEmpty", { name: ch.name })}</p>}
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
    </div>
  );
}

export function Roleplay() {
  const { t } = useTranslation();
  const { toast, openSheet, tutors, relationships } = useApp();
  const speakBlock = useSpeakBlock();
  const start = useStartLesson();
  return (
    <>
      <h1 className="section-title">{t("roleplay.title")}</h1>
      <p className="muted" style={{ marginBottom: "var(--s-5)" }}>{t("roleplay.subtitle")}</p>
      <div className="rp-list">
        {castOf(tutors).map(({ id, ch, tutor }) => {
          const rel = relationships[id];
          const fresh = rel && nextMoment(levelOf(rel.xp), rel.seen, ch.story);
          const story = t("roleplay.storyTitle", { name: ch.name });
          return (
            <div className="card rp-row" key={id}>
              <div className="rp-face">
                <Face spec={ch.face} color={ch.color} label={ch.name} scene={id} image={ch.avatar} sceneImage={ch.scene} art={ch.art} />
                <LevelRing rel={rel} color={ch.color} name={ch.name} />
              </div>
              <span className="od-field od-fill rp-info">
                <span className="rp-sub">
                  <b>{ch.name}</b>
                  <button className="rp-icon-btn" aria-label={story} title={story} onClick={() => openSheet(<StoryList id={id} ch={ch} />)}>
                    <Icon name="info" />{fresh && <span className="rp-dot" />}
                  </button>
                </span>
                <span className="muted small rp-desc">{tutor ? ch.topics[0]?.goal : t(`roleplay.roles.${id}`)}</span>
              </span>
              <span className="rp-actions">
                <button className="btn btn-blue" onClick={() => speakBlock ? toast(t(speakBlock)) : start(`tutor:${id}`)}><Icon name="video" /> {t("nav.live")}</button>
                <button className="btn btn-ghost rp-icon" aria-label={t("roleplay.chat")} title={t("roleplay.chat")} onClick={() => openSheet(<TopicSheet who={id} voice={false} />)}><Icon name="chat" /></button>
                <button className="btn btn-ghost rp-icon" aria-label={t("roleplay.call")} title={t("roleplay.call")} onClick={() => speakBlock ? toast(t(speakBlock)) : openSheet(<TopicSheet who={id} voice />)}><Icon name="phone" /></button>
              </span>
            </div>
          );
        })}
        {/* Add / manage tutors lives at the end of the cast, opening the same sheet the old "Manage" card did. */}
        <button className="card rp-row rp-add" onClick={() => openSheet(<TutorsSheet />)}>
          <span className="rp-face rp-add-face"><Icon name="user" /></span>
          <span className="od-field od-fill"><b>{t("tutorManage.add")}</b><span className="muted small">{t("tutorManage.cardDesc")}</span></span>
        </button>
      </div>
    </>
  );
}

/** Friends = the other profiles on this device (local-first, no accounts). */
function useOtherProfiles() {
  const { profile } = useApp();
  const [others, setOthers] = useState<db.Profile[]>([]);
  useEffect(() => { db.listProfiles().then((ps) => setOthers(ps.filter((p) => p.id !== profile?.id))); }, [profile?.id]);
  // Their stats may be from an earlier week: count weekly XP only if it is this week's league.
  return others.map((p) => ({ ...p, weekXp: p.stats.league?.week === profile?.stats.league?.week ? p.stats.weekXp : 0 }))
    .sort((a, b) => b.weekXp - a.weekXp);
}

export function Friends() {
  const { t } = useTranslation();
  const { logout } = useApp();
  const friends = useOtherProfiles();
  return (
    <>
      <h1 className="section-title" style={{ marginTop: "var(--s-6)" }}>{t("friends.title")}</h1>
      <p className="muted" style={{ marginBottom: "var(--s-4)" }}>{t("friends.subtitle")}</p>
      {!friends.length && <EmptyState text={t("friends.empty")} />}
      <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        {friends.map((f) => (
          <div className="card od-row" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties} key={f.id}>
            <span className="avatar" style={{ background: f.color }}>{f.name[0]}</span>
            <span className="od-field od-fill"><b>{f.name}</b><span className="muted small">{t("friends.weekXp", { count: f.weekXp })}</span></span>
            <span className="od-row" style={{ "--od-gap": "var(--s-2)", color: "var(--green)", fontWeight: 900 } as React.CSSProperties} aria-label={t("friends.streak", { count: f.stats.streak })}><Icon name="roots" />{f.stats.streak}</span>
          </div>
        ))}
      </div>
      <button className="btn btn-primary btn-block" style={{ marginTop: "var(--s-5)" }} onClick={logout}>{t("friends.add")}</button>
    </>
  );
}

/** Built from the learner's own state; nothing is pushed from outside. */
export function Notifications() {
  const { t } = useTranslation();
  const { s } = useApp();
  const { rows, name, last } = useLeague();
  const ahead = useOtherProfiles().find((f) => f.weekXp > s.weekXp);
  const rank = rows.findIndex((r) => r.me) + 1;
  const items: { icon: IconName; title: string; desc: string }[] = [
    s.lastActive === today()
      ? { icon: "roots", title: t("notifications.streakSafe"), desc: t("notifications.streakSafeDesc", { count: s.streak }) }
      : { icon: "roots", title: t(s.streak ? "notifications.streakRisk" : "notifications.streakStart"), desc: t(s.streak ? "notifications.streakRiskDesc" : "notifications.streakStartDesc", { count: s.streak }) },
  ];
  if (s.gameOn) items.push({ icon: "trophy", title: t("notifications.league", { rank, name }), desc: !zones(s.league?.tier ?? 0).up ? t("notifications.leagueTop", { count: DEMOTE }) : t(rank <= PROMOTE ? "notifications.leagueUp" : "notifications.leagueChase", { count: PROMOTE }) });
  if (s.gameOn && last && last !== "stay") items.push({ icon: "trophy", title: t(last === "up" ? "league.promoted" : "league.demoted", { name }), desc: "" });
  if (ahead) items.push({ icon: "users", title: t("notifications.passed", { name: ahead.name }), desc: t("notifications.passedDesc", { name: ahead.name }) });
  if (s.gameOn && s.chests) items.push({ icon: "basket", title: t("notifications.chest"), desc: t("notifications.chestDesc") });
  return (
    <>
      <h1 className="section-title" style={{ marginTop: "var(--s-6)" }}>{t("notifications.title")}</h1>
      <div className="od-stack" style={{ "--od-gap": "var(--s-4)", marginTop: "var(--s-4)" } as React.CSSProperties}>
        {items.map((n) => (
          <div className="card od-row-top" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties} key={n.title}>
            <span style={iconBox("var(--surface)", "inherit", 40, "var(--r-sm)")}><Icon name={n.icon} /></span>
            <span className="od-field od-fill"><b>{n.title}</b>{n.desc && <span className="muted small">{n.desc}</span>}</span>
          </div>
        ))}
      </div>
    </>
  );
}
