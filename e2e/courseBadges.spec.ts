// v1.20: the course picker shows review stamps and accuracy badges. Course YAML and score data are served as
// per-test fixtures so the bundled courses stay unreviewed and scores stay deterministic.
import { expect, test, type Page } from "./fixtures/test";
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

test("an unmeasured configured model falls back to the recommended model's sampled score", async ({ page }) => {
  const scores = [
    { course: "ro", model: "qwen3.5:4b", accuracy: 82, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
    { course: "ro", model: "qwen3:8b", accuracy: 90, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
    // A stale row and a too-small sample must not be shown.
    { course: "ro", model: "qwen3.5:4b-mlx", accuracy: 10, items: 33, steps: 3, date: "2026-12-16", evalVersion: 0 },
    { course: "de", model: "qwen3.5:4b", accuracy: 99, items: 12, steps: 1, date: "2026-12-15", evalVersion: 2 },
  ];
  await mockScores(page, scores);

  await onboard(page); // saves mock:latest, which has no score here
  await page.getByRole("button", { name: "Switch course" }).click();
  const sheet = page.getByRole("dialog");
  const ro = sheet.locator("button", { hasText: "Romanian" });
  const chip = ro.getByRole("img", { name: /automatic rule checks/ });
  const detail = "82% of 33 sampled exercises with qwen3.5:4b — automatic rule checks, not human grading";
  await expect(chip).toHaveText("~82% · qwen3.5:4b");
  await expect(chip).toHaveAttribute("title", detail);
  await expect(chip).toHaveAttribute("aria-label", detail);

  const german = sheet.locator("button", { hasText: "German" });
  await expect(german.getByRole("img")).toHaveCount(0);
  const french = sheet.locator("button", { hasText: "French" });
  await expect(french.getByRole("img")).toHaveCount(0);
});

test("the configured model's score is preferred over the recommended model's", async ({ page }) => {
  const scores = [
    { course: "ro", model: "mock:latest", accuracy: 71, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
    { course: "ro", model: "qwen3.5:4b", accuracy: 82, items: 33, steps: 3, date: "2026-12-15", evalVersion: 2 },
  ];
  await mockScores(page, scores);

  await onboard(page); // saves mock:latest
  await page.getByRole("button", { name: "Switch course" }).click();
  const sheet = page.getByRole("dialog");
  const chip = sheet.locator("button", { hasText: "Romanian" }).getByRole("img", { name: /automatic rule checks/ });
  await expect(chip).toHaveText("~71%");
  await expect(chip).toHaveAttribute("title", "71% of 33 sampled exercises with mock:latest — automatic rule checks, not human grading");
});
