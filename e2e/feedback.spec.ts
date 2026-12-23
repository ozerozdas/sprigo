// #233: feedback and surveys in the dev build, with the Castra API mocked. The real Worker is not deployed yet, so
// these tests pin the client side of the contract documented in src/feedback.ts.
import { expect, test, type Page } from "./fixtures/test";
import { ANSWER, BANK, PAIRS, mockOllama } from "./mockAi";
import initSqlJs from "sql.js";

const API = "https://sprigo.mehmetozer.dev";
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST" };
const json = (body: unknown, status = 200) => ({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });

const SURVEY = {
  id: 7,
  question_json: JSON.stringify({ en: "How is Sprigo going?", tr: "Sprigo nasıl gidiyor?" }),
  options_json: JSON.stringify({ en: ["Great", "Fine", "Rough"], tr: ["Harika", "İyi", "Zor"] }),
  allow_comment: 1,
};

/** The feedback API: surveys answered from `survey`, writes collected in `sent`, survey checks counted by `checks`. */
async function mockFeedback(page: Page, { survey, more = [] }: { survey?: typeof SURVEY; more?: (typeof SURVEY)[] } = {}) {
  const sent: { path: string; body: any }[] = [];
  let checks = 0;
  await page.route(`${API}/**`, async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (req.method() === "GET" && path === "/api/surveys") {
      checks += 1;
      return route.fulfill(json({ data: survey ? [survey, ...more] : more }));
    }
    sent.push({ path, body: req.postDataJSON() });
    return route.fulfill(json({ data: { id: 1 } }, 201));
  });
  return { sent, checks: () => checks };
}

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  // Mid-year, so the Year in Review deck never opens over the test (app.spec does the same).
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

/** First run: create a profile learning Spanish and save the mocked local model; lands on Settings. */
async function onboard(page: Page) {
  await page.goto("/");
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: /Spanish/ }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await expect(sheet.getByLabel(/Model/)).toHaveValue("mock:latest");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

/** Appends `activity` rows to the browser-preview sql.js database (saved in localStorage), then the test reloads. */
async function addActivity(page: Page, rows: { stepId: string | null; xp?: number }[]) {
  const raw = await page.evaluate(() => localStorage.getItem("sprigo.devdb"));
  expect(raw).toBeTruthy();
  const SQL = await initSqlJs();
  const db = new SQL.Database(Buffer.from(raw!, "base64"));
  try {
    const [row] = db.exec("SELECT id, active_enrollment_id FROM profiles")[0]!.values;
    const [profileId, enrollmentId] = row!;
    for (const r of rows) {
      db.run("INSERT INTO activity(profile_id, enrollment_id, step_id, xp) VALUES (?, ?, ?, ?)",
        [Number(profileId), enrollmentId == null ? null : Number(enrollmentId), r.stepId, r.xp ?? 10]);
    }
    const next = Buffer.from(db.export()).toString("base64");
    await page.evaluate((b64) => localStorage.setItem("sprigo.devdb", b64), next);
  } finally { db.close(); }
}

const THREE_LESSONS = [{ stepId: "basic-greetings" }, { stepId: "introduce-yourself" }, { stepId: "how-are-you" }];

/** Answers whatever exercise is on screen with the mock's right answer; false once the lesson is over. */
async function answer(lesson: ReturnType<Page["getByRole"]>) {
  const button = (name: string) => lesson.getByRole("button", { name, exact: true });
  const opt = (text: string) => lesson.locator(".opt", { hasText: new RegExp(`^\\d?${text}$`) });
  await expect(lesson.locator('.result-wrap[role="status"]')).toBeHidden({ timeout: 15_000 });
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

async function runLesson(page: Page, step: RegExp) {
  await page.getByRole("button", { name: step }).click();
  const lesson = page.getByRole("dialog", { name: "Lesson" });
  await expect(lesson.getByRole("heading", { name: "New phrase" })).toBeVisible();
  for (let i = 0; await answer(lesson); i++) expect(i).toBeLessThan(30);
  await expect(lesson.getByText("100%")).toBeVisible();
  await lesson.getByRole("button", { name: "Done" }).click();
  await expect(lesson).toBeHidden();
}

test("Send posts the feedback once and shows the thank-you state", async ({ page }) => {
  const api = await mockFeedback(page);
  await onboard(page);
  await page.getByRole("tab", { name: "Privacy & data" }).click();
  await page.getByRole("button", { name: "Write" }).click();

  const sheet = page.getByRole("dialog");
  await sheet.getByRole("radio", { name: "Bug" }).click();
  const text = sheet.getByLabel(/What would make Sprigo better/);
  await expect(sheet.getByText("0/2000")).toBeVisible();
  await text.fill("The path jumps when I switch levels.");
  await expect(sheet.getByText("36/2000")).toBeVisible();
  await sheet.getByRole("button", { name: "Send", exact: true }).click();

  await expect(sheet.getByRole("heading", { name: "Thank you!" })).toBeVisible();
  expect(api.sent).toHaveLength(1);
  expect(api.sent[0].path).toBe("/api/feedback");
  expect(api.sent[0].body).toMatchObject({
    kind: "bug",
    body: "The path jumps when I switch levels.",
    app_version: "web", // the browser preview: only the desktop shell knows its version
    locale: "en",
  });
  expect(api.sent[0].body.platform).toMatch(/^(macos|windows|linux|unknown)$/);
});

test("the survey floats in the corner, folds to a pill, and expands again", async ({ page }) => {
  const api = await mockFeedback(page, { survey: SURVEY });
  await onboard(page);
  await page.setViewportSize({ width: 1000, height: 800 }); // below the rail breakpoint: the floating card
  await page.getByRole("button", { name: "Learn" }).click();

  const card = page.getByRole("region", { name: "A quick question" });
  await expect(card.getByText("How is Sprigo going?")).toBeVisible();
  expect(api.checks()).toBe(1);

  // Bottom-right of the window, floating over the content instead of pushing it down.
  await expect(card).toHaveCSS("position", "fixed");
  const box = (await card.boundingBox())!, vp = page.viewportSize()!;
  expect(box.x + box.width).toBeGreaterThan(vp.width - 60);
  expect(box.y + box.height).toBeGreaterThan(vp.height - 60);
  expect(box.width).toBeLessThanOrEqual(280);

  // Folding it away leaves a pill in the same corner and records nothing.
  await card.getByRole("button", { name: "Collapse" }).click();
  await expect(card).toHaveCount(0);
  const pill = page.getByRole("button", { name: "A quick question" });
  await expect(pill).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("sprigo.surveys.done"))).toBe(null);

  // The pill brings the card back; Escape folds it again from the keyboard.
  await pill.click();
  await expect(card.getByText("How is Sprigo going?")).toBeVisible();
  await card.getByRole("radio", { name: "Great" }).focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "A quick question" })).toBeVisible();

  // A route change within the same session keeps it folded, and asks the server no more.
  await page.getByRole("button", { name: "Practice", exact: true }).click();
  await page.getByRole("button", { name: "Learn" }).click();
  await expect(page.getByRole("button", { name: "A quick question" })).toBeVisible();
  await expect(page.getByRole("region", { name: "A quick question" })).toHaveCount(0);
  expect(api.checks()).toBe(1);
});

test("picking an option reveals the comment and send; sending thanks, then the card leaves", async ({ page }) => {
  const api = await mockFeedback(page, { survey: SURVEY });
  await onboard(page);
  await page.getByRole("button", { name: "Learn" }).click();

  const card = page.getByRole("region", { name: "A quick question" });
  await expect(card).toBeVisible();

  // Step one is just the question and its chips.
  await expect(card.getByRole("button", { name: "Send answer" })).toHaveCount(0);
  await expect(card.getByLabel("Anything to add? (Optional)")).toHaveCount(0);

  // Picking a chip is step two: the comment and Send appear.
  await card.getByRole("radio", { name: "Great" }).click();
  const comment = card.getByLabel("Anything to add? (Optional)");
  await expect(comment).toBeVisible();
  const send = card.getByRole("button", { name: "Send answer" });
  await expect(send).toBeVisible();

  // Another chip only moves the selection.
  await card.getByRole("radio", { name: "Fine" }).click();
  await expect(card.getByRole("radio", { name: "Fine" })).toHaveAttribute("aria-checked", "true");
  await expect(card.getByRole("radio", { name: "Great" })).toHaveAttribute("aria-checked", "false");
  await card.getByRole("radio", { name: "Great" }).click();
  await comment.fill("More stories, please.");
  await send.click();

  await expect(card.getByText("Thanks for answering.")).toBeVisible();
  expect(api.sent).toHaveLength(1);
  expect(api.sent[0].path).toBe("/api/survey_responses");
  expect(api.sent[0].body).toMatchObject({ survey_id: 7, option: "Great", comment: "More stories, please.", app_version: "web" });

  // The card fades away after its thank-you, and the id keeps it away next session too.
  await expect(card).toHaveCount(0, { timeout: 5000 });
  expect(await page.evaluate(() => localStorage.getItem("sprigo.surveys.done"))).toBe('["7"]');
  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByRole("region", { name: "A quick question" })).toHaveCount(0);
});

test("on a phone the survey docks to the bottom edge, above the nav", async ({ page }) => {
  const api = await mockFeedback(page, { survey: SURVEY });
  await onboard(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Learn" }).click();

  const card = page.getByRole("region", { name: "A quick question" });
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!, vp = page.viewportSize()!;
  expect(box.x).toBeCloseTo(0, 0);
  expect(box.width).toBeGreaterThanOrEqual(vp.width - 1);
  expect(box.y + box.height).toBeLessThan(vp.height - 60); // clear of the bottom nav
  expect(api.checks()).toBe(1);
});

const SECOND = {
  id: 8,
  question_json: JSON.stringify({ en: "Are the lessons too long?" }),
  options_json: JSON.stringify({ en: ["Yes", "No"] }),
  allow_comment: 0,
};

test("several surveys come one after another: answering sends and brings the next, Skip moves on", async ({ page }) => {
  const api = await mockFeedback(page, { survey: SURVEY, more: [SECOND] });
  await onboard(page);
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.getByRole("button", { name: "Learn" }).click();

  const card = page.getByRole("region", { name: "A quick question" });
  await expect(card.getByText("How is Sprigo going?")).toBeVisible();
  await expect(card.getByText("1/2")).toBeVisible();
  await card.getByRole("radio", { name: "Great" }).click();
  await card.getByRole("button", { name: "Send answer" }).click();
  await expect(card.getByText("Thanks for answering.")).toBeVisible();
  expect(api.sent.map((s) => s.body.survey_id)).toEqual([7]);

  // The next one follows in the same card.
  await expect(card.getByText("Are the lessons too long?")).toBeVisible();
  await expect(card.getByText("2/2")).toBeVisible();
  await card.getByRole("button", { name: "Skip" }).click();
  await expect(card).toHaveCount(0);
  expect(api.sent).toHaveLength(1); // skipping sends nothing
  expect(await page.evaluate(() => localStorage.getItem("sprigo.surveys.done"))).toBe('["7","8"]');

  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByRole("region", { name: "A quick question" })).toHaveCount(0);
});

test("on wide screens the survey takes the league's place in the rail, and the league folds to one line", async ({ page }) => {
  await mockFeedback(page, { survey: SURVEY });
  await onboard(page);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.getByRole("button", { name: "Learn" }).click();

  const rail = page.locator("aside.rail");
  const card = rail.getByRole("region", { name: "A quick question" });
  await expect(card.getByText("How is Sprigo going?")).toBeVisible();
  await expect(card).not.toHaveCSS("position", "fixed");
  await expect(page.getByRole("region", { name: "A quick question" })).toHaveCount(1); // the floating one stays hidden
  await expect(rail.locator(".league-slim")).toBeVisible();
  await expect(rail.locator(".league-row")).toHaveCount(0);

  // Skip moves past it; with none left, the full league comes back.
  await card.getByRole("button", { name: "Skip" }).click();
  await expect(card).toHaveCount(0);
  await expect(rail.locator(".league-slim")).toHaveCount(0);
  await expect(rail.locator(".league-row").first()).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("sprigo.surveys.done"))).toBe('["7"]');
});

test("with the survey check off, the cached survey is dropped and a later session asks nothing", async ({ page }) => {
  const api = await mockFeedback(page, { survey: SURVEY });
  await onboard(page);
  const before = api.checks(); // the first session is on by default, so it may already have asked once
  await page.getByRole("tab", { name: "Privacy & data" }).click();
  const toggle = page.getByRole("switch", { name: "Check for surveys" });
  await expect(toggle).toHaveAttribute("aria-checked", "true"); // on by default
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");

  // The survey this session already fetched is dropped: no card, and no second request for it.
  await page.getByRole("button", { name: "Learn" }).click();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByRole("region", { name: "A quick question" })).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(api.checks()).toBe(before);

  await page.reload(); // a new session on the Learn screen, where the stored opt-out is read
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByRole("region", { name: "A quick question" })).toHaveCount(0);
  await page.waitForTimeout(300); // the check, if it were made, would already be on the wire
  expect(api.checks()).toBe(before);
});

test("the feedback nudge appears after three lessons, yields to sheets, opens feedback and never returns", async ({ page }) => {
  await mockFeedback(page);
  await onboard(page);
  await page.getByRole("button", { name: "Learn" }).click();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  const nudge = page.getByTestId("feedback-nudge");
  await expect(nudge).toHaveCount(0);

  // Two lessons are not enough.
  await runLesson(page, /Basic Greetings/);
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(nudge).toHaveCount(0);
  await runLesson(page, /Introduce Yourself/);
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(nudge).toHaveCount(0);

  await runLesson(page, /How Are You\?/);
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(nudge).toBeVisible();
  await expect(nudge.getByText("Would you like to share feedback?")).toBeVisible();

  // On wide screens it sits in the rail's flow under the cards, never covering them.
  await expect(nudge).not.toHaveCSS("position", "fixed");
  const box = (await nudge.boundingBox())!, railBox = (await page.locator("aside.rail").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(railBox.x);
  expect(box.x + box.width).toBeLessThanOrEqual(railBox.x + railBox.width + 1);
  const cards = await page.locator("aside.rail > .rail-card:not(.feedback-nudge)").evaluateAll((es) =>
    es.map((e) => e.getBoundingClientRect().bottom));
  expect(cards.length).toBeGreaterThan(0);
  for (const bottom of cards) expect(box.y).toBeGreaterThanOrEqual(bottom - 1);

  // A sheet takes the slot; closing it brings the nudge back until an action is taken.
  await page.getByRole("button", { name: /A1 · Beginner/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(nudge).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(nudge).toBeVisible();

  // Give feedback opens the existing sheet, and the device remembers it.
  await nudge.getByRole("button", { name: "Give feedback" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "Send feedback" })).toBeVisible();
  await expect(nudge).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("feedback-nudge")).toHaveCount(0);
});

test("Not now remembers the device, and only distinct lesson steps count", async ({ page }) => {
  await mockFeedback(page);
  await onboard(page);
  await addActivity(page, [
    { stepId: "basic-greetings" }, { stepId: "introduce-yourself" }, { stepId: "basic-greetings" },
    { stepId: "greetings:chest" }, { stepId: "A1:checkpoint" }, { stepId: "story:A1:greetings" },
    { stepId: "write:A1:greetings" }, { stepId: null },
  ]);
  await page.reload();
  await page.getByRole("button", { name: "Learn" }).click();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("feedback-nudge")).toHaveCount(0); // two distinct lessons, plus non-lesson rows

  await addActivity(page, [{ stepId: "how-are-you" }]);
  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  const nudge = page.getByTestId("feedback-nudge");
  await expect(nudge).toBeVisible();
  await nudge.getByRole("button", { name: "Not now" }).click();
  await expect(nudge).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("feedback-nudge")).toHaveCount(0);
});

test("the nudge stays away for a session with a survey, and comes on the next one", async ({ page }) => {
  const api = await mockFeedback(page, { survey: SURVEY });
  await onboard(page);
  await addActivity(page, THREE_LESSONS);
  await page.reload();
  await page.getByRole("button", { name: "Learn" }).click();
  const survey = page.getByRole("region", { name: "A quick question" });
  await expect(survey).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("feedback-nudge")).toHaveCount(0);

  // Skipping moves past the survey, but the nudge still sits this session out.
  await survey.getByRole("button", { name: "Skip" }).click();
  await expect(survey).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(page.getByTestId("feedback-nudge")).toHaveCount(0);
  expect(api.checks()).toBeGreaterThan(0);

  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await expect(page.getByTestId("feedback-nudge")).toBeVisible();
});

test("with the survey check off in Settings, the nudge stays away too", async ({ page }) => {
  await mockFeedback(page);
  await onboard(page);
  await page.getByRole("tab", { name: "Privacy & data" }).click();
  const check = page.getByRole("switch", { name: "Check for surveys" });
  await expect(check).toHaveAttribute("aria-checked", "true");
  await check.click();
  await expect(check).toHaveAttribute("aria-checked", "false");
  await page.waitForTimeout(150);
  await addActivity(page, THREE_LESSONS);
  await page.reload();
  await page.getByRole("button", { name: "Learn" }).click();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("feedback-nudge")).toHaveCount(0);
});

test("on a phone the nudge sits above the bottom nav, and Close ends it", async ({ page }) => {
  await mockFeedback(page);
  await onboard(page);
  await addActivity(page, THREE_LESSONS);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("button", { name: "Learn" }).click();
  const nudge = page.getByTestId("feedback-nudge");
  await expect(nudge).toBeVisible();
  const box = (await nudge.boundingBox())!, nav = (await page.locator(".bottom-nav").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(nav.y); // clear of the nav
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await nudge.getByRole("button", { name: "Close" }).click();
  await expect(nudge).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Greetings & Introductions")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByTestId("feedback-nudge")).toHaveCount(0);
});
