import { expect, test } from '@playwright/test';
import { locationsList } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { INV_LOCATIONS } from '../src/apps/inventaire/fixtures';
import { FORM_POS } from '../src/apps/achats/fixtures';
import { mockApi } from './mock-api';

for (const [lang, title, direction] of [['fr', 'Recevoir les produits', 'ltr'], ['ar', 'استلام المنتجات', 'rtl']] as const) {
  for (const tablet of [false, true]) {
    test(`receipt keyboard ${lang} ${tablet ? 'tablet' : 'native viewport'}`, async ({ page }) => {
      if (tablet) await page.setViewportSize({ width: 820, height: 1024 });
      await mockApi(page, {
        permissions: ['sales.view', 'partners.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view'],
        first: [fixture(locationsList, INV_LOCATIONS)],
      });
      await page.goto(`/a/achats/bons/${FORM_POS.late}?lang=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('dir', direction);
      const open = page.getByRole('button', { name: title });
      await expect(open).toBeVisible();
      await open.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: title });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('textbox').first()).toBeVisible();
      await expect(dialog.locator(':focus')).toHaveCount(1);
      const rect = await dialog.boundingBox();
      expect(rect!.x).toBeGreaterThanOrEqual(-1);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
      const close = dialog.locator('.o-dialog__close');
      await expect(close).toHaveAccessibleName(lang === 'fr' ? 'Fermer' : 'إغلاق');
      for (let i = 0; i < 12 && !(await close.evaluate(el => el === document.activeElement)); i++) {
        await page.keyboard.press('Tab');
        await expect(dialog.locator(':focus')).toHaveCount(1);
      }
      await expect(close).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(dialog.locator(':focus')).toHaveCount(1);
      await page.keyboard.press('Tab');
      await expect(close).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(open).toBeFocused();
    });
  }
}
