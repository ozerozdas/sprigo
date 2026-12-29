// Developer mode (#232, step 3): seven taps on the version label unlock it, the log browser itself lives on the
// desktop. The e2e build is the web one, so the switch is unlocked and stored but never shown.
import { expect, test, type Page } from "./fixtures/test";
import { createProfile } from "./fixtures/profile";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  // Mid-year, outside the Year in Review window, as in app.spec: no deck over Settings.
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

/** First run: create a profile learning Spanish and save the (mocked) local Ollama model; ends on Settings. */
async function onboard(page: Page) {
  await page.goto("/");
  await createProfile(page);

  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await expect(sheet.getByLabel(/Model/)).toHaveValue("mock:latest");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByRole("radio", { name: /Ollama/ })).toHaveAttribute("aria-checked", "true");
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

test("seven taps on the version label unlock developer mode; the switch stays a desktop thing", async ({ page }) => {
  await onboard(page);
  await page.getByRole("tab", { name: "Profile" }).click(); // the version row lives on the profile tab
  const version = page.getByRole("button", { name: /^Sprigo / }); // the label is a button now, named by its text
  await expect(version).toBeVisible();
  await expect(version).toHaveAccessibleName("Sprigo dev"); // the web build has no Tauri version to read

  for (let i = 1; i <= 6; i++) {
    await version.click(); // six taps do nothing yet
    await expect(page.getByText("Developer mode unlocked")).toBeHidden();
  }
  await version.click(); // the seventh opens the door
  await expect(page.getByText("Developer mode unlocked")).toBeVisible();

  // Unlocked, but this build writes no logs, so the row and its log icon are not there.
  await expect(page.getByRole("switch", { name: "Developer mode" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open the logs" })).toHaveCount(0);
});

test("the unlock is kept across a reload, without a second toast", async ({ page }) => {
  await onboard(page);
  await page.getByRole("tab", { name: "Profile" }).click();
  const version = page.getByRole("button", { name: /^Sprigo / });
  for (let i = 0; i < 7; i++) await version.click();
  await expect(page.getByText("Developer mode unlocked")).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.getByRole("tab", { name: "Profile" }).click();
  const again = page.getByRole("button", { name: /^Sprigo / });
  await again.click(); // already unlocked: no toast, no switch to show on the web
  await expect(page.getByText("Developer mode unlocked")).toBeHidden();
  await expect(page.getByRole("switch", { name: "Developer mode" })).toHaveCount(0);
});
