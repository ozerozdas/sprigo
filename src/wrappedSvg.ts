// Self-contained 1080×1920 SVG for one Year in Review slide. Fixed brand colours, no CSS variables: the same
// markup is shown inline in the overlay and rasterized for the share PNG, outside the document's CSS.
// Art is reused from src/biomes.ts (CEFR scene) and src/tree.ts (the roots tree, with its variables resolved).
// Layout keeps the top 220px and the bottom 250px clear of content: Instagram's story UI sits there.
import { biomeScene } from "./biomes";
import { treeSvg } from "./tree";
import type { Cefr } from "./course";
import type { SlideId } from "./wrapped";

export const SLIDE_W = 1080;
export const SLIDE_H = 1920;

/** Garden palette, resolved from src/styles.css so the export never reads a CSS variable. */
export const PALETTE = {
  ink: "#2e2a24", inkSoft: "#6b6357", inkFaint: "#9a9080",
  cream: "#fffdf8", paper: "#fbf8f1",
  green: "#467e39", greenDark: "#3a6a2b", greenTint: "#eef5e2", greenEdge: "#bcd6a0",
  leaf: "#6aa84f", leafDark: "#4a8a3a", leafDry: "#d9b24a",
  gold: "#e0a526", goldDark: "#8a6110", goldTint: "#fbf0d4", sun: "#f6d67a",
  blue: "#3d7a99", sky: "#e3eef0",
  purple: "#8a5a8c", purpleTint: "#f3e9f1",
  red: "#bd4a33", fruit: "#d9503c",
  bark: "#8a6242", barkDark: "#6b4a30", soil: "#a07a55",
} as const;

export type SlideStat = { label: string; value: string };
/** Text is already translated by the caller; the builder only lays it out. */
export type SlideContent = {
  id: SlideId;
  kicker: string;
  year: number;
  title: string;
  value?: string;
  unit?: string;
  stats?: SlideStat[];
  note?: string;
  /** Small pill under the headline (the cover's CEFR line). */
  badge?: string;
  /** One supporting line under a title, e.g. the summary's persona description. */
  blurb?: string;
  /** A quiet footnote above the brand line: "Since 14 Sep" when the year's data only starts there. */
  since?: string;
  cefr?: Cefr | null;
  treeStage?: 0 | 1 | 2 | 3 | 4;
};

const C = PALETTE;
const esc = (s: string) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FONT = "Nunito, -apple-system, Segoe UI, sans-serif";

/** Story-safe grid: side margin, top bar and brand line all sit inside Instagram's overlay-free zone. */
const M = 84;
const HEAD_Y = 252;
const FOOT_Y = 1652;
const CONTENT_W = SLIDE_W - M * 2;
/** Nunito's average glyph width, in em. */
const ETH = 0.56;

/** Baseline text. `extra` carries anchors, letter-spacing and similar attributes. */
const text = (x: number, y: number, size: number, weight: number, fill: string, body: string, extra = "") =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" ${extra}>${esc(body)}</text>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, radius = 0, extra = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${fill}" ${extra}/>`;
const circle = (x: number, y: number, r: number, fill: string, extra = "") =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${extra}/>`;
const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, width = 2, extra = "") =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${width}" ${extra}/>`;

const textW = (body: string, size: number) => body.length * size * ETH;
/** Shrink a string to fit `max` px at up to `size` px; never below `min` (long translations stay on canvas). */
const fit = (body: string, max: number, size: number, min = 22) =>
  Math.min(size, Math.max(min, Math.floor(max / Math.max(1, body.length * ETH))));

/** Greedy word wrap; a single over-long word stays on its own line and is shrunk by fitWrap. */
function wrap(body: string, max: number, size: number) {
  const lines: string[] = [];
  let cur = "";
  for (const word of body.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && textW(next, size) > max) {
      lines.push(cur);
      cur = word;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** A short paragraph shrunk to `maxLines` lines; the last line gains an ellipsis if it cannot fit. */
function paragraph(
  x: number, y: number, size: number, weight: number, fill: string,
  body: string, max: number, lineH: number, maxLines: number,
) {
  let s = size;
  let lines = wrap(body, max, s);
  while ((lines.length > maxLines || lines.some((l) => textW(l, s) > max)) && s > 16) {
    s -= 2;
    lines = wrap(body, max, s);
  }
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = `${lines[maxLines - 1]}…`;
  }
  const lh = lineH * (s / size);
  return lines.map((l, i) => text(x, Math.round(y + i * lh), s, weight, fill, l)).join("");
}

/** Stroke glyphs copied from src/icons.tsx, in the export's own fixed colours (no currentColor / var()). */
const GLYPHS: Record<string, { body: string; fill?: boolean }> = {
  bolt: { fill: true, body: '<path d="M13 2 4.5 13.5H11L9.5 22 19 10h-6.5L13 2Z"/>' },
  star: { fill: true, body: '<path d="m12 2.6 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9L12 2.6Z"/>' },
  spark: { fill: true, body: '<path d="M12 2c.7 4.5 2 6 6.5 6.7C14 9.4 12.7 10.9 12 15.4 11.3 10.9 10 9.4 5.5 8.7 10 8 11.3 6.5 12 2ZM19 14c.4 2.4 1 3 3.4 3.4C20 17.8 19.4 18.4 19 20.8c-.4-2.4-1-3-3.4-3.4C18 17 18.6 16.4 19 14Z"/>' },
  roots: { body: '<path d="M12 13V8"/><path d="M12 8c0-3 2-4.5 5-4.5 0 3-2 4.5-5 4.5Z"/><path d="M12 10.5c0-2.5-1.7-3.8-4.5-3.8 0 2.7 1.8 3.8 4.5 3.8Z"/><path d="M12 13c0 3-1 5-3 7.5M12 15.5c1 1.5 3 2.5 4 5M12 15l-5 1.5"/>' },
  captions: { body: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.5 10a2.4 2.4 0 1 0 0 4M17 10a2.4 2.4 0 1 0 0 4"/>' },
  mic: { body: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>' },
  trophy: { body: '<path d="M8 4h8v5a4 4 0 0 1-8 0V4Z"/><path d="M8 5H4.5a3.5 3.5 0 0 0 3.6 3.5M16 5h3.5a3.5 3.5 0 0 1-3.6 3.5M12 13v4M8.5 20h7M10 17h4"/>' },
  basket: { body: '<path d="M7.5 10a4.5 4.5 0 0 1 9 0"/><path d="M3 10h18l-1.7 9a2 2 0 0 1-2 1.6H6.7a2 2 0 0 1-2-1.6L3 10Z"/><path d="M9 10v10.5M15 10v10.5M3.8 14.5h16.4"/>' },
  clock: { body: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>' },
};

const glyph = (name: keyof typeof GLYPHS, x: number, y: number, size: number, color: string) => {
  const g = GLYPHS[name];
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${g.fill ? color : "none"}" stroke="${g.fill ? "none" : color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${g.body}</svg>`;
};

/** The tree builder reads `var(--leaf)` etc.; resolve them to the fixed export palette. */
const TREE_VARS: Record<string, string> = {
  "--leaf": C.leaf, "--leaf-dark": C.leafDark, "--leaf-dry": C.leafDry, "--leaf-dry-dark": "#b48a2c",
  "--bark": C.bark, "--bark-dark": C.barkDark, "--soil": C.soil, "--fruit": C.fruit,
};
const resolveVars = (svg: string) => svg.replace(/var\((--[\w-]+)(?:,[^)]*)?\)/g, (_, name: string) => TREE_VARS[name] ?? "#8a8274");

/** The tree as a nested SVG placed at (x, y); `w` is its width, its 200×220 aspect sets the height. */
function treeArt(stage: 0 | 1 | 2 | 3 | 4, x: number, y: number, w: number) {
  const h = Math.round((w * 220) / 200);
  return resolveVars(treeSvg({ stage, dry: false, fruit: Math.min(6, stage) }))
    .replace('<svg class="tree"', `<svg x="${x}" y="${y}" width="${w}" height="${h}"`);
}

/** The CEFR biome scene as a nested SVG filling (x, y, w, h); `withSky: false` leaves the slide's own sky. */
function biomeArt(level: Cefr, x: number, y: number, w: number, h: number, withSky = true) {
  const scene = biomeScene(level, 340);
  return (withSky ? scene : scene.replace(/<rect class="sky"[^>]*\/>/, ""))
    .replace('<svg class="biome-scene"', `<svg x="${x}" y="${y}" width="${w}" height="${h}"`);
}

const defs = (id: string, top: string, bottom: string) =>
  `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>`;

/** A soft dark band behind the brand line, so the wordmark stays legible over artwork. */
const scrim = (id: string, y = 1440, alpha = 0.34) =>
  `<defs><linearGradient id="${id}" x1="0" y1="${y}" x2="0" y2="${SLIDE_H}" gradientUnits="userSpaceOnUse">` +
  `<stop offset="0" stop-color="#14200f" stop-opacity="0"/><stop offset="1" stop-color="#14200f" stop-opacity="${alpha}"/></linearGradient></defs>` +
  rect(0, y, SLIDE_W, SLIDE_H - y, `url(#${id})`);

const header = (c: SlideContent, faint: string) =>
  text(M, HEAD_Y, fit(c.kicker, 620, 26, 15), 800, faint, c.kicker, 'letter-spacing="5"') +
  text(SLIDE_W - M, HEAD_Y, 26, 800, faint, String(c.year), 'letter-spacing="2" text-anchor="end"');

const footer = (ink: string, accent: string) =>
  text(M, FOOT_Y, 40, 900, ink, "sprigo", 'letter-spacing="-0.5"') +
  sprig(SLIDE_W - M - 46, FOOT_Y - 44, 46, accent, 0.9);

/** A leaf blade drawn from its stem end, rotated around that end. */
const leaf = (x: number, y: number, w: number, h: number, color: string, rot: number, op = 1) =>
  `<g transform="translate(${x} ${y}) rotate(${rot})" opacity="${op}"><path d="M0 0C${w * 0.3} ${-h * 0.7} ${w * 0.7} ${-h * 0.7} ${w} 0C${w * 0.7} ${h * 0.7} ${w * 0.3} ${h * 0.7} 0 0Z" fill="${color}"/></g>`;

/** The brand sprout: a stem with two leaves (footer mark and garden confetti). */
const sprig = (x: number, y: number, size: number, color: string, op = 1) => {
  const k = size / 60;
  return `<g transform="translate(${x} ${y}) scale(${k})" opacity="${op}">` +
    `<path d="M30 58V14" stroke="${color}" stroke-width="7" stroke-linecap="round"/>` +
    `<path d="M30 36C17 34 8 25 6 10c15 0 24 9 24 26Z" fill="${color}"/>` +
    `<path d="M31 24C44 22 53 14 56 0c-15 0-25 8-25 24Z" fill="${color}"/></g>`;
};

const sun = (x: number, y: number, r: number) =>
  circle(x, y, r * 1.7, C.sun, 'opacity=".16"') + circle(x, y, r * 1.34, C.sun, 'opacity=".3"') + circle(x, y, r, C.sun);

/** Concentric rings; the accuracy slide's target. */
const rings = (cx: number, cy: number, r: number, stroke: string, width: number, op: number) =>
  [1, 0.68, 0.38].map((k) => circle(cx, cy, Math.round(r * k), "none", `stroke="${stroke}" stroke-width="${width}" opacity="${op}"`)).join("");

/** A soft hill filling the bottom of the canvas, for ground depth behind art. */
const hill = (y: number, fill: string, amp = 80, op = 1) =>
  `<path d="M0 ${y}Q ${SLIDE_W * 0.25} ${y - amp} ${SLIDE_W * 0.52} ${y - amp * 0.25}T ${SLIDE_W} ${y - amp * 0.6}V ${SLIDE_H}H0Z" fill="${fill}" opacity="${op}"/>`;

/** A rounded label pill; its width follows the text and is clamped to the content width. */
function pill(label: string, x: number, y: number, size: number, fill: string, edge: string, ink: string) {
  const w = Math.min(CONTENT_W, Math.max(300, Math.round(textW(label, size)) + 92));
  const h = Math.round(size * 2.6);
  const fs = fit(label, w - 92, size, 17);
  return rect(x, y, w, h, fill, h / 2) +
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="none" stroke="${edge}" stroke-width="2"/>` +
    text(x + 46, y + h / 2 + fs * 0.36, fs, 800, ink, label);
}

type CardPaint = { fill: string; edge: string; ink: string; soft: string; divider: string; shadow?: string };
const CARD_LIGHT: CardPaint = {
  fill: C.cream, edge: C.greenEdge, ink: C.ink, soft: C.inkSoft, divider: "#e2ead6", shadow: "rgba(47,74,34,.10)",
};
const CARD_RISEN: CardPaint = { ...CARD_LIGHT, shadow: "rgba(10,20,8,.24)" };

/** Rounded stat rows on a cream card; labels and values are shrunk so a long translation never collides. */
function statCard(stats: SlideStat[], x: number, y: number, w: number, o: CardPaint) {
  if (!stats.length) return "";
  if (w < 520) return stackedCard(stats, x, y, w, o);
  const rowH = 116, pad = 42, h = stats.length * rowH + pad;
  let s = o.shadow ? rect(x, y + 10, w, h, o.shadow, 34) : "";
  s += rect(x, y, w, h, o.fill, 34) +
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="34" fill="none" stroke="${o.edge}" stroke-width="2"/>`;
  stats.forEach((st, i) => {
    const rowY = y + pad + rowH * i;
    if (i) s += line(x + 44, rowY, x + w - 44, rowY, o.divider, 2);
    const mid = rowY + rowH / 2;
    const vs = fit(st.value, w * 0.45, 38, 20);
    const ls = fit(st.label, w - pad * 2 - textW(st.value, vs) - 26, 30, 17);
    s += text(x + 48, mid + ls * 0.35, ls, 700, o.soft, st.label) +
      text(x + w - 48, mid + vs * 0.35, vs, 900, o.ink, st.value, 'text-anchor="end"');
  });
  return s;
}

/** Narrow cards stack label over value, so a long translated label still has room. */
function stackedCard(stats: SlideStat[], x: number, y: number, w: number, o: CardPaint) {
  const rowH = 170, pad = 30, h = stats.length * rowH + pad * 2;
  let s = o.shadow ? rect(x, y + 10, w, h, o.shadow, 34) : "";
  s += rect(x, y, w, h, o.fill, 34) +
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="34" fill="none" stroke="${o.edge}" stroke-width="2"/>`;
  stats.forEach((st, i) => {
    const top = y + pad + rowH * i;
    if (i) s += line(x + 40, top - 16, x + w - 40, top - 16, o.divider, 2);
    let ls = 26;
    let lines = wrap(st.label, w - 72, ls);
    while ((lines.length > 2 || lines.some((l) => textW(l, ls) > w - 72)) && ls > 13) {
      ls -= 2;
      lines = wrap(st.label, w - 72, ls);
    }
    s += lines.slice(0, 2).map((l, j) => text(x + 36, top + 32 + j * Math.round(ls * 1.26), ls, 700, o.soft, l)).join("");
    s += text(x + 36, top + 132, fit(st.value, w - 72, 60, 26), 900, o.ink, st.value);
  });
  return s;
}

/** Same footnote on every background: one soft line, readable on cream and on green. */
const SINCE_INK: Record<SlideId, string> = {
  cover: "rgba(255,253,248,.72)", effort: "#6b4a10", habit: C.inkSoft, words: "rgba(255,253,248,.78)",
  speaking: "rgba(255,253,248,.78)", accuracy: "rgba(255,253,248,.82)", achievements: C.greenDark, summary: "#f2d79a",
};

/** One slide. The same string feeds the inline preview and the PNG export. */
export function buildSlideSvg(c: SlideContent): string {
  const base = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE_W}" height="${SLIDE_H}" viewBox="0 0 ${SLIDE_W} ${SLIDE_H}" role="img"><title>${esc(c.title)}</title>`;
  const bg = (id: string, top: string, bottom: string) => `${defs(id, top, bottom)}` + rect(0, 0, SLIDE_W, SLIDE_H, `url(#${id})`);
  let s = "";
  switch (c.id) {
    case "cover": {
      s = bg("wrapped-cover", "#1d4424", "#447f3c") +
        sun(820, 1350, 220) +
        leaf(40, 560, 170, 340, C.cream, -28, 0.06) +
        leaf(900, 430, 140, 280, C.cream, 26, 0.07) +
        sprig(946, 700, 78, C.gold, 0.55) +
        header(c, "rgba(255,253,248,.6)") +
        text(M, 440, fit(c.title, CONTENT_W, 62), 900, C.cream, c.title) +
        text(M, 878, fit(c.value ?? String(c.year), CONTENT_W, 336, 140), 900, C.cream, c.value ?? String(c.year), 'letter-spacing="-12"') +
        (c.note ? text(M, 986, fit(c.note, CONTENT_W, 54, 24), 800, "#f2d79a", c.note) : "") +
        (c.badge ? pill(c.badge, M, 1024, 32, "rgba(255,253,248,.94)", "rgba(255,253,248,.5)", C.greenDark) : "") +
        biomeArt(c.cefr ?? "A1", -160, 1120, 1400, 800, false) +
        scrim("cover-scrim", 1480, 0.3) +
        footer(C.cream, "#f2d79a");
      break;
    }
    case "effort": {
      const stats = c.stats ?? [];
      s = bg("wrapped-effort", "#f4cd72", "#dfa62a") +
        glyph("bolt", 862, 296, 190, "rgba(255,253,248,.34)") +
        leaf(6, 250, 130, 260, C.cream, -28, 0.18) +
        leaf(1010, 470, 110, 220, C.cream, 30, 0.16) +
        leaf(940, 170, 90, 180, C.cream, 24, 0.14) +
        header(c, "rgba(46,42,36,.5)") +
        text(M, 452, fit(c.title, CONTENT_W, 66), 900, C.ink, c.title) +
        text(M, 800, fit(c.value ?? "—", CONTENT_W, 240, 80), 900, C.ink, c.value ?? "—") +
        text(M, 892, fit(c.unit ?? "", 700, 46, 22), 800, "#6b4a10", c.unit ?? "") +
        statCard(stats, M, 1020, CONTENT_W, CARD_LIGHT) +
        (c.note ? text(M, 1540, fit(c.note, CONTENT_W, 34, 20), 700, "#6b4a10", c.note) : "") +
        footer(C.ink, C.goldDark);
      break;
    }
    case "habit": {
      s = bg("wrapped-habit", "#f9fcf2", "#d9eac4") +
        hill(1500, "#cfe4b4") +
        leaf(30, 520, 130, 260, C.leaf, -30, 0.18) +
        leaf(958, 296, 110, 220, C.leafDark, 26, 0.12) +
        treeArt(c.treeStage ?? 3, 520, 1010, 540) +
        sprig(150, 1500, 76, C.greenDark, 0.28) +
        header(c, "rgba(46,42,36,.42)") +
        text(M, 452, fit(c.title, 700, 66), 900, C.ink, c.title) +
        text(M, 800, fit(c.value ?? "—", 620, 280, 110), 900, C.greenDark, c.value ?? "—") +
        text(M, 892, fit(c.unit ?? "", 560, 46, 22), 800, C.inkSoft, c.unit ?? "") +
        (c.note ? pill(c.note, M, 942, 32, "rgba(255,253,248,.92)", C.greenEdge, C.greenDark) : "") +
        statCard(c.stats ?? [], M, 1140, 400, CARD_LIGHT) +
        footer(C.ink, C.greenDark);
      break;
    }
    case "words": {
      s = bg("wrapped-words", "#3f2347", "#7b4a7d") +
        leaf(880, 620, 150, 300, C.cream, 28, 0.1) +
        leaf(50, 1360, 170, 340, C.cream, -24, 0.08) +
        leaf(900, 1560, 130, 260, C.cream, 20, 0.09) +
        glyph("spark", 900, 320, 60, "rgba(255,253,248,.4)") +
        header(c, "rgba(255,253,248,.6)") +
        text(M, 452, fit(c.title, CONTENT_W, 66), 900, C.cream, c.title) +
        text(M, 800, fit(c.value ?? "—", CONTENT_W, 240, 80), 900, "#f6dcf1", c.value ?? "—") +
        text(M, 892, fit(c.unit ?? "", 700, 46, 22), 800, "rgba(255,253,248,.8)", c.unit ?? "") +
        statCard(c.stats ?? [], M, 1020, CONTENT_W, CARD_RISEN) +
        sprig(120, 1450, 64, C.cream, 0.22) + sprig(958, 1392, 48, C.cream, 0.16) +
        footer(C.cream, "#f6dcf1");
      break;
    }
    case "speaking": {
      s = bg("wrapped-speaking", "#1b4a61", "#3a7797") +
        circle(900, 500, 170, "rgba(255,253,248,.08)") +
        circle(900, 500, 124, C.cream) +
        glyph("mic", 838, 438, 124, C.blue) +
        leaf(40, 1360, 170, 340, C.cream, -26, 0.08) +
        [56, 104, 150, 104, 56].map((h, i) => rect(596 + i * 60, 1580 - h, 26, h, C.cream, 13, 'opacity=".18"')).join("") +
        header(c, "rgba(255,253,248,.6)") +
        text(M, 452, fit(c.title, 680, 66), 900, C.cream, c.title) +
        text(M, 800, fit(c.value ?? "—", CONTENT_W, 210, 80), 900, "#e8f5fa", c.value ?? "—") +
        text(M, 892, fit(c.unit ?? "", 700, 46, 22), 800, "rgba(255,253,248,.8)", c.unit ?? "") +
        statCard(c.stats ?? [], M, 1020, CONTENT_W, CARD_RISEN) +
        footer(C.cream, "#e8f5fa");
      break;
    }
    case "accuracy": {
      s = bg("wrapped-accuracy", "#7b5510", "#a87a1c") +
        rings(890, 520, 240, "rgba(255,253,248,.45)", 10, 0.35) +
        hill(1500, "rgba(30,20,4,.2)", 90) +
        sprig(890, 1430, 60, "rgba(255,253,248,.26)") +
        leaf(1000, 1480, 70, 140, C.cream, 22, 0.14) +
        header(c, "rgba(255,253,248,.6)") +
        text(M, 452, fit(c.title, CONTENT_W, 66), 900, C.cream, c.title) +
        text(M, 800, fit(c.value ?? "—", CONTENT_W, 250, 90), 900, C.cream, c.value ?? "—") +
        text(M, 892, fit(c.unit ?? "", 700, 46, 22), 800, "rgba(255,253,248,.8)", c.unit ?? "") +
        statCard(c.stats ?? [], M, 1020, CONTENT_W, CARD_RISEN) +
        (c.note ? text(M, 1540, fit(c.note, CONTENT_W, 34, 20), 700, "rgba(255,253,248,.82)", c.note) : "") +
        footer(C.cream, C.goldTint);
      break;
    }
    case "achievements": {
      s = bg("wrapped-achievements", "#fdf9ec", "#e8f2d5") +
        hill(1520, "#d7e8bd") +
        circle(870, 700, 205, "rgba(224,165,38,.14)") +
        glyph("trophy", 710, 552, 300, "#a5791a") +
        glyph("spark", 620, 520, 64, C.gold) +
        glyph("star", 1004, 560, 52, C.gold) +
        glyph("star", 96, 1360, 56, "rgba(224,165,38,.55)") +
        glyph("star", 300, 1240, 34, "rgba(224,165,38,.4)") +
        glyph("spark", 902, 1240, 48, "rgba(224,165,38,.45)") +
        sprig(150, 1480, 64, C.greenDark, 0.22) +
        header(c, "rgba(46,42,36,.45)") +
        text(M, 452, fit(c.title, CONTENT_W, 66), 900, C.ink, c.title) +
        text(M, 800, fit(c.value ?? "—", 560, 250, 72), 900, C.greenDark, c.value ?? "—") +
        text(M, 892, fit(c.unit ?? "", 700, 46, 22), 800, C.inkSoft, c.unit ?? "") +
        statCard(c.stats ?? [], M, 1020, CONTENT_W, CARD_LIGHT) +
        (c.note ? text(M, 1540, fit(c.note, CONTENT_W, 34, 20), 700, C.greenDark, c.note) : "") +
        footer(C.ink, C.greenDark);
      break;
    }
    case "summary": {
      const stats = (c.stats ?? []).slice(0, 4);
      const cardW = 456, cardH = 232, gap = 24;
      let grid = "";
      stats.forEach((st, i) => {
        const x = M + (i % 2) * (cardW + gap), y = 590 + Math.floor(i / 2) * (cardH + gap);
        grid += rect(x, y + 8, cardW, cardH, "rgba(8,20,6,.16)", 32) +
          rect(x, y, cardW, cardH, "rgba(255,253,248,.10)", 32) +
          `<rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="32" fill="none" stroke="rgba(255,253,248,.16)" stroke-width="2"/>` +
          text(x + 36, y + 82, fit(st.label, cardW - 72, 30, 18), 800, "rgba(255,253,248,.72)", st.label) +
          text(x + 36, y + 178, fit(st.value, cardW - 72, 78, 26), 900, C.cream, st.value);
      });
      const hasBlurb = !!c.blurb;
      const persona = c.unit
        ? rect(M, 1112, 520, hasBlurb ? 214 : 146, "rgba(255,253,248,.12)", 30) +
          `<rect x="${M}" y="1112" width="520" height="${hasBlurb ? 214 : 146}" rx="30" fill="none" stroke="rgba(255,253,248,.2)" stroke-width="2"/>` +
          sprig(M + 444, 1136, 54, "#f2d79a", 0.85) +
          text(M + 36, 1178, fit(c.unit, 372, 42, 24), 900, C.cream, c.unit) +
          (c.blurb ? paragraph(M + 36, 1232, 27, 700, "rgba(255,253,248,.82)", c.blurb, 448, 34, 2) : "")
        : "";
      s = bg("wrapped-summary", "#1b4323", "#35702f") +
        hill(1460, "rgba(255,253,248,.07)", 90) +
        circle(840, 1290, 250, "rgba(255,253,248,.05)") +
        leaf(40, 940, 150, 300, C.cream, -24, 0.05) +
        leaf(930, 880, 130, 260, C.cream, 24, 0.06) +
        header(c, "rgba(255,253,248,.6)") +
        text(M, 420, fit(c.title, CONTENT_W, 66), 900, C.cream, c.title) +
        (c.note ? text(M, 496, fit(c.note, CONTENT_W, 38, 20), 700, "#f2d79a", c.note) : "") +
        grid +
        persona +
        treeArt(c.treeStage ?? 4, 640, 1090, 400) +
        sprig(118, 1410, 70, C.cream, 0.14) + leaf(210, 1470, 100, 200, C.cream, -30, 0.1) +
        footer(C.cream, "#f2d79a");
      break;
    }
  }
  if (c.since) s += text(M, 1592, fit(c.since, CONTENT_W, 30, 18), 700, SINCE_INK[c.id], c.since);
  return `${base}${s}</svg>`;
}

// ---- Number, date and duration formatting (the slide layer's presentation helpers) ----

export const fmtNumber = (n: number, locale: string) => new Intl.NumberFormat(locale).format(n);

/** 0–100 % as a whole number, e.g. "87%". */
export const fmtPercent = (part: number, total: number, locale: string) =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round((part / Math.max(1, total)) * 100))}%`;

/** "2h 14m", "45m". Short unit letters for now; M6 localizes them with the rest of the copy. */
export function fmtDuration(ms: number, locale: string) {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(totalMin / 60), m = totalMin % 60;
  const unit = (v: number, u: "hour" | "minute") =>
    new Intl.NumberFormat(locale, { style: "unit", unit: u, unitDisplay: "short" }).format(v);
  if (!h) return unit(m, "minute");
  return m ? `${unit(h, "hour")} ${unit(m, "minute")}` : unit(h, "hour");
}

/** "2026-06" → the locale's month name. */
export function fmtMonth(ym: string, locale: string) {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Intl.DateTimeFormat(locale, { month: "long" }).format(new Date(y, m - 1, 1));
}

/** "2026-09-14" → the locale's day and short month, e.g. "14 Sep" (the "since" footnote). */
export function fmtDay(day: string, locale: string) {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(y, m - 1, d));
}

/** Monday-first weekday index 0..6 → the locale's weekday name. */
export const fmtWeekday = (mondayFirst: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: "long" }).format(new Date(2024, 0, 1 + mondayFirst));

/** 0..23 → "20:00" in the locale's digits. */
export const fmtHour = (hour: number, locale: string) =>
  `${new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false }).format(hour)}:00`;
