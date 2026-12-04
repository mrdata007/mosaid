// Self-check of the error guard (guard.ts), run with the launch smoke: each test below MUST fail (test.fail), so a
// guard that stops catching errors turns these red. No network: the pages are written in place.
import { test } from './guard';

test.describe('error guard self-check', () => {
  test('an uncaught page error fails the test', async ({ page }) => {
    test.fail();
    await page.setContent('<script>setTimeout(() => { throw new Error("guard self-check: uncaught"); }, 0)</script>');
    await page.waitForTimeout(300);
  });

  test('an unhandled promise rejection fails the test', async ({ page }) => {
    test.fail();
    await page.goto('about:blank');
    await page.evaluate(() => { setTimeout(() => { void Promise.reject(new Error('guard self-check: rejection')); }, 0); });
    await page.waitForTimeout(300);
  });

  test('an error in a popup fails the test', async ({ page }) => {
    test.fail();
    await page.goto('about:blank');
    const popup = page.waitForEvent('popup');
    await page.evaluate(() => { window.open('about:blank'); });
    const p = await popup;
    await p.evaluate(() => { setTimeout(() => { throw new Error('guard self-check: popup'); }, 0); });
    await p.waitForTimeout(300);
  });
});
