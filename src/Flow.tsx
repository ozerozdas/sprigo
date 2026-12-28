// Uninterrupted listening (#280): a short two-voice conversation heard in rounds without pausing,
// graded by how many key ideas the learner caught. Flow rules live in src/flows.ts; this screen plays audio and draws the rounds.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";
import { sfx } from "./Lesson";
import { Done, Failed, Loading, Shell, usePrewarm, useQuit, type Result } from "./Talk";
import { prewarm, speak, stopSpeaking, type Voice } from "./tts";
import { gradeFlow, loadFlow } from "./lessons";
import { speakerVoices } from "./listening";
import { EPISODE_SPEEDS } from "./episodes"; // same 0.7×/1×/1.2× range the episode player offers (src/tts.ts SPEED)
import { flowGems, flowXp, mergeCaught, type FlowExercise } from "./flows";
import { Words } from "./Words";
import { dirOf, nativeDir } from "./textDir";
import { recordSession, today, xpMult } from "./progress";
import type { Cefr } from "./course";

type Stage = "round1" | "round2" | "round3" | "reveal" | "done";
const gap = (g: string) => ({ "--od-gap": g }) as React.CSSProperties;

export function Flow({ level, unit: unitId }: { level: Cefr; unit: string }) {
  const { t } = useTranslation();
  const { course, enrollment, profile, s, setS, gainXp } = useApp();
  const lang = course?.iso ?? "en";
  const unit = course?.levels[level]?.units.find((u) => u.id === unitId);
  const [gen, setGen] = useState(0);
  const [flow, setFlow] = useState<FlowExercise | null>(null);
  const [err, setErr] = useState("");
  const [stage, setStage] = useState<Stage>("round1");
  const [notes1, setNotes1] = useState("");
  const [notes2, setNotes2] = useState("");
  const [first, setFirst] = useState<number[] | null>(null);
  const [final, setFinal] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [gradeErr, setGradeErr] = useState(false);
  const [speed, setSpeed] = useState(1);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const [heard1, setHeard1] = useState(false);
  const [heard3, setHeard3] = useState(false);
  const [marks, setMarks] = useState<Record<number, "hear" | "word">>({});
  const [playing, setPlaying] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const run = useRef(0);
  const loadId = useRef(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { quit, askQuit } = useQuit(!!flow && stage !== "done");
  usePrewarm(lang);
  useEffect(() => { prewarm(lang, { gender: "m" }).catch(() => {}); }, [lang]);

  useEffect(() => {
    if (!course || !enrollment || !profile) return;
    if (!unit) { setFlow(null); setErr(t("error.title")); return; }
    let live = true;
    const mine = ++loadId.current;
    run.current++;
    stopSpeaking();
    setFlow(null); setErr(""); setStage("round1"); setNotes1(""); setNotes2(""); setFirst(null); setFinal(null);
    setBusy(false); setGradeErr(false); setSpeed(1); setHeard1(false); setHeard3(false); setMarks({}); setResult(null); setPlaying(false); setActive(null);
    loadFlow(enrollment.id, { course, level, native: profile.native_lang }, unit, gen > 0)
      .then((f) => live && mine === loadId.current && setFlow(f), () => live && mine === loadId.current && setErr(t("flow.failed")));
    return () => { live = false; };
  }, [gen, enrollment?.id, course, level, unit, profile?.id, profile?.native_lang, t]);

  useEffect(() => () => { run.current++; stopSpeaking(); }, []);
  // Move focus to the new stage heading so screen readers announce each round or the reveal.
  useEffect(() => {
    if (!flow || stage === "done") return;
    headingRef.current?.focus();
  }, [stage, flow]);

  const voices = useMemo(() => speakerVoices(flow?.lines ?? []), [flow]);
  const voiceOf = (speaker: string): Voice => ({ gender: voices[speaker] ?? "f" });

  const stopPlayback = () => { run.current++; stopSpeaking(); setPlaying(false); setActive(null); };
  const playLine = (i: number) => {
    const line = flow?.lines[i];
    if (!line) return;
    const mine = ++run.current;
    setPlaying(false);
    setActive(i);
    speak(line.text, lang, voiceOf(line.speaker)).catch(() => {}).finally(() => { if (mine === run.current) setActive(null); });
  };
  const playAll = async (round: "round1" | "round2" | "round3") => {
    if (!flow || busy) return;
    const mine = ++run.current;
    setPlaying(true);
    if (round === "round1") setHeard1(true);
    try {
      for (const [i, line] of flow.lines.entries()) {
        if (mine !== run.current) return;
        setActive(i);
        // Round 2 uses the chosen speed; rounds 1 and 3 leave the learner's voice speed setting in charge.
        const rate = round === "round2" ? speedRef.current : undefined;
        try { await speak(line.text, lang, voiceOf(line.speaker), undefined, rate); } catch { /* speak falls back on its own */ }
        if (mine !== run.current) return;
      }
    } finally {
      if (mine === run.current) {
        setPlaying(false); setActive(null);
        if (round === "round3") setHeard3(true); // playback finished or failed: the final round is done
      }
    }
  };
  const togglePlay = () => { if (playing) stopPlayback(); else void playAll("round2"); };

  const grade = async (text: string, round: 1 | 2) => {
    if (!flow || !course || !profile || busy) return;
    stopPlayback(); // cut any audio still running before the stage moves on
    setGradeErr(false);
    const mine = loadId.current;
    setBusy(true);
    try {
      const res = text.trim()
        ? await gradeFlow({ course, level, native: profile.native_lang }, flow.ideas, text)
        : { ok: true as const, caught: [] };
      if (mine !== loadId.current) return;
      if (!res.ok) { setGradeErr(true); return; }
      if (round === 1) { setFirst(res.caught); setStage("round2"); }
      else { setFinal(mergeCaught(first ?? [], res.caught)); setStage("round3"); }
    } finally { if (mine === loadId.current) setBusy(false); }
  };

  const advance = () => {
    if (stage === "round3") { stopPlayback(); setStage("reveal"); }
  };
  const finish = () => {
    const caught = final?.length ?? 0;
    const xp = flowXp(caught) * xpMult(s), gems = flowGems(caught);
    setS((x) => recordSession(x, { xp, gems, kind: "practice" }, today()));
    void gainXp(xp);
    stopPlayback();
    sfx("done");
    setResult({ xp, gems });
    setStage("done");
  };

  const title = flow?.title || t("flow.title");
  const scoreLine = (text: string) => <p role="status" aria-live="polite" style={{ margin: 0, fontWeight: 800 }}>{text}</p>;
  const lines = flow && (
    <div className="chat" role="group" aria-label={t("flow.transcript")}>
      {flow.lines.map((line, i) => (
        <button key={i} className={`bubble story-line${active === i ? " playing" : ""}`} onClick={() => playLine(i)}
          title={t("listening.playLine", { n: i + 1 })}>
          <b className="small" style={{ color: "var(--blue)" }}>{line.speaker}</b>
          <span dir={dirOf(lang)}>{line.text}</span>
          {line.translation && <small dir={nativeDir(profile?.native_lang)}>{line.translation}</small>}
        </button>
      ))}
    </div>
  );
  const notesField = (id: string, label: string, placeholder: string, value: string, onChange: (v: string) => void) => (
    <label className="od-field" htmlFor={id}>
      <span style={{ fontWeight: 800 }}>{t(label)}</span>
      <textarea id={id} className="input" rows={4} value={value} disabled={busy} placeholder={t(placeholder)} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
  const singleRound = stage === "round3" ? "round3" : "round1";
  const singleDone = stage === "round3" ? heard3 : heard1;
  const controls = stage === "round2"
    ? <div className="od-row" style={{ ...gap("var(--s-3)"), flexWrap: "wrap" }}>
      <button className="btn btn-blue" disabled={busy} onClick={togglePlay}>
        <Icon name={playing ? "pause" : "play"} />{t(playing ? "flow.stop" : "flow.play")}
      </button>
      <div className="od-row" role="group" aria-label={t("flow.speed")} style={gap("var(--s-2)")}>
        {EPISODE_SPEEDS.map((r) => (
          <button key={r} className={`btn ${speed === r ? "btn-blue" : "btn-ghost"}`} aria-pressed={speed === r} disabled={busy} onClick={() => setSpeed(r)}>
            {r}×
          </button>
        ))}
      </div>
    </div>
    : <button className="btn btn-blue" disabled={playing || singleDone || busy} onClick={() => void playAll(singleRound)}>
      <Icon name={!playing && singleDone ? "check" : "play"} />{t(playing ? "flow.playing" : singleDone ? "flow.played" : "flow.play")}
    </button>;

  let body: React.ReactNode, footer: React.ReactNode;
  if (err) body = <Failed msg={err} retry={() => setGen((g) => g + 1)} quit={quit} />;
  else if (!flow) body = <Loading title={t("flow.title")} />;
  else if (stage === "done" && result) {
    body = <>
      <Done title={t("flow.done")} r={result} />
      <div className="od-stack" style={{ ...gap("var(--s-4)"), marginTop: "var(--s-6)", textAlign: "start" }}>
        <h3 style={{ fontWeight: 900 }}>{t("flow.transcript")}</h3>
        {lines}
      </div>
    </>;
    footer = <><span /><button className="btn btn-primary" onClick={quit}>{t("lesson.end")}</button></>;
  } else if (stage === "reveal") {
    const missed = flow.ideas.map((idea, i) => ({ idea, i })).filter(({ i }) => !(final ?? []).includes(i));
    body = <>
      <h2 className="ex-title" lang={lang} dir={dirOf(lang)}>{title}</h2>
      <div className="od-stack" style={gap("var(--s-4)")}>
        {first && final && scoreLine(t("flow.finalScore", { first: first.length, last: final.length, total: flow.ideas.length }))}
        <h3 ref={headingRef} tabIndex={-1} style={{ fontWeight: 900, margin: 0 }}>{t("flow.transcript")}</h3>
        {lines}
        {missed.length === 0
          ? <p className="muted small" role="status" style={{ margin: 0 }}>{t("flow.allCaught")}</p>
          : <>
            <h3 style={{ fontWeight: 900, margin: 0 }}>{t("flow.missedTitle")}</h3>
            {missed.map(({ idea, i }, n) => (
              <div key={i} className="card od-stack flow-missed" style={gap("var(--s-2)")}>
                <b className="small">{t("flow.missedIdea", { n: n + 1 })}</b>
                <div className="od-row" style={{ ...gap("var(--s-2)"), flexWrap: "wrap" }}>
                  <button className="btn btn-ghost" aria-pressed={marks[i] === "hear"} onClick={() => setMarks((m) => ({ ...m, [i]: "hear" }))}>
                    <Icon name="headphones" />{t("flow.couldntHear")}
                  </button>
                  <button className="btn btn-ghost" aria-pressed={marks[i] === "word"} onClick={() => setMarks((m) => ({ ...m, [i]: "word" }))}>
                    <Icon name="book" />{t("flow.didntKnowWord")}
                  </button>
                </div>
                {marks[i] === "word" && <>
                  <p lang={lang} dir={dirOf(lang)} style={{ margin: 0, fontWeight: 800 }}>
                    <Words text={idea.text} lang={lang} />
                  </p>
                  {idea.translation && <p className="muted small" dir={nativeDir(profile?.native_lang)} style={{ margin: 0 }}>{idea.translation}</p>}
                  <p className="muted small" style={{ margin: 0 }}>{t("flow.tapWordHint")}</p>
                </>}
              </div>
            ))}
          </>}
      </div>
    </>;
    footer = <><span className="muted small">{t("flow.revealHint")}</span><button className="btn btn-primary" onClick={finish}>{t("flow.finish")}</button></>;
  } else {
    body = <>
      <h2 className="ex-title" lang={lang} dir={dirOf(lang)}>{title}</h2>
      <div className="od-stack" style={gap("var(--s-4)")}>
        <h3 ref={headingRef} tabIndex={-1} style={{ fontWeight: 900, margin: 0 }}>{t(`flow.${stage}`)}</h3>
        {stage === "round2" && first && scoreLine(t("flow.round1Score", { caught: first.length, total: flow.ideas.length }))}
        {stage === "round3" && first && final && scoreLine(t("flow.finalScore", { first: first.length, last: final.length, total: flow.ideas.length }))}
        {controls}
        <p className="muted small" style={{ margin: 0 }}>{t(`flow.${stage}Hint`)}</p>
        {gradeErr && <p className="muted small" role="status" style={{ margin: 0 }}>{t("flow.gradeFailed")}</p>}
        {stage === "round1" && notesField("flow-notes-1", "flow.notesLabel", "flow.notesPlaceholder", notes1, setNotes1)}
        {stage === "round2" && notesField("flow-notes-2", "flow.additionsLabel", "flow.additionsPlaceholder", notes2, setNotes2)}
      </div>
    </>;
    footer = stage === "round1"
      ? <><span /><button className="btn btn-primary" disabled={busy} onClick={() => void grade(notes1, 1)}>{t(busy ? "flow.scoring" : "flow.next")}</button></>
      : stage === "round2"
        ? <><span /><button className="btn btn-primary" disabled={busy} onClick={() => void grade(`${notes1}\n${notes2}`, 2)}>{t(busy ? "flow.scoring" : "flow.next")}</button></>
        : <><span className="muted small">{t("flow.round3Hint")}</span><button className="btn btn-primary" disabled={!heard3} onClick={advance}>{t("flow.continue")}</button></>;
  }
  const progress = !flow ? 0 : stage === "round1" ? 15 : stage === "round2" ? 40 : stage === "round3" ? 65 : stage === "reveal" ? 85 : 100;
  return <Shell label={title} progress={progress} onClose={askQuit}
    onRegen={flow && stage !== "done" ? () => setGen((g) => g + 1) : undefined} body={body} footer={footer} />;
}
