// DOM-backed SVG sanitizer and contract tests. Production uses the webview DOM; node unit tests get one in this file
// only via happy-dom. happy-dom 21 overrides `nodeName` on each subclass prototype while DOMPurify 3.5.2 reads it once
// from `Node.prototype` (which returns "" there), so the test window's Node.prototype getter delegates to the nearest
// subclass getter before DOMPurify is loaded. happy-dom's HTML parser also swallows SVG siblings after a `<style>`
// or `<script>` element, so those cases (plus the Shadow DOM/network checks) stay in e2e/tutor-art.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/" });
const baseNodeName = Object.getOwnPropertyDescriptor(win.Node.prototype, "nodeName")!;
Object.defineProperty(win.Node.prototype, "nodeName", {
  configurable: true,
  enumerable: baseNodeName.enumerable,
  get(this: object) {
    let proto = Object.getPrototypeOf(this);
    while (proto && proto !== win.Node.prototype) {
      const desc = Object.getOwnPropertyDescriptor(proto, "nodeName");
      if (desc?.get) return desc.get.call(this);
      proto = Object.getPrototypeOf(proto);
    }
    return baseNodeName.get!.call(this);
  },
});
Object.assign(globalThis, { window: win, document: win.document, DOMParser: win.DOMParser });

const art = await import("./tutorArt.ts");

const FRAMES = `<g data-mouth-frame="0"/><g data-mouth-frame="1"/><g data-mouth-frame="2"/>`;
const GOOD = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <defs><linearGradient id="grad"><stop offset="0" stop-color="#fff"/></linearGradient></defs>
  <g data-when="idle"><circle cx="100" cy="90" r="50" fill="#eee"/></g>
  <g data-when="talking"><circle cx="100" cy="90" r="50" fill="url(#grad)"/></g>
  <g data-mouth-frame="0"><ellipse cx="100" cy="130" rx="10" ry="2"/></g>
  <g data-mouth-frame="1"><ellipse cx="100" cy="130" rx="10" ry="6"/></g>
  <g data-mouth-frame="2"><ellipse cx="100" cy="130" rx="10" ry="12"/></g>
</svg>`;
const svg = (inner: string, attrs = "") => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 200"${attrs}>${inner}${FRAMES}</svg>`;

test("sanitizeSvg strips events, external refs and CSS attributes but keeps safe SVG structure", () => {
  const cleanGood = art.sanitizeSvg(GOOD, "character");
  assert.ok(cleanGood.includes("<svg"));
  assert.ok(cleanGood.includes('viewBox="0 0 200 200"'));
  assert.ok(cleanGood.includes('data-mouth-frame="0"'));
  assert.ok(cleanGood.includes('data-mouth-frame="2"'));
  assert.ok(cleanGood.includes('data-when="idle"'));
  assert.ok(cleanGood.includes("url(#grad)"));
  assert.ok(!cleanGood.includes("evil.example"));
  assert.equal(art.svgContractProblem(cleanGood, "character"), null);

  const vectors = [
    svg("", ' onload="window.__pwned=1"'),
    svg(`<g onclick="window.__pwned=3"><rect width="5" height="5"/></g>`),
    svg(`<g style="fill:url(https://evil.example/f.svg)"><rect width="5" height="5"/></g>`),
    svg(`<image href="https://evil.example/x.png"/>`),
    svg(`<use xlink:href="https://evil.example/s.svg#a"/>`),
    svg(`<a xlink:href="javascript:alert(1)"><rect width="5" height="5"/></a>`),
    svg(`<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>`),
  ];
  for (const evil of vectors) {
    const clean = art.sanitizeSvg(evil, "character");
    assert.ok(!/<script/i.test(clean), clean);
    assert.ok(!/\bonload/i.test(clean), clean);
    assert.ok(!/\bonclick/i.test(clean), clean);
    assert.ok(!/foreignObject/i.test(clean), clean);
    assert.ok(!/href="https:/i.test(clean), clean);
    assert.ok(!/javascript:/i.test(clean), clean);
    assert.ok(!/evil\.example/i.test(clean), clean);
    assert.ok(!/<a[\s>]/i.test(clean), clean);
    assert.ok(clean.includes("<svg"), clean);
    assert.ok(clean.includes("<g data-mouth-frame=\"2\""), clean);
  }
  const internalStyle = art.sanitizeSvg(svg(`<g style="fill: url(#grad)"><rect width="5" height="5"/></g>`), "character");
  assert.ok(internalStyle.includes("url(#grad)"), internalStyle);
  const anchor = art.sanitizeSvg(svg(`<a xlink:href="javascript:alert(1)"><rect width="5" height="5"/></a>`), "character");
  assert.ok(anchor.includes("<rect"), "children of a removed link survive");

  const scene = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300"/></svg>`;
  const prepared = art.prepareTutorAssets({ character: art.svgDataUrl(GOOD), scene: art.svgDataUrl(scene) });
  assert.equal(prepared.ok, true);
  if (prepared.ok) {
    assert.equal(prepared.character, cleanGood);
    assert.ok(prepared.scene?.startsWith("data:image/svg+xml;base64,"));
  }
  const bad = art.prepareTutorAssets({
    character: art.svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><g data-mouth-frame="0"/><g data-mouth-frame="1"/></svg>`),
  });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.errors[0], /^art\.character: is missing mouth frame 2/);

  assert.equal(art.sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${" ".repeat(art.CHARACTER_SVG_MAX)}</svg>`, "character"), "");
});

test("svgContractProblem enforces the character and scene contract", () => {
  assert.equal(art.svgContractProblem(svg(""), "character"), null);
  assert.match(art.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">${FRAMES}</svg>`, "character")!, /viewBox="0 0 200 200"/);
  assert.match(art.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><g data-mouth-frame="0"/><g data-mouth-frame="1"/></svg>`, "character")!, /missing mouth frame 2/);
  assert.match(art.svgContractProblem(`<div xmlns="http://www.w3.org/1999/xhtml">x</div>`, "character")!, /<svg> root/);
  assert.match(art.svgContractProblem(`<svg>`, "character")!, /valid SVG XML/);
  assert.equal(art.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect/></svg>`, "scene"), null);
  assert.match(art.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`, "scene")!, /viewBox/);
});
