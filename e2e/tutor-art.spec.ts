// SVG tutor art (format 2): sanitizer, contract and asset preparation need a browser DOM (DOMPurify/DOMParser).
import { expect, test } from "./fixtures/test";

const GOOD = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <defs><linearGradient id="grad"><stop offset="0" stop-color="#fff"/></linearGradient><style>
    .safe { fill: url(#grad); }
    .ext { fill: url(https://evil.example/a.svg); }
    @import url("https://evil.example/style.css");
  </style></defs>
  <g data-when="idle"><circle cx="100" cy="90" r="50" fill="#eee"/></g>
  <g data-when="talking"><circle cx="100" cy="90" r="50" fill="url(#grad)"/></g>
  <g data-mouth-frame="0"><ellipse cx="100" cy="130" rx="10" ry="2"/></g>
  <g data-mouth-frame="1"><ellipse cx="100" cy="130" rx="10" ry="6"/></g>
  <g data-mouth-frame="2"><ellipse cx="100" cy="130" rx="10" ry="12"/></g>
</svg>`;

const EVIL = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 200" onload="window.__pwned=1">
  <script>window.__pwned=2</script>
  <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>
  <image href="https://evil.example/x.png"/>
  <use xlink:href="https://evil.example/s.svg#a"/>
  <a href="javascript:alert(1)"><rect width="5" height="5"/></a>
  <g style="fill:url(https://evil.example/f.svg)" onclick="window.__pwned=3">
    <rect class="safe" width="10" height="10"/>
  </g>
  <g data-mouth-frame="0"/><g data-mouth-frame="1"/><g data-mouth-frame="2"/>
</svg>`;

test("sanitizeSvg strips scripts, events, foreignObject, external refs and CSS imports but keeps safe SVG structure", async ({ page }) => {
  await page.goto("/");
  const out = await page.evaluate(async ({ good, evil }) => {
    const m = await import("/src/tutorArt.ts");
    const cleanGood = m.sanitizeSvg(good, "character");
    const cleanEvil = m.sanitizeSvg(evil, "character");
    const scene = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300"/></svg>`;
    const data = (s: string) => m.svgDataUrl(s);
    const assets = m.prepareTutorAssets({ character: data(good), scene: data(scene) });
    const bad = m.prepareTutorAssets({ character: data(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><g data-mouth-frame="0"/><g data-mouth-frame="1"/></svg>`) });
    return { cleanGood, cleanEvil, assets, bad };
  }, { good: GOOD, evil: EVIL });

  expect(out.cleanGood).toContain("<svg");
  expect(out.cleanGood).toContain('viewBox="0 0 200 200"');
  expect(out.cleanGood).toContain('data-mouth-frame="0"');
  expect(out.cleanGood).toContain('data-mouth-frame="2"');
  expect(out.cleanGood).toContain('data-when="idle"');
  expect(out.cleanGood).toContain("<style");
  expect(out.cleanGood).toContain("url(#grad)");
  expect(out.cleanGood).not.toMatch(/@import/i);
  expect(out.cleanGood).not.toContain("evil.example");

  for (const bad of [/<script/i, /\bonload/i, /\bonclick/i, /foreignObject/i, /href="https:/i, /javascript:/i, /evil\.example/i, /@import/i]) {
    expect(out.cleanEvil).not.toMatch(bad);
  }
  expect(out.cleanEvil).toContain("<svg");
  expect(out.cleanEvil).not.toMatch(/<a[\s>]/i);
  expect(out.cleanEvil).toContain("<rect");

  expect(out.assets.ok).toBe(true);
  if (out.assets.ok) {
    expect(out.assets.character).toBe(out.cleanGood);
    expect(out.assets.scene).toContain("data:image/svg+xml;base64,");
  }
  expect(out.bad.ok).toBe(false);
  if (!out.bad.ok) expect(out.bad.errors[0]).toMatch(/^art\.character: is missing mouth frame 2/);
});

test("svgContractProblem enforces the character and scene contract", async ({ page }) => {
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const m = await import("/src/tutorArt.ts");
    const frames = `<g data-mouth-frame="0"/><g data-mouth-frame="1"/><g data-mouth-frame="2"/>`;
    return {
      ok: m.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">${frames}</svg>`, "character"),
      viewBox: m.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">${frames}</svg>`, "character"),
      missing: m.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><g data-mouth-frame="0"/><g data-mouth-frame="1"/></svg>`, "character"),
      root: m.svgContractProblem(`<div xmlns="http://www.w3.org/1999/xhtml">x</div>`, "character"),
      xml: m.svgContractProblem(`<svg>`, "character"),
      sceneOk: m.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect/></svg>`, "scene"),
      sceneNoBox: m.svgContractProblem(`<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`, "scene"),
    };
  });
  expect(r.ok).toBeNull();
  expect(r.viewBox).toMatch(/viewBox="0 0 200 200"/);
  expect(r.missing).toMatch(/missing mouth frame 2/);
  expect(r.root).toMatch(/<svg> root/);
  expect(r.xml).toMatch(/valid SVG XML/);
  expect(r.sceneOk).toBeNull();
  expect(r.sceneNoBox).toMatch(/viewBox/);
});

test("malicious SVG CSS cannot fetch, hide imports or restyle the host in a Shadow DOM", async ({ page }) => {
  const external: string[] = [];
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (/^(http:\/\/127\.0\.0\.1:1420|http:\/\/localhost:1420|data:|blob:|about:)/.test(url)) return route.continue();
    external.push(url);
    return route.abort();
  });
  await page.goto("/");
  const r = await page.evaluate(async () => {
    const m = await import("/src/tutorArt.ts");
    const { SCOPED_CSS } = await import("/src/face/SvgTutor.tsx");
    const bs = String.fromCharCode(92);
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
      <style>
        @${bs}69 mport "https://evil.example/a.css";
        @im${bs}70 ort url("https://evil.example/b.css");
        @${bs}000069mport "https://evil.example/c.css";
        @font-face { font-family: X; src: url("https://evil.example/f.woff2"); }
        .a { background-image: image-set("https://evil.example/i.png" 1x); }
        .b { background: -webkit-image-set("//evil.example/j.png" 1x); }
        .c { fill: red; }
        :host { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; z-index: 9999 !important; opacity: 0 !important; visibility: hidden !important; transform: scale(2) !important; }
        :host([data-state="talking"]) { position: fixed !important; }
        :host([data-state="talking"]) .face { fill: red; }
        :is(:host) { mix-blend-mode: difference !important; zoom: 4 !important; }
        :where(:host) { opacity: 0 !important; }
      </style>
      <g data-mouth-frame="0"/><g data-mouth-frame="1"/><g data-mouth-frame="2"/>
      <g data-when="talking" class="face"><circle cx="100" cy="100" r="50"/></g>
    </svg>`;
    const clean = m.sanitizeSvg(evil, "character");
    const wrapper = document.createElement("div");
    wrapper.style.cssText = "width: 100px; height: 100px; position: relative;";
    const host = document.createElement("span");
    host.className = "face-svg";
    wrapper.appendChild(host);
    document.body.appendChild(wrapper);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = clean;
    const style = document.createElement("style");
    style.textContent = SCOPED_CSS;
    root.appendChild(style);
    host.setAttribute("data-state", "talking");
    const cs = getComputedStyle(host);
    const out = {
      clean,
      position: cs.position, width: cs.width, height: cs.height, zIndex: cs.zIndex, opacity: cs.opacity,
      visibility: cs.visibility, transform: cs.transform, overflow: cs.overflow, marginTop: cs.marginTop,
      mixBlendMode: cs.mixBlendMode, zoom: cs.zoom,
      childFill: getComputedStyle(root.querySelector(".face")!).fill,
    };
    await new Promise((resolve) => setTimeout(resolve, 300));
    wrapper.remove();
    return out;
  });
  await page.waitForTimeout(200);
  expect(external, "no external CSS or image request is made").toEqual([]);
  expect(r.clean).not.toMatch(/evil\.example|image-set|font-face|position\s*:\s*fixed/i);
  expect(r.clean).not.toContain("\\");
  expect(r.clean).toContain(':host([data-state="talking"]) .face{fill: red}');
  expect(r.clean).not.toMatch(/:host\s*\{|:host\([^)]*\)\s*\{/);
  expect(r.position).toBe("relative");
  expect(r.width).toBe("100px");
  expect(r.height).toBe("100px");
  expect(r.zIndex).toBe("auto");
  expect(r.opacity).toBe("1");
  expect(r.visibility).toBe("visible");
  expect(r.transform).toBe("none");
  expect(r.overflow).toBe("hidden");
  expect(r.marginTop).toBe("0px");
  expect(r.mixBlendMode).toBe("normal");
  expect(r.zoom).toBe("1");
  // The allowed descendant selector still applies inside the shadow root.
  expect(r.childFill).toBe("rgb(255, 0, 0)");
});
