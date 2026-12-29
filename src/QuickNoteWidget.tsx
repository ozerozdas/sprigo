// Quick note (#272): a floating note button on every signed-in route except #notes, including over lessons.
// The draft lives in localStorage per profile; Save appends to the current unit note or today's journal.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";
import * as db from "./db";
import { log } from "./devlog";
import { JOURNAL_MAX, NOTE_MAX } from "./notes";
import { today } from "./progress";
import { appendText, resolveQuickNoteTarget } from "./quickNote";

const draftKey = (profileId: number) => `sprigo.quickNote.${profileId}`;
const readDraft = (key: string) => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
const writeDraft = (key: string, value: string) => {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* private mode */ }
};

export function QuickNote() {
  const { t } = useTranslation();
  const { profile, route, sheet, wrappedYear, enrollment, course, done, lessonId, viewLevel, go, endLesson } = useApp();
  const profileId = profile?.id ?? null;
  const [draft, setDraft] = useState(() => (profileId !== null ? readDraft(draftKey(profileId)) : ""));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorToNotes, setErrorToNotes] = useState(false);
  const [status, setStatus] = useState("");
  const [footH, setFootH] = useState(0);
  const [headLift, setHeadLift] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const draftKeyRef = useRef(profileId !== null ? draftKey(profileId) : "");
  const busyRef = useRef(false);

  // A profile switch (if it ever happens without unmounting) gets its own draft.
  useEffect(() => {
    const next = profileId !== null ? draftKey(profileId) : "";
    if (next === draftKeyRef.current) return;
    draftKeyRef.current = next;
    setDraft(next ? readDraft(next) : "");
    setOpen(false); setError(""); setErrorToNotes(false); setStatus("");
  }, [profileId]);

  const target = resolveQuickNoteTarget({ course, level: enrollment?.level ?? null, viewLevel, lessonId, done, day: today() });
  const targetKey = target.kind === "unit" ? `unit:${target.ref}` : `journal:${target.day}`;
  const targetLabel = target.kind === "unit" ? target.title : t("quickNote.journalTarget");
  const cap = target.kind === "unit" ? NOTE_MAX : JOURNAL_MAX;

  // A moved target (route or lesson change) clears the previous save message.
  useEffect(() => { setStatus(""); setError(""); setErrorToNotes(false); }, [targetKey]);

  const hidden = route === "notes" || !!sheet || wrappedYear !== null;
  useEffect(() => { if (hidden && open) setOpen(false); }, [hidden, open]);

  useEffect(() => { if (open) boxRef.current?.focus(); }, [open]);

  const collapse = useCallback((focusButton: boolean) => {
    setOpen(false);
    if (focusButton) requestAnimationFrame(() => btnRef.current?.focus({ preventScroll: true }));
  }, []);

  // Escape collapses the panel before the lesson's Escape handler can close the whole lesson; a click outside does too.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      collapse(true);
    };
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) collapse(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [open, collapse]);

  // Over a lesson the button sits just above the footer, so it never covers the footer's buttons (#278).
  useEffect(() => {
    if (!lessonId) { setFootH(0); return; }
    let ro: ResizeObserver | undefined;
    let mo: MutationObserver | undefined;
    let el: HTMLElement | null = null;
    const measure = () => { if (el) setFootH(Math.ceil(el.getBoundingClientRect().height)); };
    const attach = () => {
      const found = document.querySelector<HTMLElement>(".lesson-footer");
      if (!found) return false;
      el = found;
      measure();
      // The footer grows with a feedback row or wrapped action buttons.
      ro = new ResizeObserver(measure);
      ro.observe(el);
      return true;
    };
    if (!attach()) {
      // The footer mounts once the lesson has loaded; only the lesson overlay can gain it.
      const overlay = document.querySelector(".lesson-overlay");
      if (!overlay) return;
      mo = new MutationObserver(() => {
        if (!attach()) return;
        mo?.disconnect();
        mo = undefined;
      });
      mo.observe(overlay, { childList: true, subtree: true });
    }
    return () => { mo?.disconnect(); ro?.disconnect(); };
  }, [lessonId]);

  // Phones, Learn: the pinned unit head sits where the button does, so the button rises above it.
  useEffect(() => {
    if (route !== "learn" || lessonId) { setHeadLift(0); return; }
    const phone = matchMedia("(max-width: 767px)");
    let raf = 0;
    const check = () => {
      raf = 0;
      const head = phone.matches ? document.querySelector<HTMLElement>(".unit[data-pinned] > .unit-head") : null;
      const top = head ? head.getBoundingClientRect().top : innerHeight;
      setHeadLift(top < innerHeight ? Math.ceil(innerHeight - top + 12) : 0);
    };
    const queue = () => { if (!raf) raf = requestAnimationFrame(check); };
    const stack = document.querySelector(".path-stack");
    const mo = new MutationObserver(queue);
    if (stack) mo.observe(stack, { subtree: true, attributes: true, attributeFilter: ["data-pinned"] });
    check();
    addEventListener("scroll", queue, { passive: true }); addEventListener("resize", queue); phone.addEventListener("change", queue);
    return () => { mo.disconnect(); removeEventListener("scroll", queue); removeEventListener("resize", queue); phone.removeEventListener("change", queue); cancelAnimationFrame(raf); };
  }, [route, lessonId]);

  const changeDraft = (value: string) => {
    setDraft(value);
    if (draftKeyRef.current) writeDraft(draftKeyRef.current, value);
    if (error) setError("");
    if (errorToNotes) setErrorToNotes(false);
    if (status) setStatus("");
  };

  const save = async () => {
    if (!profile || busyRef.current) return;
    if (!draft.trim()) { setError(t("quickNote.empty")); setErrorToNotes(false); return; }
    busyRef.current = true;
    setBusy(true); setError(""); setErrorToNotes(false); setStatus("");
    const label = targetLabel;
    try {
      let existing = "";
      if (target.kind === "unit") {
        if (!enrollment) throw new Error("No enrollment for the unit note");
        const notes = await db.listUnitNotes(enrollment.id);
        existing = notes.find((n) => n.unit_ref === target.ref)?.text ?? "";
      } else {
        const entries = await db.listJournal(profile.id);
        existing = entries.find((e) => e.day === target.day)?.text ?? "";
      }
      const result = appendText(existing, draft, cap);
      if (!result.ok) {
        if (result.reason === "noteFull") { setError(t("quickNote.noteFull")); setErrorToNotes(true); }
        else if (result.reason === "full") setError(t("quickNote.full", { max: cap }));
        else setError(t("quickNote.empty"));
        return;
      }
      if (target.kind === "unit") await db.saveUnitNote(enrollment!.id, target.ref, result.text);
      else await db.saveJournalEntry(profile.id, target.day, result.text);
      setDraft("");
      if (draftKeyRef.current) writeDraft(draftKeyRef.current, "");
      setStatus(t("quickNote.saved", { target: label }));
    } catch (e) {
      log.error("quick note", "save failed", e);
      setError(t("quickNote.saveFailed"));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  if (!profile || hidden) return null;

  // With a footer, sit just above it; without one, keep the normal CSS position (including the mobile rule).
  const lessonBottom = lessonId && footH ? `${footH + 12}px` : undefined;
  const bottom = lessonBottom ?? (headLift ? `${headLift}px` : undefined);

  return (
    <div className="quick-note" data-testid="quick-note" ref={rootRef} style={bottom ? ({ bottom, "--qn-bottom": bottom } as CSSProperties) : undefined}
      onKeyDown={(e) => { if (!open && e.key === "Escape") return; e.stopPropagation(); }}>
      {open && (
        <div className="quick-note-panel" data-testid="quick-note-panel" id="quick-note-panel" role="dialog" aria-labelledby="quick-note-title">
          <div className="quick-note-head">
            <h2 className="quick-note-title" id="quick-note-title">{t("quickNote.title")}</h2>
            <button type="button" className="quick-note-close" data-testid="quick-note-close" aria-label={t("quickNote.close")} onClick={() => collapse(true)}>
              <Icon name="x" size={18} />
            </button>
          </div>
          <p className="quick-note-target small" data-testid="quick-note-target" aria-live="polite">{t("quickNote.savingTo", { target: targetLabel })}</p>
          <textarea ref={boxRef} id="quick-note-input" data-testid="quick-note-input" className="input quick-note-input" rows={4} value={draft}
            aria-label={t("quickNote.placeholder")} placeholder={t("quickNote.placeholder")}
            onChange={(e) => changeDraft(e.target.value)} />
          <div className="quick-note-msg-slot">
            {error && <p className="small quick-note-msg" data-testid="quick-note-error" role="alert">{error}</p>}
            {status && !error && <p className="small quick-note-msg" data-testid="quick-note-status" role="status">{status}</p>}
          </div>
          {errorToNotes && (
            <button type="button" className="btn btn-ghost btn-block" data-testid="quick-note-open-notes"
              onClick={() => { setOpen(false); if (lessonId) endLesson(); go("notes"); }}>{t("quickNote.openNotes")}</button>
          )}
          <button type="button" className="btn btn-primary btn-block" data-testid="quick-note-save" disabled={busy || !draft.trim()} onClick={() => void save()}>
            {t("quickNote.save")}
          </button>
        </div>
      )}
      <button ref={btnRef} type="button" className="quick-note-btn" data-testid="quick-note-btn" aria-label={t("quickNote.open")}
        aria-expanded={open} aria-controls={open ? "quick-note-panel" : undefined} onClick={() => setOpen((v) => !v)}>
        <Icon name="pen" />
      </button>
    </div>
  );
}
