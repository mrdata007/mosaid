import { demoQuotes, quotesFixture } from '../src/apps/ventes/fixtures';
import { expect, test } from './settled';
import { PERMISSION_CODES } from '../src/apps/permissions';
import { defaultOps, mockApi } from './mock-api';

const customerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const rows = demoQuotes(3).map(row => ({ ...row, customerName, htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000, ttcCentimes: 12_600_000_000 }));

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Search by task and open the same Mosaid IA panel · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const quotes = quotesFixture(rows);
      const ops = defaultOps({ permissions: [...PERMISSION_CODES] }).filter(f => f.op !== quotes.op);
      await mockApi(page, { ops: [...ops, quotes] });
      await page.goto(`/a/ventes/devis?lang=${lang}`);
      await expect(page.locator('tr.o-list__row').first()).toContainText(customerName);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      const header = page.locator('.design-header');
      const shortcut = header.getByRole('button', { name: 'Mosaid IA', exact: true });
      await expect(shortcut).toBeInViewport({ ratio: 1 });
      expect(await header.evaluate(h => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(1);
      await shortcut.click();
      await expect(page.locator('.mo-asst-root [role="dialog"]')).toBeVisible();
      await expect(page.locator('.mo-asst-fab')).toHaveAttribute('aria-expanded', 'true');
      await shortcut.click();
      await expect(shortcut).toBeFocused();
      const floating = page.locator('.mo-asst-fab');
      await floating.click();
      await expect(shortcut).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.mo-asst-root [role="dialog"]')).toHaveCount(1);
      await floating.click();
      await expect(page.locator('.mo-asst-root [role="dialog"]')).toHaveCount(0);
      await header.locator('.design-search').click();
      await page.getByRole('searchbox').fill(lang === 'ar' ? 'عدّ المخزون' : 'compter');
      const counts = page.locator('.o-gsearch__hit[href="/a/inventaire/ajustements"]');
      await expect(counts).toBeVisible();
      await counts.click();
      await expect(page).toHaveURL(/\/a\/inventaire\/ajustements$/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
