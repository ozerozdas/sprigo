import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import { useApp } from "./store";

export type GameStyle = "playful" | "plain";

/** 1.21: one-time "Playful or Plain" choice per profile, shown as the first launch sheet.
 *  Choosing only updates local state; the openSheet onClose (in App) persists it on confirm or dismissal. */
export function GameChoiceSheet({ initial, onPick }: { initial: GameStyle; onPick?: (choice: GameStyle) => void }) {
  const { t } = useTranslation();
  const { closeSheet } = useApp();
  const [choice, setChoice] = useState<GameStyle>(initial);
  const name = useId();
  const options: GameStyle[] = ["playful", "plain"];
  return (
    <div className="od-stack" data-testid="game-choice" style={{ "--od-gap": "var(--s-4)" } as React.CSSProperties}>
      <h3>{t("game.title")}</h3>
      <div className="od-stack" role="radiogroup" aria-label={t("game.title")} style={{ "--od-gap": "var(--s-3)" } as React.CSSProperties}>
        {options.map((k) => {
          const id = `${name}-${k}`;
          return (
            <label key={k} htmlFor={id} className="card row-item course-option" style={{ margin: 0 }}>
              <input id={id} type="radio" name={name} className="course-radio" checked={choice === k}
                onChange={() => { setChoice(k); onPick?.(k); }} />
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
      <button data-testid="game-choice-confirm" className="btn btn-primary btn-block" onClick={closeSheet}>{t("game.confirm")}</button>
    </div>
  );
}
