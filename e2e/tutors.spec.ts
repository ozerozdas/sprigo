// Format 2 animated SVG tutors: file import preview/demo, DB storage, mouth frames driven by the TTS stream,
// sanitization of malicious SVG art and contract rejection.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => { await mockOllama(page); });

/** A fake system voice whose utterances stay pending (the tutor is "talking") while the app measures a pseudo voice. */
async function stubVoice(page: Page) {
  await page.addInitScript(() => {
    const voices = [{ name: "Test", lang: "en-US", default: true, localService: true, voiceURI: "test" }];
    const pending: (() => void)[] = [];
    class Utterance {
      text: string; lang = ""; voice: unknown = null; pitch = 1; rate = 1; volume = 1;
      onstart: (() => void) | null = null; onend: (() => void) | null = null; onerror: (() => void) | null = null;
      constructor(text = "") { this.text = text; }
    }
    const synth = {
      getVoices: () => voices,
      speak: (u: Utterance) => {
        if (!u.text.trim()) return;
        setTimeout(() => u.onstart?.(), 0);
        pending.push(() => u.onend?.());
      },
      cancel: () => { pending.length = 0; },
      addEventListener() {}, removeEventListener() {},
      get speaking() { return pending.length > 0; },
    };
    Object.defineProperty(window, "speechSynthesis", { configurable: true, get: () => synth });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: Utterance });
  });
}

async function onboard(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: /Spanish/ }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

const CHARACTER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <style>.idle-bob { animation: bob 2s infinite; } @keyframes bob { 50% { transform: translateY(2px); } }</style>
  <g data-when="idle" class="idle-bob"><circle cx="100" cy="90" r="55" fill="#f2c9a0"/></g>
  <g data-when="talking"><circle cx="100" cy="90" r="55" fill="#f2c9a0" stroke="#2f80ed" stroke-width="4"/></g>
  <g data-when="thinking"><circle cx="100" cy="90" r="55" fill="#dfe7f5"/></g>
  <g data-mouth-frame="0"><ellipse cx="100" cy="125" rx="12" ry="3" fill="#7a3b2e"/></g>
  <g data-mouth-frame="1"><ellipse cx="100" cy="125" rx="10" ry="8" fill="#7a3b2e"/></g>
  <g data-mouth-frame="2"><ellipse cx="100" cy="125" rx="12" ry="15" fill="#7a3b2e"/></g>
  <g data-mouth-frame="3"><ellipse cx="100" cy="125" rx="14" ry="22" fill="#7a3b2e"/></g>
</svg>`;

const SCENE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
  <rect width="400" height="300" fill="#eef1f4"/>
  <circle cx="60" cy="60" r="24" fill="#f0a23b"/>
</svg>`;

const EVIL = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 200" onload="window.__tutorXss=1">
  <script>window.__tutorXss = 2</script>
  <foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>
  <image href="https://evil.example/x.png"/>
  <a xlink:href="javascript:alert(1)"><rect width="4" height="4"/></a>
  <style>@import url("https://evil.example/a.css"); .safe { fill: url(#grad); } .ext { fill: url(https://evil.example/f.svg); }</style>
  <defs><linearGradient id="grad"><stop offset="0" stop-color="#fff"/></linearGradient></defs>
  <g data-when="idle" style="fill:url(https://evil.example/bg.png)" onclick="window.__tutorXss=3"><circle cx="100" cy="90" r="55" fill="url(#grad)"/></g>
  <g data-mouth-frame="0"><ellipse cx="100" cy="125" rx="12" ry="3"/></g>
  <g data-mouth-frame="1"><ellipse cx="100" cy="125" rx="10" ry="8"/></g>
  <g data-mouth-frame="2"><ellipse cx="100" cy="125" rx="12" ry="15"/></g>
</svg>`;

const svgUrl = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

function fileOf(character: string, extra: { scene?: string; version?: string } = {}) {
  const pkg = {
    format: 2, id: "nils-the-baker", version: extra.version ?? "1.0.0",
    name: "Nils", gender: "m", color: "#2f80ed", kokoroVoice: "am_michael",
    persona: "A baker who explains bread and the bakery.",
    topics: [{ id: "bakery", goal: "order bread" }],
    art: { character: svgUrl(character), ...(extra.scene ? { scene: svgUrl(extra.scene) } : {}) },
  };
  return { name: "nils.sprigo-tutor.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(pkg)) };
}

async function openImport(page: Page) {
  await onboard(page);
  await page.getByRole("button", { name: "Roleplay", exact: true }).click();
  await page.getByRole("button", { name: /Add a tutor/ }).click();
  const list = page.getByRole("dialog", { name: "My tutors" });
  await list.getByRole("button", { name: "Import", exact: true }).click();
  return list;
}

test("a format 2 bundle imports with an animated preview and its mouth frames follow the voice", async ({ page }) => {
  await stubVoice(page);
  const list = await openImport(page);
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(fileOf(CHARACTER, { scene: SCENE }));

  const imported = page.getByRole("dialog", { name: "Import a tutor" });
  await expect(imported.getByText("order bread")).toBeVisible();
  const preview = imported.locator(".face-svg");
  await expect(preview).toBeVisible();
  await expect(imported.locator(".scene-img")).toBeVisible();
  // The preview starts idle, then plays a short talking demo with moving mouth frames.
  await expect(preview).toHaveAttribute("data-state", "idle");
  await expect(preview).toHaveAttribute("data-state", "talking", { timeout: 5000 });
  await expect.poll(() => preview.evaluate((host) => new Promise<boolean>((resolve) => {
    const seen = new Set<string>();
    const t = setInterval(() => {
      seen.add(host.getAttribute("data-mouth") ?? "");
      if (seen.size >= 2) { clearInterval(t); resolve(true); }
    }, 40);
    setTimeout(() => { clearInterval(t); resolve(false); }, 1200);
  })), { timeout: 4000 }).toBe(true);

  const parts = await preview.evaluate((host) => {
    const root = host.shadowRoot!;
    const idle = root.querySelector('[data-when="idle"]')!;
    const talking = root.querySelector('[data-when="talking"]')!;
    host.setAttribute("data-mouth", "1");
    const frame0 = root.querySelector('[data-mouth-frame="0"]')!;
    const frame1 = root.querySelector('[data-mouth-frame="1"]')!;
    return {
      idle: getComputedStyle(idle).display, talking: getComputedStyle(talking).display,
      frame0: getComputedStyle(frame0).display, frame1: getComputedStyle(frame1).display,
      hasStyle: !!root.querySelector("style"),
      frames: root.querySelectorAll("[data-mouth-frame]").length,
    };
  });
  expect(parts.idle).toBe("none");
  expect(parts.talking).not.toBe("none");
  expect(parts.frame0).toBe("none");
  expect(parts.frame1).not.toBe("none");
  expect(parts.frames).toBe(4);
  expect(parts.hasStyle).toBe(true);

  await imported.getByLabel("I am responsible for this content").check();
  await imported.getByRole("button", { name: "Import tutor" }).click();
  await expect(list.getByText("Nils", { exact: true })).toBeVisible();
  await expect(list.locator(".face-svg")).toBeVisible();

  // Stored sanitized art and origin metadata survive the round trip.
  const stored = await page.evaluate(async () => {
    const db = await import("/src/db.ts");
    const [profile] = await db.listProfiles();
    const [tutor] = await db.listTutors(profile!.id);
    return tutor;
  });
  expect(stored?.art).toContain("<svg");
  expect(stored?.art).toContain('data-mouth-frame="3"');
  expect(stored?.scene).toMatch(/^data:image\/svg\+xml;base64,/);
  expect(stored?.source).toBe("imported");
  expect(stored?.origin).toMatchObject({ id: "nils-the-baker", version: "1.0.0", customized: false });

  await list.getByRole("button", { name: "Close" }).click();
  const card = page.locator(".rp-row", { hasText: "Nils" });
  await expect(card.locator(".face-svg")).toBeVisible();
  await card.getByRole("button", { name: "Chat" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "order bread" }).click();
  const chat = page.getByRole("dialog", { name: "Nils" });
  await expect(chat.locator("button.bubble", { hasText: "ok" })).toBeVisible();
  const face = chat.locator(".face-svg");
  await expect(face).toHaveAttribute("data-state", "talking", { timeout: 5000 });
  const mouths = await face.evaluate((host) => new Promise<string[]>((resolve) => {
    const seen = new Set<string>();
    const t = setInterval(() => {
      seen.add(host.getAttribute("data-mouth") ?? "");
      if (seen.size >= 2) { clearInterval(t); resolve([...seen]); }
    }, 40);
    setTimeout(() => { clearInterval(t); resolve([...seen]); }, 2500);
  }));
  expect(mouths.length).toBeGreaterThanOrEqual(2);
});

test("a malicious format 2 SVG is sanitized before preview, storage and render", async ({ page }) => {
  const list = await openImport(page);
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(fileOf(EVIL));
  const imported = page.getByRole("dialog", { name: "Import a tutor" });
  const preview = imported.locator(".face-svg");
  await expect(preview).toBeVisible();
  const previewHtml = await preview.evaluate((host) => host.shadowRoot!.innerHTML);
  for (const bad of [/<script/i, /\bonload/i, /\bonclick/i, /foreignObject/i, /evil\.example/i, /@import/i, /javascript:/i])
    expect(previewHtml).not.toMatch(bad);
  expect(previewHtml).toContain("url(#grad)");
  expect(await page.evaluate(() => (window as any).__tutorXss)).toBe(undefined);

  await imported.getByLabel("I am responsible for this content").check();
  await imported.getByRole("button", { name: "Import tutor" }).click();
  await expect(list.getByText("Nils", { exact: true })).toBeVisible();

  const stored = await page.evaluate(async () => {
    const db = await import("/src/db.ts");
    const [profile] = await db.listProfiles();
    const [tutor] = await db.listTutors(profile!.id);
    return tutor?.art ?? "";
  });
  for (const bad of [/<script/i, /\bonload/i, /foreignObject/i, /evil\.example/i, /@import/i, /javascript:/i]) expect(stored).not.toMatch(bad);
  expect(stored).toContain('data-mouth-frame="2"');

  // Rendering from the stored row sanitizes again and still shows the character.
  await list.getByRole("button", { name: "Close" }).click();
  const card = page.locator(".rp-row", { hasText: "Nils" });
  const rendered = await card.locator(".face-svg").evaluate((host) => host.shadowRoot!.innerHTML);
  for (const bad of [/<script/i, /\bonload/i, /evil\.example/i, /@import/i]) expect(rendered).not.toMatch(bad);
  expect(rendered).toContain("url(#grad)");
  expect(await page.evaluate(() => (window as any).__tutorXss)).toBe(undefined);
});

test("editing an SVG tutor keeps its art locked, marks it customized and exports a format 2 bundle", async ({ page }) => {
  await stubVoice(page);
  const list = await openImport(page);
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(fileOf(CHARACTER, { version: "1.4.0" }));
  const imported = page.getByRole("dialog", { name: "Import a tutor" });
  await imported.getByLabel("I am responsible for this content").check();
  await imported.getByRole("button", { name: "Import tutor" }).click();
  await expect(list.getByText("Nils", { exact: true })).toBeVisible();

  await list.getByRole("button", { name: "Options for Nils" }).click();
  await list.getByRole("menuitem", { name: "Edit" }).click();
  const form = page.getByRole("dialog", { name: "Edit tutor" });
  await expect(form.getByText("Character art (SVG)")).toBeVisible();
  await expect(form.getByText(/Locked: this tutor's art comes from its package/)).toBeVisible();
  await expect(form.locator('input[type="file"]')).toHaveCount(0);
  await expect(form.locator(".face-svg")).toBeVisible();
  await form.getByLabel("Name").fill("Nils Berg");
  await form.getByRole("button", { name: "Save tutor" }).click();
  await expect(list.getByText("Nils Berg", { exact: true })).toBeVisible();

  const stored = await page.evaluate(async () => {
    const db = await import("/src/db.ts");
    const [profile] = await db.listProfiles();
    return (await db.listTutors(profile!.id))[0];
  });
  expect(stored?.art).toContain("<svg");
  expect(stored?.source).toBe("imported");
  expect(stored?.origin).toMatchObject({ id: "nils-the-baker", version: "1.4.0", customized: true });

  await list.getByRole("button", { name: "Options for Nils Berg" }).click();
  const download = page.waitForEvent("download");
  await list.getByRole("menuitem", { name: "Export" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("nils-berg.sprigo-tutor.json");
  const pkg = JSON.parse(readFileSync((await file.path())!, "utf8"));
  expect(pkg).toMatchObject({ format: 2, id: "nils-the-baker", version: "1.4.0", name: "Nils Berg" });
  expect(pkg.art.character).toMatch(/^data:image\/svg\+xml;base64,/);
  expect(pkg).not.toHaveProperty("avatar");
  expect(pkg).not.toHaveProperty("origin");
  for (const rowOnly of ["profile_id", "source", "created_at"]) expect(pkg).not.toHaveProperty(rowOnly);
});


test("with reduced motion the import preview does not run demo timers", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await stubVoice(page);
  const list = await openImport(page);
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(fileOf(CHARACTER));
  const imported = page.getByRole("dialog", { name: "Import a tutor" });
  const preview = imported.locator(".face-svg");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("data-reduced", "");
  await page.waitForTimeout(1700);
  await expect(preview).toHaveAttribute("data-state", "idle");
  await expect(preview).toHaveAttribute("data-mouth", "0");
  await imported.getByRole("button", { name: "Cancel" }).click();
  await expect(imported).toBeHidden();
});

test("a format 2 SVG that breaks the character contract is rejected with its error", async ({ page }) => {
  await stubVoice(page);
  const list = await openImport(page);
  const broken = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
    <g data-mouth-frame="0"/><g data-mouth-frame="1"/>
  </svg>`;
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles(fileOf(broken));
  const err = page.getByRole("dialog");
  await expect(err.getByRole("heading", { name: "This tutor file is not valid" })).toBeVisible();
  await expect(err.getByText(/art\.character: is missing mouth frame 2/)).toBeVisible();
  await expect(list.getByText("No tutors of your own yet.")).toBeHidden(); // covered by the error sheet
});
