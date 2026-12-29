// v1.20: the course pickers show review stamps; the onboarding choice also shows accuracy badges. Course YAML and score data are served as
// per-test fixtures so the bundled courses stay unreviewed and scores stay deterministic.
import { expect, test, type Page } from "./fixtures/test";
import { createProfile } from "./fixtures/profile";
import { readFileSync } from "node:fs";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

async function mockScores(page: Page, scores: unknown[]) {
  await page.route((url) => /\/src\/courseScoresData\.ts$/.test(url.pathname),
    (route) => route.fulfill({ contentType: "application/javascript", body: `export const COURSE_SCORES = ${JSON.stringify(scores)};` }));
}

async function mockReviewedSpanish(page: Page) {
  const es = readFileSync(new URL("../courses/es.yml", import.meta.url), "utf8");
  const reviewed = es.replace("flag: 🇪🇸\n", "flag: 🇪🇸\nreview:\n  native: { by: \"Ada Lovelace\", date: \"2026-12-01\" }\n  tutor: { by: \"Grace Hopper\", date: \"2026-12-02\" }\n");
  await page.route((url) => url.pathname === "/courses/es.yml" && url.search.includes("raw"),
    (route) => route.fulfill({ contentType: "application/javascript", body: `export default ${JSON.stringify(reviewed)};` }));
}

async function onboard(page: Page) {
  await page.goto("/");
  await createProfile(page);
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

test("onboarding course choice shows review stamps and accuracy badges", async ({ page }) => {
  await mockReviewedSpanish(page);
  await mockScores(page, [
    { course: "es", model: "qwen3.5:4b", accuracy: 76, items: 154, steps: 18, date: "2026-12-15", evalVersion: 2 },
  ]);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  const spanish = page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: "Spanish", exact: true });
  const row = page.locator("label.course-option").filter({ has: page.getByRole("radio", { name: "Spanish", exact: true }) });
  const native = row.getByRole("img", { name: /^Native speaker/ });
  const tutor = row.getByRole("img", { name: /^Tutor/ });
  const accuracy = row.getByRole("img", { name: /automatic rule checks/ });
  await expect(native).toContainText("Native speaker");
  await expect(tutor).toContainText("Tutor");
  await expect(accuracy).toHaveText("~76% · qwen3.5:4b");
  await expect(accuracy).toHaveAttribute("title", "76% of 154 sampled exercises with qwen3.5:4b — automatic rule checks, not human grading");
  await expect(spanish).toHaveAccessibleName("Spanish");
  await expect(spanish).toHaveAccessibleDescription(
    "Native speaker — Reviewed by Ada Lovelace on Dec 1, 2026 Tutor — Reviewed by Grace Hopper on Dec 2, 2026 76% of 154 sampled exercises with qwen3.5:4b — automatic rule checks, not human grading",
  );
  await spanish.click();
  await expect(spanish).toBeChecked();
});

test("course radios are one tab stop and ArrowDown changes the selection", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  const picker = page.getByRole("radiogroup", { name: "First course" });
  const radios = picker.getByRole("radio");
  const selected = picker.getByRole("radio", { checked: true });
  await expect(selected).toHaveCount(1);
  await page.getByRole("combobox", { name: /Native language/ }).focus();
  await page.keyboard.press("Tab");
  await expect(selected).toBeFocused();
  const count = await radios.count();
  let before = -1;
  for (let i = 0; i < count; i++) if (await radios.nth(i).isChecked()) before = i;
  expect(before).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("ArrowDown");
  const after = (before + 1) % count;
  await expect(radios.nth(after)).toBeChecked();
  await expect(radios.nth(after)).toBeFocused();
  await expect(radios.nth(before)).not.toBeChecked();
});

test("a reviewed course shows native and tutor badges with reviewer and date", async ({ page }) => {
  await mockReviewedSpanish(page);
  await mockScores(page, []);

  await onboard(page);
  await page.getByRole("button", { name: "Switch course" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "My courses" })).toBeVisible();
  const row = sheet.locator("button", { hasText: "Spanish" });
  const native = row.getByRole("img", { name: /^Native speaker/ });
  const tutor = row.getByRole("img", { name: /^Tutor/ });
  await expect(native).toBeVisible();
  await expect(tutor).toBeVisible();
  await expect(native).toHaveAttribute("title", "Reviewed by Ada Lovelace on Dec 1, 2026");
  await expect(tutor).toHaveAttribute("title", "Reviewed by Grace Hopper on Dec 2, 2026");
  await expect(native).toContainText("Native speaker");
  await expect(tutor).toContainText("Tutor");

  // Courses without review stamps get no review badge; unmeasured courses get no accuracy chip either.
  const french = sheet.locator("button", { hasText: "French" });
  await expect(french.getByRole("img")).toHaveCount(0);
});

test("the course sheet shows review stamps only, never the accuracy chip", async ({ page }) => {
  await mockScores(page, [
    { course: "ro", model: "qwen3.5:4b", accuracy: 82, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
    { course: "ro", model: "mock:latest", accuracy: 71, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
  ]);

  await onboard(page); // saves mock:latest, which has a score here too
  await page.getByRole("button", { name: "Switch course" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "My courses" })).toBeVisible();
  await expect(sheet.getByRole("img", { name: /automatic rule checks/ })).toHaveCount(0);
  await expect(sheet.locator("button", { hasText: "Romanian" }).getByRole("img")).toHaveCount(0);
});

test("the info icon lists measured models best first; unmeasured courses have no icon", async ({ page }) => {
  await mockScores(page, [
    { course: "ro", model: "qwen3:8b", accuracy: 79, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
    { course: "ro", model: "qwen3.5:4b", accuracy: 86, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
  ]);
  await onboard(page);
  await page.getByRole("button", { name: "Switch course" }).click();
  const sheet = page.getByRole("dialog");
  const info = sheet.getByRole("button", { name: "Models for this course — Romanian" });
  await info.click();
  await expect(info).toHaveAttribute("aria-expanded", "true");
  const pop = sheet.getByRole("tooltip");
  await expect(pop).toBeVisible();
  await expect(pop.locator("li")).toHaveText([/qwen3\.5:4b\s*Best\s*86%/, /qwen3:8b\s*79%/]);
  await expect(sheet.getByRole("button", { name: /Models for this course — French/ })).toHaveCount(0);
});
