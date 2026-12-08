// SVG → PNG for the Year in Review, plus save and copy. No new dependencies: canvas for rasterizing, the dialog
// plugin + the app's `write_bytes` command for saving, and the web Clipboard API with a feature-detected fallback.
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "./db";
import { SLIDE_H, SLIDE_W } from "./wrappedSvg";

/** Nunito is the slide font; loading it explicitly keeps the rasterizer from falling back to a system face. */
const FONTS = ["Nunito", "Atkinson Hyperlegible Next"];

async function loadSlideFonts() {
  if (typeof document === "undefined" || !document.fonts) return;
  await document.fonts.ready.catch(() => {});
  await Promise.all(FONTS.map((f) => document.fonts.load(`64px "${f}"`).catch(() => {})));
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
  await loadSlideFonts();
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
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
  const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
  await invoke("write_bytes", { path, bytes });
  return true;
}
