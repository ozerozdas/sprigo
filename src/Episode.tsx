// Listening episode (#47): a 3–5 minute graded episode with transcript, speed control, background playback and
// a comprehension quiz. Generation lives in src/lessons.ts / src/episodes.ts; playback in src/episodePlayer.ts.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";
import { sfx } from "./Lesson";
import { Done, Failed, Loading, Shell, usePrewarm, type Result } from "./Talk";
import { prewarm } from "./tts";
import { loadEpisode } from "./lessons";
import {
  checkAnswer, lastQuestion, listeningGems, listeningXp, mistakeItem, nextQuestion, openQuiz, selectOption, type Quiz,
} from "./listening";
import { EPISODE_SPEEDS, episodeId, type ListeningEpisode } from "./episodes";
import { pauseEpisode, playEpisode, setEpisodeRate, stopEpisode, useEpisodePlayback, type EpisodeTrack } from "./episodePlayback";
import { inField, keyAction, type KeyState } from "./keys";
import { dirOf, nativeDir } from "./textDir";
import * as db from "./db";
import { recordSession, today, xpMult } from "./progress";
import type { Cefr } from "./course";

type Stage = "listen" | "quiz" | "done";
const gap = (g: string) => ({ "--od-gap": g }) as React.CSSProperties;
const finePointer = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

export function Episode({ level, unit: unitId }: { level: Cefr; unit: string }) {
  const { t } = useTranslation();
  const { course, enrollment, profile, s, setS, gainXp, sheet, endLesson } = useApp();
  const lang = course?.iso ?? "en";
  const id = episodeId(level, unitId);
  const unit = course?.levels[level]?.units.find((u) => u.id === unitId);
  const [gen, setGen] = useState({ n: 0, fresh: false });
  const reload = (fresh: boolean) => setGen((g) => ({ n: g.n + 1, fresh }));
  const [episode, setEpisode] = useState<ListeningEpisode | null>(null);
  const [err, setErr] = useState("");
  const [stage, setStage] = useState<Stage>("listen");
  const [quiz, setQuiz] = useState<Quiz>(openQuiz);
  const [result, setResult] = useState<Result | null>(null);
  const [transcript, setTranscript] = useState(false);
  const [localRate, setLocalRate] = useState(1);
  const playback = useEpisodePlayback();
  const active = playback?.id === id ? playback : null;
  const rate = active?.rate ?? localRate;
  const playing = !!active?.playing;
  usePrewarm(lang);
  useEffect(() => { prewarm(lang, { gender: "m" }).catch(() => {}); }, [lang]);

  useEffect(() => {
    if (!course || !enrollment || !profile) return;
    if (!unit) { setEpisode(null); setErr(t("error.title")); return; }
    let live = true;
    setEpisode(null); setErr(""); setStage("listen"); setQuiz(openQuiz()); setResult(null); setTranscript(false);
    const clearFresh = () => setGen((g) => (g.n === gen.n && g.fresh ? { ...g, fresh: false } : g));
    loadEpisode(enrollment.id, { course, level, native: profile.native_lang }, unit, gen.fresh)
      .then((e) => {
        if (!live) return;
        setEpisode(e);
        clearFresh(); // the next unrelated re-run (language/course switch) resumes from cache instead of regenerating
      }, (e) => {
        if (!live) return;
        setErr((e as Error).message);
        clearFresh();
      });
    return () => { live = false; };
  }, [gen.n, enrollment?.id, course, level, unit, profile?.id, profile?.native_lang, t]);

  const title = episode?.title || t("episode.title");
  const qs = episode?.questions ?? [];
  const q = stage === "quiz" ? qs[quiz.index] ?? null : null;
  const revealed = stage === "done" || (stage === "quiz" && quiz.checked && lastQuestion(quiz, qs.length)) || (stage === "listen" && transcript);
  const track: EpisodeTrack | null = episode && { id, level, unit: unitId, title, lang, lines: episode.lines };
  const quit = () => endLesson(); // playback keeps going in the background
  const regenerate = () => { stopEpisode(); reload(true); };

  const togglePlay = () => {
    if (!track) return;
    if (playing) pauseEpisode(); else playEpisode(track, { rate });
  };
  const pickRate = (r: number) => {
    setLocalRate(r);
    if (active) setEpisodeRate(r);
  };
  const playLine = (i: number) => {
    if (track) playEpisode(track, { from: i, rate });
  };

  const check = () => {
    if (!q || !episode) return;
    const next = checkAnswer(quiz, q);
    if (next === quiz) return;
    const ok = next.correct > quiz.correct;
    setQuiz(next);
    sfx(ok ? "ok" : "bad");
    if (!ok && enrollment) void db.addMistake(enrollment.id, mistakeItem(episode, q)).catch(() => {}); // wrong answers join the practice queue
  };
  const finish = () => {
    const xp = listeningXp(quiz.correct) * xpMult(s), gems = listeningGems(quiz.correct);
    setS((x) => recordSession(x, { xp, gems, kind: "practice" }, today()));
    void gainXp(xp);
    stopEpisode();
    sfx("done");
    setResult({ xp, gems });
    setStage("done");
  };
  const advance = () => {
    if (!episode) return;
    if (stage === "listen") { pauseEpisode(); setTranscript(false); setStage("quiz"); return; }
    if (!quiz.checked) return;
    if (!lastQuestion(quiz, qs.length)) { setQuiz(nextQuestion(quiz)); return; }
    finish();
  };

  // Keyboard: digits pick an answer, Enter is the footer button, Space replays the active (or first) line.
  const keyState: KeyState = {
    kind: q && !quiz.checked ? "choice" : "other",
    answered: quiz.checked,
    options: q?.options.length ?? 0,
    listen: !!track && stage === "listen",
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sheet || inField(e.target)) return;
      const a = keyAction(e, keyState);
      if (!a) return;
      e.preventDefault();
      if (a.do === "pick") return setQuiz(selectOption(quiz, a.index));
      if (a.do === "listen") return playLine(active?.index ?? 0);
      if (a.do !== "primary") return;
      if (err) return reload(false);
      if (!episode) return;
      if (stage === "done") return quit();
      if (stage === "quiz" && q && !quiz.checked) { if (quiz.selected !== null) check(); return; }
      advance();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const controls = (
    <div className="od-row" style={{ ...gap("var(--s-3)"), flexWrap: "wrap" }}>
      <button className="btn btn-blue" onClick={togglePlay} disabled={!track}>
        <Icon name={playing ? "pause" : "play"} />{t(playing ? "episode.pause" : active && active.index < (episode?.lines.length ?? 0) ? "episode.resume" : "episode.play")}
      </button>
      <button className="btn btn-ghost" onClick={stopEpisode} disabled={!active}>
        <Icon name="x" />{t("episode.stop")}
      </button>
      <div className="od-row" role="group" aria-label={t("episode.speed")} style={gap("var(--s-2)")}>
        {EPISODE_SPEEDS.map((r) => (
          <button key={r} className={`btn ${rate === r ? "btn-blue" : "btn-ghost"}`} aria-pressed={rate === r} onClick={() => pickRate(r)}>
            {r}×
          </button>
        ))}
      </div>
      {stage === "listen" && (
        <button className="btn btn-ghost" aria-pressed={transcript} onClick={() => setTranscript((x) => !x)}>
          <Icon name="captions" />{t(transcript ? "episode.hideTranscript" : "episode.showTranscript")}
        </button>
      )}
    </div>
  );

  const lines = episode && (
    <div className="chat" role="group" aria-label={t("episode.transcript")}>
      {episode.lines.map((line, i) => (
        <button key={i} className={`bubble story-line${active?.playing && active.index === i ? " playing" : ""}`}
          onClick={() => playLine(i)} title={t("episode.playLine", { n: i + 1 })}>
          <b className="small" style={{ color: "var(--blue)" }}>{line.speaker}</b>
          <span dir={dirOf(lang)}>{line.text}</span>
          {line.translation && <small dir={nativeDir(profile?.native_lang)}>{line.translation}</small>}
        </button>
      ))}
    </div>
  );

  let body: React.ReactNode, footer: React.ReactNode;
  if (err) body = <Failed msg={err} retry={() => reload(false)} quit={quit} />;
  else if (!episode) body = <Loading title={t("episode.title")} />;
  else if (stage === "done" && result) {
    body = <>
      <Done title={t("episode.done")} r={result} />
      <div className="od-stack" style={{ ...gap("var(--s-4)"), marginTop: "var(--s-6)", textAlign: "start" }}>
        <h3 style={{ fontWeight: 900 }}>{t("episode.transcript")}</h3>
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
        {stage === "listen" && <p className="muted small" style={{ margin: 0 }} role="status">
          {active ? t("episode.progress", { n: Math.min(active.index + 1, episode.lines.length), total: episode.lines.length }) : t("episode.hint")}
        </p>}
        {stage === "listen" && active && <p className="muted small" style={{ margin: 0 }}>{t("episode.hint")}</p>}
        {revealed && <>
          <h3 style={{ fontWeight: 900, margin: 0 }}>{t("episode.transcript")}</h3>
          {lines}
        </>}
        {stage === "quiz" && q && <div>
          <p className="muted small" style={{ fontWeight: 800, margin: "0 0 var(--s-2)" }}>{t("episode.questionN", { n: quiz.index + 1, total: qs.length })}</p>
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
      ? <><span className="muted small">{t("episode.tapHint")}</span><button className="btn btn-primary" onClick={advance}>{t("episode.startQuiz")}</button></>
      : q && !quiz.checked
        ? <><span className="muted small">{t("episode.answerHint")}</span><button className="btn btn-primary" disabled={quiz.selected === null} onClick={check}>{t("lesson.check")}</button></>
        : <>
          <span className={`fb ${q && quiz.selected === q.answer ? "good" : "bad"}`}>{t(q && quiz.selected === q.answer ? "lesson.correct" : "lesson.wrong")}</span>
          <button className="btn btn-primary" onClick={advance}>{t(lastQuestion(quiz, qs.length) ? "lesson.finish" : "lesson.continue")}</button>
        </>;
  }
  const progress = result ? 100 : !episode || stage === "listen" ? 0 : stage === "done" ? 100 : ((quiz.index + (quiz.checked ? 1 : 0)) / Math.max(qs.length, 1)) * 100;
  return <Shell label={title} progress={progress} onClose={quit}
    onRegen={episode && stage !== "done" ? regenerate : undefined} body={body} footer={footer} />;
}

/** Persistent mini-player shown on other screens while an episode is playing or paused. */
export function EpisodePlayerBar() {
  const { t } = useTranslation();
  const { lessonId, sheet, startLesson } = useApp();
  const p = useEpisodePlayback();
  if (!p || lessonId || sheet || (!p.playing && p.index >= p.lines.length)) return null;
  const n = Math.min(p.index + 1, p.lines.length);
  return (
    <div className="episode-bar" role="region" aria-label={t("episode.title")}>
      <button className="icon-btn" aria-label={t(p.playing ? "episode.pause" : "episode.resume")}
        onClick={() => (p.playing ? pauseEpisode() : playEpisode(p))}>
        <Icon name={p.playing ? "pause" : "play"} />
      </button>
      <button className="episode-bar-main" onClick={() => startLesson(p.id)} aria-label={`${t("episode.open")}: ${p.title}`}>
        <b>{p.title}</b>
        <span className="muted small">{t("episode.progress", { n, total: p.lines.length })}</span>
      </button>
      <button className="icon-btn" aria-label={t("episode.stop")} onClick={stopEpisode}><Icon name="x" /></button>
    </div>
  );
}
