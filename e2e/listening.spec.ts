// #227: listening practice — a two-voice dialogue, playback controls, comprehension quiz and the practice queue.
import { expect, test, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  // Mid-year, outside the Year in Review window, so the deck never opens over the profile.
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
  // Deterministic system voices that record each utterance's rate and end only when the test releases them.
  await page.addInitScript(() => {
    const rates: number[] = [];
    const pending: (() => void)[] = [];
    (window as any).__spokenRates = rates;
    (window as any).__finishSpeech = () => pending.shift()?.();
    class FakeUtterance {
      text: string; lang = ""; rate = 1; pitch = 1; volume = 1; voice: unknown = null;
      onstart: (() => void) | null = null; onend: (() => void) | null = null; onerror: (() => void) | null = null;
      constructor(text = "") { this.text = text; }
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: FakeUtterance });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => [{ name: "Samantha", lang: "en-US" }],
        speak: (u: FakeUtterance) => {
          if (!u.text.trim()) return; // the silent iOS warm-up utterance (#74/audioUnlock) is not a line
          rates.push(u.rate);
          setTimeout(() => u.onstart?.(), 0);
          pending.push(() => u.onend?.());
        },
        cancel: () => { pending.length = 0; },
        addEventListener: () => {},
        removeEventListener: () => {},
        speaking: false,
      },
    });
  });
});

/** First run: create a profile learning Spanish, then save the (mocked) local Ollama model. */
async function onboard(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill("Ada");
  await page.getByLabel("First course").selectOption("es");
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await expect(sheet.getByLabel(/Model/)).toHaveValue("mock:latest");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

test("play a dialogue and answer the quiz; a wrong answer joins the practice queue", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "Practice" }).click();
  await page.getByRole("button", { name: /Dialogue listening/ }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Play dialogue" })).toBeVisible();
  await expect(dialog.getByText("Hola, Luis.")).toHaveCount(0); // transcript is hidden before answering
  // The cache key carries the learner's current unit, and lives under the enrollment (course scoping).
  const cached = await page.evaluate(async () => {
    const db = await import("/src/db.ts");
    const [profile] = await db.listProfiles();
    const [enrollment] = await db.listEnrollments(profile!.id);
    return {
      scoped: !!(await db.getCached(enrollment!.id, "listen:A1:greetings")),
      unscoped: await db.getCached(enrollment!.id, "listen:A1"),
    };
  });
  expect(cached).toEqual({ scoped: true, unscoped: null });

  // Playback controls: play the whole dialogue, slow it mid-playback and replay a single line.
  const rates = () => page.evaluate(() => (window as any).__spokenRates as number[]);
  const finishSpeech = () => page.evaluate(() => (window as any).__finishSpeech());
  await dialog.getByRole("button", { name: "Play dialogue" }).click();
  await expect.poll(async () => (await rates()).length).toBe(1);
  await dialog.getByRole("button", { name: /Slower/ }).click();
  await expect(dialog.getByRole("button", { name: /Slower/ })).toHaveAttribute("aria-pressed", "true");
  await finishSpeech();
  await expect.poll(async () => (await rates()).length).toBe(2);
  const spoken = await rates();
  expect(spoken[0]).toBe(1);
  expect(spoken[1]).toBe(0.7); // the next line reads the toggle, not the rate captured when Play started
  await dialog.getByRole("button", { name: "Replay line 1" }).click();
  await expect.poll(async () => (await rates()).length).toBe(3);
  expect((await rates())[2]).toBe(0.7); // a replayed line uses the current slow setting

  await dialog.getByRole("button", { name: "Start quiz" }).click();
  // First question answered wrong: it goes to Practice → Fix your mistakes.
  await dialog.locator(".opt", { hasText: /^\d?adiós$/ }).click();
  await dialog.getByRole("button", { name: "Check" }).click();
  await expect(dialog.locator(".fb.bad")).toBeVisible();
  await expect(dialog.getByText("Hola, Luis.")).toHaveCount(0); // still no transcript mid-quiz
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();

  // The next two are right; after the last answer the transcript is revealed.
  for (let i = 0; i < 2; i++) {
    await dialog.locator(".opt", { hasText: /^\d?hola$/ }).click();
    await dialog.getByRole("button", { name: "Check" }).click();
    await expect(dialog.locator(".fb.good")).toBeVisible();
    await dialog.getByRole("button", { name: i === 0 ? "Continue" : "Finish" }).click();
  }
  await expect(dialog.getByText("Listening complete!")).toBeVisible();
  await expect(dialog.getByText("Hola, Luis.")).toBeVisible();
  await expect(dialog.getByText("Hi, Luis.")).toBeVisible();
  // After reveal the line's own text is its accessible name; the replay label is gone.
  await expect(dialog.getByRole("button", { name: /Hola, Luis\./ })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Replay line 1" })).toHaveCount(0);

  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".practice-tile", { hasText: "Fix your mistakes" })).toContainText("1 question waiting for you");
});
