// Self-contained 1080×1920 SVG for one Year in Review slide. Fixed brand colours, no CSS variables: the same
// markup is shown inline in the overlay and rasterized for the share PNG, outside the document's CSS.
// Art is reused from src/biomes.ts (CEFR scene) and src/tree.ts (the roots tree, with its variables resolved).
import { biomeScene } from "./biomes";
import { treeSvg } from "./tree";
import type { Cefr } from "./course";
import type { SlideId } from "./wrapped";

export const SLIDE_W = 1080;
export const SLIDE_H = 1920;

/** Light garden palette, resolved from src/styles.css so the export never reads a CSS variable. */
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
  cefr?: Cefr | null;
  treeStage?: 0 | 1 | 2 | 3 | 4;
};

const C = PALETTE;
const esc = (s: string) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FONT = "Nunito, -apple-system, Segoe UI, sans-serif";

/** Baseline text. `extra` carries anchors, letter-spacing and similar attributes. */
const text = (x: number, y: number, size: number, weight: number, fill: string, body: string, extra = "") =>
  `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}" ${extra}>${esc(body)}</text>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, radius = 0, extra = "") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${fill}" ${extra}/>`;
const circle = (x: number, y: number, r: number, fill: string, extra = "") =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${extra}/>`;
const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, width = 2, extra = "") =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${width}" ${extra}/>`;

/** Shrink a string to fit `max` px at up to `size` px (Nunito's average glyph is ~0.56em). */
const fit = (s: string, max: number, size: number) => Math.max(26, Math.min(size, Math.floor(max / Math.max(1, s.length * 0.56))));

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

/** The CEFR biome scene as a nested SVG filling (x, y, w, h). */
function biomeArt(level: Cefr, x: number, y: number, w: number, h: number) {
  return biomeScene(level, 340).replace('<svg class="biome-scene"', `<svg x="${x}" y="${y}" width="${w}" height="${h}"`);
}

const defs = (id: string, top: string, bottom: string) =>
  `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs>`;

const header = (c: SlideContent, faint: string) =>
  text(72, 124, 26, 800, faint, c.kicker, 'letter-spacing="5"') +
  text(1008, 124, 26, 800, faint, String(c.year), 'letter-spacing="2" text-anchor="end"');

const footer = (ink: string, faint: string) =>
  text(72, 1852, 34, 900, ink, "sprigo", 'letter-spacing="-0.5"') +
  text(1008, 1852, 24, 700, faint, "·", 'text-anchor="end"');

/** Rounded stat rows on a cream card. */
function statCard(stats: SlideStat[], x: number, y: number, w: number, ink: string, soft: string, fill: string) {
  if (!stats.length) return "";
  const rowH = 118, h = stats.length * rowH + 40;
  let s = rect(x, y, w, h, fill, 34) + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="34" fill="none" stroke="${C.greenEdge}" stroke-width="2"/>`;
  stats.forEach((st, i) => {
    const rowY = y + 40 + rowH * i;
    if (i) s += line(x + 44, rowY, x + w - 44, rowY, C.greenEdge, 2);
    s += text(x + 48, rowY + 72, 30, 700, soft, st.label) + text(x + w - 48, rowY + 74, 38, 900, ink, st.value, 'text-anchor="end"');
  });
  return s;
}

const sun = (x: number, y: number, r: number) =>
  circle(x, y, r * 1.55, C.sun, 'opacity=".22"') + circle(x, y, r * 1.28, C.sun, 'opacity=".4"') + circle(x, y, r, C.sun);

const leaves = (rows: [number, number, number, number][]) =>
  rows.map(([x, y, rx, ry]) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${C.leaf}" opacity=".18" transform="rotate(-24 ${x} ${y})"/>`).join("");

/** One slide. The same string feeds the inline preview and the PNG export. */export function buildSlideSvg(c: SlideContent): string {
  const base = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE_W}" height="${SLIDE_H}" viewBox="0 0 ${SLIDE_W} ${SLIDE_H}" role="img"><title>${esc(c.title)}</title>`;
  const bg = (id: string, top: string, bottom: string) => `${defs(id, top, bottom)}` + rect(0, 0, SLIDE_W, SLIDE_H, `url(#${id})`);
  let s = "";
  switch (c.id) {
    case "cover": {
      s = bg("wrapped-cover", C.paper, C.greenTint) + sun(845, 470, 150) +
        header(c, C.inkFaint) +
        text(72, 360, fit(c.title, 900, 54), 900, C.ink, c.title) +
        text(72, 790, fit(c.value ?? String(c.year), 940, 300), 900, C.greenDark, c.value ?? String(c.year), 'letter-spacing="-10"') +
        (c.note ? text(72, 862, 46, 800, C.ink, c.note) : "") +
        (c.badge ? rect(72, 906, Math.max(300, c.badge.length * 19 + 84), 84, C.cream, 42) +
          `<rect x="72" y="906" width="${Math.max(300, c.badge.length * 19 + 84)}" height="84" rx="42" fill="none" stroke="${C.greenEdge}" stroke-width="2"/>` +
          text(114, 960, 32, 800, C.greenDark, c.badge) : "") +
        biomeArt(c.cefr ?? "A1", 0, 1120, SLIDE_W, 800) +
        footer(C.ink, C.inkFaint);
      break;
    }
    case "effort": {
      s = bg("wrapped-effort", C.paper, C.goldTint) + header(c, C.inkFaint) +
        glyph("bolt", 812, 250, 190, "#f0d69a") +
        text(72, 390, fit(c.title, 860, 64), 900, C.ink, c.title) +
        text(72, 720, fit(c.value ?? "", 900, 210), 900, C.greenDark, c.value ?? "") +
        text(72, 800, 40, 800, C.inkSoft, c.unit ?? "") +
        statCard(c.stats ?? [], 72, 960, 936, C.ink, C.inkSoft, C.cream) +
        (c.note ? text(72, 1590, 32, 700, C.inkSoft, c.note) : "") +
        footer(C.ink, C.inkFaint);
      break;
    }
    case "habit": {
      s = bg("wrapped-habit", C.paper, C.greenTint) + header(c, C.inkFaint) +
        glyph("roots", 800, 230, 200, "#cfe4b8") +
        text(72, 390, fit(c.title, 860, 64), 900, C.ink, c.title) +
        text(72, 680, fit(c.value ?? "", 900, 230), 900, C.greenDark, c.value ?? "") +
        text(72, 760, 40, 800, C.inkSoft, c.unit ?? "") +
        treeArt(c.treeStage ?? 3, 560, 800, 440) +
        statCard(c.stats ?? [], 72, 940, 440, C.ink, C.inkSoft, C.cream) +
        (c.note ? text(72, 1360, 36, 800, C.greenDark, c.note) : "") +
        footer(C.ink, C.inkFaint);
      break;
    }
    case "words": {
      s = bg("wrapped-words", C.paper, C.purpleTint) + header(c, C.inkFaint) +
        leaves([[930, 380, 90, 34], [860, 560, 70, 26], [980, 720, 60, 22], [120, 1500, 90, 32], [860, 1520, 80, 30]]) +
        text(72, 390, fit(c.title, 860, 64), 900, C.ink, c.title) +
        text(72, 720, fit(c.value ?? "", 900, 230), 900, C.purple, c.value ?? "") +
        text(72, 800, 40, 800, C.inkSoft, c.unit ?? "") +
        statCard(c.stats ?? [], 72, 940, 936, C.ink, C.inkSoft, C.cream) +
        (c.note ? text(72, 1320, 32, 700, C.inkSoft, c.note) : "") +
        footer(C.ink, C.inkFaint);
      break;
    }
    case "speaking": {
      s = bg("wrapped-speaking", C.paper, C.sky) + header(c, C.inkFaint) +
        circle(880, 360, 130, C.cream) + glyph("mic", 812, 292, 136, C.blue) +
        text(72, 390, fit(c.title, 860, 64), 900, C.ink, c.title) +
        text(72, 690, fit(c.value ?? "", 900, 190), 900, C.blue, c.value ?? "") +
        text(72, 770, 40, 800, C.inkSoft, c.unit ?? "") +
        statCard(c.stats ?? [], 72, 930, 936, C.ink, C.inkSoft, C.cream) +
        (c.note ? text(72, 1380, 34, 700, C.inkSoft, c.note) : "") +
        footer(C.ink, C.inkFaint);
      break;
    }
    case "accuracy": {
      s = bg("wrapped-accuracy", C.paper, C.goldTint) + header(c, C.inkFaint) +
        circle(860, 420, 190, "none", `stroke="${C.gold}" stroke-width="10" opacity=".35"`) +
        circle(860, 420, 130, "none", `stroke="${C.green}" stroke-width="10" opacity=".35"`) +
        circle(860, 420, 70, C.gold, 'opacity=".55"') +
        text(72, 390, fit(c.title, 860, 64), 900, C.ink, c.title) +
        text(72, 720, fit(c.value ?? "", 900, 230), 900, C.goldDark, c.value ?? "") +
        text(72, 800, 40, 800, C.inkSoft, c.unit ?? "") +
        statCard(c.stats ?? [], 72, 940, 936, C.ink, C.inkSoft, C.cream) +
        (c.note ? text(72, 1320, 34, 700, C.inkSoft, c.note) : "") +
        footer(C.ink, C.inkFaint);
      break;
    }
    case "achievements": {
      s = bg("wrapped-achievements", C.paper, C.greenTint) + header(c, C.inkFaint) +
        circle(870, 380, 150, C.gold, 'opacity=".18"') + glyph("trophy", 782, 292, 176, C.goldDark) +
        glyph("spark", 660, 220, 60, C.gold) + glyph("star", 970, 560, 54, C.gold) +
        text(72, 390, fit(c.title, 860, 64), 900, C.ink, c.title) +
        text(72, 710, fit(c.value ?? "", 900, 230), 900, C.greenDark, c.value ?? "") +
        text(72, 790, 40, 800, C.inkSoft, c.unit ?? "") +
        statCard(c.stats ?? [], 72, 930, 936, C.ink, C.inkSoft, C.cream) +
        (c.note ? text(72, 1300, 34, 700, C.inkSoft, c.note) : "") +
        footer(C.ink, C.inkFaint);
      break;
    }
    case "summary": {
      const stats = (c.stats ?? []).slice(0, 4);
      let grid = "";
      stats.forEach((st, i) => {
        const x = 72 + (i % 2) * 480, y = 620 + Math.floor(i / 2) * 260;
        grid += rect(x, y, 456, 236, "rgba(255,255,255,.12)", 34) + text(x + 40, y + 96, 30, 800, "rgba(255,253,248,.75)", st.label) +
          text(x + 40, y + 186, fit(st.value, 380, 76), 900, C.cream, st.value);
      });
      s = `${defs("wrapped-summary", C.greenDark, C.green)}` + rect(0, 0, SLIDE_W, SLIDE_H, "url(#wrapped-summary)") +
        header(c, "rgba(255,253,248,.65)") +
        text(72, 360, fit(c.title, 900, 66), 900, C.cream, c.title) +
        (c.note ? text(72, 430, 36, 700, "rgba(255,253,248,.8)", c.note) : "") +
        grid +
        (c.unit ? text(72, 1260, 42, 800, C.cream, c.unit) : "") +
        treeArt(c.treeStage ?? 4, 620, 1330, 320) +
        footer(C.cream, "rgba(255,253,248,.65)");
      break;
    }
  }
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
  const n = (v: number) => new Intl.NumberFormat(locale).format(v);
  if (!h) return `${n(m)}m`;
  return m ? `${n(h)}h ${n(m)}m` : `${n(h)}h`;
}

/** "2026-06" → the locale's month name. */
export function fmtMonth(ym: string, locale: string) {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return new Intl.DateTimeFormat(locale, { month: "long" }).format(new Date(y, m - 1, 1));
}

/** Monday-first weekday index 0..6 → the locale's weekday name. */
export const fmtWeekday = (mondayFirst: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: "long" }).format(new Date(2024, 0, 1 + mondayFirst));

/** 0..23 → "20:00" in the locale's digits. */
export const fmtHour = (hour: number, locale: string) =>
  `${new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false }).format(hour)}:00`;
