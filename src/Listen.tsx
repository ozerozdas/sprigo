// Listening practice (#227): a short two-voice dialogue at the learner's level, then a comprehension quiz.
// Flow, voices and grading live in src/listening.ts; this screen (Listen.tsx) only plays audio and draws the quiz.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";
import { sfx } from "./Lesson";
import { Done, Failed, Loading, Shell, usePrewarm, useQuit, type Result } from "./Talk";
import { prewarm, speak, SPEED, stopSpeaking, type Voice } from "./tts";
import { loadListening } from "./lessons";
import {
  checkAnswer, lastQuestion, listeningGems, listeningXp, mistakeItem, nextQuestion, openQuiz, selectOption, speakerVoices,
  type ListeningDialogue, type Quiz,
} from "./listening";
import { inField, keyAction, type KeyState } from "./keys";
import { dirOf, nativeDir } from "./textDir";
import * as db from "./db";
import { recordSession, today, xpMult } from "./progress";
import type { Cefr } from "./course";

type Stage = "listen" | "quiz" | "done";
const gap = (g: string) => ({ "--od-gap": g }) as React.CSSProperties;
const finePointer = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

export function Listening({ level, unit: unitId }: { level: Cefr; unit: string }) {
  const { t } = useTranslation();
  const { course, enrollment, profile, s, setS, gainXp, sheet } = useApp();
  const lang = course?.iso ?? "en";
  const unit = course?.levels[level]?.units.find((u) => u.id === unitId);
  const [gen, setGen] = useState(0);
  const [dialogue, setDialogue] = useState<ListeningDialogue | null>(null);
  const [err, setErr] = useState("");
  const [stage, setStage] = useState<Stage>("listen");
  const [quiz, setQuiz] = useState<Quiz>(openQuiz);
  const [slow, setSlow] = useState(false);
  const slowRef = useRef(slow);
  slowRef.current = slow;
  const [playing, setPlaying] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const run = useRef(0);
  const { quit, askQuit } = useQuit(!!dialogue && stage !== "done");
  usePrewarm(lang);
  useEffect(() => { prewarm(lang, { gender: "m" }).catch(() => {}); }, [lang]);

  useEffect(() => {
    if (!course || !enrollment || !profile) return;
    if (!unit) { setDialogue(null); setErr(t("error.title")); return; }
    let live = true;
    run.current++;
    stopSpeaking();
    setDialogue(null); setErr(""); setStage("listen"); setQuiz(openQuiz()); setResult(null); setPlaying(false); setActive(null);
    loadListening(enrollment.id, { course, level, native: profile.native_lang }, unit, gen > 0)
      .then((d) => live && setDialogue(d), (e) => live && setErr((e as Error).message));
    return () => { live = false; };
  }, [gen, enrollment?.id, course, level, unit, profile?.id, profile?.native_lang, t]);

  useEffect(() => () => { run.current++; stopSpeaking(); }, []);

  const qs = dialogue?.questions ?? [];
  const voices = useMemo(() => speakerVoices(dialogue?.lines ?? []), [dialogue]);
  const q = stage === "quiz" ? qs[quiz.index] ?? null : null;
  const revealed = stage === "done" || (stage === "quiz" && quiz.checked && lastQuestion(quiz, qs.length));
  const voiceOf = (speaker: string): Voice => ({ gender: voices[speaker] ?? "f" });

  const stopPlayback = () => { run.current++; stopSpeaking(); setPlaying(false); setActive(null); };
  const playLine = (i: number) => {
    const line = dialogue?.lines[i];
    if (!line) return;
    const mine = ++run.current;
    setPlaying(false);
    setActive(i);
    const rate = slowRef.current ? SPEED.slow : undefined;
    speak(line.text, lang, voiceOf(line.speaker), undefined, rate).catch(() => {}).finally(() => { if (mine === run.current) setActive(null); });
  };
  const playAll = async () => {
    if (!dialogue) return;
    const mine = ++run.current;
    setPlaying(true);
    for (const [i, line] of dialogue.lines.entries()) {
      if (mine !== run.current) return;
      setActive(i);
      const rate = slowRef.current ? SPEED.slow : undefined; // reads the toggle before each line, so mid-playback changes apply
      try { await speak(line.text, lang, voiceOf(line.speaker), undefined, rate); } catch { /* speak falls back on its own */ }
      if (mine !== run.current) return;
    }
    if (mine === run.current) { setPlaying(false); setActive(null); }
  };
  const togglePlay = () => { if (playing) stopPlayback(); else void playAll(); };

  const check = () => {
    if (!q || !dialogue) return;
    const next = checkAnswer(quiz, q);
    if (next === quiz) return;
    const ok = next.correct > quiz.correct;
    setQuiz(next);
    sfx(ok ? "ok" : "bad");
    if (!ok && enrollment) void db.addMistake(enrollment.id, mistakeItem(dialogue, q)).catch(() => {}); // wrong answers join the practice queue
  };
  const finish = () => {
    const xp = listeningXp(quiz.correct) * xpMult(s), gems = listeningGems(quiz.correct);
    setS((x) => recordSession(x, { xp, gems, kind: "practice" }, today()));
    void gainXp(xp);
    stopPlayback();
    sfx("done");
    setResult({ xp, gems });
    setStage("done");
  };
  const advance = () => {
    if (!dialogue) return;
    if (stage === "listen") { stopPlayback(); setStage("quiz"); return; }
    if (!quiz.checked) return;
    if (!lastQuestion(quiz, qs.length)) { setQuiz(nextQuestion(quiz)); return; }
    finish();
  };

  // Keyboard: digits pick an answer, Enter is the footer button, Space replays the active (or first) line.
  const keyState: KeyState = {
    kind: q && !quiz.checked ? "choice" : "other",
    answered: quiz.checked,
    options: q?.options.length ?? 0,
    listen: !!dialogue && stage !== "done",
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sheet || inField(e.target)) return;
      const a = keyAction(e, keyState);
      if (!a) return;
      e.preventDefault();
      if (a.do === "pick") return setQuiz(selectOption(quiz, a.index));
      if (a.do === "listen") return playLine(active ?? 0);
      if (a.do !== "primary") return;
      if (err) return setGen((g) => g + 1);
      if (!dialogue) return;
      if (stage === "done") return quit();
      if (stage === "quiz" && q && !quiz.checked) { if (quiz.selected !== null) check(); return; }
      advance();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const title = dialogue?.title || t("listening.title");
  const controls = (
    <div className="od-row" style={{ ...gap("var(--s-3)"), flexWrap: "wrap" }}>
      <button className="btn btn-blue" onClick={togglePlay}>
        <Icon name={playing ? "pause" : "play"} />{t(playing ? "listening.stop" : "listening.play")}
      </button>
      <button className="btn btn-ghost" aria-pressed={slow} onClick={() => setSlow((x) => !x)}>
        <Icon name="clock" />{t("listening.slow")} · {SPEED.slow}×
      </button>
    </div>
  );
  const lines = dialogue && (
    <div className="chat" role="group" aria-label={t("listening.dialogue")}>
      {dialogue.lines.map((line, i) => (
        <button key={i} className={`bubble story-line${active === i ? " playing" : ""}`} onClick={() => playLine(i)}
          title={t("listening.playLine", { n: i + 1 })} {...(revealed ? {} : { "aria-label": t("listening.playLine", { n: i + 1 }) })}>
          <b className="small" style={{ color: "var(--blue)" }}>{line.speaker}</b>
          {revealed
            ? <>
              <span dir={dirOf(lang)}>{line.text}</span>
              {line.translation && <small dir={nativeDir(profile?.native_lang)}>{line.translation}</small>}
            </>
            : <span className="muted small"><Icon name="headphones" /> {t("listening.lineN", { n: i + 1 })}</span>}
        </button>
      ))}
    </div>
  );

  let body: React.ReactNode, footer: React.ReactNode;
  if (err) body = <Failed msg={err} retry={() => setGen((g) => g + 1)} quit={quit} />;
  else if (!dialogue) body = <Loading title={t("listening.title")} />;
  else if (stage === "done" && result) {
    body = <>
      <Done title={t("listening.done")} r={result} />
      <div className="od-stack" style={{ ...gap("var(--s-4)"), marginTop: "var(--s-6)", textAlign: "start" }}>
        <h3 style={{ fontWeight: 900 }}>{t("listening.transcript")}</h3>
        {controls}
        {lines}
      </div>
    </>;
    footer = <><span /><button className="btn btn-primary" onClick={quit}>{t("lesson.end")}</button></>;
  } else {
    body = <>
      <h2 className="ex-title" lang={lang} dir={dirOf(lang)}>{title}</h2>
      <div className="od-stack" style={gap("var(--s-4)")}>
        {controls}
        {stage === "listen" && <p className="muted small" style={{ margin: 0 }}>{t("listening.hint")}</p>}
        {revealed && <h3 style={{ fontWeight: 900, margin: 0 }}>{t("listening.transcript")}</h3>}
        {lines}
        {stage === "quiz" && q && <div>
          <p className="muted small" style={{ fontWeight: 800, margin: "0 0 var(--s-2)" }}>{t("listening.questionN", { n: quiz.index + 1, total: qs.length })}</p>
          <h3 style={{ fontWeight: 900, marginBottom: "var(--s-4)" }} dir={nativeDir(profile?.native_lang)}>{q.prompt}</h3>
          <div className="opt-grid">
            {q.options.map((o, oi) => (
              <button key={oi} disabled={quiz.checked && oi !== quiz.selected} onClick={(e) => {
                if (e.detail > 1) return; // the second click of a double-click belongs to onDoubleClick
                if (quiz.checked) return advance();
                setQuiz(selectOption(quiz, oi));
              }} onDoubleClick={() => { if (finePointer() && !quiz.checked && quiz.selected === oi) check(); }}
                className={`opt ${quiz.checked ? (oi === q.answer ? "correct" : oi === quiz.selected ? "wrong" : "") : oi === quiz.selected ? "sel" : ""}`}>
                <span className="opt-num">{oi + 1}</span><span lang={lang} dir={dirOf(lang)}>{o}</span>
              </button>
            ))}
          </div>
          {!quiz.checked && <p className="muted small dblclick-hint">{t("lesson.dblClickHint")}</p>}
        </div>}
      </div>
    </>;
    footer = stage === "listen"
      ? <><span className="muted small">{t("listening.tapHint")}</span><button className="btn btn-primary" onClick={advance}>{t("listening.startQuiz")}</button></>
      : q && !quiz.checked
        ? <><span className="muted small">{t("listening.answerHint")}</span><button className="btn btn-primary" disabled={quiz.selected === null} onClick={check}>{t("lesson.check")}</button></>
        : <>
          <span className={`fb ${q && quiz.selected === q.answer ? "good" : "bad"}`}>{t(q && quiz.selected === q.answer ? "lesson.correct" : "lesson.wrong")}</span>
          <button className="btn btn-primary" onClick={advance}>{t(lastQuestion(quiz, qs.length) ? "lesson.finish" : "lesson.continue")}</button>
        </>;
  }
  const progress = result ? 100 : !dialogue || stage === "listen" ? 0 : stage === "done" ? 100 : ((quiz.index + (quiz.checked ? 1 : 0)) / Math.max(qs.length, 1)) * 100;
  return <Shell label={title} progress={progress} onClose={askQuit}
    onRegen={dialogue && stage !== "done" ? () => setGen((g) => g + 1) : undefined} body={body} footer={footer} />;
}
