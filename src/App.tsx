import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon, type IconName } from "./icons";
import { useApp, type BootError, type Route } from "./store";
import { Rail } from "./Rail";
import { Lesson, sfxState } from "./Lesson";
import { today, gameOff } from "./progress";
import { GameChoiceSheet, type GameStyle } from "./GameChoice";
import { goalsOf, metricTotals, reportDue } from "./goals";
import { ReportSheet } from "./GoalsCard";
import { nudgeDue, nudgeMessage } from "./nudge";
import { keepInBackground, notify } from "./notify";
import { takeOver, resetDataDir } from "./datadir";
import { log } from "./devlog";
import { findUpdate, UpdateSheet, whatsNew, WhatsNewSheet } from "./Update";
import { isTauri, profileWordDays, speechMsDays } from "./db";
import type { Update } from "@tauri-apps/plugin-updater";
import { Chat, Story } from "./Talk";
import { Flashcards } from "./Flashcards";
import { TutorCall } from "./TutorCall";
import { ErrorBoundary } from "./ErrorBoundary";
import { parseTalkId, type CharacterId } from "./characters";
import { characterOf } from "./tutors";
import { parseStoryId, type Cefr } from "./course";
import { parseWriteId } from "./writing";
import { Writing } from "./Write";
import { Episode, EpisodePlayerBar } from "./Episode";
import { Flow } from "./Flow";
import { QuickNote } from "./QuickNoteWidget";
import { stopEpisode } from "./episodePlayback";
import { parseFlowId } from "./flows";
import { parseEpisodeId } from "./episodes";
import { Learn } from "./screens/Learn";
import { Garden } from "./screens/Garden";
import { Grammar } from "./screens/Grammar";
import { Notes } from "./screens/Notes";
import { AiSheet, Settings } from "./screens/Settings";
import { SttSheet, TtsSheet } from "./screens/VoiceSettings";
import { ttsProvider } from "./tts";
import { sttProvider } from "./stt";
import { Avatar, ProfileGate, useLangName } from "./screens/Profiles";
import { Practice, League, Shop, Profile, Stories, Roleplay, Friends, Notifications, LiveButton } from "./screens/Screens";
import { Wrapped } from "./WrappedDeck";
import { Splash, useSplash } from "./Splash";
import { MASCOT } from "./mascot";

const NAV: { id: Route; icon: IconName }[] = [
  { id: "learn", icon: "home" }, { id: "practice", icon: "dumbbell" }, { id: "league", icon: "trophy" },
  { id: "profile", icon: "user" },
];
const MORE: { id: Route; icon: IconName }[] = [
  { id: "shop", icon: "shop" }, { id: "grammar", icon: "book" }, { id: "notes", icon: "pen" },
  { id: "stories", icon: "story" }, { id: "roleplay", icon: "masks" }, { id: "friends", icon: "users" },
];
/** Not navigation targets of their own: the desktop profile menu and the mobile "More" sheet. */
const AUX: { id: Route; icon: IconName }[] = [
  { id: "notifications", icon: "bell" }, { id: "settings", icon: "gear" },
];
const SCREENS: Record<Route, () => React.ReactNode> = {
  learn: Learn, practice: Practice, league: League, shop: Shop, profile: Profile,
  stories: Stories, roleplay: Roleplay, friends: Friends, notifications: Notifications, settings: Settings,
  garden: Garden, grammar: Grammar, notes: Notes,
};
/** 1.21: game elements off removes the league and shop from navigation. */
const visibleNav = (items: { id: Route; icon: IconName }[], gameOn: boolean) =>
  items.filter((n) => gameOn || (n.id !== "shop" && n.id !== "league"));

/** Text size (#34): the webview's own zoom in the app, so vh and px scale together. Zoom hotkeys stay off (tauri.conf default), so nothing fights it.
 *  ponytail: in a browser (phone, dev) CSS zoom on <html>; fine in Chromium, unchecked in mobile Safari. */
async function textSize(f: number) {
  if (isTauri) return (await import("@tauri-apps/api/webview")).getCurrentWebview().setZoom(f);
  document.documentElement.style.zoom = f === 1 ? "" : String(f);
}

function NavBtn({ id, icon, onGo }: { id: Route; icon: IconName; onGo?: () => void }) {
  const { route, go } = useApp();
  const { t } = useTranslation();
  const active = route === id;
  return (
    <button className={`nav-item ${active ? "active" : ""}`} onClick={() => { go(id); onGo?.(); }} aria-current={active ? "page" : undefined}>
      <Icon name={icon} /><span>{t(`nav.${id}`)}</span>
    </button>
  );
}

/** Phone bottom bar: the main tabs, then "…" opening the rest upwards. */
function BottomNav({ inert }: { inert: boolean }) {
  const { t } = useTranslation();
  const { route, s } = useApp();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  const rest = visibleNav([...MORE, ...AUX], s.gameOn);
  const inMore = rest.some((n) => n.id === route);
  return (
    <>
      {open && <div className="more-backdrop" onClick={() => setOpen(false)} />}
      {open && <div className="more-menu" id="more-menu" inert={inert}>{rest.map((n) => <NavBtn key={n.id} {...n} onGo={() => setOpen(false)} />)}</div>}
      <nav className="bottom-nav" aria-label={t("nav.bottom")} inert={inert}>
        {visibleNav(NAV, s.gameOn).map((n) => <NavBtn key={n.id} {...n} onGo={() => setOpen(false)} />)}
        <button className={`nav-item ${inMore || open ? "active" : ""}`} onClick={() => setOpen((o) => !o)}
          aria-expanded={open} aria-controls="more-menu">
          <Icon name="dots" /><span>{t("nav.more")}</span>
        </button>
      </nav>
    </>
  );
}

/** Desktop footer: the learner chip opens account actions (notifications, settings, switch profile). */
function ProfileMenu() {
  const { t } = useTranslation();
  const { profile, go, logout } = useApp();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const close = (back = false) => {
    setOpen(false);
    if (back) requestAnimationFrame(() => btn.current?.focus({ preventScroll: true }));
  };
  const toggle = () => {
    if (open) return close();
    // The sidebar scrolls (large text, short windows), so a fixed popover sits above the chip instead of inside the scroll box.
    const r = btn.current!.getBoundingClientRect();
    setPos({ left: r.left, bottom: window.innerHeight - r.top + 8 });
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(true); };
    const onDown = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onDown); };
  }, [open]);
  const action = (f: () => void) => () => { f(); close(true); };
  if (!profile) return null;

  return (
    <div className="sidebar-foot" ref={wrap}>
      <button ref={btn} className="nav-item profile-switch" aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? "account-menu" : undefined} title={t("nav.account")} onClick={toggle}>
        <Avatar p={profile} size={30} /><span className="od-fill">{profile.name}</span><Icon name="dots" />
      </button>
      {open && pos && (
        <div className="account-menu" id="account-menu" role="menu" aria-label={t("nav.account")} ref={menu}
          style={{ left: pos.left, bottom: pos.bottom }}>
          {AUX.map((n) => (
            <button key={n.id} role="menuitem" className="nav-item" onClick={action(() => go(n.id))}>
              <Icon name={n.icon} /><span className="od-fill">{t(`nav.${n.id}`)}</span>
            </button>
          ))}
          <button role="menuitem" className="nav-item" onClick={action(logout)}>
            <Icon name="swap" /><span className="od-fill">{t("settings.logout")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function BootErrorScreen({ e }: { e: BootError }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const act = (f: () => Promise<void> | void) => async () => { setBusy(true); try { await f(); } catch (x) { log.error("boot", "action failed", x); setBusy(false); } };
  // Data folder / lock: retrying is a reload, the boot sequence checks everything again.
  // Phone companion: one device at a time; continuing here reloads, which takes the data back (src/companion.ts).
  if (e.kind === "onPhone" || e.kind === "onDesktop") return (
    <div className="boot-error" role="alert">
      <div className="card od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        <img className="boot-mascot" src={MASCOT.error} alt="" aria-hidden="true" width={140} height={140} />
        <h3>{t(`boot.${e.kind}Title`)}</h3>
        <p className="muted">{t(`boot.${e.kind}Desc`)}</p>
        <button className="btn btn-primary btn-block" onClick={() => location.reload()}>{t("boot.continueHere")}</button>
      </div>
    </div>
  );
  const retry = <button className="btn btn-primary btn-block" disabled={busy} onClick={() => location.reload()}>{t("boot.retry")}</button>;
  if (e.kind === "unreachable" || e.kind === "locked") return (
    <div className="boot-error" role="alert">
      <div className="card od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
        <img className="boot-mascot" src={MASCOT.error} alt="" aria-hidden="true" width={140} height={140} />
        <h3>{t(e.kind === "locked" ? "boot.lockedTitle" : "boot.unreachableTitle", { device: e.detail })}</h3>
        <p className="muted">{t(e.kind === "locked" ? "boot.lockedDesc" : "boot.unreachableDesc")}</p>
        {e.kind === "unreachable" && <pre className="boot-detail">{e.detail}</pre>}
        {retry}
        {e.kind === "locked"
          ? <button className="btn btn-ghost btn-block" disabled={busy} onClick={act(takeOver)}>{t("boot.takeOver")}</button>
          : <button className="btn btn-ghost btn-block" disabled={busy} onClick={act(resetDataDir)}>{t("boot.useDefault")}</button>}
      </div>
    </div>
  );
  const future = e.kind === "future";
  return <FutureOrFailed e={e} future={future} />;
}

function FutureOrFailed({ e, future }: { e: BootError; future: boolean }) {
  const { t } = useTranslation();
  const [update, setUpdate] = useState<Update | null>(null);
  useEffect(() => { if (future) findUpdate().then(setUpdate); }, [future]);
  return (
    <div className="boot-error" role="alert">
      <div className="card">
        <img className="boot-mascot" src={MASCOT.error} alt="" aria-hidden="true" width={140} height={140} />
        <h3>{t(future ? "boot.newerTitle" : "boot.failedTitle")}</h3>
        <p className="muted">{t(future ? "boot.newerDesc" : "boot.failedDesc")}</p>
        {!future && <pre className="boot-detail">{e.detail}</pre>}
        {update && <UpdateSheet update={update} inline />}
      </div>
    </div>
  );
}

export default function App() {
  const { t, i18n } = useTranslation();
  const { ready, bootError, profile, enrollment, route, sheet, openSheet, closeSheet, toastMsg, toastOn, lessonId, endLesson, s, setS, course, tutors, go } = useApp();
  const { wrappedEntry, wrappedYear, openWrapped, closeWrapped, ai } = useApp();
  const splash = useSplash(ready);
  const langName = useLangName();
  const Screen = SCREENS[!s.gameOn && (route === "shop" || route === "league") ? "learn" : route];
  const resolve = (id: CharacterId) => characterOf(id, tutors);
  const talk = lessonId && /^(chat|call|rehearse|drill):/.test(lessonId) ? parseTalkId(lessonId, resolve) : undefined;
  const talkCh = talk ? resolve(talk.who) : undefined;
  const callWho = lessonId?.startsWith("tutor:") ? (lessonId.slice(6) as CharacterId) : undefined;
  const callCh = callWho ? resolve(callWho) : undefined;
  const story = lessonId?.startsWith("story:") ? parseStoryId(lessonId) : undefined;
  const writing = lessonId?.startsWith("write:") ? parseWriteId(lessonId) : undefined;
  const episode = lessonId?.startsWith("episode:") ? parseEpisodeId(lessonId) : undefined;
  const flow = lessonId?.startsWith("flow:") ? parseFlowId(lessonId) : undefined;
  // `listen:` belongs to the removed dialogue exercise (#227); a stale id closes like any other unknown lesson.
  const badTalk = talk === null || story === null || writing === null || !!lessonId?.startsWith("listen:") || episode === null || flow === null || (!!callWho && !callCh);
  useEffect(() => { if (badTalk) endLesson(); }, [badTalk]);

  // Logout, profile switch or course switch removes the mini-bar with the episode screen; never leave audio playing unstoppable.
  useEffect(() => { stopEpisode(); }, [profile?.id, enrollment?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && sheet) closeSheet(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheet, closeSheet]);

  // Modal focus (#34): what's behind a sheet or lesson is inert; focus moves into it, and back to where it was once it closes.
  // State, not a ref: the sheet mounts only after the boot splash, so effects must re-run when the node appears.
  const [sheetBox, setSheetBox] = useState<HTMLDivElement | null>(null);
  const back = useRef<{ sheet?: HTMLElement; lesson?: HTMLElement }>({});
  // #43: the launch sheets and the weekly report each open on their own; the report must yield to them.
  const launchSheet = useRef(false);
  // 1.21: the one-time game style choice is the first launch sheet; on a first run it waits for the AI setup sheet.
  const [choicePending, setChoicePending] = useState(false);
  const aiOffered = useRef(false);
  // 1.17: the launch check settles here, so the Year in Review can await a slow update check instead of guessing.
  const launchCheck = useRef<Promise<void>>(Promise.resolve());
  const launchSettled = useRef(true);
  const sheetOpen = useRef(false);
  useEffect(() => { sheetOpen.current = !!sheet; }, [sheet]);
  const activeProfile = useRef(profile?.id); // async work checks this before writing to the profile
  useEffect(() => { activeProfile.current = profile?.id; }, [profile?.id]);
  useEffect(() => {
    // focusin for the keyboard; pointerdown too, because WebKit (the macOS app) doesn't focus a clicked button
    const f = (e: Event) => {
      const el = (e.target as HTMLElement).closest?.<HTMLElement>("button, a, input, select, textarea, [tabindex]");
      if (!el || el.closest(".sheet") || el.closest(".quick-note")) return;
      back.current.sheet = el;
      if (!el.closest(".lesson-overlay")) back.current.lesson = el;
    };
    document.addEventListener("focusin", f);
    document.addEventListener("pointerdown", f);
    return () => { document.removeEventListener("focusin", f); document.removeEventListener("pointerdown", f); };
  }, []);
  const restore = (to?: HTMLElement) => () => { requestAnimationFrame(() => { if (to?.isConnected) to.focus({ preventScroll: true }); }); };
  useEffect(() => { if (sheet) return restore(back.current.sheet); }, [!!sheet]);
  // Also when one sheet replaces another: the focused button went with the old one.
  useEffect(() => { if (sheet && sheetBox && !sheetBox.contains(document.activeElement)) sheetBox.focus(); }, [sheet, sheetBox]);
  // A sheet is named by its heading, kept current when the heading changes. ponytail: read from the DOM, so sheets need no id plumbing
  useEffect(() => {
    const box = sheetBox;
    if (!box) return; // not rendered until boot is done
    const name = () => { const h = box.querySelector("h2, h3")?.textContent; if (h) box.setAttribute("aria-label", h); else box.removeAttribute("aria-label"); };
    const m = new MutationObserver(name);
    m.observe(box, { childList: true, subtree: true, characterData: true });
    name();
    return () => m.disconnect();
  }, [sheetBox]);
  useEffect(() => {
    if (!lessonId) return;
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLElement>(".lesson-overlay");
      if (box && !box.contains(document.activeElement)) box.focus();
    });
    return restore(back.current.lesson);
  }, [lessonId]);

  useEffect(() => {
    sfxState.on = s.soundOn;
    document.documentElement.dataset.motion = s.reduceMotion ? "reduce" : "full";
    document.documentElement.dataset.font = s.readableFont ? "readable" : "default";
    document.documentElement.dataset.contrast = s.highContrast ? "high" : "default";
  }, [s.soundOn, s.reduceMotion, s.readableFont, s.highContrast]);
  useEffect(() => { textSize(s.textSize).catch((e) => log.warn("text size", "failed", e)); }, [s.textSize]);

  // Once per launch, after sign-in so the sheet has somewhere to show: the game style until chosen, else
  // what's new after an update, else a quiet update check.
  useEffect(() => {
    if (!profile) { setChoicePending(false); return; }
    launchSheet.current = true; // until this check settles, the launch sheet is "open or opening"
    launchSettled.current = false;
    let live = true;
    launchCheck.current = (async () => {
      try {
        if (profile.stats.gameAsked === false) {
          if (live) setChoicePending(true);
          return; // the choice is the one launch sheet; What's New waits for the next launch
        }
        const n = await whatsNew();
        const sheet = n ? <WhatsNewSheet {...n} /> : await findUpdate().then((u) => (u ? <UpdateSheet update={u} /> : null));
        if (!live) return;
        if (sheet) openSheet(sheet);
        else launchSheet.current = false; // nothing to show: the weekly report may use the sheet
      } catch (e) {
        if (live) launchSheet.current = false;
        log.error("launch sheet", "failed", e);
      } finally {
        if (live) launchSettled.current = true;
      }
    })();
    return () => { live = false; };
  }, [!!profile]);

  useEffect(() => {
    if (!choicePending || !ready || !profile || sheet || wrappedYear !== null) return;
    setChoicePending(false);
    if (profile.stats.gameAsked) return;
    const openedFor = profile.id;
    const initial: GameStyle = profile.stats.heartsOn ? "playful" : "plain";
    const picked = { current: initial }; // follows the selection during this open; dismissal keeps it
    openSheet(<GameChoiceSheet initial={initial} onPick={(c) => { picked.current = c; }} />, () => {
      if (activeProfile.current !== openedFor) return;
      setS((x) => ({ ...x, gameOn: picked.current === "playful", gameAsked: true }));
    });
  }, [choicePending, ready, profile?.id, profile?.stats.gameAsked, sheet, wrappedYear, openSheet]);

  // First run (DECISIONS C6): offer AI setup once per launch; Learn's banner stays until a provider is saved.
  // Q3: only after the one-time style choice, and never over another sheet.
  useEffect(() => {
    if (ai || aiOffered.current || !ready || !profile || choicePending || profile.stats.gameAsked === false || sheet || wrappedYear !== null) return;
    aiOffered.current = true;
    // First device setup: model, then voice, then microphone; the end (or a skip on the last step) opens Learn.
    const done = () => { closeSheet(); go("learn"); };
    const mic = () => sttProvider().then((v) => openSheet(<SttSheet initial={v} onChange={() => {}} setup={{ n: 3, next: done }} />));
    const voice = () => ttsProvider().then((v) => openSheet(<TtsSheet initial={v} onChange={() => {}} setup={{ n: 2, next: mic }} />));
    openSheet(<AiSheet setup={{ n: 1, next: voice }} />);
  }, [ai, ready, profile?.id, choicePending, profile?.stats.gameAsked, sheet, wrappedYear, openSheet]);

  // 1.21: the league and shop have no page while game elements are off.
  useEffect(() => { if (gameOff(s) && (route === "shop" || route === "league")) go("learn"); }, [s.gameOn, route]);

  // ponytail: a PIN-locked profile never auto-signs in, so its reminder only fires once someone signs in
  useEffect(() => { keepInBackground(!!profile && s.reminderOn); }, [profile?.id, s.reminderOn]);

  // Nudges (Settings → Reminders): up to 3 a day, checked every minute while the app runs, even in the background.
  useEffect(() => {
    if (!profile || !s.reminderOn || !course) return;
    const tick = () => {
      const slot = nudgeDue(s);
      if (slot === null) return;
      const day = today();
      setS((x) => ({ ...x, reminded: `${day}:${slot}` }));
      const { group, i } = nudgeMessage(slot, s.streak, day);
      const vars = { count: s.streak, lang: langName(course.iso) };
      notify(t(`nudges.${group}.${i}.t`, vars), t(`nudges.${group}.${i}.b`, vars));
    };
    tick();
    const h = setInterval(tick, 60_000);
    return () => clearInterval(h);
  }, [profile?.id, s.reminderOn, s.lastActive, s.reminded, s.streak, course?.iso, i18n.language]);

  // #43: the finished week's summary, once, on the first launch after a new week. A quiet week is marked seen without a sheet.
  const reported = useRef("");
  // 1.17: the Year in Review yields to both, so it waits for the launch check and the report, and never covers a sheet that is open.
  const reportDone = useRef<Promise<void>>(Promise.resolve());
  const reportOpened = useRef(false);
  // A closed sheet frees its slot: the report and the deck retry then, instead of being cancelled for the launch.
  useEffect(() => {
    if (sheet || choicePending) return;
    if (launchSettled.current) launchSheet.current = false;
    reportOpened.current = false;
  }, [sheet, choicePending]);
  useEffect(() => {
    if (!ready || !profile) return; // the sheet box and its heading observer only exist once the app has rendered
    reportDone.current = Promise.resolve();
    reportOpened.current = false;
    const week = reportDue(profile.stats.reportedWeek, today());
    if (!week) return;
    const key = `${profile.id}:${week}`;
    if (reported.current === key) return; // React StrictMode runs effects twice in development
    reported.current = key;
    const p = profile, id = p.id; // the queries may outlive the profile they belong to
    reportDone.current = (async () => {
      const [words, speakMs] = await Promise.all([profileWordDays(id), speechMsDays(id)]);
      if (activeProfile.current !== id) { reported.current = ""; return; } // signed out or switched: nothing to mark
      await launchCheck.current; // the What's New / update check has to settle before the report can take the slot
      if (activeProfile.current !== id) { reported.current = ""; return; }
      const data = { xp: { [p.stats.day]: p.stats.todayXp, ...p.stats.xpDays }, words, speakMs };
      const cur = (m: "xp" | "words" | "speak") => metricTotals(m, "week", week, data).cur;
      const hasData = !!(cur("xp") || cur("words") || cur("speak"));
      if (!hasData) { setS((x) => ({ ...x, reportedWeek: week })); return; } // a quiet week needs no sheet
      if (launchSheet.current || sheetOpen.current) {
        // A launch sheet (the game style choice, What's New, an update) gets this launch's slot. Do not mark
        // the week seen: the sheet close effect retries this effect once the slot is free.
        if (reported.current === key) reported.current = "";
        return;
      }
      setS((x) => ({ ...x, reportedWeek: week }));
      notify(t("goals.notifyTitle"), t("goals.notifyBody", { n: cur("xp") }));
      reportOpened.current = true;
      openSheet(<ReportSheet period="week" start={week} goals={goalsOf(p.stats)} data={data} />);
    })().catch((e) => log.error("weekly report", "failed", e));
  }, [ready, profile?.id, sheet]);

  // 1.17: the Year in Review opens by itself once per profile per recap year, after the launch sheets and the
  // weekly report (PLAN §8.3). A year with only its cover and summary has nothing to show, so it waits for data.
  // It awaits the launch check rather than latching on its refs: a slow update check delays the deck, never cancels it.
  const wrappedOpened = useRef(false);
  useEffect(() => { wrappedOpened.current = false; }, [profile?.id]);
  useEffect(() => {
    if (!ready || !profile || !wrappedEntry?.has || wrappedOpened.current) return;
    const { year } = wrappedEntry;
    if (profile.stats.wrappedShown === String(year)) return;
    const id = profile.id;
    let live = true;
    void (async () => {
      await launchCheck.current; // the What's New / update check may still be on the network
      await reportDone.current; // the weekly report has its slot too
      if (!live || wrappedOpened.current || activeProfile.current !== id) return;
      if (launchSheet.current || reportOpened.current || sheet) return; // that sheet goes first; retry when it closes
      wrappedOpened.current = true;
      openWrapped(year);
    })().catch((e) => log.error("wrapped", "failed", e));
    return () => { live = false; };
  }, [ready, profile?.id, profile?.stats.wrappedShown, wrappedEntry, sheet]);

  if (bootError) return <BootErrorScreen e={bootError} />;
  if (splash.show) return <Splash out={splash.out} />;
  return (
    <>
      {!profile ? <ProfileGate /> : <>
      <div className="app" data-route={route} inert={!!(lessonId || sheet || wrappedYear !== null)}>
        <aside className="sidebar" aria-label={t("nav.main")} inert={route === "garden"}>
          <div className="logo has-mascot"><img className="logo-mascot" src={MASCOT.mark} alt="" aria-hidden="true" width={36} height={48} />sprigo</div>
          <nav>
            <LiveButton />
            {visibleNav(NAV, s.gameOn).map((n) => <NavBtn key={n.id} {...n} />)}
            <div className="nav-group-label">
              {t("nav.more")}
            </div>
            {visibleNav(MORE, s.gameOn).map((n) => <NavBtn key={n.id} {...n} />)}
          </nav>
          <ProfileMenu />
        </aside>
        <main className="main">
          <div className="main-inner">
            <div className="center" tabIndex={-1}><Screen /></div>
            <aside className="rail" aria-label={t("rail.label")} inert={route === "garden"}><Rail /></aside>
          </div>
        </main>
      </div>
      <BottomNav inert={!!(lessonId || sheet || wrappedYear !== null) || route === "garden"} />

      <div inert={!!sheet || wrappedYear !== null}>
      {lessonId && (lessonId.startsWith("story:") ? (story && <Story key={lessonId} {...story} />)
        : lessonId.startsWith("write:") ? (writing && <Writing key={lessonId} level={writing.level as Cefr} unit={writing.unit} />)
        : lessonId.startsWith("flow:") ? (flow && <Flow key={lessonId} level={flow.level} unit={flow.unit} />)
        : lessonId.startsWith("episode:") ? (episode && <Episode key={lessonId} level={episode.level} unit={episode.unit} />)
        : lessonId.startsWith("cards:") ? <Flashcards key={lessonId} deck={lessonId.slice(6)} />
        : lessonId.startsWith("tutor:") ? (callCh && <ErrorBoundary key={lessonId} scope="call"><TutorCall who={callWho!} ch={callCh} /></ErrorBoundary>)
        : /^(chat|call|rehearse|drill):/.test(lessonId) ? (talk && talkCh && <Chat key={lessonId} talk={talk} ch={talkCh} />) : <Lesson id={lessonId} />)}
      </div>
      <EpisodePlayerBar />
      <QuickNote />
      </>}
      {profile && wrappedYear !== null && <Wrapped year={wrappedYear} onClose={closeWrapped} />}

      <div className={`sheet-scrim ${sheet ? "open" : ""}`} onClick={(e) => e.target === e.currentTarget && closeSheet()}>
        <div className="sheet" role="dialog" aria-modal="true" tabIndex={-1} ref={setSheetBox}>{sheet}</div>
      </div>
      <div className={`toast ${toastOn ? "show" : ""}`} role="status">{toastMsg}</div>
    </>
  );
}
