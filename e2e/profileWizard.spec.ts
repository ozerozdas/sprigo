// Q2: a new profile is created one question per screen; editing a profile keeps the single form.
import { expect, test, type Page } from "./fixtures/test";
import { createProfile } from "./fixtures/profile";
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

const next = (page: Page) => page.getByRole("button", { name: "Next", exact: true });
const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });

test("each step asks one thing, shows where you are and moves focus to its heading", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Step 1 of 5")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What should we call you?" })).toBeVisible();
  await expect(page.getByLabel("Name")).toBeFocused();
  await expect(page.getByRole("radiogroup", { name: "First course" })).toHaveCount(0);
  await expect(back(page)).toHaveCount(0);
  await expect(next(page)).toBeDisabled();
  expect(await serious(page)).toEqual([]);

  await page.getByLabel("Name").fill("Ada");
  await page.getByLabel("Name").press("Enter"); // Enter moves on like Next
  const titles = ["Your languages", "What do you want to learn?", "Why are you learning?", "Lock your profile?"];
  for (const [i, title] of titles.entries()) {
    if (i > 0) await next(page).click();
    await expect(page.getByText(`Step ${i + 2} of 5`)).toBeVisible();
    await expect(page.getByRole("heading", { name: title })).toBeFocused();
    await expect(page.getByLabel("Name")).toHaveCount(0);
    expect(await serious(page)).toEqual([]);
  }
  await expect(next(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create profile" })).toBeEnabled();
});

test("Back keeps what was entered", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Name").fill("Ada");
  await next(page).click();
  await next(page).click();
  const french = page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: "French", exact: true });
  await french.click();
  await next(page).click();
  const goals = page.getByRole("radiogroup", { name: "Learning goal" });
  await goals.getByRole("radio", { name: "Travel" }).click();
  await next(page).click();

  await back(page).click();
  await expect(goals.getByRole("radio", { name: "Travel" })).toHaveAttribute("aria-checked", "true");
  await back(page).click();
  await expect(french).toBeChecked();
  await back(page).click();
  await back(page).click();
  await expect(page.getByLabel("Name")).toHaveValue("Ada");
  await expect(page.getByText("Step 1 of 5")).toBeVisible();
});

test("a PIN that is not 4 digits keeps Create disabled", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Name").fill("Ada");
  for (let i = 0; i < 4; i++) await next(page).click();
  const pin = page.getByPlaceholder("••••");
  await pin.fill("12");
  await expect(page.getByRole("button", { name: "Create profile" })).toBeDisabled();
  await pin.fill("1234");
  await expect(page.getByRole("button", { name: "Create profile" })).toBeEnabled();
});

test("editing a profile keeps the single form", async ({ page }) => {
  await page.goto("/");
  await createProfile(page);
  const ai = page.getByRole("dialog", { name: "AI provider" });
  await expect(ai).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ai).toBeHidden();
  await page.getByRole("tab", { name: "Profile" }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  const sheet = page.getByRole("dialog", { name: "Edit profile" });
  await expect(sheet.getByLabel("Name")).toHaveValue("Ada");
  await expect(sheet.getByText(/Step \d of/)).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Next", exact: true })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Save", exact: true })).toBeVisible();
});
