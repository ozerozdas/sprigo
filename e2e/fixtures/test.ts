// Shared Playwright base (#233): the feedback API host is never contacted from a test run. This auto fixture
// aborts it for every spec; a spec that needs the API mocks it in the test body, and Playwright matches the
// last route registered first, so that mock wins over this abort.
import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";
export type { Locator, Page } from "@playwright/test";

const FEEDBACK_API = "https://sprigo.mehmetozer.dev";

export const test = base.extend<{ noFeedbackApi: void; autoChoice: boolean; autoGameChoice: void }>({
  noFeedbackApi: [async ({ page }, use) => {
    await page.route(`${FEEDBACK_API}/**`, (route) => route.abort());
    await use();
  }, { auto: true }],
  // 1.21: every onboarding now ends with the one-time Playful/Plain choice. Existing specs click it away
  // here; the game-elements specs switch this off with test.use({ autoChoice: false }) to drive it themselves.
  autoChoice: [true, { option: true }],
  autoGameChoice: [async ({ page, autoChoice }, use) => {
    if (autoChoice) await page.addInitScript(() => {
      const tick = () => {
        const btn = [...document.querySelectorAll<HTMLButtonElement>(".sheet button")]
          .find((b) => b.textContent?.trim() === "Continue"
            && b.closest(".sheet")?.querySelector("h3")?.textContent?.includes("Choose your learning style"));
        if (btn && btn.dataset.autoChoice !== "1") { btn.dataset.autoChoice = "1"; btn.click(); }
      };
      new MutationObserver(tick).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await use();
  }, { auto: true }],
});
