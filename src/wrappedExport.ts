// SVG → PNG for the Year in Review, plus save and copy. No new dependencies: canvas for rasterizing, the dialog
// plugin + the app's `write_bytes` command for saving, and the web Clipboard API with a feature-detected fallback.
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "./db";
import { SLIDE_H, SLIDE_W } from "./wrappedSvg";
import nunitoLatin700 from "@fontsource/nunito/files/nunito-latin-700-normal.woff2?url";
import nunitoLatin800 from "@fontsource/nunito/files/nunito-latin-800-normal.woff2?url";
import nunitoLatin900 from "@fontsource/nunito/files/nunito-latin-900-normal.woff2?url";
import nunitoLatinExt700 from "@fontsource/nunito/files/nunito-latin-ext-700-normal.woff2?url";
import nunitoLatinExt800 from "@fontsource/nunito/files/nunito-latin-ext-800-normal.woff2?url";
import nunitoLatinExt900 from "@fontsource/nunito/files/nunito-latin-ext-900-normal.woff2?url";
import nunitoCyrillic700 from "@fontsource/nunito/files/nunito-cyrillic-700-normal.woff2?url";
import nunitoCyrillic800 from "@fontsource/nunito/files/nunito-cyrillic-800-normal.woff2?url";
import nunitoCyrillic900 from "@fontsource/nunito/files/nunito-cyrillic-900-normal.woff2?url";

/** The subsets the nine locales need: Latin, Latin Extended (tr, hu) and Cyrillic (ru). */
const RANGES = {
  latin: "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
  "latin-ext": "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF",
  cyrillic: "U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116",
} as const;

/** The weights the slides use (900 titles, 800 labels, 700 body). */
const FILES: { weight: number; url: Record<keyof typeof RANGES, string> }[] = [
  { weight: 700, url: { latin: nunitoLatin700, "latin-ext": nunitoLatinExt700, cyrillic: nunitoCyrillic700 } },
  { weight: 800, url: { latin: nunitoLatin800, "latin-ext": nunitoLatinExt800, cyrillic: nunitoCyrillic800 } },
  { weight: 900, url: { latin: nunitoLatin900, "latin-ext": nunitoLatinExt900, cyrillic: nunitoCyrillic900 } },
];

/** Base64 for a font file; `btoa` takes binary strings, so build them in chunks (no spread of a whole buffer). */
function toBase64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Module cache: an export should not re-fetch the faces, and the bundled files never change while the app runs. */
let fontCss: Promise<string> | null = null;

/** `@font-face` rules with the font inlined, for the export SVG only (the inline overlay uses the document's faces).
 *  An SVG loaded as an <img> cannot reach the document's fonts, so without this the PNG falls back to a system face.
 *  A failed fetch falls back the same way instead of failing the export (H4). */
function exportFontCss(): Promise<string> {
  fontCss ??= Promise.all(FILES.flatMap((f) => (Object.keys(RANGES) as (keyof typeof RANGES)[]).map(async (subset) => {
    const res = await fetch(f.url[subset]);
    if (!res.ok) throw new Error(`font ${f.url[subset]}: ${res.status}`);
    return `@font-face{font-family:Nunito;font-style:normal;font-weight:${f.weight};font-display:block;` +
      `src:url(data:font/woff2;base64,${toBase64(await res.arrayBuffer())}) format("woff2");` +
      `unicode-range:${RANGES[subset]}}`;
  }))).then((rules) => rules.join("")).catch(() => "");
  return fontCss;
}

/** Put the faces inside the SVG, right after its opening tag, so they apply to every `<text>`. */
function withFonts(svg: string, css: string) {
  if (!css) return svg;
  const at = svg.indexOf(">") + 1;
  return svg.slice(0, at) + `<style>${css}</style>` + svg.slice(at);
}

function decodeImage(img: HTMLImageElement, url: string): Promise<void> {
  if (typeof img.decode === "function") return img.decode().catch(() => onload(img, url));
  return onload(img, url);
}
function onload(img: HTMLImageElement, url: string) {
  return new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("The slide image could not be decoded"));
    img.src = url;
  });
}

/** Rasterize one 1080×1920 slide to a PNG blob. The canvas is released after encoding (R7). */
export async function svgToPng(svg: string): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([withFonts(svg, await exportFontCss())], { type: "image/svg+xml;charset=utf-8" }));
  const canvas = document.createElement("canvas");
  canvas.width = SLIDE_W;
  canvas.height = SLIDE_H;
  try {
    const img = new Image();
    img.decoding = "sync";
    img.src = url;
    await decodeImage(img, url);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This device cannot draw the slide");
    ctx.drawImage(img, 0, 0, SLIDE_W, SLIDE_H);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The PNG could not be encoded"))), "image/png"),
    );
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** True when this webview can put an image on the clipboard. */
export const canCopyPng = () =>
  typeof ClipboardItem !== "undefined" && typeof navigator !== "undefined" && !!navigator.clipboard?.write;

/** Copy a PNG, or return false so the caller can point at Save PNG (WebKit builds vary; never claim success). */
export async function copyPng(blob: Blob): Promise<boolean> {
  if (!canCopyPng()) return false;
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return true;
  } catch {
    return false;
  }
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Save a PNG: the native save dialog in the app, a plain download in the browser preview. `false` = cancelled. */
export async function savePng(blob: Blob, filename: string): Promise<boolean> {
  if (!isTauri) {
    download(blob, filename);
    return true;
  }
  const path = await save({ defaultPath: filename, filters: [{ name: "PNG", extensions: ["png"] }] });
  if (!path) return false;
  // The PNG travels as the raw IPC body (a plain number array would JSON-encode a multi-MB string), and the path
  // rides in an ASCII-only header, since headers cannot carry non-ASCII (M4). Rust validates both.
  await invoke("write_bytes", new Uint8Array(await blob.arrayBuffer()), {
    headers: { "x-sprigo-path": encodeURIComponent(path) },
  });
  return true;
}
