// Quick note (#272): floating button on every route but Notes, context-aware append, draft persistence and lesson safety.
import { expect, test, type Page } from "./fixtures/test";
import initSqlJs from "sql.js";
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

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Pre-fills a unit note in the browser-dev SQLite database, then callers reload to read it back. */
async function fillUnitNote(page: Page, unitRef: string, text: string) {
  const raw = await page.evaluate(() => localStorage.getItem("sprigo.devdb"));
  expect(raw).toBeTruthy();
  const SQL = await initSqlJs();
  const db = new SQL.Database(Buffer.from(raw!, "base64"));
  try {
    const [row] = db.exec("SELECT id FROM enrollments LIMIT 1")[0]!.values;
    db.run("INSERT INTO unit_notes(enrollment_id, unit_ref, text) VALUES (?, ?, ?) ON CONFLICT(enrollment_id, unit_ref) DO UPDATE SET text = excluded.text", [row![0], unitRef, text]);
    const next = Buffer.from(db.export()).toString("base64");
    await page.evaluate((b64) => localStorage.setItem("sprigo.devdb", b64), next);
  } finally {
    db.close();
  }
}

/** The quick-note button must not cover any fixed chrome that is on screen. */
async function expectClearOfFixedChrome(page: Page) {
  const q = (await page.getByTestId("quick-note-btn").boundingBox())!;
  for (const sel of [".profile-switch", ".survey-pill", ".scroll-btns", ".episode-bar", ".toast", ".bottom-nav", ".lesson-footer"]) {
    const loc = page.locator(sel);
    if (!(await loc.count()) || !(await loc.first().isVisible())) continue;
    const b = await loc.first().boundingBox();
    if (b && b.width > 0 && b.height > 0) expect(overlaps(q, b), `${sel} overlaps the quick-note button`).toBe(false);
  }
  // The sidebar profile chip stays clickable through its centre (a full-screen lesson covers it by design).
  expect(await page.evaluate(() => {
    if (document.querySelector(".lesson-overlay")) return true;
    const el = document.querySelector(".profile-switch");
    if (!el) return true;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return true;
    return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".profile-switch");
  })).toBe(true);
}

test("a quick note saves to today's journal, appends, keeps its draft and hides on Notes", async ({ page }) => {
  await onboard(page);
  const open = page.getByRole("button", { name: "Quick note" });
  await expect(open).toBeVisible();
  await expectClearOfFixedChrome(page);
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
  await expectClearOfFixedChrome(page);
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
  await expectClearOfFixedChrome(page);
  await open.click();
  const p = (await page.getByRole("dialog", { name: "Quick note" }).boundingBox())!;
  expect(p.x).toBeGreaterThanOrEqual(0);
  expect(p.x + p.width).toBeLessThanOrEqual(390);
  expect(p.y).toBeGreaterThanOrEqual(0);
});

test("on a phone's Learn path the button rises above the pinned unit head", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await onboard(page);
  await page.locator(".bottom-nav").getByRole("button", { name: "Learn" }).click();
  const style = page.getByRole("dialog", { name: "Choose your learning style" });
  if (await style.isVisible()) await page.keyboard.press("Escape");
  // Bring the current lesson up so its unit pins its head at the bottom.
  await page.getByRole("button", { name: "Basic Greetings" }).scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, -200);
  const head = page.locator(".unit[data-pinned] > .unit-head");
  await expect(head).toBeVisible();
  const btn = page.getByTestId("quick-note-btn");
  await expect(async () => {
    const q = (await btn.boundingBox())!, h = (await head.boundingBox())!;
    expect(q.y + q.height).toBeLessThanOrEqual(h.y);
  }).toPass();
  await btn.click();
  const p = (await page.getByRole("dialog", { name: "Quick note" }).boundingBox())!;
  expect(p.y).toBeGreaterThanOrEqual(0);
});

test("a full unit note refuses the append accurately, keeps the draft and offers Notes", async ({ page }) => {
  await onboard(page);
  await fillUnitNote(page, "A1:greetings", "x".repeat(2000));
  await page.reload();
  await page.getByRole("button", { name: "Learn", exact: true }).click();
  await page.getByRole("button", { name: /Basic Greetings/ }).click();
  await expect(page.getByRole("dialog", { name: "Lesson" }).getByRole("heading", { name: "New phrase" })).toBeVisible();
  await page.getByTestId("quick-note-btn").click();
  await expect(page.getByTestId("quick-note-target")).toHaveText("Saving to: Greetings & Introductions");
  const box = page.getByTestId("quick-note-input");
  await box.fill("One more thought.");
  await page.getByTestId("quick-note-save").click();
  const alert = page.getByTestId("quick-note-error");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("already full");
  await expect(alert).toContainText("Notes page");
  await expect(box).toHaveValue("One more thought.");
  await page.getByTestId("quick-note-open-notes").click();
  await expect(page).toHaveURL(/#notes$/);
  await expect(page.getByRole("heading", { name: "Notes & journal" })).toBeVisible();
  await expect(page.getByTestId("quick-note-btn")).toHaveCount(0);
});
