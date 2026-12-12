import { demoQuote, salesServer } from '../src/apps/ventes/fixtures';
import { expect, test } from './settled';
import { mockApi } from './mock-api';

const customerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const amount = { htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000, ttcCentimes: 12_600_000_000 };
const quote = demoQuote('draft');
const lines = [{ ...quote.lines[0]!, ...amount, qty: '300000.000', unitPriceCentimes: 35000, listPriceCentimes: 35000 }];

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('An unnumbered saved quote has a clear status and the stored TTC · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const sales = salesServer([{ ...quote, ...amount, customerName, lines }]);
      await mockApi(page, { sales });
      await page.goto(`/a/ventes/devis/${quote.id}?lang=${lang}`);
      const title = page.locator('.o-sheet__title');
      await expect(title).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      const saved = page.locator('.o-sheet__saved');
      await expect(saved.getByRole('status')).toContainText(lang === 'ar' ? 'تم حفظ المسودة' : 'Brouillon enregistré');
      await expect(saved.locator('strong')).toContainText(/126\s*000\s*000,00/);
      await expect(saved).toBeInViewport({ ratio: 1 });
      const row = page.locator('.o-lines__row').first();
      await expect(row.locator('[data-col="product"]')).toBeInViewport({ ratio: 1 });
      if (page.viewportSize()!.width < 768) {
        await expect(row).toHaveCSS('display', 'grid');
        expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      } else await expect(row).toBeInViewport({ ratio: 1 });
      await row.locator('[data-col="description"] input').fill('Cèdre raboté');
      await expect(saved).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
