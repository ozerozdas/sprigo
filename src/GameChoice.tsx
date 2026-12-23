import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";

/** 1.21: one-time "Playful or Plain" choice per profile, shown as the first launch sheet. */
export function GameChoiceSheet() {
  const { t } = useTranslation();
  const { s, setS, closeSheet } = useApp();
  const plain = !s.heartsOn;
  const [choice, setChoice] = useState<"playful" | "plain">(plain ? "plain" : "playful");
  const name = useId();
  // Closing without choosing keeps the preselected style; confirming writes the picked one.
  useEffect(() => {
    setS((x) => ({ ...x, gameOn: !plain, gameAsked: true }));
  }, []);
  const options = ["playful", "plain"] as const;
  return (
    <div className="od-stack" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3>{t("game.title")}</h3>
      <div className="od-stack" role="radiogroup" aria-label={t("game.title")} style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
        {options.map((k) => {
          const id = `${name}-${k}`;
          return (
            <label key={k} htmlFor={id} className="card row-item course-option" style={{ margin: 0 }}>
              <input id={id} type="radio" name={name} className="course-radio" checked={choice === k}
                onChange={() => setChoice(k)} />
              <span className="od-field od-fill">
                <b>{t(`game.${k}`)}</b>
                <span className="muted small">{t(`game.${k}Desc`)}</span>
              </span>
              <span className="course-option-check" aria-hidden="true">{choice === k && <Icon name="check" size={20} />}</span>
            </label>
          );
        })}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{t("game.note")}</p>
      <button className="btn btn-primary btn-block" onClick={() => {
        setS((x) => ({ ...x, gameOn: choice === "playful", gameAsked: true }));
        closeSheet();
      }}>{t("game.confirm")}</button>
    </div>
  );
}
