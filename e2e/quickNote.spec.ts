// Quick note (#272): floating button on every route but Notes, context-aware append, draft persistence and lesson safety.
import { expect, test, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

async function onboard(page: Page) {
  await page.goto("/");
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: /Spanish/ }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

const quickBox = (page: Page) => page.getByRole("dialog", { name: "Quick note" }).getByRole("textbox");

test("a quick note saves to today's journal, appends, keeps its draft and hides on Notes", async ({ page }) => {
  await onboard(page);
  const open = page.getByRole("button", { name: "Quick note" });
  await expect(open).toBeVisible();
  await open.click();
  const panel = page.getByRole("dialog", { name: "Quick note" });
  await expect(panel.getByText("Saving to: Today's journal")).toBeVisible();
  const box = quickBox(page);
  await expect(box).toBeFocused();
  await box.fill("Quick journal thought.");
  // Escape collapses the panel and returns focus to the button without losing the draft.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(open).toBeFocused();

  // The draft survives a route change.
  await page.getByRole("button", { name: "Practice", exact: true }).click();
  await open.click();
  await expect(box).toHaveValue("Quick journal thought.");
  await panel.getByRole("button", { name: "Save note" }).click();
  await expect(panel.getByRole("status")).toHaveText("Saved to Today's journal");
  await expect(box).toHaveValue("");

  // A second note is appended to the same day's entry.
  await box.fill("Second thought.");
  await panel.getByRole("button", { name: "Save note" }).click();
  await expect(panel.getByRole("status")).toHaveText("Saved to Today's journal");
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(open).toBeFocused();

  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Notes & journal" })).toBeVisible();
  await expect(open).toHaveCount(0);
  await expect(page.getByLabel("Today's journal entry")).toHaveValue("Quick journal thought.\n\nSecond thought.");
});

test("during a lesson it saves to the unit note, stays clear of the footer, and Escape only closes the panel", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "Learn", exact: true }).click();
  await page.getByRole("button", { name: /Basic Greetings/ }).click();
  const lesson = page.getByRole("dialog", { name: "Lesson" });
  await expect(lesson.getByRole("heading", { name: "New phrase" })).toBeVisible();

  const open = page.getByRole("button", { name: "Quick note" });
  await expect(open).toBeVisible();
  await expect.poll(async () => {
    const q = await open.boundingBox(), f = await lesson.getByRole("button", { name: "Continue" }).boundingBox();
    return !!q && !!f && q.y + q.height <= f.y + 1;
  }).toBe(true);

  // Keyboard opens the panel without triggering the lesson's Enter shortcut.
  await open.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "Quick note" });
  await expect(panel.getByText("Saving to: Greetings & Introductions")).toBeVisible();
  await expect(lesson.getByRole("heading", { name: "New phrase" })).toBeVisible();
  await quickBox(page).fill("Unit lesson thought.");
  await panel.getByRole("button", { name: "Save note" }).click();
  await expect(panel.getByRole("status")).toHaveText("Saved to Greetings & Introductions");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(lesson).toBeVisible(); // the lesson's own Escape did not fire

  await page.reload();
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page.getByRole("tab", { name: "Unit notes" }).click();
  await expect(page.getByRole("button", { name: /Greetings & Introductions/ })).toContainText("Unit lesson thought.");
});

test("the button sits above the mobile bottom nav and the panel fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  const open = page.getByRole("button", { name: "Quick note" });
  await expect(open).toBeVisible();
  const q = (await open.boundingBox())!, nav = (await page.locator(".bottom-nav").boundingBox())!;
  expect(q.y + q.height).toBeLessThanOrEqual(nav.y + 1);
  await open.click();
  const p = (await page.getByRole("dialog", { name: "Quick note" }).boundingBox())!;
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.x + p.width).toBeLessThanOrEqual(390);
  expect(p.y).toBeGreaterThanOrEqual(0);
});
