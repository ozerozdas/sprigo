import { expect, type Page } from "./test";

export type NewProfile = {
  name?: string; course?: string | RegExp; exactCourse?: boolean; goal?: string;
  /** Runs with the learning goal picker on screen, before `goal` is picked. */
  beforeGoal?: () => Promise<void>;
};

/** First-run AI setup after the first profile: saves the mocked local Ollama model and closes the setup.
 *  `onProviders` runs with the provider list on screen, `onConfig` once Ollama's settings opened. */
export async function finishAiSetup(page: Page, hooks: { onProviders?: () => Promise<void>; onConfig?: () => Promise<void> } = {}) {
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Ollama found on this Mac")).toBeVisible();
  await hooks.onProviders?.();
  await sheet.getByRole("radio", { name: /Ollama/ }).click();
  await expect(sheet.getByLabel(/Model/)).toHaveValue("mock:latest");
  await hooks.onConfig?.();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByRole("radio", { name: /Ollama/ })).toHaveAttribute("aria-checked", "true");
  // The first-device setup wizard: model (saved above), voice and microphone left as they are, then Learn.
  await sheet.getByRole("button", { name: "Next", exact: true }).click();
  await expect(sheet.getByText("Step 2 of 3")).toBeVisible();
  await sheet.getByRole("button", { name: "Next", exact: true }).click();
  await expect(sheet.getByText("Step 3 of 3")).toBeVisible();
  await sheet.getByRole("button", { name: "Start learning" }).click();
  await expect(sheet).toBeHidden();
}

/** Settings from the profile menu, for specs that set something up right after onboarding. */
export async function openSettings(page: Page, tab?: string) {
  await page.locator(".profile-switch").click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  if (tab) await page.getByRole("tab", { name: tab }).click();
}

/** Walks the new-profile steps up to the course picker, for specs that inspect it. */
export async function toCourseStep(page: Page, name = "Ada") {
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("heading", { name: "What do you want to learn?" })).toBeFocused();
}

/** Fills the new-profile form and creates the profile. The only place specs know the form's shape (Q2 plan). */
export async function createProfile(page: Page, { name = "Ada", course = /Spanish/, exactCourse, goal, beforeGoal }: NewProfile = {}) {
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  const next = () => page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByLabel("Name").fill(name);
  await next(); // name and colour
  await next(); // languages, left as they are
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: course, exact: exactCourse }).click();
  await next();
  await beforeGoal?.();
  if (goal) await page.getByRole("radiogroup", { name: "Learning goal" }).getByRole("radio", { name: goal }).click();
  await next();
  await page.getByRole("button", { name: "Create profile" }).click();
}
