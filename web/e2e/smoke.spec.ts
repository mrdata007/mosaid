import { expect, test } from '@playwright/test';
import { mockApi } from './mock-api';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('built app opens in the installed Chrome', async ({ page, browser }, info) => {
  await page.goto('/');
  await expect(page.locator('#app')).toBeAttached();
  // the op count loads in its own chunk just after the frame (bundle budget): wait for it
  await expect(page.locator('#app')).toHaveAttribute('data-ops', /^[1-9]\d*$/);
  // channel 'chrome' = the PC's Google Chrome (version like 157.x), not a downloaded Chromium.
  expect(browser.browserType().name()).toBe('chromium');
  await page.screenshot({ path: info.outputPath(`smoke-${info.project.name}.png`) });
});

test('frame matches the project (desktop 1280x631 @1.5, phone 390x844 @2)', async ({ page }, info) => {
  await page.goto('/');
  const frame = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }));
  expect(frame).toEqual(info.project.name === 'desktop' ? { w: 1280, h: 631, dpr: 1.5 } : { w: 390, h: 844, dpr: 2 });
});
