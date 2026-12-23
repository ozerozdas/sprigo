// A character drawn by an imported SVG tutor (format 2): rendered inside a Shadow DOM host so the author's <style>
// cannot leak into the app. The app drives states and mouth frames through host data attributes; the injected
// scoped CSS shows the matching frame and data-when parts. Mouth openness comes from the same `onMouth` stream as Face.
import { useEffect, useRef } from "react";
import { onMouth } from "../tts";
import { amplitudeToMouth, sanitizeSvg, svgContractProblem } from "../tutorArt";
import type { FaceState } from "./Face";

export const SCOPED_CSS = `
:host {
  all: revert !important;
  display: block !important; position: relative !important; inset: auto !important; top: auto !important; right: auto !important;
  bottom: auto !important; left: auto !important; width: 100% !important; height: 100% !important; min-width: 0 !important;
  min-height: 0 !important; max-width: 100% !important; max-height: 100% !important; margin: 0 !important; padding: 0 !important;
  border: 0 !important; box-sizing: border-box !important; opacity: 1 !important; visibility: visible !important;
  z-index: auto !important; transform: none !important; rotate: none !important; scale: none !important; translate: none !important;
  filter: none !important; pointer-events: auto !important; contain: layout paint !important; overflow: hidden !important;
  clip-path: none !important; background: none !important;
}
svg { display: block; width: 100%; height: 100%; }
[data-mouth-frame] { display: none !important; }
:host([data-mouth="0"]) [data-mouth-frame="0"],
:host([data-mouth="1"]) [data-mouth-frame="1"],
:host([data-mouth="2"]) [data-mouth-frame="2"],
:host([data-mouth="3"]) [data-mouth-frame="3"] { display: inline !important; }
[data-when] { display: none !important; }
:host([data-parts="idle"]) [data-when="idle"],
:host([data-parts="talking"]) [data-when="talking"],
:host([data-parts="thinking"]) [data-when="thinking"],
:host([data-parts="listening"]) [data-when="listening"] { display: inline !important; }
:host([data-reduced]) * { animation-play-state: paused !important; transition: none !important; }
`;

export function SvgTutor({ svg, state = "idle", demo = false }: { svg: string; state?: FaceState; demo?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const maxFrame = useRef<3 | 2>(3);

  // Inject the sanitized SVG once per art change; render-time sanitization is the second line of defence after import.
  useEffect(() => {
    const host = ref.current!;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const clean = sanitizeSvg(svg, "character");
    if (!clean || svgContractProblem(clean, "character")) { root.innerHTML = ""; return; }
    root.innerHTML = clean;
    root.querySelector("svg")?.setAttribute("preserveAspectRatio", "xMidYMid meet");
    const frames = [...root.querySelectorAll("[data-mouth-frame]")]
      .map((el) => Number(el.getAttribute("data-mouth-frame")))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 3);
    maxFrame.current = frames.includes(3) ? 3 : 2;
    const style = document.createElement("style");
    style.textContent = SCOPED_CSS;
    root.appendChild(style);
  }, [svg]);

  // Host state + reduced-motion flag; `data-parts` falls back to idle when the SVG has no parts for the requested state.
  useEffect(() => {
    const host = ref.current!;
    host.dataset.state = state;
    const root = host.shadowRoot;
    const has = (s: string) => !!root?.querySelector(`[data-when="${s}"]`);
    host.dataset.parts = state === "idle" || has(state) ? state : "idle";
  }, [state, svg]);

  useEffect(() => {
    const host = ref.current!;
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      if (mq.matches) host.setAttribute("data-reduced", "");
      else host.removeAttribute("data-reduced");
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // Mouth frames: the preview demo cycles them on its own; a real tutor follows the TTS amplitude stream.
  useEffect(() => {
    const host = ref.current!;
    host.dataset.mouth = "0";
    if (state !== "talking") return;
    if (demo) {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const sequence = [0, 1, 2, 3, 2, 1];
      let i = 0;
      const t = window.setInterval(() => {
        i = (i + 1) % sequence.length;
        host.dataset.mouth = String(Math.min(sequence[i], maxFrame.current));
      }, 150);
      return () => { clearInterval(t); host.dataset.mouth = "0"; };
    }
    let last: number | null = 0;
    const off = onMouth((open) => {
      const frame = amplitudeToMouth(open, maxFrame.current);
      if (frame !== last) { last = frame; host.dataset.mouth = String(frame); }
    });
    return () => { off(); host.dataset.mouth = "0"; };
  }, [state, demo, svg]);

  return <span ref={ref} className="face-svg" aria-hidden="true" />;
}
