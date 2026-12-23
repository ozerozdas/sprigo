// In-app feedback and surveys (#233): the sheet behind Settings → Send feedback, and the one survey card the Learn
// screen may show. Every network call and the wire format live in src/feedback.ts; this file is the UI.
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApp } from "./store";
import { getSetting, lessonCount, setSetting } from "./db";
import { log } from "./devlog";
import { Icon } from "./icons";
import { openLink } from "./Help";
import {
  BODY_MAX, COMMENT_MAX, FEEDBACK_NUDGE, KINDS, NUDGE_DONE, SURVEYS_CHECK, SURVEYS_DONE, doneIds, fetchActiveSurveys,
  feedbackProblem, nudgeEligible, refused, sendFeedback, sendSurveyResponse, surveyCheckOn, withDone,
  type FeedbackKind, type Survey,
} from "./feedback";

const gap = (g: string) => ({ "--od-gap": g }) as React.CSSProperties;
/** For learners who would rather write where the code is. */
export const GITHUB_ISSUES = "https://github.com/ozerozdas/sprigo/issues/new/choose";

/** Remembers this device has had its one feedback nudge (an action on it, or feedback already sent). */
let nudgeFinished = false;
const nudgeFinishedWatch = new Set<() => void>();
const markNudgeDone = () => {
  if (!nudgeFinished) { nudgeFinished = true; nudgeFinishedWatch.forEach((f) => f()); } // both nudge hosts hide at once
  void setSetting(FEEDBACK_NUDGE, NUDGE_DONE).catch((e) => log.warn("feedback", "could not save the nudge flag", e));
};

/** Shared this-session finished flag, so the Learn and rail mounts never disagree. */
function useNudgeFinished() {
  const [finished, setFinished] = useState(nudgeFinished);
  useEffect(() => {
    const update = () => setFinished(nudgeFinished);
    nudgeFinishedWatch.add(update);
    update();
    return () => { nudgeFinishedWatch.delete(update); };
  }, []);
  return finished;
}

/** The desktop breakpoint where the rail is visible (matches src/styles.css). */
function useWideRail() {
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 1100px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1100px)");
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    on();
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

/** Settings → Send feedback: kind, text with its counter, the anonymity line, and a GitHub way out. */
export function FeedbackSheet() {
  const { t } = useTranslation();
  const { closeSheet } = useApp();
  const [kind, setKind] = useState<FeedbackKind>("feature");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState("");

  const send = async () => {
    const problem = feedbackProblem(body);
    if (problem) { setErr(t(`feedback.${problem}`, { max: BODY_MAX })); return; }
    setBusy(true); setErr("");
    // A failed send keeps the text and the sheet: nothing was delivered, so the learner can try again.
    try { await sendFeedback({ kind, body }); markNudgeDone(); setSent(true); }
    catch (e) { setErr(t(refused(e) ? "feedback.rejected" : "feedback.error")); }
    finally { setBusy(false); }
  };

  if (sent) return (
    <div className="od-stack" style={gap("var(--s-4)")}>
      <h3>{t("feedback.sent")}</h3>
      <p className="muted">{t("feedback.sentDesc")}</p>
      <button className="btn btn-primary btn-block" onClick={closeSheet}>{t("feedback.close")}</button>
    </div>
  );
  return (
    <div className="od-stack" style={gap("var(--s-4)")}>
      <h3>{t("feedback.title")}</h3>
      <div className="seg" role="radiogroup" aria-label={t("feedback.kind")}>
        {KINDS.map((k) => (
          <button key={k} role="radio" aria-checked={kind === k} className={`btn ${kind === k ? "btn-blue" : "btn-ghost"}`} onClick={() => setKind(k)}>
            {t(`feedback.${k}`)}
          </button>
        ))}
      </div>
      <label className="od-field" htmlFor="feedback-body">
        <span className="muted small">{t("feedback.placeholder")}</span>
        <textarea id="feedback-body" className="input" rows={6} maxLength={BODY_MAX} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <div className="od-row" style={gap("var(--s-3)")}>
        <span className="muted small od-fill">{t("feedback.anonymous")}</span>
        <span className="muted small" aria-live="off">{t("feedback.counter", { n: body.length, max: BODY_MAX })}</span>
      </div>
      {err && <p className="small" role="alert" style={{ color: "var(--red)" }}>{err}</p>}
      <div className="od-stack sheet-actions" style={gap("var(--s-3)")}>
        <button className="btn btn-primary btn-block" disabled={busy || !body.trim()} onClick={send}>
          {t(busy ? "feedback.sending" : "feedback.send")}
        </button>
        <button className="link-btn" style={{ alignSelf: "center" }} onClick={() => void openLink(GITHUB_ISSUES)}>
          {t("feedback.github")}
        </button>
      </div>
    </div>
  );
}

/** Answered and dismissed ids this device remembers; a storage failure only means the question comes back. */
const markDone = (id: string) => {
  try { localStorage.setItem(SURVEYS_DONE, withDone(localStorage.getItem(SURVEYS_DONE), id)); } catch { /* private mode */ }
};

/** The surveys this session asks about, fetched once: the module keeps the answer, so StrictMode's second mount and a
 *  route change both reuse it instead of asking the server again. */
let asked: Promise<Survey[]> | null = null;
function surveysOnce(lang: string) {
  asked ??= (async () => {
    if (!surveyCheckOn(await getSetting(SURVEYS_CHECK).catch(() => null))) return [];
    let done: string[] = [];
    try { done = doneIds(localStorage.getItem(SURVEYS_DONE)); } catch { /* private mode */ }
    return fetchActiveSurveys(done, lang);
  })();
  return asked;
}

/** Folded to its pill for this launch, and the ids answered or skipped this session: a route change brings neither back. */
let collapsed = false;
const settled = new Set<string>();

/** Turning the check off in Settings calls this, so surveys fetched earlier this session cannot show again. */
export function forgetSurvey() { asked = Promise.resolve([]); collapsed = false; settled.clear(); }

/**
 * The Learn screen's surveys, one at a time: answering sends it and brings the next, "Skip" moves on without an
 * answer. Floating in the corner by default, where it can also fold to a pill; `inRail` puts it in the rail's
 * league slot, and `onActive` tells the host whether a survey is showing.
 */
export function SurveyCard({ inRail = false, className = "", onActive }: { inRail?: boolean; className?: string; onActive?: (on: boolean) => void } = {}) {
  const { t, i18n } = useTranslation();
  const [queue, setQueue] = useState<Survey[]>([]);
  const [total, setTotal] = useState(0);
  const [choice, setChoice] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(!collapsed);
  const [sent, setSent] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const commentId = useId();
  const pillRef = useRef<HTMLButtonElement>(null);
  const skipRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  const lang = i18n.resolvedLanguage ?? i18n.language;
  const survey = queue[0] ?? null;

  useEffect(() => {
    let live = true;
    void surveysOnce(lang).then((all) => {
      if (!live) return;
      setTotal(all.length);
      setQueue(all.filter((s) => !settled.has(s.id)));
    });
    return () => { live = false; };
  }, [lang]);

  // The pill and the card hand keyboard focus to each other; the first render never takes it.
  useEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    (open ? skipRef : pillRef).current?.focus();
  }, [open]);

  /** Drops the current survey and shows the next one, if any. */
  const next = () => {
    setQueue((q) => q.slice(1));
    setChoice(null); setComment(""); setErr(""); setSent(false); setLeaving(false);
  };

  // A sent answer is thanked for a moment; then the next survey comes, or the last card fades and goes.
  useEffect(() => {
    if (!sent) return;
    const last = queue.length <= 1;
    const fade = last ? window.setTimeout(() => setLeaving(true), 1200) : 0;
    const go = window.setTimeout(next, last ? 1600 : 900);
    return () => { clearTimeout(fade); clearTimeout(go); };
  }, [sent]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = survey !== null;
  useEffect(() => { onActive?.(active); }, [active, onActive]);
  useEffect(() => () => onActive?.(false), [onActive]);

  if (!survey) return null;
  const collapse = () => { collapsed = true; setOpen(false); };
  const expand = () => { collapsed = false; setOpen(true); };
  const skip = () => { markDone(survey.id); settled.add(survey.id); next(); };
  const answer = async () => {
    if (choice === null) return;
    setBusy(true); setErr("");
    // The server checks the `en` label at the chosen index; the learner saw the localized one.
    try { await sendSurveyResponse(survey.id, survey.optionKeys[choice] ?? survey.options[choice], comment); markDone(survey.id); settled.add(survey.id); setSent(true); }
    catch (e) { setErr(t(refused(e) ? "feedback.survey.rejected" : "feedback.error")); }
    finally { setBusy(false); }
  };
  const position = total > 1 ? `${total - queue.length + 1}/${total}` : "";

  if (!open && !inRail) return (
    <div className={`survey-pill ${className}`}>
      <button ref={pillRef} className="survey-pill-open" onClick={expand}>
        <span className="survey-dot" aria-hidden="true" />
        {t("feedback.survey.title")}{position && <span className="muted">{position}</span>}
      </button>
    </div>
  );

  return (
    <section
      className={`${inRail ? "rail-card survey-rail" : "card survey-card"}${leaving ? " leaving" : ""} ${className}`} role="region" aria-label={t("feedback.survey.title")}
      onKeyDown={(e) => { if (e.key === "Escape" && !inRail) { e.stopPropagation(); collapse(); } }}
    >
      <div className="od-row survey-head" style={gap("var(--s-2)")}>
        <b className="od-fill">{t("feedback.survey.title")}</b>
        {position && <span className="muted small" aria-label={t("feedback.survey.position", { n: position })}>{position}</span>}
        {!inRail && !sent && <button className="survey-x" aria-label={t("feedback.survey.collapse")} title={t("feedback.survey.collapse")} onClick={collapse}>–</button>}
      </div>
      {sent ? <p className="small" role="status" style={{ marginTop: "var(--s-3)" }}>{t("feedback.survey.thanks")}</p> : <>
        <p className="survey-q">{survey.question}</p>
        <div className="seg survey-opts" role="radiogroup" aria-label={survey.question}>
          {survey.options.map((o, i) => (
            <button key={i} role="radio" aria-checked={choice === i} className={`btn ${choice === i ? "btn-blue" : "btn-ghost"}`} onClick={() => setChoice(i)}>
              {o}
            </button>
          ))}
        </div>
        {choice !== null && survey.allowComment && (
          <label className="od-field" htmlFor={commentId} style={{ marginTop: "var(--s-3)" }}>
            <span className="muted small">{t("feedback.survey.comment")}</span>
            <textarea id={commentId} className="input" rows={2} maxLength={COMMENT_MAX} value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
        )}
        {err && <p className="small" role="alert" style={{ color: "var(--red)", marginTop: "var(--s-3)" }}>{err}</p>}
        <div className="survey-actions">
          {choice !== null && (
            <button className="btn btn-primary" disabled={busy} onClick={answer}>
              {t(busy ? "feedback.sending" : "feedback.survey.send")}
            </button>
          )}
          <button ref={skipRef} className="survey-skip" disabled={busy} onClick={skip}>
            {t("feedback.survey.skip")}<span aria-hidden="true">›</span>
          </button>
        </div>
      </>}
    </section>
  );
}

/**
 * The one-time feedback nudge (1.21): a card in the rail on wide screens, or fixed bottom-right of Learn on
 * narrower ones, after three lessons on this profile, only when no survey is asking and nothing covers the
 * screen. `inRail` is the rail's mount; the other mount is hidden by the breakpoint. Any action remembers it
 * on the device and hides both mounts.
 */
export function FeedbackNudge({ inRail = false }: { inRail?: boolean }) {
  const { t, i18n } = useTranslation();
  const { profile, route, sheet, lessonId, wrappedYear, done, openSheet } = useApp();
  const profileId = profile?.id;
  const lang = i18n.resolvedLanguage ?? i18n.language;
  const finished = useNudgeFinished();
  const wideRail = useWideRail();
  const [loaded, setLoaded] = useState<{ profileId: number; flag: string | null; lessons: number; surveysOn: boolean; surveyActive: boolean } | null>(null);

  useEffect(() => {
    if (!profileId) { setLoaded(null); return; }
    let live = true;
    void (async () => {
      const [flag, lessons, check] = await Promise.all([
        getSetting(FEEDBACK_NUDGE).catch(() => NUDGE_DONE), // unreadable: do not risk asking on every launch
        lessonCount(profileId).catch(() => 0),
        getSetting(SURVEYS_CHECK).catch(() => null),
      ]);
      const surveysOn = surveyCheckOn(check);
      // The same once-per-session survey check SurveyCard runs; a survey that exists is (or will be) on screen.
      const surveys = surveysOn ? await surveysOnce(lang) : [];
      if (!live) return;
      setLoaded({ profileId, flag, lessons, surveysOn, surveyActive: surveys.length > 0 });
    })();
    return () => { live = false; };
  }, [profileId, lang, done]);

  const show = !!loaded && loaded.profileId === profileId && !finished && wideRail === inRail && nudgeEligible({
    flag: loaded.flag, lessons: loaded.lessons, surveyActive: loaded.surveyActive, route, surveysOn: loaded.surveysOn,
  });
  if (!show || sheet || lessonId || wrappedYear !== null) return null;

  const finish = (after?: () => void) => {
    markNudgeDone();
    after?.();
  };
  return (
    <aside className={`feedback-nudge${inRail ? " rail-card feedback-nudge-rail" : ""}`} data-testid="feedback-nudge" role="region" aria-label={t("feedback.nudge.title")}>
      <div className="feedback-nudge-head">
        <p>{t("feedback.nudge.title")}</p>
        <button type="button" className="survey-x" data-testid="feedback-nudge-close" aria-label={t("feedback.nudge.close")} title={t("feedback.nudge.close")} onClick={() => finish()}>
          <Icon name="x" size={15} />
        </button>
      </div>
      <div className="feedback-nudge-actions">
        <button type="button" className="btn btn-primary" data-testid="feedback-nudge-give" onClick={() => finish(() => openSheet(<FeedbackSheet />))}>
          {t("feedback.nudge.give")}
        </button>
        <button type="button" className="btn btn-ghost" data-testid="feedback-nudge-dismiss" onClick={() => finish()}>
          {t("feedback.nudge.later")}
        </button>
      </div>
    </aside>
  );
}
