// G7 (Ali's live test 2026-11-30, ~894 px window): letters typed after a picker were lost and a stale "Créer un
// fournisseur" popup opened (the create button beside the picker was the next Tab stop: the letters went to the
// button, the Space opened the popup, the rest went into it); a changed record's Enregistrer / Ignorer row crowded
// and overlapped the smart buttons. Measured in the built app at 375, 894 and 1280 px, French and Arabic.
import { expect, test, type Page } from './settled';
import { DEMO_CUSTOMERS } from '../src/apps/ventes/fixtures';
import { mockApi } from './mock-api';

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'catalog.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view'];

test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'widths are set per test'));

test('a new request: Tab after the supplier goes to the next field; the typed letters stay there, no popup', async ({ page }) => {
  await page.setViewportSize({ width: 894, height: 700 });
  await mockApi(page, { permissions: BUYER });
  await page.goto('/a/achats/demandes/new');
  const supplier = page.getByRole('combobox', { name: 'Fournisseur' });
  await expect(supplier).toBeFocused();
  await page.keyboard.type('Cuiv');
  await page.getByRole('option', { name: 'Cuivrerie Fès' }).click();
  await page.keyboard.press('Tab');
  const ref = page.getByRole('textbox', { name: 'Référence fournisseur' });
  await expect(ref).toBeFocused();
  await page.keyboard.type('REF 12');
  await expect(ref).toHaveValue('REF 12');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // creating a supplier is the list's last choice, with what was typed
  await supplier.click();
  await supplier.fill('Nouveau fournisseur');
  await page.getByRole('option', { name: 'Créer un fournisseur' }).click();
  await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Nom' })).toHaveValue('Nouveau fournisseur');
});

/** Pairs of control-panel items drawn over each other, and items drawn outside the panel. */
async function crowding(page: Page) {
  return page.evaluate(() => {
    const panel = document.querySelector('.o-form-view .o-cp')!.getBoundingClientRect();
    const els = Array.from(document.querySelectorAll<HTMLElement>('.o-cp :is(a, button, .o-form-crumbs__current, .o-pager__value)')).filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
    const name = (e: HTMLElement) => (e.textContent ?? '').trim() || e.getAttribute('aria-label') || e.className;
    const boxes = els.map((e) => e.getBoundingClientRect());
    const over: string[] = [];
    for (let i = 0; i < els.length; i++)
      for (let j = i + 1; j < els.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        if (els[i]!.contains(els[j]!) || els[j]!.contains(els[i]!)) continue;
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) over.push(`${name(els[i]!)} / ${name(els[j]!)}`);
      }
    const outside = els.filter((_, i) => boxes[i]!.left < panel.left - 1 || boxes[i]!.right > panel.right + 1).map(name);
    // a button whose words come out of its own box (Nouveau squeezed on a phone)
    const spill = els.filter((e) => e.scrollWidth > e.clientWidth + 1).map(name);
    // the save row's words on one line each (at 894 px "Ignorer les changements" broke in two beside its icon)
    const lines = (e: HTMLElement) => {
      const tops: number[] = [];
      const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const r = document.createRange();
        r.selectNodeContents(n);
        for (const x of Array.from(r.getClientRects())) if (x.width > 0) tops.push(x.top);
      }
      // lines = tops more than half a line apart
      return tops.sort((p, q) => p - q).filter((t, i, all) => i === 0 || t - all[i - 1]! > 8).length;
    };
    const wrapped = Array.from(document.querySelectorAll<HTMLElement>('.o-form-dirty[data-visible] button')).filter((e) => lines(e) > 1).map(name);
    return { over, outside, spill, wrapped };
  });
}

for (const locale of ['fr-FR', 'ar-MA']) {
  test.describe(locale, () => {
    test.use({ locale });
    for (const width of [375, 894, 1280]) {
      test(`a changed contact with smart buttons: header items never overlap (${width} px)`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await mockApi(page);
        await page.goto(`/a/contacts/contacts/${DEMO_CUSTOMERS[0]!.id}`);
        await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar-MA' ? 'rtl' : 'ltr');
        await expect(page.locator('.o-smart-buttons .o-smart').first()).toBeVisible();
        await page.locator('.o-sheet input.o-field__input:not([role]):not([inputmode="numeric"])').first().click();
        await page.keyboard.type('1');
        await expect(page.locator('.o-form-dirty[data-visible]')).toBeVisible();
        await page.evaluate(() => window.scrollTo(0, 0));
        expect(await crowding(page)).toEqual({ over: [], outside: [], spill: [], wrapped: [] });
      });
    }
  });
}
