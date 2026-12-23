// Animated SVG tutor art (format 2): size limits, DOMPurify sanitization, the character contract and mouth mapping.
// The sanitizer needs a browser DOM (DOMPurify's SVG profile uses the page's parser); pure helpers stay node-safe.
import DOMPurify from "dompurify";

export const CHARACTER_SVG_MAX = 256 * 1024;
export const SCENE_SVG_MAX = 512 * 1024;
export const TUTOR_PACKAGE_MAX = 4 * 1024 * 1024;

export type SvgKind = "character" | "scene";
export type MouthFrame = 0 | 1 | 2 | 3;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const bytesOf = (text: string) => new TextEncoder().encode(text).length;

function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** A sanitized SVG text as the `data:image/svg+xml;base64,…` URL a format-2 package or scene column stores. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${toBase64(new TextEncoder().encode(svg))}`;
}

export function isSvgDataUrl(url: string): boolean {
  return /^data:image\/svg\+xml;base64,/i.test(url.trim());
}

/** The decoded SVG text of a base64 SVG data URL, or null when it is not one. */
export function decodeSvgDataUrl(url: string): string | null {
  const m = /^data:image\/svg\+xml;base64,(.*)$/is.exec(url.trim());
  if (!m || !BASE64.test(m[1])) return null;
  try {
    const bytes = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Why a data URL is not an SVG data URL within `max` bytes, or null when it is one (shape and size only, no parse). */
export function svgDataUrlProblem(url: string, max: number): string | null {
  const m = /^data:image\/svg\+xml;base64,(.*)$/is.exec(url.trim());
  if (!m) return "must be a base64 SVG data URL";
  if (!BASE64.test(m[1])) return "is not valid base64";
  if (m[1].length > Math.ceil(max / 3) * 4) return `is larger than ${max / 1024} KB`;
  let text: string;
  try {
    text = new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
  } catch {
    return "is not valid base64";
  }
  if (bytesOf(text) > max) return `is larger than ${max / 1024} KB`;
  return null;
}

/** 0..1 mouth openness from the voice analyser → the 4-frame mouth index (clamped to the frames the SVG actually has). */
export function amplitudeToMouth(open: number, maxFrame: MouthFrame = 3): MouthFrame {
  const v = Number.isFinite(open) ? Math.min(1, Math.max(0, open)) : 0;
  const frame = v < 0.1 ? 0 : v < 0.35 ? 1 : v < 0.65 ? 2 : 3;
  return Math.min(frame, maxFrame) as MouthFrame;
}

/** Drop external CSS references: `@import` rules, any `url()` that is not a same-document `#id`, and script bindings. */
export function sanitizeCss(css: string): string {
  return css
    .replace(/@import\b[^;]*(?:;|$)/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "none")
    .replace(/(?:behavior|-moz-binding)\s*:[^;}]*(?:;|(?=}))?/gi, "")
    .replace(/url\(\s*([^)]*)\)/gi, (match, inner: string) => {
      const value = inner.trim().replace(/^(['"])(.*)\1$/, "$2");
      return value.startsWith("#") ? match : "none";
    });
}

const FORBID_TAGS = ["script", "foreignObject", "iframe", "object", "embed", "audio", "video", "link", "meta", "base", "form", "input", "button", "textarea"];

/** Sanitize SVG markup with DOMPurify's SVG profile and an explicit hook allowlist: no scripts, events, external
 *  hrefs, foreignObject, CSS imports or external url(). Returns an empty string when the input is over `max`. */
export function sanitizeSvg(text: string, kind: SvgKind): string {
  const max = kind === "character" ? CHARACTER_SVG_MAX : SCENE_SVG_MAX;
  if (bytesOf(text) > max || !DOMPurify.isSupported) return "";
  const attrHook = (_node: Element, data: { attrName: string; attrValue: string; keepAttr: boolean }) => {
    const name = data.attrName.toLowerCase();
    if (name.startsWith("on")) { data.keepAttr = false; return; }
    if (name === "href" || name === "xlink:href" || name === "src") {
      if (!data.attrValue.trim().startsWith("#")) data.keepAttr = false;
      return;
    }
    if (name === "style") data.attrValue = sanitizeCss(data.attrValue);
  };
  const elementHook = (node: Node) => {
    if (node.nodeName.toLowerCase() === "style" && node.textContent) node.textContent = sanitizeCss(node.textContent);
  };
  DOMPurify.addHook("uponSanitizeAttribute", attrHook);
  DOMPurify.addHook("uponSanitizeElement", elementHook);
  try {
    return String(DOMPurify.sanitize(text, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS }));
  } finally {
    DOMPurify.removeHook("uponSanitizeAttribute", attrHook);
    DOMPurify.removeHook("uponSanitizeElement", elementHook);
  }
}

/** Why an SVG breaks the contract (root, viewBox, required mouth frames), or null when it fits. */
export function svgContractProblem(svg: string, kind: SvgKind): string | null {
  if (typeof DOMParser === "undefined") return "SVG checks need a browser DOM";
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  if (doc.getElementsByTagName("parsererror").length) return "is not valid SVG XML";
  const root = doc.documentElement;
  if (!root || root.localName !== "svg") return "must have an <svg> root";
  const box = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (kind === "character") {
    if (box.length !== 4 || box.some((v, i) => v !== [0, 0, 200, 200][i])) return 'must use viewBox="0 0 200 200"';
    const frames = new Set([...doc.querySelectorAll("[data-mouth-frame]")].map((el) => el.getAttribute("data-mouth-frame")?.trim()));
    for (const f of ["0", "1", "2"]) if (!frames.has(f)) return `is missing mouth frame ${f} (data-mouth-frame="${f}")`;
  } else if (box.length !== 4 || box.some((v) => !Number.isFinite(v))) {
    return "must have a viewBox";
  }
  return null;
}

export type PreparedAssets = { character?: string; scene?: string };

/** Sanitize and contract-check a format-2 bundle's art data URLs; returns the stored values (character SVG text,
 *  scene data URL) or readable `art.*` errors. */
export function prepareTutorAssets(art: { character?: string; scene?: string }):
  { ok: true; character?: string; scene?: string } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  let character: string | undefined, scene: string | undefined;
  if (art.character !== undefined) {
    const text = decodeSvgDataUrl(art.character);
    if (text === null) errors.push("art.character: must be a base64 SVG data URL");
    else if (bytesOf(text) > CHARACTER_SVG_MAX) errors.push(`art.character: is larger than ${CHARACTER_SVG_MAX / 1024} KB`);
    else {
      const clean = sanitizeSvg(text, "character");
      const problem = clean ? svgContractProblem(clean, "character") : "could not be sanitized";
      if (problem) errors.push(`art.character: ${problem}`);
      else character = clean;
    }
  }
  if (art.scene !== undefined) {
    if (isSvgDataUrl(art.scene)) {
      const text = decodeSvgDataUrl(art.scene);
      if (text === null) errors.push("art.scene: must be a base64 SVG data URL");
      else if (bytesOf(text) > SCENE_SVG_MAX) errors.push(`art.scene: is larger than ${SCENE_SVG_MAX / 1024} KB`);
      else {
        const clean = sanitizeSvg(text, "scene");
        const problem = clean ? svgContractProblem(clean, "scene") : "could not be sanitized";
        if (problem) errors.push(`art.scene: ${problem}`);
        else scene = svgDataUrl(clean);
      }
    } else {
      scene = art.scene;
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, ...(character !== undefined ? { character } : {}), ...(scene !== undefined ? { scene } : {}) };
}

/** A stored scene data URL made safe to render again: SVG scenes are decoded, sanitized, checked and re-encoded;
 *  PNG/WebP pass through; anything else becomes null so the face falls back to its default room. */
export function sanitizeSceneUrl(url: string): string | null {
  if (!isSvgDataUrl(url)) return /^data:image\/(png|webp);base64,/i.test(url) ? url : null;
  const text = decodeSvgDataUrl(url);
  if (text === null || bytesOf(text) > SCENE_SVG_MAX) return null;
  const clean = sanitizeSvg(text, "scene");
  if (!clean || svgContractProblem(clean, "scene")) return null;
  return svgDataUrl(clean);
}
