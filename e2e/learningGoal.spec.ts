// Learning goal per enrollment (#283): picked when enrolling or adding a course, editable in Settings.
import { expect, test, type Page } from "./fixtures/test";
import initSqlJs from "sql.js";
import { mockOllama } from "./mockAi";

test.beforeEach(async ({ page }) => {
  await mockOllama(page);
  await page.clock.setFixedTime(new Date("2026-06-15T10:00:00"));
});

async function onboard(page: Page, goal: string) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  const goals = page.getByRole("radiogroup", { name: "Learning goal" });
  await expect(goals.getByRole("radio", { name: "Everyday" })).toBeChecked();
  await goals.getByRole("radio", { name: goal }).click();
  await page.getByLabel("Name").fill("Ada");
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: /Spanish/ }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await expect(sheet.getByLabel(/Model/)).toHaveValue("mock:latest");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("tab", { name: "Profile" }).click();
}

async function patchGoal(page: Page, goal: string) {
  const raw = await page.evaluate(() => localStorage.getItem("sprigo.devdb"));
  expect(raw).toBeTruthy();
  const SQL = await initSqlJs();
  const db = new SQL.Database(Buffer.from(raw!, "base64"));
  try {
    db.run("UPDATE enrollments SET goal = ?", [goal]);
    const next = Buffer.from(db.export()).toString("base64");
    await page.evaluate((b64) => localStorage.setItem("sprigo.devdb", b64), next);
  } finally {
    db.close();
  }
}

test("enrollment asks for a goal, a new course asks its own, re-picking a course keeps it", async ({ page }) => {
  await onboard(page, "Travel");
  const panel = page.locator("#set-panel");
  const goalGroup = panel.getByRole("radiogroup", { name: "Learning goal" });
  await expect(goalGroup.getByRole("radio", { name: "Travel" })).toBeChecked();

  await panel.getByRole("button", { name: "Change" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("heading", { name: "My courses" })).toBeVisible();
  const card = (name: string) => sheet.locator("button.course-card").filter({ hasText: name });
  await card("French").click();
  const inline = sheet.getByRole("radiogroup", { name: "Learning goal" });
  await expect(inline.getByRole("radio", { name: "Everyday" })).toBeChecked();
  await inline.getByRole("radio", { name: "Work" }).click();
  // Expanding another new course starts it from the default goal, not the previous card's pick.
  await card("German").click();
  await expect(inline.getByRole("radio", { name: "Everyday" })).toBeChecked();
  await card("French").click();
  await expect(inline.getByRole("radio", { name: "Everyday" })).toBeChecked();
  await inline.getByRole("radio", { name: "Work" }).click();
  await sheet.getByRole("button", { name: "Start", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(goalGroup.getByRole("radio", { name: "Work" })).toBeChecked();

  // Re-selecting an enrolled course switches without asking and leaves each course's goal alone.
  await panel.getByRole("button", { name: "Change" }).click();
  await card("Spanish").click();
  await expect(sheet).toBeHidden();
  await expect(goalGroup.getByRole("radio", { name: "Travel" })).toBeChecked();
  await panel.getByRole("button", { name: "Change" }).click();
  await card("French").click();
  await expect(sheet).toBeHidden();
  await expect(goalGroup.getByRole("radio", { name: "Work" })).toBeChecked();
});

test("Settings edits the goal, and a legacy general enrollment selects nothing until picked", async ({ page }) => {
  await onboard(page, "Everyday");
  const panel = page.locator("#set-panel");
  const goalGroup = panel.getByRole("radiogroup", { name: "Learning goal" });
  await goalGroup.getByRole("radio", { name: "Exam" }).click();
  await expect(goalGroup.getByRole("radio", { name: "Exam" })).toBeChecked();
  await page.reload();
  await page.getByRole("tab", { name: "Profile" }).click();
  await expect(goalGroup.getByRole("radio", { name: "Exam" })).toBeChecked();

  await patchGoal(page, "general");
  await page.reload();
  await page.getByRole("tab", { name: "Profile" }).click();
  await expect(panel.getByText(/Not chosen yet/)).toBeVisible();
  await expect(goalGroup.getByRole("radio", { checked: true })).toHaveCount(0);
  await goalGroup.getByRole("radio", { name: "Work" }).click();
  await expect(goalGroup.getByRole("radio", { name: "Work" })).toBeChecked();
  await page.reload();
  await page.getByRole("tab", { name: "Profile" }).click();
  await expect(goalGroup.getByRole("radio", { name: "Work" })).toBeChecked();
});
