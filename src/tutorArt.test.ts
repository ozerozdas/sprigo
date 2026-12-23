import { test } from "node:test";
import assert from "node:assert/strict";
import { CHARACTER_SVG_MAX, SCENE_SVG_MAX, amplitudeToMouth, decodeSvgDataUrl, isSvgDataUrl, sanitizeCss, svgDataUrl, svgDataUrlProblem } from "./tutorArt.ts";

test("mouth amplitude maps to frames 0..3 and clamps to the frames the SVG has", () => {
  assert.equal(amplitudeToMouth(0), 0);
  assert.equal(amplitudeToMouth(0.05), 0);
  assert.equal(amplitudeToMouth(0.1), 1);
  assert.equal(amplitudeToMouth(0.34), 1);
  assert.equal(amplitudeToMouth(0.35), 2);
  assert.equal(amplitudeToMouth(0.64), 2);
  assert.equal(amplitudeToMouth(0.65), 3);
  assert.equal(amplitudeToMouth(1), 3);
  assert.equal(amplitudeToMouth(-1), 0);
  assert.equal(amplitudeToMouth(Number.NaN), 0);
  assert.equal(amplitudeToMouth(0.9, 2), 2, "a 3-frame SVG reuses frame 2 for the loudest mouth");
  assert.equal(amplitudeToMouth(0.4, 2), 2);
});

test("SVG data URLs round-trip UTF-8 text and reject non-SVG data", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><title>Zoë — 你好</title></svg>`;
  const url = svgDataUrl(svg);
  assert.ok(isSvgDataUrl(url));
  assert.equal(decodeSvgDataUrl(url), svg);
  assert.equal(decodeSvgDataUrl("data:image/png;base64,AA=="), null);
  assert.equal(decodeSvgDataUrl("data:image/svg+xml;base64,@@@"), null);
  assert.equal(decodeSvgDataUrl("not a url"), null);
  assert.equal(isSvgDataUrl("data:image/png;base64,AA=="), false);
});

test("a format 2 SVG data URL is checked by mime, base64 and decoded size", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"/>`;
  assert.equal(svgDataUrlProblem(svgDataUrl(svg), CHARACTER_SVG_MAX), null);
  assert.match(svgDataUrlProblem("data:image/png;base64,AA==", CHARACTER_SVG_MAX)!, /must be a base64 SVG data URL/);
  assert.match(svgDataUrlProblem("data:image/svg+xml;base64,@@@", CHARACTER_SVG_MAX)!, /is not valid base64/);
  assert.match(svgDataUrlProblem(svgDataUrl(`<svg>${"x".repeat(CHARACTER_SVG_MAX)}</svg>`), CHARACTER_SVG_MAX)!, /is larger than 256 KB/);
  assert.match(svgDataUrlProblem(svgDataUrl(`<svg>${"x".repeat(SCENE_SVG_MAX)}</svg>`), SCENE_SVG_MAX)!, /is larger than 512 KB/);
});

test("CSS sanitizer keeps internal #id references and drops imports and external urls", () => {
  const css = `@import url("https://evil.example/a.css");
.face { fill: url(#grad); background: url(https://evil.example/bg.png); }
.mask { mask: url('#mask'); clip: url("#clip"); }
.bad { width: expression(alert(1)); behavior: url(x.htc); }`;
  const clean = sanitizeCss(css);
  assert.ok(!/import/i.test(clean), clean);
  assert.ok(!/https?:/i.test(clean), clean);
  assert.ok(!/expression\s*\(/i.test(clean), clean);
  assert.ok(!/behavior\s*:/i.test(clean), clean);
  assert.ok(clean.includes("url(#grad)"), clean);
  assert.ok(clean.includes("url('#mask')"), clean);
  assert.ok(clean.includes('url("#clip")'), clean);
  assert.ok(clean.includes("none"), "external url() is replaced with none");
});
