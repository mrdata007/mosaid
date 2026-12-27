import { demoQuote, salesServer } from '../src/apps/ventes/fixtures';
import { demoOrder } from '../src/apps/ventes/commandes.fixtures';
import { expect, test } from './settled';
import { mockApi } from './mock-api';

const customerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const amount = { htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000, ttcCentimes: 12_600_000_000 };
const quote = demoQuote('draft');
const lines = [{ ...quote.lines[0]!, ...amount, qty: '300000.000', unitPriceCentimes: 35000, listPriceCentimes: 35000 }];

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('After confirmation the order opens without creating a delivery · ' + lang + ' · ' + theme, async ({ page, isMobile }) => {
      await page.emulateMedia({ colorScheme: theme });
      const sales = salesServer([{ ...quote, ...amount, customerName, lines }]);
      const order = { ...demoOrder('open'), id: '00000000-0000-4000-8000-000000000900', customerName };
      const seen = await mockApi(page, { sales, orders: [order] });
      await page.goto(`/a/ventes/devis/${quote.id}?lang=${lang}`);
      const title = page.locator('.o-sheet__title');
      await expect(title).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('.o-totals')).toContainText(/126\s*000\s*000,00/);
      await page.getByRole('button', { name: lang === 'ar' ? 'تأكيد' : 'Confirmer', exact: true }).click();
      const next = page.getByTestId('next-step');
      await expect(next.locator('button.o-btn--primary')).toHaveCount(1);
      const link = next.getByRole('link');
      await expect(link).toHaveAttribute('href', '/a/ventes/commandes/' + order.id);
      await expect(link).toBeInViewport();
      await link.click();
      await expect(page).toHaveURL(new RegExp('/commandes/' + order.id + '$'));
      // a confirmed order is no longer edited: a computer opens its reading page, the phone its form
      await expect(page.locator(isMobile ? '.o-sheet' : '.o-desk-party')).toContainText(customerName);
      expect(seen.some(r => r.path.includes('deliveries.create'))).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
