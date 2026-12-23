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
      const start = () => {
        const tick = () => {
          const btn = document.querySelector<HTMLButtonElement>('[data-testid="game-choice-confirm"]');
          if (btn && btn.dataset.autoChoice !== "1") { btn.dataset.autoChoice = "1"; btn.click(); }
        };
        new MutationObserver(tick).observe(document.body, { childList: true, subtree: true });
        tick();
      };
      if (document.body) start(); else document.addEventListener("DOMContentLoaded", start, { once: true });
    });
    await use();
    if (autoChoice && !page.isClosed()) {
      const left = await page.locator('[data-testid="game-choice"]').count().catch(() => 0);
      if (left) throw new Error("autoChoice left the game style choice open; dismiss it in the test with test.use({ autoChoice: false })");
    }
  }, { auto: true }],
});
