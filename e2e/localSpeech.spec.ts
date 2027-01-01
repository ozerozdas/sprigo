import { expect, test } from "./fixtures/test";
import { createProfile, finishAiSetup, openSettings } from "./fixtures/profile";
import { mockOllama } from "./mockAi";
import { wav16 } from "../src/wav";

test("assigns and previews local voices independently for each course language", async ({ page }) => {
  await mockOllama(page);
  const server = "http://localhost:8899";
  const fallbackLine = "Probemos otra voz.";
  const attempts: string[] = [];
  await page.addInitScript(() => {
    const audio = window as Window & { playbackStarts: number };
    audio.playbackStarts = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      audio.playbackStarts++;
      return start.apply(this, args);
    };
  });
  const playbackStarts = () => page.evaluate(() => (window as Window & { playbackStarts: number }).playbackStarts);
  await page.route(`${server}/v1/audio/voices`, (route) => route.fulfill({
    json: { voices: [
      { id: "ef_dora", name: "Dora" }, { id: "ef_ines", name: "Inés" },
      { id: "em_alex", name: "Alex" }, { id: "ff_siwis", name: "Siwis" },
    ] },
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization" },
  }));
  await page.route(`${server}/v1/audio/speech`, (route) => {
    const request = route.request().postDataJSON() as { input?: string; voice?: string } | null;
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type" };
    if (request?.input === fallbackLine && request.voice) {
      attempts.push(request.voice);
      if (request.voice === "ef_dora") return route.fulfill({ status: 400, body: "Voice unavailable", headers });
    }
    return route.fulfill({ contentType: "audio/wav", body: Buffer.from(wav16(new Float32Array(1600))), headers });
  });
  await page.goto("/");
  await createProfile(page);
  await finishAiSetup(page);
  await openSettings(page, "AI & voice");
  const panel = page.locator("#set-panel");
  const changeTts = () => panel.locator(".od-row").filter({ has: page.getByText("Text to speech", { exact: true }) }).getByRole("button", { name: "Change" }).click();
  await changeTts();
  const sheet = page.getByRole("dialog");
  const save = sheet.getByRole("button", { name: "Save", exact: true });
  const closeTts = sheet.getByRole("button", { name: "Close", exact: true }).and(sheet.locator(".sheet-actions button"));
  const assign = sheet.getByRole("button", { name: "Assign Voices" });
  await sheet.getByRole("button", { name: "Local speech server settings" }).click();
  await expect(sheet.getByLabel("Default female voice")).toHaveCount(0);
  await sheet.getByLabel("Server address").fill(server);
  const firstSample = () => page.waitForRequest((request) => request.url() === `${server}/v1/audio/speech` && request.method() === "POST");
  const testConnection = firstSample();
  const beforeTest = await playbackStarts();
  await sheet.getByRole("button", { name: "Test connection" }).click();
  expect((await testConnection).postDataJSON()).toMatchObject({ voice: "af_heart" });
  await expect(sheet.getByText("Connection OK")).toBeVisible();
  expect(await playbackStarts()).toBe(beforeTest);
  await save.click();
  await expect(closeTts).toBeVisible();
  await assign.click();
  await expect(sheet.getByRole("heading", { name: "Spanish Voices" })).toBeVisible();
  const mia = sheet.getByLabel("Mia", { exact: true });
  const voices = sheet.getByRole("combobox", { name: "Browse voices for Mia", exact: true });
  await expect(voices.locator('option[value="ef_dora"]')).toHaveCount(1);
  await expect(voices.locator('option[value="ef_dora"]')).toHaveText(/\[Female\]$/);
  await expect(voices.locator('option[value="em_alex"]')).toHaveText(/\[Male\]$/);
  await expect(voices.locator('option[value="ff_siwis"]')).toHaveCount(0);
  await voices.selectOption("ef_dora");
  await expect(mia).toHaveValue("ef_dora");
  await expect(voices).toHaveValue("ef_dora");
  await expect(voices.locator('option[value="ef_ines"]')).toHaveCount(1);
  await voices.selectOption("em_alex");
  await expect(mia).toHaveValue("em_alex");
  await expect(mia).toHaveAccessibleDescription("[Male]");
  await mia.fill("ef_dora");
  const sample = firstSample();
  const preview = sheet.getByRole("button", { name: /preview.*Mia/i });
  await preview.click();
  expect((await sample).postDataJSON()).toMatchObject({ voice: "ef_dora" });
  await expect(preview).toHaveAttribute("aria-busy", "false");
  expect(await playbackStarts()).toBeGreaterThan(beforeTest);
  await save.click();
  await sheet.getByRole("radio", { name: /System voice/ }).click();
  await sheet.getByRole("radio", { name: /Local speech server/ }).click();
  await assign.click();
  await expect(mia).toHaveValue("ef_dora");
  await sheet.getByRole("button", { name: "Cancel", exact: true }).click();
  await closeTts.click();

  await page.evaluate(async (line) => {
    const modulePath = "/src/tts.ts";
    const { speak } = await import(modulePath);
    await speak(line, "es", { gender: "f", characterId: "mia" });
  }, fallbackLine);
  expect(attempts).toEqual(["ef_dora", "af_heart"]);

  const switchCourse = async (language: string) => {
    await page.getByRole("tab", { name: "Profile" }).click();
    await panel.getByRole("button", { name: "Change", exact: true }).click();
    await sheet.locator("button.course-card").filter({ hasText: language }).click();
    if (language === "French") await sheet.getByRole("button", { name: "Start", exact: true }).click();
    await expect(sheet).toBeHidden();
    await page.getByRole("tab", { name: "AI & voice" }).click();
    await changeTts();
    await assign.click();
    await expect(sheet.getByRole("heading", { name: `${language} Voices` })).toBeVisible();
  };
  await switchCourse("French");
  await expect(mia).toHaveValue("");
  await mia.fill("manual-french-id");
  await save.click();
  await closeTts.click();
  await switchCourse("Spanish");
  await expect(mia).toHaveValue("ef_dora");
});

test("confirms a Piper download with a size and skips confirmation for a cached voice", async ({ page }) => {
  await mockOllama(page);
  const id = "es_ES-sharvard-medium";
  const resource = new RegExp(`piper-voices/resolve/main/.+/${id}\\.onnx(?:\\.json)?$`);
  const downloads: string[] = [];
  await page.route(resource, (route) => {
    const url = route.request().url();
    const headers = { "Access-Control-Allow-Origin": "*" };
    if (route.request().method() === "HEAD") return route.fulfill({
      status: 200, headers: { ...headers, "Content-Length": url.endsWith(".json") ? "5000" : "45000000" },
    });
    downloads.push(url);
    return route.fulfill({ status: 200, body: "test fixture", headers: { ...headers, "Content-Length": "12" } });
  });
  await page.goto("/");
  await createProfile(page);
  await finishAiSetup(page);
  await openSettings(page, "AI & voice");
  await page.locator("#set-panel .od-row").filter({ has: page.getByText("Text to speech", { exact: true }) }).getByRole("button", { name: "Change" }).click();

  const sheet = page.getByRole("dialog");
  await sheet.getByRole("radio", { name: /Piper/ }).click();
  await sheet.getByRole("button", { name: "Assign Voices" }).click();
  const mia = sheet.getByLabel("Mia", { exact: true });
  const voices = sheet.getByRole("combobox", { name: "Browse voices for Mia", exact: true });
  expect(downloads).toHaveLength(0);

  await voices.selectOption(id);
  const confirmation = sheet.getByRole("heading", { name: new RegExp(`Download.*${id}.*45.*MB`, "i") });
  await expect(confirmation).toBeVisible();
  expect(downloads).toHaveLength(0);
  await sheet.getByRole("button", { name: "No", exact: true }).click();
  await expect(mia).toHaveValue("");
  expect(downloads).toHaveLength(0);

  await voices.selectOption(id);
  await expect(confirmation).toBeVisible();
  await sheet.getByRole("button", { name: "Yes", exact: true }).click();
  await expect(mia).toHaveValue(id);
  expect(downloads).toHaveLength(2);
  const female = sheet.getByLabel("Default female voice", { exact: true });
  await female.fill(id);
  await expect(confirmation).toHaveCount(0);
  await expect(female).toHaveValue(id);
  expect(downloads).toHaveLength(2);
});

test("a timed-out tutor worker cannot feed late audio into the default voice's retry", async ({ page }) => {
  await mockOllama(page);
  await page.addInitScript(() => {
    const global = window as Window & { speechTrace?: string[] };
    const trace = global.speechTrace = [];
    const timeout = window.setTimeout.bind(window);
    window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      timeout(handler, delay === 30_000 ? 25 : delay, ...args)) as typeof window.setTimeout;
    const WorkerImpl = window.Worker;
    window.Worker = new Proxy(WorkerImpl, {
      construct(target, args) {
        if (!String(args[0]).includes("kokoro.worker")) return Reflect.construct(target, args);
        let oldId = 0;
        const fake = {
          onmessage: null as ((event: { data: unknown }) => void) | null,
          postMessage(message: { type: string; id: number; voice: string }) {
            const emit = (data: unknown) => fake.onmessage?.({ data });
            const audio = { audio: new Float32Array(160), rate: 16_000 };
            if (message.type === "load") queueMicrotask(() => emit({ type: "ready" }));
            if (message.type !== "speak") return;
            trace.push(message.voice);
            if (!oldId) { oldId = message.id; return; }
            queueMicrotask(() => {
              trace.push("stale chunk");
              emit({ type: "chunk", id: oldId, ...audio });
              emit({ type: "end", id: oldId });
              trace.push("default chunk");
              emit({ type: "chunk", id: message.id, ...audio });
              emit({ type: "end", id: message.id });
            });
          },
        };
        return fake;
      },
    });
  });
  await page.goto("/");
  await createProfile(page);
  await finishAiSetup(page);
  const trace = await page.evaluate(async () => {
    const dbPath = "/src/db.ts", speechPath = "/src/tts.ts";
    const { setSetting } = await import(dbPath);
    const { speak } = await import(speechPath);
    const global = window as Window & { speechTrace: string[] };
    await setSetting("tts", "kokoro");
    await setSetting("tts.voices.kokoro.en", JSON.stringify({
      femaleVoice: { name: "af_heart" }, characterVoices: { mia: { name: "af_bella" } },
    }));
    await speak("Hello.", "en", { gender: "f", characterId: "mia" }, () => global.speechTrace.push("started"));
    return global.speechTrace;
  });
  expect(trace).toEqual(["af_bella", "af_heart", "stale chunk", "default chunk", "started"]);
});
