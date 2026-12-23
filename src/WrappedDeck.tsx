// The Year in Review overlay: a full-screen story deck. One SVG slide (src/wrappedSvg.ts) is shown at a time,
// with story-style progress, keyboard/pointer navigation, an auto-advance that yields to the reader, and
// share actions through src/wrappedExport.ts. Slides come from the pure recap in src/wrapped.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { useApp } from "./store";
import { loadRecapSources } from "./recapData";
import { buildSlides, computeRecap, type Recap, type Slide, type SlideId } from "./wrapped";
import { BIOMES } from "./biomes";
import {
  buildSlideSvg, fmtDay, fmtDuration, fmtHour, fmtMonth, fmtNumber, fmtPercent, fmtWeekday,
  type SlideContent, type SlideStat,
} from "./wrappedSvg";
import { canCopyPng, copyPng, savePng, svgToPng } from "./wrappedExport";
import { characterOf } from "./tutors";
import type { CharacterId } from "./characters";
import { log } from "./devlog";
import { Icon } from "./icons";
import * as music from "./wrappedMusic";

/** How long a slide stays before the deck moves on by itself. */
const AUTO_MS = 7000;
const SHARE_GEMS = 1000; // the once-a-year reward for sharing a slide

type Tr = (key: string, vars?: Record<string, string | number>) => string;

/** The slide's text, translated once here: the SVG builder never reads i18n. */
function contentOf(id: SlideId, r: Recap, name: string, tr: Tr, locale: string, tutorName: (id: string) => string): SlideContent {
  const kicker = tr("wrapped.kicker"), year = r.year;
  const row = (label: string, value: string): SlideStat => ({ label, value });
  // Says "since <day>" instead of implying the whole year when the XP buckets only start mid-year.
  const since = r.xpSince ? tr("wrapped.since", { day: fmtDay(r.xpSince, locale) }) : undefined;
  switch (id) {
    case "cover":
      return {
        id, kicker, year,
        title: tr("wrapped.cover.title"),
        value: String(year),
        note: name,
        badge: r.cefr ? tr("wrapped.cover.level", { level: r.cefr, biome: tr(`biome.${BIOMES[r.cefr].id}`) }) : tr("wrapped.cover.noLevel"),
        cefr: r.cefr,
      };
    case "effort": {
      const stats = [
        row(tr("wrapped.effort.best"), `${fmtNumber(r.bestDayXp, locale)} XP`),
        ...(r.topMonth ? [row(tr("wrapped.effort.month"), fmtMonth(r.topMonth, locale))] : []),
        ...(r.topWeekday !== null ? [row(tr("wrapped.effort.weekday"), fmtWeekday(r.topWeekday, locale))] : []),
        ...(r.topHour !== null ? [row(tr("wrapped.effort.hour"), fmtHour(r.topHour, locale))] : []),
      ];
      return {
        id, kicker, year, title: tr("wrapped.effort.title"),
        value: fmtNumber(r.totalXp, locale), unit: tr("wrapped.effort.xp"), stats, since,
        note: r.topHour === null ? tr("wrapped.effort.noHour") : undefined,
      };
    }
    case "habit":
      return {
        id, kicker, year, title: tr("wrapped.habit.title"),
        value: fmtNumber(r.activeDays, locale), unit: tr("wrapped.habit.days"),
        stats: [row(tr("wrapped.habit.run"), tr("wrapped.habit.runValue", { count: r.longestStreak }))], since,
        note: r.persona ? tr(`wrapped.personas.${r.persona}.title`) : undefined,
        treeStage: r.activeDays >= 100 ? 4 : r.activeDays >= 40 ? 3 : r.activeDays >= 10 ? 2 : 1,
      };
    case "words": {
      const stats = [
        ...(r.firstWord ? [row(tr("wrapped.words.first"), r.firstWord.word)] : []),
        ...(r.lastWord ? [row(tr("wrapped.words.last"), r.lastWord.word)] : []),
      ];
      return { id, kicker, year, title: tr("wrapped.words.title"), value: fmtNumber(r.wordsLearned, locale), unit: tr("wrapped.words.count"), stats };
    }
    case "speaking": {
      const stats = [
        ...(r.avgWpm !== null ? [row(tr("wrapped.speaking.wpm"), fmtNumber(Math.round(r.avgWpm), locale))] : []),
        ...(r.topTutor ? [row(tr("wrapped.speaking.tutor"), tutorName(r.topTutor))] : []),
      ];
      return {
        id, kicker, year, title: tr("wrapped.speaking.title"),
        value: fmtDuration(r.speakingMs, locale), unit: tr("wrapped.speaking.time"), stats,
        note: r.topTutor === null ? tr("wrapped.speaking.noTutor") : undefined,
      };
    }
    case "accuracy": {
      const stats = r.mistakeCount ? [row(tr("wrapped.accuracy.mistakes"), fmtNumber(r.mistakeCount, locale))] : [];
      return {
        id, kicker, year, title: tr("wrapped.accuracy.title"),
        value: r.accuracy ? fmtPercent(r.accuracy.right, r.accuracy.total, locale) : "",
        unit: tr("wrapped.accuracy.rate"), stats,
        note: r.accuracy ? undefined : tr("wrapped.accuracy.noRate"),
      };
    }
    case "achievements": {
      const earned = r.achievementsEarned > 0;
      // With no prize earned, the league is the hero instead of a giant "0"; the league row would only repeat it.
      const stats = earned && r.league ? [row(tr("wrapped.achievements.league"), tr(`league.tier${r.league.tier}`))] : [];
      return {
        id, kicker, year, title: tr("wrapped.achievements.title"),
        value: earned ? fmtNumber(r.achievementsEarned, locale) : r.league ? tr(`league.tier${r.league.tier}`) : "",
        unit: tr(earned ? "wrapped.achievements.count" : "wrapped.achievements.league"), stats,
        note: r.league ? undefined : tr("wrapped.achievements.noLeague"),
      };
    }
    case "summary": {
      const stats = [
        row(tr("wrapped.summary.xp"), fmtNumber(r.totalXp, locale)),
        row(tr("wrapped.summary.days"), fmtNumber(r.activeDays, locale)),
        row(tr("wrapped.summary.words"), fmtNumber(r.wordsLearned, locale)),
        row(tr("wrapped.summary.level"), r.cefr ?? "—"),
      ];
      return {
        id, kicker, year, title: tr("wrapped.summary.title"),
        note: `${year} · ${name}`, stats, since,
        unit: r.persona ? tr(`wrapped.personas.${r.persona}.title`) : "",
        blurb: r.persona ? tr(`wrapped.personas.${r.persona}.desc`) : undefined,
        treeStage: 4,
      };
    }
  }
}

/** One flat reading of a slide for screen readers and the live region. */
const describe = (c: SlideContent) =>
  [c.title, c.value, c.unit, c.blurb, c.badge, ...(c.stats ?? []).map((s) => `${s.label}: ${s.value}`), c.note, c.since]
    .filter((x): x is string => !!x && x !== "—").join(". ");

/** The shared icon set has no speaker, so the sound control draws its own small glyph. */
function SoundGlyph({ off }: { off: boolean }) {
  return (
    <span aria-hidden="true" className="ic">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 9.5h3.5L12 5.5v13L7.5 14.5H4z" />
        {off
          ? <path d="M16 9.5l5 5M21 9.5l-5 5" />
          : <><path d="M15.5 9a4 4 0 0 1 0 6" /><path d="M18 6.5a7.5 7.5 0 0 1 0 11" /></>}
      </svg>
    </span>
  );
}

export function Wrapped({ year, onClose }: { year: number; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { profile, s, setS, tutors, toast, takeWrappedDeck, markWrappedSeen } = useApp();
  const [deck, setDeck] = useState<{ recap: Recap; slides: Slide[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState<"save" | "copy" | null>(null);
  const [menu, setMenu] = useState(false);
  const shareBtn = useRef<HTMLButtonElement>(null);
  /** Closing the menu removes the focused item, so focus goes back to Share and the deck keeps its keys. */
  const pick = (kind: "save" | "copy") => { setMenu(false); shareBtn.current?.focus(); void exportPng(kind); };
  const rewarded = s.wrappedRewarded === String(year);
  const [muted, setMutedState] = useState(() => music.isMuted());
  const box = useRef<HTMLDivElement>(null);
  const canCopy = useMemo(canCopyPng, []);

  const tr = useCallback<Tr>((key, vars) => String(t(key, vars ?? {})), [t]);
  const locale = i18n.language;
  const tutorName = useCallback(
    (id: string) => characterOf(id as CharacterId, tutors)?.name ?? id,
    [tutors],
  );

  useEffect(() => {
    if (!profile) return;
    // The store already loaded the year once to decide whether there is a deck: its first open reuses that read.
    const cached = takeWrappedDeck(year);
    if (cached) { setDeck(cached); markWrappedSeen(year); return; }
    let live = true;
    loadRecapSources(profile.id, year)
      .then((sources) => {
        if (!live) return;
        const recap = computeRecap(year, sources);
        setDeck({ recap, slides: buildSlides(recap) });
        markWrappedSeen(year); // seen only once the deck loaded: a failed read leaves the next launch its chance
      })
      .catch((e) => { log.error("wrapped", "failed to load", e); if (live) setFailed(true); });
    return () => { live = false; };
  }, [profile?.id, year]);

  // Reduced motion: the profile setting (#34) and the system preference both stop the auto-advance.
  const [systemReduce, setSystemReduce] = useState(false);
  useEffect(() => {
    const mq = typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : null;
    if (!mq) return;
    const sync = () => setSystemReduce(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);
  const reduce = s.reduceMotion || systemReduce;

  const slides = deck?.slides ?? [];
  const last = Math.max(0, slides.length - 1);
  const contents = useMemo(
    () => (deck && profile ? deck.slides.map((sl) => contentOf(sl.id, deck.recap, profile.name, tr, locale, tutorName)) : []),
    [deck, profile, tr, locale, tutorName],
  );
  const current = contents[i];

  const go = useCallback((d: number) => { setPaused(false); setMenu(false); setI((n) => Math.max(0, Math.min(last, n + d))); }, [last]);

  // Move focus in on open and back to where it was on close.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const raf = requestAnimationFrame(() => box.current?.focus());
    return () => {
      cancelAnimationFrame(raf);
      requestAnimationFrame(() => { if (before?.isConnected) before.focus({ preventScroll: true }); });
    };
  }, []);

  // Ambient music plays for as long as the deck is open: start on mount, fade out and close on close/unmount.
  // The module handles the autoplay-policy retry on the first gesture and the pause while the document is hidden.
  useEffect(() => {
    music.start();
    return () => music.stop();
  }, []);

  const toggleMuted = () => {
    const next = !muted;
    music.setMuted(next);
    setMutedState(next);
  };

  // The story advances by itself unless the reader focuses one of its controls, points at its action strip,
  // or asked for less motion. The overlay's own focus on open is not the reader: it must not pause the deck.
  useEffect(() => {
    if (!deck || reduce || paused || i >= last) return;
    const h = setTimeout(() => setI((n) => Math.min(last, n + 1)), AUTO_MS);
    return () => clearTimeout(h);
  }, [deck, reduce, paused, i, last]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") { e.preventDefault(); if (menu) { setMenu(false); setPaused(false); } else onClose(); return; }
    if (e.key === "Tab") {
      const el = e.currentTarget;
      const list = [...el.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
        .filter((x) => x.offsetParent !== null);
      if (!list.length) return;
      const first = list[0], lastEl = list[list.length - 1], active = document.activeElement;
      if (e.shiftKey && (active === first || !el.contains(active))) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && (active === lastEl || !el.contains(active))) { e.preventDefault(); first.focus(); }
      return;
    }
    const onButton = (e.target as HTMLElement).closest?.("button");
    if ((e.key === " " || e.key === "Enter") && onButton) return; // the focused control gets its own activation
    if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === " " || e.key === "Enter") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); go(-1); }
  };

  const exportPng = async (kind: "save" | "copy") => {
    if (!current) return;
    setBusy(kind);
    try {
      const blob = await svgToPng(buildSlideSvg(current));
      const name = `sprigo-${year}-${current.id}.png`;
      const ok = kind === "copy" ? await copyPng(blob) : await savePng(blob, name);
      if (kind === "copy" && !ok) { toast(t("wrapped.copyFailed")); return; }
      if (!ok) return; // the save dialog was cancelled
      const done = t(kind === "copy" ? "wrapped.copyDone" : "wrapped.saved");
      // The first slide shared each year pays SHARE_GEMS; sharing is taken on trust, a save or copy counts.
      if (!rewarded) {
        setS((p) => (p.wrappedRewarded === String(year) ? p : { ...p, gems: p.gems + SHARE_GEMS, wrappedRewarded: String(year) }));
        toast(s.gameOn ? `${done} · ${t("sheet.chestGems", { count: SHARE_GEMS })}` : done);
      } else toast(done);
    } catch (e) {
      log.error("wrapped export", "failed", e);
      toast(t(kind === "copy" ? "wrapped.copyFailed" : "wrapped.saveFailed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="wrapped-overlay"
      data-reduce={reduce ? "true" : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={t("wrapped.title", { year })}
      tabIndex={-1}
      ref={box}
      onKeyDown={onKey}
      onFocusCapture={(e) => { if (e.target !== e.currentTarget) setPaused(true); }}
      onBlurCapture={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setPaused(false); }}
    >
      <div className="wrapped-top">
        <div className="wrapped-progress" aria-hidden="true">
          {slides.map((sl, n) => (
            <span key={`${sl.id}-${n}`} className={`wrapped-bar ${n < i ? "done" : n === i ? "current" : ""}`}>
              {n === i && !reduce && (
                <i
                  key={`${i}-${paused}`}
                  style={{ animationDuration: `${AUTO_MS}ms`, animationPlayState: paused ? "paused" : "running" }}
                />
              )}
            </span>
          ))}
        </div>
        <button className="wrapped-close wrapped-sound" onClick={toggleMuted} aria-pressed={muted} aria-label={t(muted ? "wrapped.unmute" : "wrapped.mute")}>
          <SoundGlyph off={muted} />
        </button>
        <button className="wrapped-close" onClick={onClose} aria-label={t("wrapped.close")}>
          <Icon name="x" />
        </button>
      </div>

      {failed ? (
        <div className="wrapped-loading">
          <p>{t("wrapped.error")}</p>
          <button className="btn" onClick={onClose}>{t("wrapped.close")}</button>
        </div>
      ) : !deck || !current ? (
        <div className="wrapped-loading"><p>{t("wrapped.loading")}</p></div>
      ) : (
        <>
          <div className="wrapped-stage">
            <div className="wrapped-art" aria-hidden="true" dangerouslySetInnerHTML={{ __html: buildSlideSvg(current) }} />
            <button className="wrapped-tap prev" onClick={() => go(-1)} aria-label={t("wrapped.prev")} aria-disabled={i === 0} />
            <button className="wrapped-tap next" onClick={() => go(1)} aria-label={t("wrapped.next")} aria-disabled={i === last} />
          </div>
          <div
            className="wrapped-actions"
            onPointerEnter={(e) => { if (e.pointerType === "mouse") setPaused(true); }}
            onPointerLeave={(e) => { if (e.pointerType === "mouse") setPaused(false); }}
          >
            <span className="wrapped-share">
              {menu && (
                <span className="wrapped-menu" role="menu">
                  <button role="menuitem" onClick={() => pick("save")} disabled={busy !== null}>
                    {t("wrapped.save")}
                  </button>
                  {canCopy && (
                    <button role="menuitem" onClick={() => pick("copy")} disabled={busy !== null}>
                      {t("wrapped.copy")}
                    </button>
                  )}
                </span>
              )}
              <button ref={shareBtn} className="btn btn-primary wrapped-share-btn" onClick={() => { if (busy) return; setMenu((m) => !m); setPaused(true); }}
                aria-haspopup="menu" aria-expanded={menu} aria-busy={busy !== null}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
                </svg>
                {t("wrapped.share")}
                {!rewarded && s.gameOn && <span className="wrapped-reward"><Icon name="gem" />+{SHARE_GEMS}</span>}
              </button>
            </span>
          </div>
          <p className="wrapped-sr" aria-live="polite">{`${i + 1} / ${slides.length}. ${describe(current)}`}</p>
        </>
      )}
    </div>
  );
}
