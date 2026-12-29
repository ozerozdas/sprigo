// Speaking level (#224): scored turns become an estimated CEFR band on the progress screen, and a profile without
// enough turns is asked to talk a little more. Turns are seeded through the app's own db module, as mic.spec.ts
// imports src/stt.ts, so the test exercises the real query rather than a fixture.
import { expect, test, type Page } from "./fixtures/test";
import { createProfile } from "./fixtures/profile";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  // Mid-year, outside the Year in Review window, so the deck never opens over the profile.
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

/** First run: create a profile learning Spanish (or another course), then save the (mocked) local Ollama model. */
async function onboard(page: Page, course = "es") {
  await page.goto("/");
  const courseName = new Intl.DisplayNames(["en"], { type: "language" }).of(course) ?? course;
  await createProfile(page, { course: courseName, exactCourse: true });
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

/** Twenty scored turns built from four clean B1 Spanish sentences (~23–30 complexity points). */
async function seedTurns(page: Page) {
  await page.evaluate(async () => {
    const db = await import("/src/db.ts");
    const [profile] = await db.listProfiles();
    const [enrollment] = await db.listEnrollments(profile!.id);
    const sentences = [
      "Aunque era tarde, decidimos continuar.",
      "Ella sugirió tomar el tren en lugar de conducir.",
      "Ninguna de las respuestas me parece correcta.",
      "Se espera que la empresa anuncie los resultados mañana.",
    ];
    let turn = 0;
    // Repeated five times each: the estimate needs 15 turns, and repeats keep the window's spread small.
    for (let round = 0; round < 5; round++) for (const text of sentences) {
      await db.saveTurnScore({
        profileId: profile!.id, enrollmentId: enrollment!.id, source: "chat", talkId: "cefr-e2e",
        turnIndex: turn++, character: null, text,
        score: { grammar: 95, vocab: 95, fluency: 95, corrected: "", note: "" },
      });
    }
  });
}

const openProfile = async (page: Page) => {
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Progress" })).toBeVisible();
};

test("a fresh profile is asked to talk a bit more before any level is shown", async ({ page }) => {
  await onboard(page);
  await openProfile(page);

  const card = page.locator(".profile-cards figure", { hasText: "Speaking level" });
  await expect(card).toContainText("Talk a bit more");
  await expect(card).toContainText("15 scored sentences");
  await expect(card.locator(".level-band")).toHaveCount(0);
});

test("twenty B1 turns show a B1 estimate and a one-step course suggestion", async ({ page }) => {
  await onboard(page);
  await seedTurns(page);
  // The seeding import can be a separate module instance from the app's; a reload reads the stored database back.
  await page.reload();
  await openProfile(page);

  const card = page.locator(".profile-cards figure", { hasText: "Speaking level" });
  await expect(card).toContainText("Estimated from your last 20 scored sentences");
  await expect(card.locator(".level-band")).toHaveText("B1");
  await expect(card).toContainText("Fair estimate");

  // The course is A1 and both halves of the window are B1: the suggestion steps one band, to A2.
  await expect(card).toContainText("Your speaking looks like B1");
  await expect(card).toContainText("the A2 course may fit better");
  await card.getByRole("button", { name: "Not now" }).click();
  await expect(card).not.toContainText("the A2 course may fit better");
  await expect(card.locator(".level-band")).toHaveText("B1");
});

test("a course language without calibrated estimates gets a coming-soon message, not a band", async ({ page }) => {
  await onboard(page, "fr");
  await openProfile(page);

  const card = page.locator(".profile-cards figure", { hasText: "Speaking level" });
  await expect(card).toContainText("Level estimates for this language are coming soon");
  await expect(card.locator(".level-band")).toHaveCount(0);
});
