import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { INV_DELIVERIES, inventaireServer } from '../src/apps/inventaire/fixtures';
import { demoQuote, salesServer } from '../src/apps/ventes/fixtures';
import { expect, test } from './settled';
import { mockApi } from './mock-api';

const customerName = 'Résidences Atlas et Aménagement du Littoral SARL';
const amount = { htCentimes: 10_500_000_000, vatCentimes: 2_100_000_000, ttcCentimes: 12_600_000_000 };
const quote = demoQuote('draft');
const lines = [{ ...quote.lines[0]!, ...amount, qty: '300000.000', unitPriceCentimes: 35000, listPriceCentimes: 35000 }];

for (const lang of ['fr', 'ar'] as const) {
  test('Inventory return dialog gives fields and the calendar the full target · ' + lang, async ({ page, isMobile }) => {
    const grants = ['stock.view_movements', 'sales.view', 'sales.manage', 'sales.post', 'partners.view'];
    await page.emulateMedia({ colorScheme: lang === 'ar' ? 'dark' : 'light' });
    await mockApi(page, {
      ops: [fixture(mePermissions, grants), ...companyServer(), ...planFixtures(), ...inventaireServer().entries, ...chatterServer().entries],
    });
    await page.goto(`/a/inventaire/livraisons/${INV_DELIVERIES.postedTen}?lang=${lang}`);
    // B12: on a phone "Retourner" is under "Actions"
    if (isMobile) await page.getByRole('button', { name: lang === 'fr' ? 'Actions' : 'إجراءات', exact: true }).click();
    await page.getByRole(isMobile ? 'menuitem' : 'button', { name: lang === 'fr' ? 'Retourner' : 'إرجاع', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: lang === 'fr' ? 'Retourner des produits' : 'إرجاع منتجات' });
    await dialog.getByRole('textbox', { name: lang === 'fr' ? 'Qté à retourner 1' : 'الكمية المراد إرجاعها 1' }).fill('3');
    await page.evaluate(() => document.fonts.ready);
    const controls = dialog.locator('input:enabled:not([readonly]), select:enabled, .o-date__btn:enabled');
    await expect(controls).toHaveCount(8);
    const minimum = page.viewportSize()!.width < 768 ? 48 : 44;
    // At desktop scale 1.5, transformed viewport coordinates can report 43.99999 for
    // a 44 CSS pixel box. Check the actual layout box and the CSS minimum separately.
    const sizes = await controls.evaluateAll(nodes => nodes.map(node => {
      if (!(node instanceof HTMLElement)) throw new Error('Expected a form control');
      const css = getComputedStyle(node);
      return Math.min(node.offsetWidth, node.offsetHeight, parseFloat(css.width), parseFloat(css.height), parseFloat(css.minBlockSize));
    }));
    expect(sizes).toHaveLength(8);
    expect(Math.min(...sizes), sizes.join(', ')).toBeGreaterThanOrEqual(minimum);
    const note = dialog.locator('textarea:enabled');
    await expect(note).toBeVisible();
    expect(await note.evaluate(el => el instanceof HTMLTextAreaElement ? el.offsetHeight : 0)).toBeGreaterThanOrEqual(minimum);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  for (const theme of ['light', 'dark'] as const) {
    test('Required fields, totals and form actions · ' + lang + ' · ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      const sales = salesServer([{ ...quote, ...amount, customerName, lines }]);
      await mockApi(page, { sales });
      await page.goto(`/a/ventes/devis/${quote.id}?lang=${lang}`);
      const title = page.locator('.o-sheet__title');
      await expect(title).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      const phone = page.viewportSize()!.width < 768;
      const remove = page.locator('.o-lines__delete').first();
      await expect(remove).toBeVisible();
      const box = (await remove.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(phone ? 48 : 44);
      const total = page.locator('.o-totals__row[data-big] dd').last();
      await expect(total).toContainText(/126\s*000\s*000,00/);
      await total.scrollIntoViewIfNeeded();
      const footer = page.locator('.o-statusbar__buttons > .o-btn--primary').first();
      if (phone) {
        const area = (await page.locator('.o-form-view > .o-content').boundingBox())!;
        expect(area.y + area.height).toBeLessThanOrEqual((await footer.boundingBox())!.y);
        expect((await footer.boundingBox())!.height).toBeGreaterThanOrEqual(48);
      }
      await expect(page.locator('[data-field="customer"] .o-field__required')).toHaveCount(0);
      await page.goto(`/a/ventes/devis/new?lang=${lang}`);
      await expect(page.locator('[data-field="customer"] .o-field__required')).toBeVisible();
      await expect(page.locator('[data-field="customer"] [aria-required="true"]')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

      // A select matches :read-only in Chromium even when the user can change it.
      const selects = page.locator('.o-lines select.o-field__input:enabled');
      await expect(selects.first()).toBeVisible();
      const edge = await page.locator('.o-date__input').first().evaluate(el => getComputedStyle(el).borderTopColor);
      for (const select of await selects.all()) {
        await expect(select).toHaveCSS('border-top-color', edge);
        expect((await select.boundingBox())!.height).toBeGreaterThanOrEqual(phone ? 48 : 44);
      }
      await page.keyboard.press('Tab');
      await selects.first().focus();
      await expect(selects.first()).toHaveCSS('outline-style', 'solid');
      await expect(selects.first()).not.toHaveCSS('border-top-color', edge);
    });
  }
}
