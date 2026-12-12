import { demoQuote, salesServer } from '../src/apps/ventes/fixtures';
import { expect, test } from './settled';
import { mockApi } from './mock-api';

const customerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const amount = { htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000, ttcCentimes: 12_600_000_000 };
const quote = demoQuote('draft');
const lines = [{ ...quote.lines[0]!, ...amount, qty: '300000.000', unitPriceCentimes: 35000, listPriceCentimes: 35000 }];

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Customer title and long quote · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const sales = salesServer([{ ...quote, ...amount, customerName, lines }]);
      await mockApi(page, { sales });
      await page.goto(`/a/ventes/devis/${quote.id}?lang=${lang}`);
      const title = page.locator('.o-sheet__title');
      await expect(title).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('html')).toHaveCSS('font-family', lang === 'ar' ? /^"IBM Plex Sans Arabic"/ : /^Archivo/);
      await expect(page.locator('html')).toHaveCSS('font-size', '14px');
      const narrow = page.viewportSize()!.width < 768;
      await expect(title).toHaveCSS('font-size', narrow ? '24px' : '28px');
      await expect(title).toHaveCSS('font-weight', lang === 'ar' ? '600' : '800');
      await expect(title).toHaveCSS('font-family', lang === 'ar' ? /^"IBM Plex Sans Arabic"/ : /^Outfit/);
      if (lang === 'fr') expect(await page.evaluate(() => document.fonts.check('800 28px Outfit'))).toBe(true);
      await expect(page.locator('.o-sheet')).toContainText(/126\s*000\s*000,00/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
