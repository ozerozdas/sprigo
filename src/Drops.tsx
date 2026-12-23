import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useApp } from "./store";
import { Switch } from "./screens/Settings";

/** What drops are and the switch that turns them off (#263); opened from the rail chip and the in-lesson counter. */
export function DropsSheet() {
  const { t } = useTranslation();
  const { s, setS, closeSheet } = useApp();
  const id = useId();
  return <>
    <h3>{t("sheet.dropsTitle")}</h3>
    <p>{t("sheet.dropsDesc")}</p>
    <div className="od-row" style={{ "--od-gap": "var(--s-4)", margin: "var(--s-4) 0" } as React.CSSProperties}>
      <b className="od-fill" id={id}>{t("settings.hearts")}</b>
      <Switch checked={s.heartsOn} onChange={(heartsOn) => setS((s) => ({ ...s, heartsOn }))} labelledBy={id} />
    </div>
    <p className="muted small" style={{ marginBottom: "var(--s-4)" }}>
      <button type="button" className="link-btn" onClick={() => { setS((s) => ({ ...s, gameOn: false })); closeSheet(); }}>
        {t("sheet.gameOffAll")}
      </button>
    </p>
    <button className="btn btn-ghost btn-block" onClick={closeSheet}>{t("sheet.close")}</button>
  </>;
}
