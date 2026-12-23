import { test } from "node:test";
import assert from "node:assert/strict";
import { CHARACTER_SVG_MAX, SCENE_SVG_MAX, amplitudeToMouth, decodeSvgDataUrl, isSvgDataUrl, sanitizeCss, sanitizeCssDeclarations, svgDataUrl, svgDataUrlProblem } from "./tutorArt.ts";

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

test("CSS sanitizer keeps internal #id references and drops external urls and script bindings", () => {
  const css = `@import url("https://evil.example/a.css");
.face { fill: url(#grad); background: url(https://evil.example/bg.png); }
.mask { mask: url('#mask'); clip: url("#clip"); }
.bad { width: expression(alert(1)); behavior: url(x.htc); }`;
  const clean = sanitizeCss(css);
  assert.ok(!/import/i.test(clean), clean);
  assert.ok(!/https?:/i.test(clean), clean);
  assert.ok(!/expression\s*\(/i.test(clean), clean);
  assert.ok(!/behavior\s*:/i.test(clean), clean);
  assert.ok(!/background/.test(clean), "a declaration with an external url() is dropped whole");
  assert.ok(clean.includes("url(#grad)"), clean);
  assert.ok(clean.includes("url('#mask')"), clean);
  assert.ok(clean.includes('url("#clip")'), clean);
});

test("CSS escapes and comments cannot hide @import or at-rules; only media, supports and keyframes survive", () => {
  const css = `/* leading */
  @\\69 mport "https://evil.example/a.css";
  @im\\70 ort url("https://evil.example/b.css");
  @\\000069mport "https://evil.example/c.css";
  @\\69mport "https://evil.example/d.css";
  @im/* x */port "https://evil.example/e.css";
  @namespace svg url(http://www.w3.org/2000/svg);
  @font-face { font-family: "Evil"; src: url("https://evil.example/f.woff2"); }
  @charset "utf-8";
  @media (prefers-reduced-motion: reduce) { .a { fill: url(#grad); } }
  @supports (display: grid) { .b { fill: red; } }
  @keyframes spin { from { opacity: 0; } to { opacity: 1; } }
  @-webkit-keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .5; } }
  @container (min-width: 1px) { .c { fill: blue; } }`;
  const clean = sanitizeCss(css);
  assert.ok(!/\\/.test(clean), `no backslash escapes remain: ${clean}`);
  assert.ok(!/import|namespace|font-face|charset|container|evil\.example|https?:/i.test(clean), clean);
  assert.ok(clean.includes("@media (prefers-reduced-motion: reduce){.a{fill: url(#grad)}}"), clean);
  assert.ok(clean.includes("@supports (display: grid){.b{fill: red}}"), clean);
  assert.ok(clean.includes("@keyframes spin{from{opacity: 0}to{opacity: 1}}"), clean);
  assert.ok(clean.includes("@-webkit-keyframes pulse{0%, 100%{opacity: 1}50%{opacity: .5}}"), clean);
  assert.ok(clean.includes(".a{fill: url(#grad)}"), clean);
});

test("bare :host rules are dropped; descendant :host(state) rules stay", () => {
  const css = `:host { position: fixed !important; inset: 0; width: 100vw; height: 100vh; z-index: 9999; }
  :host([data-state="talking"]) { position: fixed !important; }
  :host(.x):hover { opacity: 0; }
  :host([data-state="talking"]) .face { fill: red; }
  :host([data-mouth="0"]) [data-mouth-frame="0"] { opacity: 1; }
  :is(:host) { mix-blend-mode: difference !important; zoom: 4 !important; }
  :where(:host) { opacity: 0; }
  :host-context(.dark) .x { fill: pink; }
  :host([data-state="talking"]) .a :is(:host) { fill: black; }
  :host([data-state="talking"]) + .sib { fill: black; }
  :host([data-state="talking"]) ~ .sib { fill: black; }
  :host([data-state="talking"]) > .child { fill: green; }
  :host .bare-desc { fill: yellow; }
  :host([data-state="talking"]) .a, :is(:host) .b { fill: black; }
  .plain { fill: blue; }`;
  const clean = sanitizeCss(css);
  assert.ok(!/position\s*:\s*fixed/i.test(clean), clean);
  assert.ok(!/:host\s*\{/.test(clean), clean);
  assert.ok(!/:host\([^)]*\)\s*(?::[^{]*)?\{/.test(clean), clean);
  assert.ok(clean.includes(':host([data-state="talking"]) .face{fill: red}'), clean);
  assert.ok(clean.includes(':host([data-mouth="0"]) [data-mouth-frame="0"]{opacity: 1}'), clean);
  assert.ok(clean.includes(":host([data-state=\"talking\"]) > .child{fill: green}"), clean);
  assert.ok(clean.includes(":host .bare-desc{fill: yellow}"), clean);
  assert.ok(clean.includes(".plain{fill: blue}"), clean);
  for (const bad of ["mix-blend-mode", "zoom", ":is(:host)", ":where(:host)", ":host-context", "sib", ":is(:host) .b"]) assert.ok(!clean.includes(bad), `${bad}: ${clean}`);
});

test("attr(), custom-property URL schemes and bare-string URLs are dropped", () => {
  const css = `.a { width: attr(data-w px); fill: red; }
  .b { --bg: url(https://evil.example/bg.png); fill: blue; }
  .c { --next: "https://evil.example/next"; fill: green; }
  .d { --safe: url(#grad); fill: purple; }
  .e { --scheme: data:text/html,<b>x</b>; fill: orange; }
  .f { --plain: calc(1px + 2px); fill: teal; }
  @supports (width: attr(data-w px)) { .g { fill: red; } }`;
  const clean = sanitizeCss(css);
  assert.ok(!/attr\(/i.test(clean), clean);
  assert.ok(!/evil\.example|data:text|--bg|--next|--scheme/.test(clean), clean);
  assert.ok(clean.includes(".a{fill: red}"), clean);
  assert.ok(clean.includes(".d{--safe: url(#grad); fill: purple}"), clean);
  assert.ok(clean.includes(".f{--plain: calc(1px + 2px); fill: teal}"), clean);
  assert.ok(!clean.includes("@supports"), clean);
});

test("bare-string, image-set, cross-fade, image, src and quoted URL declarations are dropped", () => {
  const css = `.a { background-image: image-set("https://evil.example/a.png" 1x); fill: url(#grad); }
  .b { background-image: -webkit-image-set("//evil.example/b.png" 1x); }
  .c { background: cross-fade(url(https://evil.example/c.png), url(#grad)); }
  .d { background: image("https://evil.example/d.png"); }
  .e { src("https://evil.example/e.png"); }
  .f { background: url(//evil.example/f.png); }
  .g { content: "https://evil.example/g"; }
  .h { content: "//evil.example/h"; }
  .i { content: "url(https://evil.example/i.png)"; }
  .j { fill: red; --safe: url(#grad); }
  .k { fill: red; background: linear-gradient(red, blue); }`;
  const clean = sanitizeCss(css);
  for (const bad of ["evil.example", "image-set", "cross-fade", "image(", "src(", "//"]) assert.ok(!clean.includes(bad), `${bad}: ${clean}`);
  assert.ok(clean.includes(".a{fill: url(#grad)}"), clean);
  assert.ok(clean.includes(".j{fill: red; --safe: url(#grad)}"), clean);
  assert.ok(clean.includes(".k{fill: red; background: linear-gradient(red, blue)}"), clean);
});

test("sanitizeCssDeclarations sanitizes a style attribute with the same allowlist", () => {
  const clean = sanitizeCssDeclarations(`fill: red; background: image-set("https://evil.example/a.png" 1x); mask: url(#m); content: "//evil"; stroke: url('#s')`);
  assert.equal(clean, "fill: red; mask: url(#m); stroke: url('#s')");
  assert.equal(sanitizeCssDeclarations("fill: expression(alert(1)); color: red"), "color: red");
  assert.equal(sanitizeCssDeclarations("color: red; } body { display: none"), "");
});

test("decoded CSS escapes normalize identifiers instead of leaving backslashes", () => {
  const clean = sanitizeCss(`.f\\69 ll { fill: url(#grad); }`);
  assert.equal(clean, ".fill{fill: url(#grad)}");
});
