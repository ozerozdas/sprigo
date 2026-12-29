import { MASCOT, type MascotName } from "./mascot";

/** Spri above a short message, for screens and lists with nothing to show yet. */
export function EmptyState({ text, pose = "empty", size = 96 }: { text: string; pose?: MascotName; size?: number }) {
  return (
    <div className="empty-state">
      <img className="empty-mascot" src={MASCOT[pose]} alt="" aria-hidden="true" width={size} height={size} />
      <p className="muted">{text}</p>
    </div>
  );
}
