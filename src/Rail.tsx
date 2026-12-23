import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SurveyCard, FeedbackNudge } from "./FeedbackUi";
import { Icon } from "./icons";
import { useApp } from "./store";
import { treeState, treeSvg } from "./tree";
import { useLeague } from "./screens/Screens";
import { CourseFlag, CourseSheet, useLangName } from "./screens/Profiles";
import { WrappedCard } from "./WrappedCard";
import { DropsSheet } from "./Drops";
import { dropsActive } from "./progress";

const QUEST_KEY = { q1: "rail.qXp", q2: "rail.qLessons", q3: "rail.qPractice" } as const;

export function Rail() {
  const { t } = useTranslation();
  const { s, setS, go, route, openSheet, closeSheet, course, done } = useApp();
  const langName = useLangName();
  const tree = treeState(done, s.streak, s.lastActive);
  const plain = !s.gameOn; // game elements off: two items share the strip, each with its label
  const league = useLeague();
  const [surveyOn, setSurveyOn] = useState(false);
  const myRank = league.rows.findIndex((p) => p.me) + 1;
  const pct = s.quests.reduce((a, q) => a + Math.min(q.cur / q.goal, 1), 0) / (s.quests.length || 1) * 100; // each quest weighs the same

  const openChest = () => {
    setS((s) => ({ ...s, chests: s.chests - 1, gems: s.gems + 50 }));
    openSheet(<>
      <h3>{t("sheet.chestOpened")}</h3><p>{t("sheet.chestGems", { count: 50 })}</p>
      <button className="btn btn-primary btn-block" onClick={closeSheet}>{t("sheet.great")}</button>
    </>);
  };

  return (
    <>
      <div className="rail-card"><div className={`stat-strip${plain ? " stat-strip-plain" : ""}`} style={plain ? undefined : { justifyContent: "space-between" }}>
        {course && <button className={`stat-chip${plain ? " stat-course" : " course-chip"}`} onClick={() => openSheet(<CourseSheet />)} aria-label={t("profiles.switchCourse")}>
          {plain ? <span className="course-chip"><CourseFlag c={course} /></span> : <CourseFlag c={course} />}
          {plain && <span className="stat-label">{langName(course.iso)}</span>}
        </button>}
        <button className="stat-chip" style={{ color: tree.dry ? "var(--gold-dark)" : "var(--green)" }} onClick={() => go("garden")}
          aria-label={`${t("garden.open")} · ${t("profile.streakDays", { count: s.streak })}`}>
          <span style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: treeSvg(tree, true) }} />
          {plain ? <span className="stat-label">{t("profile.streakDays", { count: s.streak })}</span> : s.streak}
        </button>
        {s.gameOn && <span className="stat-chip" role="img" aria-label={t("rail.gems", { count: s.gems })} style={{ color: "var(--gold-dark)" }}><Icon name="gem" />{s.gems}</span>}
        {dropsActive(s) && <button type="button" className="stat-chip" onClick={() => openSheet(<DropsSheet />)} aria-label={`${t("rail.hearts", { count: s.hearts })} · ${t("sheet.dropsTitle")}`} style={{ color: "var(--blue)" }}><Icon name="drop" />{s.hearts}</button>}
      </div></div>

      <WrappedCard className="rail-wrapped" />

      <div className="rail-card">
        <div className="od-row" style={{ justifyContent: "space-between", marginBottom: "var(--s-3)" }}>
          <h3>{t("rail.dailyQuests")}</h3>
          <span className="small" style={{ fontWeight: 800, color: "var(--gold-dark)" }}>{Math.round(pct)}%</span>
        </div>
        <div className="progress-track" style={{ marginBottom: "var(--s-4)" }}><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
        {s.quests.map((q) => (
          <div className="quest" key={q.id}>
            <span className="q-icon"><Icon name={q.icon} /></span>
            <span className="q-body">
              <span className="q-name">{t(QUEST_KEY[q.id], { count: q.goal })}</span>
              <span className="q-bar"><i className="q-fill" style={{ width: `${Math.min((q.cur / q.goal) * 100, 100)}%` }} /></span>
            </span>
            <span className="q-count od-nowrap">{Math.min(q.cur, q.goal)}/{q.goal}</span>
          </div>
        ))}
      </div>

      {route === "learn" && <SurveyCard inRail onActive={setSurveyOn} />}

      {s.gameOn && (surveyOn && route === "learn" ? (
        <div className="rail-card" style={{ padding: 0, overflow: "hidden" }}>
          <button className="league-slim" onClick={() => go("league")}>
            <b className="od-fill">{t("league.title", { name: league.name })}</b>
            {myRank > 0 && <span className="muted">{t("rail.leagueRank", { rank: myRank })}</span>}
            {myRank > 0 && <span className="league-xp">{league.rows[myRank - 1]!.xp} XP</span>}
          </button>
        </div>
      ) : <div className="rail-card">
        <div className="od-row" style={{ justifyContent: "space-between", marginBottom: "var(--s-3)" }}>
          <h3>{t("league.title", { name: league.name })}</h3>
          <button className="small link-btn" onClick={() => go("league")}>{t("league.all")}</button>
        </div>
        {league.rows.slice(0, 5).map((p, i) => (
          <div className={`league-row ${p.me ? "me" : ""}`} key={p.n}>
            <span className={`league-rank ${i < 3 ? "top" : ""}`}>{i + 1}</span>
            <span className="avatar" style={{ width: 30, height: 30, fontSize: "var(--fs-13)", background: p.c }}>{p.n[0]}</span>
            <span className="league-name" style={{ fontSize: "var(--fs-15)" }}>{p.n}</span>
            <span className="league-xp">{p.xp} XP</span>
          </div>
        ))}
      </div>)}

      {s.gameOn && s.chests > 0 && (
        <div className="rail-card" style={{ textAlign: "center" }}>
          <h3 style={{ marginBottom: "var(--s-4)" }}>{t("rail.chestTitle")}</h3>
          <div style={{ display: "flex", justifyContent: "center" }}>
            <button className="chest-box" onClick={openChest} style={{ width: 96, height: 96 }} aria-label={t("rail.chestTap")}>
              <Icon name="basket" />
            </button>
          </div>
          <p className="muted small" style={{ marginTop: "var(--s-4)" }}>{t("rail.chestTap")}</p>
        </div>
      )}

      <FeedbackNudge inRail />
    </>
  );
}
