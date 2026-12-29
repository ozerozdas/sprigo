// Local multi-profile (DECISIONS E4–E5). Not in the design: built from its cards, avatars and sheet.
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../icons";
import { useApp } from "../store";
import { languages } from "../i18n";
import { LEARNING_GOALS, type LearningGoal } from "../learningGoal";
import * as db from "../db";
import { log } from "../devlog";
import type { Profile } from "../db";
import { levelRange, type Course } from "../course";
import { courseScoreFor, courseScoresFor } from "../courseScores";
import { COURSE_SCORES } from "../courseScoresData";
import { RECOMMENDED_OLLAMA } from "../modelGuide";
import { CourseArt } from "../courseArt";

const COLORS = ["#12b886", "#4c6ef5", "#b07cf0", "#f4862a", "#e91e63", "#00b8a9", "#f5b014", "#5c6bc0"];
// ponytail: fixed list of native languages the AI can translate into; extend when someone asks.
export const NATIVE = ["en", "tr", "de", "fr", "es", "hu", "pl", "it", "pt", "ro", "nl", "ru", "ar", "fa", "ja", "ko", "zh", "sk"];
const gap = (g: string) => ({ "--od-gap": g }) as React.CSSProperties;

export function useLangName() {
  const { i18n } = useTranslation();
  const dn = new Intl.DisplayNames([i18n.language], { type: "language" });
  return (iso: string) => { const n = dn.of(iso) ?? iso; return n[0].toLocaleUpperCase(i18n.language) + n.slice(1); };
}

export const Avatar = ({ p, size = 48 }: { p: Pick<Profile, "name" | "color">; size?: number }) => (
  <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, background: p.color }} aria-hidden="true">{(p.name || "?")[0].toUpperCase()}</span>
);

export function CourseFlag({ c }: { c: Course }) {
  return <span aria-hidden="true">{c.flag ?? c.iso.toUpperCase()}</span>;
}

/** Why the learner studies a course (#283); `value` may be "general" (legacy default), which selects no option. */
/** `compact`: under a heading that already asks the question (profile steps), so no visible title or description. */
export function LearningGoalPicker({ value, onChange, compact }: { value: LearningGoal | null; onChange: (g: LearningGoal) => void; compact?: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const set = LEARNING_GOALS.find((g) => g === value);
  return (
    <div className="od-field" style={compact ? gap("var(--s-4)") : undefined}>
      {!compact && <b id={`${id}-label`}>{t("learningGoal.title")}</b>}
      {!compact && <span className="muted small">{t("learningGoal.desc")}</span>}
      <div className="seg" role="radiogroup" {...(compact ? { "aria-label": t("learningGoal.title") } : { "aria-labelledby": `${id}-label` })} aria-describedby={`${id}-hint`}>
        {LEARNING_GOALS.map((g) => (
          <button type="button" key={g} role="radio" aria-checked={value === g} className={`btn ${value === g ? "btn-blue" : "btn-ghost"}`} onClick={() => onChange(g)}>
            {t(`learningGoal.${g}`)}
          </button>
        ))}
      </div>
      <span id={`${id}-hint`} className="muted small">{set ? t(`learningGoal.${set}Desc`) : t("learningGoal.unset")}</span>
    </div>
  );
}

const CREATE_STEPS = ["you", "language", "course", "goal", "pin"] as const;
type CreateStep = (typeof CREATE_STEPS)[number];
const STEP_TITLE: Record<CreateStep, string> = {
  you: "profiles.stepYou", language: "profiles.stepLanguage", course: "profiles.stepCourse", goal: "profiles.stepGoal", pin: "profiles.stepPin",
};

/** Create (no `initial`) or edit the signed-in profile. */
export function ProfileForm({ initial, onDone }: { initial?: Profile; onDone?: () => void }) {
  const { t, i18n } = useTranslation();
  const { courses, theme, createProfile, updateProfile, toast } = useApp();
  const langName = useLangName();
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState(initial?.color ?? COLORS[0]);
  const [native, setNative] = useState(initial?.native_lang ?? (NATIVE.includes(i18n.language) ? i18n.language : "en"));
  const [courseIso, setCourseIso] = useState(courses.find((c) => c.iso !== native)?.iso ?? courses[0]?.iso ?? "");
  const [goal, setGoal] = useState<LearningGoal>("everyday");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const valid = name.trim().length > 0 && /^(\d{4})?$/.test(pin) && (initial || courseIso);
  // Q2: a new profile is asked one question per screen; editing keeps the single form.
  const create = !initial;
  const [step, setStep] = useState(0);
  const last = !create || step === CREATE_STEPS.length - 1;
  const stepOk = [name.trim().length > 0, true, !!courseIso, true, /^(\d{4})?$/.test(pin)][step];
  const show = (id: CreateStep) => !create || CREATE_STEPS[step] === id;
  const head = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  // The first screen focuses the name field; later step changes move focus to the new step's heading.
  useEffect(() => { if (moved.current) head.current?.focus(); }, [step]);
  const goTo = (n: number) => { moved.current = true; setStep(n); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!last) { if (stepOk) goTo(step + 1); return; } // Enter moves on, like Next
    if (!valid || busy) return;
    setBusy(true);
    try {
      if (initial) {
        await updateProfile({ name: name.trim(), color, ...(pin ? { pin } : {}) });
        toast(t("profiles.saved"));
      } else {
        await createProfile({ name: name.trim(), color, native_lang: native, ui_lang: i18n.language, theme, pin: pin || null }, courseIso, goal);
      }
      onDone?.();
    } finally { setBusy(false); }
  };

  return (
    <form className="od-stack" style={gap("var(--s-4)")} onSubmit={submit}>
      {create && <div className="od-stack" style={gap("var(--s-2)")}>
        <p className="muted small" style={{ margin: 0 }}>{t("profiles.step", { n: step + 1, total: CREATE_STEPS.length })}</p>
        <div className="progress-track" aria-hidden="true"><div className="progress-fill green" style={{ width: `${((step + 1) / CREATE_STEPS.length) * 100}%` }} /></div>
        <h2 ref={head} tabIndex={-1} style={{ margin: "var(--s-2) 0 0", outline: "none" }}>{t(STEP_TITLE[CREATE_STEPS[step]])}</h2>
      </div>}
      {show("you") && <>
        <div className="od-row" style={gap("var(--s-4)")}>
          <Avatar p={{ name, color }} size={56} />
          <label className="od-field od-fill"><b>{t("profiles.name")}</b>
            <input className="input" value={name} maxLength={24} autoFocus={!moved.current} required onChange={(e) => setName(e.target.value)} placeholder={t("profiles.namePlaceholder")} />
          </label>
        </div>
        <div className="od-field"><b>{t("profiles.color")}</b>
          <div className="od-cluster" role="radiogroup" aria-label={t("profiles.color")} style={gap("var(--s-3)")}>
            {COLORS.map((c) => (
              <button type="button" key={c} role="radio" aria-checked={c === color} aria-label={c} className="swatch" style={{ background: c }} onClick={() => setColor(c)} />
            ))}
          </div>
        </div>
      </>}
      {!initial && show("language") && (
        <label className="od-field"><b>{t("settings.language")}</b>
          <select className="select" value={i18n.resolvedLanguage} onChange={(e) => i18n.changeLanguage(e.target.value)}>
            {languages.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </select>
        </label>
      )}
      {!initial && show("language") && (
        <label className="od-field"><b>{t("profiles.native")}</b><span className="muted small">{t("profiles.nativeDesc")}</span>
          <select className="select" value={native} onChange={(e) => setNative(e.target.value)}>
            {NATIVE.map((l) => <option key={l} value={l}>{langName(l)}</option>)}
          </select>
        </label>
      )}
      {!initial && show("course") && (
        <div className="od-field">
          <b id="profile-course-label">{t("profiles.course")}</b>
          {courses.length ? (
            <div className="od-stack course-picker" role="radiogroup" aria-labelledby="profile-course-label" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
              {courses.map((c) => {
                const id = `profile-course-${c.iso}`, nameId = `${id}-name`, badgesId = `${id}-badges`;
                const checked = c.iso === courseIso;
                return (
                  <label key={c.iso} htmlFor={id} className="card row-item course-option">
                    <input id={id} type="radio" name="profile-course" value={c.iso} checked={checked}
                      aria-labelledby={nameId} aria-describedby={badgesId} className="course-radio" onChange={() => setCourseIso(c.iso)} />
                    <span style={{ fontSize: "var(--fs-24)" }} aria-hidden="true"><CourseFlag c={c} /></span>
                    <span className="od-field od-fill"><b id={nameId}>{langName(c.iso)}</b><span className="muted small">{c.native_name} · {levelRange(c)}</span>
                      <span id={badgesId}><CourseBadges c={c} /></span>
                    </span>
                    <span className="course-option-check" aria-hidden="true">{checked && <Icon name="check" size={20} />}</span>
                  </label>
                );
              })}
            </div>
          ) : <span className="small" style={{ color: "var(--red)" }}>{t("profiles.noCourses")}</span>}
        </div>
      )}
      {!initial && show("goal") && <LearningGoalPicker value={goal} onChange={setGoal} compact />}
      {show("pin") && <label className="od-field"><b>{t(initial?.pin_hash ? "profiles.pinChange" : "profiles.pin")}</b><span className="muted small">{t("profiles.pinDesc")}</span>
        <input className="input" type="password" inputMode="numeric" autoComplete="off" maxLength={4} value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} placeholder="••••" style={{ maxWidth: 140, letterSpacing: 6 }} />
      </label>}
      {initial?.pin_hash && (
        <button type="button" className="btn btn-ghost" onClick={async () => { await updateProfile({ pin: null }); toast(t("profiles.pinRemoved")); onDone?.(); }}>
          {t("profiles.pinRemove")}
        </button>
      )}
      {/* Back sits beside the forward button, so the step's two moves read as one row. */}
      <div className="od-row" style={gap("var(--s-3)")}>
        {create && step > 0 && <button type="button" className="btn btn-ghost" onClick={() => goTo(step - 1)}>{t("profiles.back")}</button>}
        {last
          ? <button className="btn btn-primary od-fill" disabled={!valid || busy}>{t(initial ? "profiles.save" : "profiles.create")}</button>
          : <button className="btn btn-primary od-fill" disabled={!stepOk}>{t("profiles.next")}</button>}
      </div>
      {onDone && <button type="button" className="btn btn-ghost btn-block" onClick={onDone}>{t("sheet.cancel")}</button>}
    </form>
  );
}

/** `onOk` replaces the sign-in, for reusing the check before a destructive action. */
function PinSheet({ p, onOk }: { p: Profile; onOk?: () => void }) {
  const { t } = useTranslation();
  const { login, closeSheet } = useApp();
  const [pin, setPin] = useState("");
  const [wrong, setWrong] = useState(false);
  const change = async (v: string) => {
    v = v.replace(/\D/g, "").slice(0, 4);
    setPin(v); setWrong(false);
    if (v.length < 4) return;
    if (await db.checkPin(p, v)) { if (onOk) onOk(); else { closeSheet(); await login(p); } }
    else { setWrong(true); setPin(""); }
  };
  return <>
    <div className="od-row" style={gap("var(--s-4)")}><Avatar p={p} /><h3>{t("profiles.enterPin", { name: p.name })}</h3></div>
    <input className="input" type="password" inputMode="numeric" autoComplete="off" autoFocus maxLength={4} value={pin} aria-label={t("profiles.pin")}
      onChange={(e) => change(e.target.value)} placeholder="••••" style={{ margin: "var(--s-5) 0 var(--s-3)", width: "100%", textAlign: "center", fontSize: "var(--fs-24)", letterSpacing: 12 }} />
    <p className="small" role="alert" style={{ color: "var(--red)", minHeight: 20 }}>{wrong ? t("profiles.pinWrong") : ""}</p>
    <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
  </>;
}

function DeleteSheet({ p, onDeleted }: { p: Profile; onDeleted: () => void }) {
  const { t } = useTranslation();
  const { closeSheet, toast } = useApp();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try { await db.deleteProfile(p.id); closeSheet(); onDeleted(); toast(t("profiles.deleted", { name: p.name })); }
    catch (e) { log.error("profiles", "delete failed", e); toast(t("profiles.deleteFailed")); }
    finally { setBusy(false); }
  };
  return <>
    <div className="od-row" style={gap("var(--s-4)")}><Avatar p={p} /><h3>{t("profiles.deleteTitle", { name: p.name })}</h3></div>
    <p style={{ margin: "var(--s-4) 0" }}>{t("profiles.deleteWarn", { name: p.name })}</p>
    <label className="od-field"><b>{t("profiles.deleteType", { name: p.name })}</b>
      <input className="input" value={typed} autoFocus autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
    </label>
    <div className="od-stack" style={{ ...gap("var(--s-4)"), marginTop: "var(--s-5)" }}>
      <button className="btn btn-danger btn-block" disabled={busy || typed !== p.name} onClick={remove}>{t("profiles.delete")}</button>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
    </div>
  </>;
}

/** Shown when nobody is signed in: pick a profile or create one. */
export function ProfileGate() {
  const { t } = useTranslation();
  const { login, openSheet } = useApp();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState<number | null>(null);
  const refresh = () => db.listProfiles().then(setProfiles);
  useEffect(() => { refresh(); }, []);
  if (!profiles) return null;
  const askDelete = (p: Profile) => {
    setMenu(null);
    const dialog = <DeleteSheet p={p} onDeleted={refresh} />;
    openSheet(p.pin_hash ? <PinSheet p={p} onOk={() => openSheet(dialog)} /> : dialog);
  };
  const create = creating || profiles.length === 0;
  return (
    <main style={{ maxWidth: 480, margin: "0 auto", padding: "var(--s-8) var(--s-5)" }}>
      <div className="logo" style={{ textAlign: "center", marginBottom: "var(--s-4)" }}>sprigo</div>
      <h1 className="section-title" style={{ textAlign: "center", marginTop: 0 }}>{t(create ? (profiles.length ? "profiles.newTitle" : "profiles.welcome") : "profiles.who")}</h1>
      {create ? (
        <div className="card"><ProfileForm onDone={profiles.length ? () => setCreating(false) : undefined} /></div>
      ) : (
        <div className="od-stack" style={gap("var(--s-4)")}>
          {profiles.map((p) => (
            <div key={p.id} className="card od-row" style={{ ...gap("var(--s-2)"), padding: "var(--s-2)" }}>
              <button className="row-item od-fill" onClick={() => p.pin_hash ? openSheet(<PinSheet p={p} />) : login(p)}>
                <Avatar p={p} />
                <span className="od-field od-fill"><b>{p.name}</b></span>
                {p.pin_hash && <span className="muted" aria-label={t("profiles.locked")} style={{ width: 24, height: 24, display: "inline-flex" }}><Icon name="lock" size={24} /></span>}
              </button>
              {/* ponytail: WebKit (Tauri on macOS) doesn't focus clicked buttons, so the menu keeps focus on mousedown or it closes before the click lands */}
              <div className="menu-wrap" onBlur={(e) => e.currentTarget.contains(e.relatedTarget) || setMenu(null)}>
                <button className="btn btn-ghost" aria-label={t("profiles.more", { name: p.name })} aria-haspopup="menu" aria-expanded={menu === p.id}
                  onClick={() => setMenu(menu === p.id ? null : p.id)}>⋯</button>
                {menu === p.id && <div className="menu" role="menu" onMouseDown={(e) => e.preventDefault()}><button role="menuitem" className="menu-item danger" autoFocus onClick={() => askDelete(p)}>{t("profiles.delete")}</button></div>}
              </div>
            </div>
          ))}
          <button className="btn btn-ghost btn-block" onClick={() => setCreating(true)}>+ {t("profiles.add")}</button>
        </div>
      )}
    </main>
  );
}

/** v1.20: review and accuracy badges for a course; nothing at all when there is no data yet.
 * The course sheet passes `accuracy={false}`: its cards show only the native-speaker / tutor review stamps. */
function CourseBadges({ c, accuracy: showAccuracy = true }: { c: Course; accuracy?: boolean }) {
  const { t, i18n } = useTranslation();
  const { ai } = useApp();
  const formatDate = (day: string) => {
    const d = new Date(`${day}T12:00:00`);
    return Number.isNaN(d.getTime()) ? day : new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short", year: "numeric" }).format(d);
  };
  const review = (kind: "native" | "tutor") => {
    const stamp = c.review?.[kind];
    if (!stamp) return null;
    const title = t("profiles.badges.reviewedBy", { by: stamp.by, date: formatDate(stamp.date) });
    const label = t(`profiles.badges.${kind}`);
    return (
      <span key={kind} className="course-badge" role="img" aria-label={`${label} — ${title}`} title={title}>
        <Icon name="check" size={13} /><span>{label}</span>
      </span>
    );
  };
  const configured = showAccuracy ? courseScoreFor(c.iso, ai?.model ?? "", COURSE_SCORES) : null;
  const score = showAccuracy ? configured ?? courseScoreFor(c.iso, RECOMMENDED_OLLAMA.model, COURSE_SCORES) : null;
  const fallback = !configured && !!score;
  const detail = score ? t("profiles.badges.accuracyDetail", { pct: score.accuracy, items: score.items, model: score.model }) : "";
  const label = score && (fallback
    ? t("profiles.badges.accuracyFallback", { pct: score.accuracy, model: score.model })
    : t("profiles.badges.accuracy", { pct: score.accuracy }));
  const accuracy = score && (
    <span key="accuracy" className="course-badge accuracy" role="img" aria-label={detail} title={detail}>
      {label}
    </span>
  );
  const badges = [review("native"), review("tutor"), accuracy].filter(Boolean);
  return badges.length ? <span className="course-badges">{badges}</span> : null;
}

/** ⓘ next to a course card's name: which models were measured for this course, best first. A sibling of the card
 *  button (a button can't hold a button); opens on hover, focus or click (touch). Nothing for an unmeasured course. */
function CourseModelsInfo({ c }: { c: Course }) {
  const { t } = useTranslation();
  const langName = useLangName();
  const [open, setOpen] = useState(false);
  const scores = courseScoresFor(c.iso, COURSE_SCORES);
  if (!scores.length) return null;
  const id = `course-models-${c.iso}`;
  return (
    <div className={`course-info ${open ? "open" : ""}`} onBlur={(e) => e.currentTarget.contains(e.relatedTarget) || setOpen(false)}>
      <button type="button" className="course-info-btn" aria-label={`${t("profiles.badges.modelsInfo")} — ${langName(c.iso)}`}
        aria-expanded={open} aria-describedby={id} onClick={() => setOpen(!open)}>
        <Icon name="info" size={18} />
      </button>
      <div className="course-info-pop" id={id} role="tooltip">
        <b>{t("profiles.badges.modelsTitle")}</b>
        <ul>
          {scores.map((s, i) => (
            <li key={s.model}>
              <span className="course-info-model">{s.model}{i === 0 && <span className="course-badge">{t("profiles.badges.modelsBest")}</span>}</span>
              <span className="course-info-pct">{s.accuracy}%</span>
              <span className="course-info-bar"><i style={{ width: `${s.accuracy}%` }} /></span>
            </li>
          ))}
        </ul>
        <span className="muted small">{t("profiles.badges.modelsNote")}</span>
      </div>
    </div>
  );
}

/** Enrolled courses + "add a language" (DECISIONS E5). Opened from the rail flag chip and Settings. */
export function CourseSheet() {
  const { t, i18n } = useTranslation();
  const { courses, enrollments, enrollment, switchCourse, closeSheet, toast } = useApp();
  const langName = useLangName();
  // A new course asks for its goal first (#283); re-picking an enrolled one keeps its goal.
  const [pending, setPending] = useState<string | null>(null);
  const [goal, setGoal] = useState<LearningGoal>("everyday");
  // Every new-course card starts from the default goal; switching cards or closing resets it (#283).
  const toggle = (iso: string) => {
    setPending(pending === iso ? null : iso);
    setGoal("everyday");
  };
  const pick = async (c: Course) => {
    await switchCourse(c.iso);
    closeSheet();
    toast(t("profiles.switched", { course: langName(c.iso) }));
  };
  const add = async (iso: string) => {
    await switchCourse(iso, goal);
    closeSheet();
    toast(t("profiles.switched", { course: langName(iso) }));
  };
  // My courses: most XP first. Add a language: A–Z by the name shown in the interface language.
  const enrolled = enrollments.map((e) => ({ e, c: courses.find((c) => c.iso === e.course_iso) })).filter((x) => x.c)
    .sort((a, b) => b.e.xp - a.e.xp);
  const others = courses.filter((c) => !enrollments.some((e) => e.course_iso === c.iso))
    .sort((a, b) => langName(a.iso).localeCompare(langName(b.iso), i18n.language));
  return <div className="course-sheet">
    <h3>{t("profiles.myCourses")}</h3>
    <div className="course-grid">
      {enrolled.map(({ e, c }) => (
        <div key={e.id} className="course-cell">
        <button className="card course-card" onClick={() => pick(c!)} aria-current={e.id === enrollment?.id}>
          <CourseArt iso={c!.iso} flag={c!.flag} />
          <span className="course-card-body">
            <b>{langName(c!.iso)}{e.id === enrollment?.id && <span className="course-card-check"><Icon name="check" size={18} /></span>}</b>
            <span className="muted small">{e.level} · {e.xp} XP</span>
            <CourseBadges c={c!} accuracy={false} />
          </span>
        </button>
        <CourseModelsInfo c={c!} />
        </div>
      ))}
    </div>
    <h3>{t("profiles.addCourse")}</h3>
    {others.length ? <div className="course-grid">
      {others.map((c) => (
        <Fragment key={c.iso}>
          <div className="course-cell">
            <button className="card course-card" onClick={() => toggle(c.iso)} aria-expanded={pending === c.iso} aria-controls={pending === c.iso ? `add-goal-${c.iso}` : undefined}>
              <CourseArt iso={c.iso} flag={c.flag} />
              <span className="course-card-body">
                <b>{langName(c.iso)}</b>
                <span className="muted small">{c.native_name} · {levelRange(c)}</span>
                <CourseBadges c={c} accuracy={false} />
                <span className="btn btn-ghost course-card-cta">{t("profiles.start")}</span>
              </span>
            </button>
            <CourseModelsInfo c={c} />
          </div>
          {pending === c.iso && (
            <div id={`add-goal-${c.iso}`} className="card od-stack" style={{ ...gap("var(--s-4)"), gridColumn: "1 / -1" }}>
              <LearningGoalPicker value={goal} onChange={setGoal} />
              <div className="od-row" style={gap("var(--s-3)")}>
                <button type="button" className="btn btn-ghost od-fill" onClick={() => setPending(null)}>{t("sheet.cancel")}</button>
                <button type="button" className="btn btn-primary od-fill" onClick={() => add(c.iso)}>{t("profiles.start")}</button>
              </div>
            </div>
          )}
        </Fragment>
      ))}
    </div> : <p className="muted small">{t("profiles.noMoreCourses")}</p>}
    <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.cancel")}</button>
  </div>;
}
