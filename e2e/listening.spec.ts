// #47: listening episodes — a longer two-voice episode, background playback, comprehension quiz and the practice queue.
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
    (window as any).__speechPending = () => pending.length;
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
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: /Spanish/ }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await expect(sheet.getByLabel(/Model/)).toHaveValue("mock:latest");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

test("play a longer episode, keep it playing while navigating away, then answer its quiz", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "Practice" }).click();
  // The single listening tile opens a chooser; pick the long episode.
  await page.getByRole("button", { name: /Uninterrupted listening/ }).click();
  const chooser = page.getByRole("dialog", { name: "Uninterrupted listening" });
  await expect(chooser.getByRole("button", { name: /Short conversation · 3 rounds/ })).toBeVisible();
  await chooser.getByRole("button", { name: /Long episode · 3–5 min/ }).click();
  await expect(chooser).toHaveCount(0);

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Un paseo por Sevilla" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Play episode" })).toBeVisible();
  await expect(dialog.getByText("Hola, Luis.")).toHaveCount(0); // transcript hidden by default
  // Four cached parts plus the quiz live under one level+unit key.
  const cached = await page.evaluate(async () => {
    const db = await import("/src/db.ts");
    const [profile] = await db.listProfiles();
    const [enrollment] = await db.listEnrollments(profile!.id);
    return db.getCached<any>(enrollment!.id, "episode:A1:greetings");
  });
  expect(cached.parts).toBe(4);
  expect(cached.lines.length).toBe(16);
  expect(cached.questions.length).toBe(3);

  const rates = () => page.evaluate(() => (window as any).__spokenRates as number[]);
  const pendingSpeech = () => page.evaluate(() => (window as any).__speechPending() as number);
  await dialog.getByRole("button", { name: "Play episode" }).click();
  await expect.poll(async () => (await rates()).length).toBe(1);
  await expect(dialog.getByRole("button", { name: "Pause episode" })).toBeVisible();
  expect(await pendingSpeech()).toBe(1);

  // Speed control: 1.2× restarts the current line at the new rate; transcript toggle reveals the lines.
  await dialog.getByRole("button", { name: "1.2×" }).click();
  await expect.poll(async () => (await rates()).length).toBe(2);
  expect((await rates())[1]).toBe(1.2);
  expect(await pendingSpeech()).toBe(1);
  await dialog.getByRole("button", { name: "Show transcript" }).click();
  await expect(dialog.getByText("Hola, Luis.").first()).toBeVisible();
  await expect(dialog.getByText("Hi, Luis.").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Hide transcript" }).click();
  await expect(dialog.getByText("Hola, Luis.")).toHaveCount(0);

  // Close the episode screen: playback continues and the mini-bar appears on other screens.
  await dialog.getByRole("button", { name: "Close lesson" }).click();
  await expect(dialog).toHaveCount(0);
  const bar = page.getByRole("region", { name: "Listening episode" });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "Pause episode" })).toBeVisible();
  expect(await pendingSpeech()).toBe(1); // the current line was not stopped
  await page.getByRole("button", { name: "Learn" }).click();
  await expect(bar).toBeVisible();
  expect(await pendingSpeech()).toBe(1);

  // Open the episode again from the mini-bar and take the quiz (first answer wrong → practice queue).
  await bar.getByRole("button", { name: /Open episode.*Un paseo por Sevilla/ }).click();
  const again = page.getByRole("dialog");
  await expect(again.getByRole("heading", { name: "Un paseo por Sevilla" })).toBeVisible();
  await expect(again.getByRole("button", { name: "Pause episode" })).toBeVisible();
  await again.getByRole("button", { name: "Start quiz" }).click();
  await expect(again.locator(".fb")).toHaveCount(0);
  expect(await pendingSpeech()).toBe(0); // starting the quiz pauses playback

  await again.locator(".opt", { hasText: /^\d?adiós$/ }).click();
  await again.getByRole("button", { name: "Check" }).click();
  await expect(again.locator(".fb.bad")).toBeVisible();
  await again.getByRole("button", { name: "Continue", exact: true }).click();
  for (let i = 0; i < 2; i++) {
    await again.locator(".opt", { hasText: /^\d?hola$/ }).click();
    await again.getByRole("button", { name: "Check" }).click();
    await expect(again.locator(".fb.good")).toBeVisible();
    await again.getByRole("button", { name: i === 0 ? "Continue" : "Finish" }).click();
  }
  await expect(again.getByText("Episode complete!")).toBeVisible();
  await expect(again.getByText("Hola, Luis.").first()).toBeVisible();
  expect(await pendingSpeech()).toBe(0); // finishing clears the player
  await again.getByRole("button", { name: "Done" }).click();
  await expect(bar).toHaveCount(0);
  await page.getByRole("button", { name: "Practice" }).click();
  await expect(page.locator(".practice-tile", { hasText: "Fix your mistakes" })).toContainText("1 question waiting for you");
});
