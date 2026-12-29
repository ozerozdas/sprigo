import { expect, type Page } from "./test";

export type NewProfile = {
  name?: string; course?: string | RegExp; exactCourse?: boolean; goal?: string;
  /** Runs with the learning goal picker on screen, before `goal` is picked. */
  beforeGoal?: () => Promise<void>;
};

/** Fills the new-profile form and creates the profile. The only place specs know the form's shape (Q2 plan). */
export async function createProfile(page: Page, { name = "Ada", course = /Spanish/, exactCourse, goal, beforeGoal }: NewProfile = {}) {
  await expect(page.getByRole("heading", { name: "Create your profile" })).toBeVisible();
  await page.getByLabel("Name").fill(name);
  await page.getByRole("radiogroup", { name: "First course" }).getByRole("radio", { name: course, exact: exactCourse }).click();
  await beforeGoal?.();
  if (goal) await page.getByRole("radiogroup", { name: "Learning goal" }).getByRole("radio", { name: goal }).click();
  await page.getByRole("button", { name: "Create profile" }).click();
}
