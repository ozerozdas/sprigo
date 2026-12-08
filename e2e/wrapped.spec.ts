// Year in Review (1.17): the window (Dec 1 – Jan 7), the once-per-year auto-open, the entry card and the deck's
// keyboard navigation. The date is pinned with page.clock, as the weekly report test does (e2e/app.spec.ts).
import { expect, test, type Page } from "@playwright/test";
import { ANSWER, BANK, PAIRS, mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => { await mockOllama(page); });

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
  await expect(sheet.getByRole("radio", { name: /Ollama/ })).toHaveAttribute("aria-checked", "true");
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

/** Answers whatever exercise is on screen with the mock's right answer; false once the lesson is over. */
async function answer(lesson: ReturnType<Page["getByRole"]>) {
  const button = (name: string) => lesson.getByRole("button", { name, exact: true });
  const opt = (text: string) => lesson.locator(".opt", { hasText: new RegExp(`^\\d?${text}$`) });
  await expect(lesson.locator('.result-wrap[role="status"]')).toBeHidden({ timeout: 15_000 }); // still generating is not "over"
  if (await lesson.locator(".result-wrap").isVisible()) return false;
  for (const name of ["Continue", "Finish", "Can't speak now"]) if (await button(name).isVisible()) return button(name).click().then(() => true);
  if (await lesson.getByRole("heading", { name: "Match the pairs" }).isVisible()) {
    for (const [a, b] of PAIRS) { await opt(a).click(); await opt(b).click(); }
  } else if (await lesson.getByLabel("Your answer").isVisible()) {
    await lesson.getByLabel("Your answer").fill(ANSWER);
    await button("Check").click();
  } else if (await lesson.locator(".bank").isVisible()) {
    for (const w of BANK) await lesson.locator(".bank .tok", { hasText: w }).click();
    await button("Check").click();
  } else {
    await opt(ANSWER).click();
    await button("Check").click();
  }
  await expect(lesson.getByText("Correct!")).toBeVisible();
  return true;
}

/** Reads one lesson, so the recap has XP, a study day and a planted word. */
async function runLesson(page: Page, step: RegExp) {
  await page.getByRole("button", { name: step }).click();
  const lesson = page.getByRole("dialog", { name: "Lesson" });
  await expect(lesson.getByRole("heading", { name: "New phrase" })).toBeVisible();
  for (let i = 0; await answer(lesson); i++) expect(i).toBeLessThan(30);
  await expect(lesson.getByText("100%")).toBeVisible();
  await lesson.getByRole("button", { name: "Done" }).click();
  await expect(lesson).toBeHidden();
}

test("the year in review opens by itself once, then stays in a card", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-15T10:00:00")); // inside the window; no fake timers, only the date
  await onboard(page);
  await page.getByRole("button", { name: "Learn" }).click();
  await runLesson(page, /Basic Greetings/);

  // A new launch has something to recap, so the deck opens without being asked.
  await page.reload();
  const deck = page.getByRole("dialog", { name: "Your 2026 in the garden" });
  await expect(deck).toBeVisible();
  const done = deck.locator(".wrapped-bar.done"); // bars before the current slide
  await expect(done).toHaveCount(0);
  await expect(deck.locator(".wrapped-art svg").first()).toBeVisible();
  const slides = await deck.locator(".wrapped-bar").count();
  expect(slides).toBeGreaterThan(2); // cover + summary alone would mean "nothing happened this year"

  // One Share button; its menu offers the export and closes on Escape without closing the deck.
  await deck.getByRole("button", { name: "Share" }).click();
  await expect(deck.getByRole("menuitem", { name: "Save PNG" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(deck.getByRole("menu")).toBeHidden();
  await expect(deck).toBeVisible();

  // The first share of the year pays 1000 gems, once.
  const share = deck.getByRole("button", { name: "Share" });
  await expect(share).toContainText("+1000");
  await share.click();
  await deck.getByRole("menuitem", { name: "Save PNG" }).click();
  await expect(page.getByText(/\+1000/).last()).toBeVisible();
  await expect(share).not.toContainText("+1000");

  await page.keyboard.press("ArrowRight");
  await expect(done).toHaveCount(1);
  await page.keyboard.press("ArrowLeft");
  await expect(done).toHaveCount(0);

  // Left alone, the deck advances by itself: the focus it takes on open must not pause it (7s a slide).
  await expect(done).toHaveCount(1, { timeout: 9000 });

  await page.keyboard.press("Escape");
  await expect(deck).toBeHidden();

  // Seen once: a second launch that same year leaves it closed.
  await page.reload();
  await expect(page.getByRole("dialog", { name: /in the garden$/ })).toBeHidden();

  // The card stays for the rest of the window and opens the deck again.
  const card = page.locator(".wrapped-card:visible");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Your 2026 in the garden");
  await card.click();
  await expect(page.getByRole("dialog", { name: "Your 2026 in the garden" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Your 2026 in the garden" })).toBeHidden();
});

test("a sheet at launch delays the deck instead of cancelling it", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-30T10:00:00")); // a Monday, before the window opens
  await onboard(page);
  await page.getByRole("button", { name: "Learn" }).click();
  await runLesson(page, /Basic Greetings/);

  await page.clock.setFixedTime(new Date("2026-12-07T10:00:00")); // the next Monday: a report is due, the window is open
  await page.reload();
  const report = page.getByRole("dialog", { name: "Weekly report" });
  await expect(report).toBeVisible(); // the report has the slot first
  const deck = page.getByRole("dialog", { name: /in the garden$/ });
  await expect(deck).toBeHidden();
  await report.getByRole("button", { name: "Close" }).click();
  await expect(deck).toBeVisible(); // and the deck follows once the sheet is out of the way
});

test("outside the window there is no deck and no card", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-11-30T10:00:00")); // the day before December
  await onboard(page);
  await page.getByRole("button", { name: "Learn" }).click();
  await runLesson(page, /Basic Greetings/);

  await page.reload(); // the data is there; the window is not
  await expect(page.getByRole("dialog", { name: /in the garden$/ })).toBeHidden();
  await expect(page.locator(".wrapped-card:visible")).toHaveCount(0);

  await page.clock.setFixedTime(new Date("2027-01-08T10:00:00")); // the window has closed for good
  await page.reload();
  await expect(page.getByRole("dialog", { name: /in the garden$/ })).toBeHidden();
  await expect(page.locator(".wrapped-card:visible")).toHaveCount(0);
});
