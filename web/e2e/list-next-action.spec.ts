import { demoQuotes, quotesFixture } from '../src/apps/ventes/fixtures';
import { expect, test } from './settled';
import { defaultOps, mockApi } from './mock-api';

const customerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const rows = demoQuotes(3).map(row => ({ ...row, customerName, htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000, ttcCentimes: 12_600_000_000 }));

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Quote list shows create, records and a clear way back · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const quotes = quotesFixture(rows);
      await mockApi(page, { ops: [...defaultOps().filter(f => f.op !== quotes.op), quotes] });
      await page.goto(`/a/ventes/devis?lang=${lang}`);
      const row = page.locator('tr.o-list__row').first();
      await expect(row).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      const create = page.locator('.o-cp a[href="/a/ventes/devis/new"]');
      await expect(create.getByRole('img')).toHaveCount(0);
      await expect(create.locator('svg[aria-hidden="true"]')).toBeVisible();
      const phone = page.viewportSize()!.width < 768;
      expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(phone ? 48 : 36);
      await expect(row).toBeInViewport({ ratio: 0.98 });
      await expect(row).toContainText(customerName);
      await expect(row).toContainText(/126\s*000\s*000,00/);
      if (phone) await expect(page.locator('table.o-list')).toHaveAttribute('data-phone-cards', 'true');
      const search = page.locator('.o-searchview__input');
      await search.fill('Introuvable');
      await search.press('Enter');
      const reset = page.locator('.o-list-empty .o-state__actions .o-btn--primary');
      await expect(reset).toBeInViewport();
      const createFromSearch = page.locator('.o-list-empty .o-state__actions .o-btn--secondary');
      await expect(createFromSearch).toBeInViewport();
      await expect(createFromSearch).toHaveText(await create.innerText());
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await reset.click();
      await expect(row).toContainText(customerName);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
