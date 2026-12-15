import { expect, type Locator, type Page } from './settled';

/** Use the visible link, including when a narrower desktop puts it in the overflow menu. */
export async function openFinancePage(page: Page, isMobile: boolean, action: string) {
  await expect(page.locator('html')).toHaveAttribute('data-history', 'ready');
  const activate = (item: Locator) => isMobile ? item.tap() : item.click();
  const menu = page.locator('.o-navbar__burger:visible, .o-navbar__sections:visible');
  await expect(menu).toBeVisible();
  const path = '/a/finance/' + action;
  const link = menu.locator(`a[href="${path}"]:visible`);
  if (await page.locator('.o-navbar__burger').isVisible()) {
    await activate(menu.locator('button[aria-expanded]'));
  } else {
    await page.evaluate(() => document.fonts.ready);
    await expect(menu).not.toHaveAttribute('data-fitting', '');
    await expect.poll(() => menu.evaluate(row => row.scrollWidth - row.clientWidth)).toBeLessThanOrEqual(1);
    if (!await link.isVisible()) await activate(menu.locator('.o-navbar__more button[aria-expanded]'));
  }
  await activate(link);
  await expect(page).toHaveURL(url => url.pathname === path);
}
