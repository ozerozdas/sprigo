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

// ---- CSS sanitizer: parse the normalized CSS the browser will see, not the escaped text an author wrote ----

const isCssHex = (ch: string | undefined) => !!ch && /[0-9a-f]/i.test(ch);

/** Remove CSS comments outside strings, so an `@import` split by a comment is still seen as one at-rule. */
function stripCssComments(css: string): string {
  let out = "", i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch; i++;
      while (i < css.length) {
        const c = css[i];
        out += c; i++;
        if (c === "\\" && i < css.length) { out += css[i]; i++; continue; }
        if (c === quote || c === "\n" || c === "\r") break;
      }
      continue;
    }
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end < 0 ? css.length : end + 2;
      out += " ";
      continue;
    }
    out += ch; i++;
  }
  return out;
}

/** Decode CSS escapes (hex `\XXXXXX ` and single-char `\c`); quotes/backslashes/control chars decoded outside
 *  strings become spaces, so normalized output carries no backslash escapes and cannot break its own strings. */
function decodeCssEscapes(css: string): string {
  let out = "";
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch !== "\\") { out += ch; continue; }
    const next = css[i + 1];
    if (next === undefined) break;
    if (next === "\n" || next === "\f") { i++; continue; }
    if (next === "\r") { i++; if (css[i + 1] === "\n") i++; continue; }
    let j = i + 1, cp: number;
    if (isCssHex(css[j])) {
      let hex = "";
      while (hex.length < 6 && j < css.length && isCssHex(css[j])) { hex += css[j]; j++; }
      cp = parseInt(hex, 16);
      if (j < css.length && /[ \t\r\n\f]/.test(css[j])) {
        if (css[j] === "\r" && css[j + 1] === "\n") j += 2; else j++;
      }
    } else {
      cp = css.charCodeAt(j);
      j++;
    }
    i = j - 1;
    if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) cp = 0xfffd;
    const decoded = String.fromCodePoint(cp);
    out += /["'\\\u0000-\u001f\u007f]/.test(decoded) ? " " : decoded;
  }
  return out;
}

function skipCssString(css: string, i: number): number {
  const quote = css[i];
  i++;
  while (i < css.length) {
    if (css[i] === quote) return i + 1;
    if (css[i] === "\n" || css[i] === "\r") return i;
    i++;
  }
  return i;
}

function findMatchingBrace(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    const ch = css[i];
    if (ch === '"' || ch === "'") { i = skipCssString(css, i) - 1; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) return i; }
  }
  return css.length;
}

function findRuleBoundary(css: string, from: number): { at: number; ch: "{" | ";" | "" } {
  let paren = 0, bracket = 0;
  for (let i = from; i < css.length; i++) {
    const ch = css[i];
    if (ch === '"' || ch === "'") { i = skipCssString(css, i) - 1; continue; }
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (paren === 0 && bracket === 0) {
      if (ch === "{") return { at: i, ch: "{" };
      if (ch === ";") return { at: i, ch: ";" };
      if (ch === "}") return { at: i, ch: "" };
    }
  }
  return { at: css.length, ch: "" };
}

function splitTopLevel(s: string, delim: string): string[] {
  const out: string[] = [];
  let start = 0, paren = 0, bracket = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") { i = skipCssString(s, i) - 1; continue; }
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === delim && paren === 0 && bracket === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

function splitDeclaration(decl: string): [string, string] | null {
  let paren = 0, bracket = 0;
  for (let i = 0; i < decl.length; i++) {
    const ch = decl[i];
    if (ch === '"' || ch === "'") { i = skipCssString(decl, i) - 1; continue; }
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === ":" && paren === 0 && bracket === 0) return [decl.slice(0, i).trim(), decl.slice(i + 1).trim()];
  }
  return null;
}

function stringLiterals(value: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch !== '"' && ch !== "'") continue;
    const end = skipCssString(value, i);
    const closed = end > i + 1 && value[end - 1] === ch;
    out.push(value.slice(i + 1, closed ? end - 1 : end));
    i = end - 1;
  }
  return out;
}

/** Quoted strings that look like a URL, scheme or `url()` call (a bare string can hide a fetch in image-set etc.). */
function externalString(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(t) || t.includes("://")) return true;
  return /(?:url|image-set|cross-fade|image|src)\s*\(/i.test(t);
}

function urlsAreInternal(value: string): boolean {
  const re = /url\s*\(/gi;
  for (let m; (m = re.exec(value)); ) {
    let i = m.index + m[0].length;
    while (i < value.length && /\s/.test(value[i])) i++;
    const quote = value[i] === '"' || value[i] === "'" ? value[i] : "";
    if (quote) i++;
    let inner = "";
    if (quote) {
      while (i < value.length && value[i] !== quote) { inner += value[i]; i++; }
      if (value[i] !== quote) return false;
      i++;
      while (i < value.length && /\s/.test(value[i])) i++;
      if (value[i] !== ")") return false;
    } else {
      while (i < value.length && value[i] !== ")") { inner += value[i]; i++; }
      if (i >= value.length) return false;
    }
    if (!/^#[A-Za-z0-9_-]+$/.test(inner.trim())) return false;
    re.lastIndex = i + 1;
  }
  return true;
}

/** One declaration with comments/escapes already normalized: drop anything that can fetch, bind script or escape. */
function sanitizeDeclaration(raw: string): string | null {
  const decl = raw.trim();
  if (!decl || /[{}]/.test(decl)) return null;
  const kv = splitDeclaration(decl);
  if (!kv) return null;
  const [prop, value] = kv;
  if (!prop || !value) return null;
  if (!/^(?:--[A-Za-z0-9_-]+|-{0,2}[A-Za-z_][A-Za-z0-9_-]*)$/.test(prop)) return null;
  const name = prop.toLowerCase();
  if (name === "behavior" || name === "-moz-binding") return null;
  if (/\bexpression\s*\(/i.test(value)) return null;
  if (/(?:image-set|image|src|cross-fade|attr)\s*\(/i.test(value)) return null;
  if (name.startsWith("--") && (value.includes("://") || /[a-z][a-z0-9+.-]*:/i.test(value))) return null;
  if (!urlsAreInternal(value)) return null;
  if (stringLiterals(value).some(externalString)) return null;
  return `${prop}: ${value}`;
}

function sanitizeDeclarationList(block: string): string {
  return splitTopLevel(block, ";")
    .map(sanitizeDeclaration)
    .filter((d): d is string => !!d)
    .join("; ");
}

function preludeHasExternal(prelude: string): boolean {
  return /(?:url|image-set|image|src|cross-fade|attr)\s*\(/i.test(prelude) || stringLiterals(prelude).some(externalString);
}

/** Author CSS may target the host only through a direct leading `:host` / `:host(...)` compound followed by a
 *  descendant or child combinator (`:host([data-state=talking]) .x`). Any other `:host` anywhere — bare host, `:is(:host)`,
 *  `:where(:host)`, `:host-context(...)`, sibling combinators or a later `:host` — drops the rule. */
function hostSelectorAllowed(selector: string): boolean {
  const s = selector.trim();
  if (!/:host/i.test(s)) return true;
  if (!/^:host(?![\w-])/i.test(s)) return false;
  let i = 5;
  if (s[i] === "(") {
    let depth = 0, closed = false;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"' || ch === "'") { i = skipCssString(s, i) - 1; continue; }
      if (ch === "(") depth++;
      else if (ch === ")") { depth--; if (depth === 0) { i++; closed = true; break; } }
    }
    if (!closed) return false;
  }
  const restRaw = s.slice(i);
  if (/:host/i.test(restRaw)) return false;
  if (restRaw.startsWith(">")) return restRaw.slice(1).trim().length > 0;
  if (!/^\s/.test(restRaw)) return false;
  const after = restRaw.trimStart();
  if (!after || /^[+~]/.test(after)) return false;
  if (after.startsWith(">")) return after.slice(1).trim().length > 0;
  return true;
}

function sanitizeSelector(prelude: string): string | null {
  const selectors = splitTopLevel(prelude, ",").map((s) => s.trim());
  if (!selectors.length || selectors.some((s) => !s || !hostSelectorAllowed(s))) return null;
  if (selectors.some((s) => preludeHasExternal(s))) return null;
  return selectors.join(", ");
}

const ALLOWED_KEYFRAMES = /^(?:from|to|\d+(?:\.\d+)?%)$/i;
const ALLOWED_AT_RULES = new Set(["media", "supports", "keyframes", "-webkit-keyframes"]);

function sanitizeKeyframes(block: string): string {
  let out = "", i = 0;
  while (i < block.length) {
    while (i < block.length && /\s/.test(block[i])) i++;
    if (i >= block.length) break;
    const boundary = findRuleBoundary(block, i);
    if (boundary.ch !== "{") { i = boundary.at + 1; continue; }
    const selectors = splitTopLevel(block.slice(i, boundary.at), ",").map((s) => s.trim());
    const close = findMatchingBrace(block, boundary.at);
    const body = block.slice(boundary.at + 1, close);
    i = close >= block.length ? block.length : close + 1;
    if (!selectors.length || selectors.some((s) => !ALLOWED_KEYFRAMES.test(s)) || /[{}]/.test(body)) continue;
    const decls = sanitizeDeclarationList(body);
    if (decls) out += `${selectors.join(", ")}{${decls}}`;
  }
  return out;
}

function sanitizeSheet(css: string): string {
  let out = "", i = 0;
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i++;
    if (i >= css.length) break;
    if (css[i] === ";" || css[i] === "}") { i++; continue; }
    if (css[i] === "@") {
      const nameMatch = /^@([A-Za-z-]+)/.exec(css.slice(i));
      const boundary = findRuleBoundary(css, i + 1);
      if (!nameMatch) {
        i = boundary.ch === "{" ? findMatchingBrace(css, boundary.at) + 1 : boundary.at + 1;
        continue;
      }
      const name = nameMatch[1].toLowerCase();
      if (!ALLOWED_AT_RULES.has(name)) {
        if (boundary.ch === "{") {
          const close = findMatchingBrace(css, boundary.at);
          i = close >= css.length ? css.length : close + 1;
        } else i = boundary.ch === ";" ? boundary.at + 1 : css.length;
        continue;
      }
      if (boundary.ch !== "{") { i = boundary.ch === ";" ? boundary.at + 1 : css.length; continue; }
      const prelude = css.slice(i + nameMatch[0].length, boundary.at).trim();
      const close = findMatchingBrace(css, boundary.at);
      const block = css.slice(boundary.at + 1, close);
      i = close >= css.length ? css.length : close + 1;
      if (preludeHasExternal(prelude)) continue;
      if (name === "keyframes" || name === "-webkit-keyframes") {
        const body = sanitizeKeyframes(block);
        if (body) out += `@${name} ${prelude}{${body}}`;
      } else {
        const body = sanitizeSheet(block);
        if (body) out += `@${name} ${prelude}{${body}}`;
      }
      continue;
    }
    const boundary = findRuleBoundary(css, i);
    if (boundary.ch !== "{") { i = boundary.at + 1; continue; }
    const selector = sanitizeSelector(css.slice(i, boundary.at));
    const close = findMatchingBrace(css, boundary.at);
    const body = css.slice(boundary.at + 1, close);
    i = close >= css.length ? css.length : close + 1;
    if (!selector || /[{}]/.test(body)) continue;
    const decls = sanitizeDeclarationList(body);
    if (decls) out += `${selector}{${decls}}`;
  }
  return out;
}

/** Sanitize a stylesheet (the text of an SVG `<style>`): comments stripped, CSS escapes decoded, then only rules
 *  with allowed at-rules, safe selectors and declarations without external references survive; no backslashes remain. */
export function sanitizeCss(css: string): string {
  return sanitizeSheet(decodeCssEscapes(stripCssComments(css)));
}

/** Sanitize a `style` attribute's declaration list with the same normalization and allowlist as stylesheet bodies. */
export function sanitizeCssDeclarations(css: string): string {
  const normalized = decodeCssEscapes(stripCssComments(css));
  if (/[{}]/.test(normalized)) return "";
  return sanitizeDeclarationList(normalized);
}

const FORBID_TAGS = ["script", "foreignObject", "iframe", "object", "embed", "audio", "video", "link", "meta", "base", "form", "input", "button", "textarea", "a"];

/** Sanitize SVG markup with DOMPurify's SVG profile and an explicit hook allowlist: no scripts, events, external
 *  hrefs, foreignObject, links, CSS imports or external url()/image-set/string URLs. DOMPurify's SVG profile removes
 *  `use` and does not allow `src`; the hook keeps `href`/`xlink:href` only when they start with `#` (internal id)
 *  and refuses any non-`#` href, xlink:href or src. Returns an empty string when the input is over `max`. */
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
    if (name === "style") data.attrValue = sanitizeCssDeclarations(data.attrValue);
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

/** Why an SVG breaks the contract (root, viewBox, required mouth frames), or null when it fits.
 *  SECURITY: the XML well-formedness check below is load-bearing against `<style>` breakout mXSS (malformed XML/CDATA
 *  tricks that re-open markup after sanitization). Do not relax or skip this parse before rendering. */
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
