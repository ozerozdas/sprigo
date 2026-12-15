// #227: listening practice — a two-voice dialogue, playback controls, comprehension quiz and the practice queue.
import { expect, test, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  // Mid-year, outside the Year in Review window, so the deck never opens over the profile.
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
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

  // Playback controls: play the whole dialogue, slow it down and replay a single line.
  await dialog.getByRole("button", { name: "Play dialogue" }).click();
  await dialog.getByRole("button", { name: /Slower/ }).click();
  await expect(dialog.getByRole("button", { name: /Slower/ })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Replay line 1" }).click();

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

  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".practice-tile", { hasText: "Fix your mistakes" })).toContainText("1 question waiting for you");
});
