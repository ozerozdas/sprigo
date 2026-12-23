// #225: the character relationship on the roleplay screen — XP ring, level-up toast and the story list.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "./fixtures/test";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  // Mid-year, outside the Year in Review window: a reload never raises the recap deck over the test.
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

/** Onboards and opens Mia's first chat, waiting for the mock's opening turn. */
async function startChat(page: Page) {
  await onboard(page);
  await page.getByRole("button", { name: "Roleplay", exact: true }).click();
  await page.locator(".rp-card", { hasText: "Mia" }).getByRole("button", { name: "Chat" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Check in" }).click();
  const chat = page.getByRole("dialog", { name: "Mia" });
  await expect(chat.locator("button.bubble", { hasText: "ok" })).toBeVisible();
  return chat;
}

test("a finished chat raises the character's XP, toasts the level and lists the unlocked moment", async ({ page }) => {
  const chat = await startChat(page);
  const card = page.locator(".rp-card", { hasText: "Mia" });
  await expect(card.getByRole("progressbar")).toHaveCount(0); // no ring before the first finished talk

  // The mock never reaches the goal, so the chat ends at its turn limit: 12 learner messages, all corrected by
  // the mock, so the session earns 60 XP — past level 1 (50 XP) and enough for the toast.
  for (let i = 1; i <= 12; i++) {
    await chat.getByLabel("Your message").fill("hola");
    await chat.getByRole("button", { name: "Send" }).click();
    await expect(chat.locator("button.bubble")).toHaveCount(i + 1);
  }
  await chat.getByRole("button", { name: "Finish" }).click();
  await expect(page.locator(".toast")).toContainText("Mia reached level 1");

  await chat.getByRole("button", { name: "Done" }).click();
  const ring = card.getByRole("progressbar");
  await expect(ring).toBeVisible();
  await expect(ring).toHaveAttribute("aria-label", "Mia, level 1");
  const now = Number(await ring.getAttribute("aria-valuenow"));
  expect(now).toBeGreaterThan(0); // 60 XP: part-way through level 1
  expect(now).toBeLessThan(100);

  // The level unlocked a moment: the card says it is new, and the story list shows it without clearing that mark.
  await expect(card.getByText("New", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Your story with Mia" }).click();
  const story = page.getByRole("dialog");
  await expect(story.getByText("Mia mentions that the hotel cat, Biscuit, sleeps behind the front desk every afternoon.")).toBeVisible();
  await expect(story.getByText("New", { exact: true })).toBeVisible();
  await story.getByRole("button", { name: "Close" }).click();
  await expect(card.getByText("New", { exact: true })).toBeVisible(); // the list only displays; a talk shares it

  // A second talk starts at level 1, so the moment goes into its prompt; finishing that talk marks it seen.
  await card.getByRole("button", { name: "Chat" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Check in" }).click();
  const again = page.getByRole("dialog", { name: "Mia" });
  await expect(again.locator("button.bubble", { hasText: "ok" })).toBeVisible();
  await again.getByLabel("Your message").fill("hola");
  await again.getByRole("button", { name: "Send" }).click();
  await expect(again.locator("button.bubble")).toHaveCount(2);
  await again.getByRole("button", { name: "Finish" }).click();
  await again.getByRole("button", { name: "Done" }).click();
  await expect(card.getByText("New", { exact: true })).toHaveCount(0);
});

test("editing a tutor keeps the story moments it was imported with", async ({ page }) => {
  await onboard(page);
  await page.getByRole("button", { name: "Roleplay", exact: true }).click();
  await page.getByRole("button", { name: /Add a tutor/ }).click();
  const list = page.getByRole("dialog", { name: "My tutors" });
  await list.getByRole("button", { name: "Import a tutor" }).click();
  await page.getByRole("dialog").locator('input[type="file"]').setInputFiles("e2e/fixtures/story-tutor.json");
  const imported = page.getByRole("dialog", { name: "Import a tutor" });
  await imported.getByLabel("I am responsible for this content").check();
  await imported.getByRole("button", { name: "Import tutor" }).click();
  await expect(list.getByText("Nils", { exact: true })).toBeVisible();

  await list.getByRole("button", { name: "Options for Nils" }).click();
  await list.getByRole("menuitem", { name: "Edit" }).click();
  const form = page.getByRole("dialog", { name: "Edit tutor" });
  await form.getByLabel("Name").fill("Nils Berg");
  await form.getByRole("button", { name: "Save tutor" }).click();
  await expect(list.getByText("Nils Berg", { exact: true })).toBeVisible();

  // The form does not edit moments, so the export proves the edit carried them through untouched.
  await list.getByRole("button", { name: "Options for Nils Berg" }).click();
  const download = page.waitForEvent("download");
  await list.getByRole("menuitem", { name: "Export" }).click();
  const pkg = JSON.parse(readFileSync((await (await download).path())!, "utf8"));
  expect(pkg.story).toEqual([{ level: 1, text: "Nils once sailed a small boat across the bay at night." }]);
});
