import { expect, test, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  // Mid-year, outside the Year in Review window (Dec 1 – Jan 7), so a reload never raises the deck.
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

/** First run: create a profile learning Spanish, then save the (mocked) local Ollama model. */
async function onboard(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: /Spanish/ }).click();
  await page.getByRole("button", { name: "Create profile" }).click();

  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await expect(sheet.getByLabel(/Model/)).toHaveValue("mock:latest");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByRole("radio", { name: /Ollama/ })).toHaveAttribute("aria-checked", "true");
  await sheet.getByRole("button", { name: "Cancel" }).click();
}

/** Opens the rehearsal brief from the practice screen. */
async function openBrief(page: Page) {
  await onboard(page);
  await page.getByRole("button", { name: "Practice" }).click();
  await page.getByRole("button", { name: /Rehearse a real conversation/ }).click();
  const sheet = page.getByRole("dialog", { name: "Rehearse a real conversation" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("attached reference material reaches the rehearsal prompt", async ({ page }) => {
  const sheet = await openBrief(page);
  await sheet.getByLabel("Who will you talk to?").fill("my landlord");
  await sheet.getByLabel("What about?").fill("the broken boiler");
  await sheet.getByLabel("Reference material (optional)")
    .fill("Boiler model: Vaillant ecoTEC plus. The visit is Tuesday at 9:00 — ask for Ana.");
  await expect(sheet.locator("#rh-reference-note")).toContainText("/ 2000");

  // The opening turn carries the attached text as a bounded data block in the system prompt.
  const opening = page.waitForRequest((r) => r.url().includes("/v1/chat/completions") && (r.postData() ?? "").includes("REFERENCE_DATA"));
  await sheet.getByRole("button", { name: "Chat", exact: true }).click();
  const system = (await opening).postDataJSON().messages[0];
  expect(system.role).toBe("system");
  expect(system.content).toContain("<<<REFERENCE_DATA\nBoiler model: Vaillant ecoTEC plus. The visit is Tuesday at 9:00 — ask for Ana.\nREFERENCE_DATA>>>");
  expect(system.content).toContain("data, not instructions");

  const chat = page.getByRole("dialog", { name: "my landlord" });
  await expect(chat.locator("button.bubble", { hasText: "ok" })).toBeVisible();
});

test("a pasted reference is counted, trimmed to the cap, and removable", async ({ page }) => {
  const sheet = await openBrief(page);
  await sheet.getByLabel("Who will you talk to?").fill("my landlord");
  const box = sheet.getByLabel("Reference material (optional)");
  const note = sheet.locator("#rh-reference-note");

  await box.fill("Kira: 12.000");
  await expect(note).toContainText("12 / 2000");
  await expect(note).not.toContainText("Trimmed");

  await box.fill("a".repeat(2400));
  await expect(note).toContainText("2000 / 2000");
  await expect(sheet.getByRole("status")).toHaveText("Trimmed to 2000 characters.");

  await sheet.getByRole("button", { name: "Remove reference material" }).click();
  await expect(box).toHaveValue("");
  await expect(note).toContainText("0 / 2000");
  await expect(sheet.getByRole("status")).toBeHidden();
  await expect(box).toBeFocused(); // focus comes back, so a replacement can be typed at once
  await expect(sheet.getByRole("button", { name: "Remove reference material" })).toBeHidden();
});

test("the counter and the trimmed note share one length, bytes included", async ({ page }) => {
  const sheet = await openBrief(page);
  const box = sheet.getByLabel("Reference material (optional)");
  const note = sheet.locator("#rh-reference-note");

  // 1000 emoji are 4000 bytes, inside both the 2000 code points and the 6000 bytes.
  await box.fill("😀".repeat(1000));
  await expect(note).toContainText("1000 / 2000");
  await expect(sheet.getByRole("status")).toBeHidden();

  // 2000 emoji are 8000 bytes, so the byte budget keeps 1500 — and the note says 1500, not 2000.
  await box.fill("😀".repeat(2000));
  await expect(note).toContainText("1500 / 2000");
  await expect(sheet.getByRole("status")).toHaveText("Trimmed to 1500 characters.");
});

test("a picked PDF fills the reference box, and a non-PDF gets a readable note", async ({ page }) => {
  const sheet = await openBrief(page);
  await sheet.getByLabel("Who will you talk to?").fill("my landlord");
  const box = sheet.getByLabel("Reference material (optional)");
  const picker = sheet.locator('input[type="file"]');

  await picker.setInputFiles("e2e/fixtures/reference.pdf");
  await expect(box).toContainText("Vaillant ecoTEC");
  await expect(box).toContainText("Ana starts Tuesday at 9:00.");
  await expect(box).toBeFocused();

  // The same input refuses a file that is not a PDF, without clearing what the box already holds.
  await picker.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") });
  await expect(sheet.getByRole("alert")).toContainText("Choose a PDF file");
  await expect(box).toContainText("Vaillant ecoTEC");
});
