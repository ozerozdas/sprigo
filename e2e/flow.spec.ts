// #280: uninterrupted listening — rounds at normal and chosen speed, idea-based grading, reveal with missed ideas and word lookup.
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

const rates = (page: Page) => page.evaluate(() => (window as any).__spokenRates as number[]);
const finishSpeech = (page: Page) => page.evaluate(() => (window as any).__finishSpeech());

/** Plays a 4-line conversation to the end, releasing one line after another. */
async function hearAll(page: Page, start: number) {
  for (let i = 0; i < 4; i++) {
    await expect.poll(async () => (await rates(page)).length).toBe(start + i + 1);
    await finishSpeech(page);
  }
}

test("listen in three rounds, see the idea score, and add a missed word from the reveal", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "Practice" }).click();
  // One listening tile opens a chooser with both kinds: the short conversation in rounds and the long episode.
  await page.getByRole("button", { name: /Uninterrupted listening/ }).click();
  const chooser = page.getByRole("dialog", { name: "Uninterrupted listening" });
  await expect(chooser.getByRole("button", { name: /Short conversation · 3 rounds/ })).toBeVisible();
  await expect(chooser.getByRole("button", { name: /Long episode · 3–5 min/ })).toBeVisible();
  await chooser.getByRole("button", { name: /Short conversation · 3 rounds/ }).click();
  await expect(chooser).toHaveCount(0);

  const dialog = page.getByRole("dialog", { name: "En el mercado" });
  await expect(dialog.getByRole("heading", { name: "En el mercado" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Play conversation" })).toBeVisible();
  await expect(dialog.getByText("Hola, Luis.")).toHaveCount(0); // transcript hidden through all rounds

  // The cache key carries the learner's current unit, and lives under the enrollment (course scoping).
  const cached = await page.evaluate(async () => {
    const db = await import("/src/db.ts");
    const [profile] = await db.listProfiles();
    const [enrollment] = await db.listEnrollments(profile!.id);
    return {
      scoped: !!(await db.getCached(enrollment!.id, "flow:A1:greetings")),
      unscoped: await db.getCached(enrollment!.id, "flow:A1"),
    };
  });
  expect(cached).toEqual({ scoped: true, unscoped: null });

  // Round 1: play once at normal speed, write what was understood, grade the notes.
  await dialog.getByRole("button", { name: "Play conversation" }).click();
  await hearAll(page, 0);
  expect((await rates(page)).slice(0, 4)).toEqual([1, 1, 1, 1]); // the learner's voice speed setting (1 by default)
  await expect(dialog.getByRole("button", { name: "Listened" })).toBeDisabled();
  await dialog.getByLabel("What did you understand?").fill("Ana pide un café.");
  await dialog.getByRole("button", { name: "Check my notes" }).click();
  await expect(dialog.getByRole("heading", { name: "Round 2" })).toBeVisible();
  await expect(dialog.getByText("Round 1: 1 / 3")).toBeVisible();

  // Round 2: slow it down, replay, add new notes, grade the accumulated text.
  await dialog.getByRole("button", { name: "0.7×" }).click();
  await expect(dialog.getByRole("button", { name: "0.7×" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Play conversation" }).click();
  await hearAll(page, 4);
  expect((await rates(page)).slice(4)).toEqual([0.7, 0.7, 0.7, 0.7]);
  await dialog.getByLabel("What else did you catch?").fill("Ana saluda a Luis.");
  await dialog.getByRole("button", { name: "Check my notes" }).click();
  await expect(dialog.getByRole("heading", { name: "Final round" })).toBeVisible();
  await expect(dialog.getByText("Round 1: 1 / 3 → Final: 1 / 3")).toBeVisible();

  // Final round: listen once more at normal speed, whatever speed round 2 used.
  await dialog.getByRole("button", { name: "Play conversation" }).click();
  await hearAll(page, 8);
  expect((await rates(page)).slice(8)).toEqual([1, 1, 1, 1]);
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();

  // Reveal: full transcript, the two missed ideas, and a word added from a "didn't know the word" idea.
  await expect(dialog.getByText("Hola, Luis.")).toBeVisible();
  await expect(dialog.getByText("Hi, Luis.")).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Ideas you missed" })).toBeVisible();
  const missed = dialog.locator(".flow-missed");
  await expect(missed).toHaveCount(2); // ideas 2 and 3 were not caught
  await missed.first().getByRole("button", { name: "Couldn't hear it" }).click();
  await expect(missed.first().getByRole("button", { name: "Couldn't hear it" })).toHaveAttribute("aria-pressed", "true");
  await missed.first().getByRole("button", { name: "Didn't know a word" }).click();
  await missed.first().locator(".tap-word", { hasText: "trabaja" }).click();
  const card = page.locator(".word-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText("hablar");
  await card.getByRole("button", { name: "Add to my words" }).click();
  await expect(page.locator(".toast")).toContainText("Added to My words");
  await dialog.getByRole("heading", { name: "Ideas you missed" }).click(); // light-dismiss the word card
  await expect(card).toHaveCount(0);

  // Finish records the session and shows the result.
  await dialog.getByRole("button", { name: "Finish" }).click();
  await expect(dialog.getByText("Listening complete!")).toBeVisible();
  await expect(dialog.getByText("Hola, Luis.")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);

  // The tapped word is in My words.
  await page.getByRole("tab", { name: "My words" }).click();
  await expect(page.locator(".word-chip", { hasText: "hablar" })).toBeVisible();
});

test("checking notes stops audio mid-play and the final round plays at the default speed", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "Practice" }).click();
  await page.getByRole("button", { name: /Uninterrupted listening/ }).click();
  await page.getByRole("dialog", { name: "Uninterrupted listening" }).getByRole("button", { name: /Short conversation · 3 rounds/ }).click();
  const dialog = page.getByRole("dialog", { name: "En el mercado" });
  const pending = () => page.evaluate(() => (window as any).__speechPending() as number);

  // Round 1: check notes while the conversation is still playing; playback stops and no further line is spoken.
  await dialog.getByRole("button", { name: "Play conversation" }).click();
  await expect.poll(async () => (await rates(page)).length).toBe(1);
  expect(await pending()).toBe(1);
  await dialog.getByLabel("What did you understand?").fill("Ana pide un café.");
  await dialog.getByRole("button", { name: "Check my notes" }).click();
  await expect(dialog.getByRole("heading", { name: "Round 2" })).toBeVisible();
  expect(await pending()).toBe(0);
  await finishSpeech(page); // a line still hanging from round 1 must not carry the conversation on
  await page.waitForTimeout(150);
  expect(await rates(page)).toHaveLength(1);

  // Round 2: checking notes mid-play also stops audio.
  await dialog.getByRole("button", { name: "Play conversation" }).click();
  await expect.poll(async () => (await rates(page)).length).toBe(2);
  await dialog.getByRole("button", { name: "Check my notes" }).click();
  await expect(dialog.getByRole("heading", { name: "Final round" })).toBeVisible();
  expect(await pending()).toBe(0);
  await finishSpeech(page);
  await page.waitForTimeout(150);
  expect(await rates(page)).toHaveLength(2);

  // Final round: Continue waits for the play-through; playback uses the learner's speed setting (1 by default).
  const cont = dialog.getByRole("button", { name: "Continue", exact: true });
  await expect(cont).toBeDisabled();
  await dialog.getByRole("button", { name: "Play conversation" }).click();
  await hearAll(page, 2);
  expect((await rates(page)).slice(2)).toEqual([1, 1, 1, 1]);
  await expect(dialog.getByRole("button", { name: "Listened" })).toBeDisabled();
  await expect(cont).toBeEnabled();
  await cont.click();
  await expect(dialog.getByText("Hola, Luis.")).toBeVisible();
});
