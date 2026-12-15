// v1.20: the course picker shows review stamps and accuracy badges. The Spanish course file is served with review
// stamps for this test only, so the bundled courses stay unreviewed until a real review happens.
import { expect, test, type Page } from "./fixtures/test";
import { readFileSync } from "node:fs";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

async function onboard(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill("Ada");
  await page.getByLabel("First course").selectOption("es");
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

test("a reviewed course shows native and tutor badges with reviewer and date", async ({ page }) => {
  const es = readFileSync(new URL("../courses/es.yml", import.meta.url), "utf8");
  const reviewed = es.replace("flag: 🇪🇸\n", "flag: 🇪🇸\nreview:\n  native: { by: \"Ada Lovelace\", date: \"2026-12-01\" }\n  tutor: { by: \"Grace Hopper\", date: \"2026-12-02\" }\n");
  await page.route((url) => url.pathname === "/courses/es.yml" && url.search.includes("raw"),
    (route) => route.fulfill({ contentType: "application/javascript", body: `export default ${JSON.stringify(reviewed)};` }));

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

test("a measured course shows an accuracy chip with per-model scores and the automatic-checks note", async ({ page }) => {
  // Serve fixed score data for this test only; the bundled file may still be empty before `pnpm course-scores` runs.
  const scores = [
    { course: "ro", model: "qwen3:8b", accuracy: 62, items: 10, date: "2026-12-15", evalVersion: 1 },
    { course: "ro", model: "gemma4:e2b-mlx", accuracy: 80, items: 10, date: "2026-12-15", evalVersion: 1 },
  ];
  await page.route((url) => /\/src\/courseScoresData\.ts$/.test(url.pathname),
    (route) => route.fulfill({ contentType: "application/javascript", body: `export const COURSE_SCORES = ${JSON.stringify(scores)};` }));

  await onboard(page);
  await page.getByRole("button", { name: "Switch course" }).click();
  const sheet = page.getByRole("dialog");
  const ro = sheet.locator("button", { hasText: "Romanian" });
  const chip = ro.getByRole("img", { name: /Automatic rule checks/ });
  await expect(chip).toContainText("~80%");
  await expect(chip).toHaveAttribute("title", "Automatic rule checks, not human grading\ngemma4:e2b-mlx: 80%\nqwen3:8b: 62%");
  await expect(chip).toHaveAttribute("aria-label", "~80% — Automatic rule checks, not human grading. gemma4:e2b-mlx: 80%; qwen3:8b: 62%");

  // A course without score data shows no accuracy chip (or any badge when also unreviewed).
  const french = sheet.locator("button", { hasText: "French" });
  await expect(french.getByRole("img")).toHaveCount(0);
});
