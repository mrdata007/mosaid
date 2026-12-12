import { achatsServer } from '../src/apps/achats/fixtures';
import { defaultOps, mockApi } from './mock-api';
import { expect, test } from './settled';

const permissions = ['purchases.view', 'purchases.draft', 'purchases.manage', 'purchase_prices.view', 'partners.view'];
const supplierName = 'Bois et Panneaux du Moyen Atlas et du Littoral SARL';

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Purchase list keeps first row and both groups of filters · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const { entries, pos } = achatsServer();
      for (const po of pos.values()) Object.assign(po, { supplierName, totalCentimes: 12_600_000_000, htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000 });
      const ops = [...entries, ...defaultOps({ permissions }).filter(f => !entries.some(m => m.op.name === f.op.name))];
      await mockApi(page, { ops });
      await page.goto(`/a/achats/demandes?lang=${lang}`);
      const row = page.locator('tr.o-list__row').first();
      await expect(row).toContainText(supplierName);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      await expect(row).toContainText(/126\s*000\s*000,00/);
      await expect(row).toBeInViewport({ ratio: 0.98 });
      const panel = page.locator('.o-po-kpis');
      await expect(panel.locator('button[data-kpi]')).toHaveCount(6);
      if (page.viewportSize()!.width < 768) {
        await expect(panel.locator('[data-kpi="mine.late"]')).toBeHidden();
        await panel.locator('.o-po-kpis__more').click();
        await expect(panel.locator('.o-po-kpis__more')).toHaveAttribute('aria-expanded', 'true');
      }
      await expect(panel.locator('[data-kpi="mine.late"]')).toBeVisible();
      await expect(panel.locator('.o-po-kpis__stat .o-po-kpis__value').last()).toBeVisible();
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await panel.locator('[data-kpi="late"]').click();
      await expect(panel.locator('[data-kpi="late"]')).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
