// The Year in Review's own front door: a card in the rail (wide screens) or on the path while its window is open (PLAN §8.3).
// The deck itself is src/WrappedDeck.tsx; whether there is anything to recap is decided in the store (recapHasContent).
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";

export function WrappedCard({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  const { wrappedEntry, openWrapped } = useApp();
  if (!wrappedEntry?.has) return null;
  const { year } = wrappedEntry;
  return (
    <button className={`card wrapped-card ${className}`} onClick={() => openWrapped(year)}>
      <span className="wrapped-card-ico" aria-hidden="true"><Icon name="spark" /></span>
      <span className="od-field od-fill">
        <b>{t("wrapped.entry.title", { year })}</b>
        <span className="muted small">{t("wrapped.entry.desc")}</span>
      </span>
      <span className="wrapped-card-cta" aria-hidden="true">{t("wrapped.entry.cta")}</span>
    </button>
  );
}
