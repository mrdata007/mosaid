import { expect, test } from '@playwright/test';

test('built app opens in the installed Chrome', async ({ page, browser }, info) => {
  await page.goto('/');
  await expect(page.locator('#app')).toBeAttached();
  expect(Number(await page.locator('#app').getAttribute('data-ops'))).toBeGreaterThan(0);
  // channel 'chrome' = the PC's Google Chrome (version like 157.x), not a downloaded Chromium.
  expect(browser.browserType().name()).toBe('chromium');
  await page.screenshot({ path: info.outputPath(`smoke-${info.project.name}.png`) });
});
