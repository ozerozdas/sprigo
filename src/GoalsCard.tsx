// Profile → Goals (#43): a weekly and a monthly target, their progress this period, and a report of
// this period against the one before. Data is derived from Stats.xpDays, db.profileWordDays and db.speechMsDays.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";
import {
  clampTarget, metricTotals, periodEnd, periodStart, type Goal, type GoalData, type GoalMetric, type GoalPeriod, type Goals,
} from "./goals";
import { today } from "./progress";

/** Local short date for a YYYY-MM-DD day, e.g. "Nov 23". */
const dayLabel = (day: string, lang: string) => new Date(day + "T12:00").toLocaleDateString(lang, { month: "short", day: "numeric" });

/** The edit sheet: only visible while editing, so its local fields start from the saved goal. It commits on Save and closes. */
function GoalEditSheet({ period, goal, onChange }:
  { period: GoalPeriod; goal: Goal; onChange: (p: GoalPeriod, g: Goal) => void }) {
  const { t } = useTranslation();
  const { closeSheet } = useApp();
  const [target, setTarget] = useState(String(goal.target));
  const [metric, setMetric] = useState<GoalMetric>(goal.metric);
  const title = t(period === "week" ? "goals.editWeek" : "goals.editMonth");
  // A half-typed number never leaves the sheet: empty or invalid input keeps the saved target (no clamp to 1).
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const typed = target.trim(), n = typed === "" ? NaN : Number(typed);
    const next: Goal = { metric, target: Number.isFinite(n) ? clampTarget(n) : goal.target };
    if (next.metric !== goal.metric || next.target !== goal.target) onChange(period, next);
    closeSheet();
  };
  const revert = () => { setTarget(String(goal.target)); setMetric(goal.metric); };
  return (
    <div className="od-stack sheet-wide" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3>{title}</h3>
      <form className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties} onSubmit={save}>
        <label className="od-row goal-edit-row">
          <span className="muted small od-fill">{t("goals.measure")}</span>
          <select className="select" value={metric} onChange={(e) => setMetric(e.target.value as GoalMetric)}>
            {(["xp", "words", "speak"] as GoalMetric[]).map((m) => <option key={m} value={m}>{t(`goals.metrics.${m}`)}</option>)}
          </select>
        </label>
        <label className="od-row goal-edit-row">
          <span className="muted small od-fill">{t("goals.target")}</span>
          <input className="input" type="number" min={1} max={10_000} step={1} value={target} autoFocus
            aria-label={t("goals.targetAria", { period: t(`goals.${period}Short`) })}
            onChange={(e) => setTarget(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); revert(); } }} />
        </label>
        <button className="btn btn-primary btn-block" type="submit">{t("goals.save")}</button>
        <button className="btn btn-ghost btn-block" type="button" onClick={closeSheet}>{t("sheet.close")}</button>
      </form>
    </div>
  );
}

function GoalCard({ period, goal, goals, day, data, onChange }:
  { period: GoalPeriod; goal: Goal; goals: Goals; day: string; data: GoalData; onChange: (p: GoalPeriod, g: Goal) => void }) {
  const { t, i18n } = useTranslation();
  const { openSheet } = useApp();
  const start = periodStart(period, day), total = metricTotals(goal.metric, period, day, data);
  const unit = (n: number) => t(`goals.units.${goal.metric}`, { count: n }); // "1 word", "2 words"
  const pct = Math.min(100, Math.round((total.cur / goal.target) * 100));
  return (
    <section className="card od-stack" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties} aria-labelledby={`goal-${period}`}>
      <div className="od-row" style={{ "--od-gap": "var(--s-2)" } as React.CSSProperties}>
        <span className="od-field od-fill"><b id={`goal-${period}`}>{t(`goals.${period}`)}</b>
          <span className="muted small">{dayLabel(start, i18n.language)} – {dayLabel(periodEnd(period, start), i18n.language)}</span></span>
        <button className="icon-btn goal-edit" aria-label={t(period === "week" ? "goals.editWeek" : "goals.editMonth")}
          onClick={() => openSheet(<GoalEditSheet period={period} goal={goal} onChange={onChange} />)}><Icon name="pen" size={18} /></button>
        <button className="link-btn goal-report" onClick={() => openSheet(<ReportSheet period={period} start={start} goals={goals} data={data} />)}>{t("goals.report")}</button>
      </div>
      <div className="goal-figure"><b>{total.cur} / {goal.target}</b> <span>{unit(goal.target)}</span></div>
      <div className="progress-track"><i className={`progress-fill${pct >= 100 ? " green" : ""}`} style={{ display: "block", width: `${pct}%` }} /></div>
      <span className="muted small">{t(period === "week" ? "goals.lastWeek" : "goals.lastMonth", { n: total.prev, unit: unit(total.prev) })}</span>
    </section>
  );
}

/** The report sheet: this period against the one before, for every metric, plus the period's goal. */
export function ReportSheet({ period, start, goals, data }: { period: GoalPeriod; start: string; goals: Goals; data: GoalData }) {
  const { t, i18n } = useTranslation();
  const { closeSheet } = useApp();
  const goal = goals[period];
  const rows = (["xp", "words", "speak"] as GoalMetric[]).map((m) => ({ m, ...metricTotals(m, period, start, data) }));
  const mine = rows.find((r) => r.m === goal.metric)!;
  const left = Math.max(0, goal.target - mine.cur);
  const unit = (m: GoalMetric, n: number) => t(`goals.units.${m}`, { count: n });
  // A finished period cannot be "to go": say what was reached, or by how much it fell short.
  const finished = periodEnd(period, start) < today();
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3 style={{ textAlign: "center" }}>{t(`goals.${period}Report`)}</h3>
      <p className="muted small" style={{ textAlign: "center" }}>
        {t("goals.range", { from: dayLabel(start, i18n.language), to: dayLabel(periodEnd(period, start), i18n.language) })}
      </p>
      {rows.map((r) => (
        <div className="card od-row" key={r.m} style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
          <span className="od-field od-fill"><b>{t(`goals.metrics.${r.m}`)}</b>
            <span className="muted small">{t(period === "week" ? "goals.lastWeek" : "goals.lastMonth", { n: r.prev, unit: unit(r.m, r.prev) })}</span></span>
          <b style={{ fontSize: "var(--fs-17)" }}>{r.cur} <span className="muted small">{unit(r.m, r.cur)}</span></b>
        </div>
      ))}
      <p role="status" className="small" style={{ fontWeight: 800, color: left ? "var(--text-muted)" : "var(--green-dark)" }}>
        {left ? t(finished ? "goals.goalShort" : "goals.goalLeft", { n: left, unit: unit(goal.metric, left) }) : t("goals.goalDone")}
      </p>
      <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
    </div>
  );
}

/** The two goal cards; `day` is today's local date and the maps are per-day totals (see src/goals.ts). */
export function GoalsCard({ goals, day, xpDays, wordDays, speechMs, onChange }:
  { goals: Goals; day: string; xpDays: Record<string, number>; wordDays: Record<string, number>; speechMs: Record<string, number>;
    onChange: (p: GoalPeriod, g: Goal) => void }) {
  const data = { xp: xpDays, words: wordDays, speakMs: speechMs };
  return (
    <div className="od-grid profile-cards" style={{ "--od-cols": 2, "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      {(["week", "month"] as GoalPeriod[]).map((p) => (
        <GoalCard key={p} period={p} goal={goals[p]} goals={goals} day={day} data={data} onChange={onChange} />
      ))}
    </div>
  );
}
