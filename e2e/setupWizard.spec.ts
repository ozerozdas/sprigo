// First-device setup: after the first profile, model → voice → microphone in turn, then Learn. Only while no AI is
// set up on the device; Settings keeps the plain sheets.
import { expect, test, type Page } from "./fixtures/test";
import { createProfile, finishAiSetup, openSettings } from "./fixtures/profile";
import AxeBuilder from "@axe-core/playwright";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

async function serious(page: Page) {
  const r = await new AxeBuilder({ page }).exclude(".toast").disableRules(["color-contrast"]).analyze();
  return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id);
}

test("the setup walks model, voice and microphone, then opens Learn", async ({ page }) => {
  await page.goto("/");
  await createProfile(page);
  const sheet = page.getByRole("dialog");
  const next = sheet.getByRole("button", { name: "Next", exact: true });

  await expect(sheet.getByText("Step 1 of 3")).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "AI provider" })).toBeVisible();
  await expect(next).toBeDisabled(); // nothing saved yet
  await expect(sheet.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  expect(await serious(page)).toEqual([]);

  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click(); // back on step 1, not the plain sheet
  await expect(sheet.getByText("Step 1 of 3")).toBeVisible();
  await expect(next).toBeEnabled();
  await next.click();

  await expect(sheet.getByText("Step 2 of 3")).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Text to speech" })).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await next.click();

  await expect(sheet.getByText("Step 3 of 3")).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Speech recognition" })).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await sheet.getByRole("button", { name: "Start learning" }).click();

  await expect(sheet).toBeHidden();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByText("Set up an AI provider")).toHaveCount(0);
});

test("skipping every step still ends on Learn, with the setup banner left there", async ({ page }) => {
  await page.goto("/");
  await createProfile(page);
  const sheet = page.getByRole("dialog");
  for (const n of [1, 2, 3]) {
    await expect(sheet.getByText(`Step ${n} of 3`)).toBeVisible();
    await sheet.getByRole("button", { name: "Skip", exact: true }).click();
  }
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByText("Set up an AI provider").first()).toBeVisible();
});

test("an optional local API key can be saved, restored and cleared", async ({ page }) => {
  await page.goto("/");
  await createProfile(page);
  const sheet = page.getByRole("dialog");
  const key = sheet.getByLabel(/API key/);
  const configure = sheet.getByRole("button", { name: "Ollama settings" });
  const save = sheet.getByRole("button", { name: "Save", exact: true });
  const fixtureKey = "ollama-test-bearer";
  await finishAiSetup(page, { onConfig: async () => {
    await expect(key).toHaveAttribute("type", "password");
    await expect(key).toHaveValue("");
    await key.fill(fixtureKey);
  } });

  await page.reload();
  await openSettings(page, "AI & voice");
  await page.locator("#set-panel .od-row").filter({ has: page.getByText("AI provider", { exact: true }) }).getByRole("button", { name: "Change" }).click();
  await configure.click();
  await expect(key).toHaveValue(fixtureKey);
  await key.fill("");
  await save.click();
  await configure.click();
  await expect(key).toBeEditable();
  await expect(key).toHaveValue("");
});

test("once AI is set up, a reload shows no setup and Settings keeps the plain sheets", async ({ page }) => {
  await page.goto("/");
  await createProfile(page);
  await finishAiSetup(page);
  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByRole("dialog")).toBeHidden();

  await openSettings(page, "AI & voice");
  await page.locator("#set-panel .od-row").filter({ has: page.getByText("Text to speech", { exact: true }) }).getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "Text to speech" })).toBeVisible();
  await expect(sheet.getByText(/Step \d of 3/)).toHaveCount(0);
  await sheet.locator(".sheet-actions").getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toBeHidden();
});
