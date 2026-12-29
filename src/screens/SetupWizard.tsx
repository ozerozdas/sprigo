// First-device setup (plan 2026-12-29-device-setup-wizard): the model, voice and microphone sheets shown in turn after
// the first profile, while no AI is set up on this device. The sheets stay themselves; `setup` only adds where you
// are and how to move on.
import { useTranslation } from "react-i18next";

export const SETUP_TOTAL = 3;
export type SetupStep = { n: 1 | 2 | 3; next: () => void };

/** "Step n of 3" and a bar, above the sheet's own heading (which still names the sheet). */
export function SetupHeader({ setup }: { setup?: SetupStep }) {
  const { t } = useTranslation();
  if (!setup) return null;
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-2)" } as React.CSSProperties}>
      <p className="muted small" style={{ margin: 0 }}>{t("setup.step", { n: setup.n, total: SETUP_TOTAL })}</p>
      <div className="progress-track" aria-hidden="true"><div className="progress-fill green" style={{ width: `${(setup.n / SETUP_TOTAL) * 100}%` }} /></div>
    </div>
  );
}

/** Skip and Next (Start learning on the last step) in one row, in place of the sheet's Cancel. */
export function SetupActions({ setup, canNext = true }: { setup: SetupStep; canNext?: boolean }) {
  const { t } = useTranslation();
  const lastStep = setup.n === SETUP_TOTAL;
  return (
    <div className="od-row" style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
      <button className="btn btn-ghost" onClick={setup.next}>{t("setup.skip")}</button>
      <button className="btn btn-primary od-fill" disabled={!canNext} onClick={setup.next}>{t(lastStep ? "setup.start" : "setup.next")}</button>
    </div>
  );
}
