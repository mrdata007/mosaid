// Ali 2026-11-30 (live, rehearsal company): "when I register a quote the list of products does not appear"; a second
// test (~894 px window): the product list of quote AND order lines is clipped, it works only with the keyboard.
// The picker of a line opened INSIDE the lines table's sideways scroll box (.o-lines, overflow-x: auto, so its
// overflow-y is auto too): the list was drawn, then clipped under the table, out of sight. Playwright's own click
// scrolls a clipped element into view, so the flows in form.spec.ts / achats.spec.ts never saw it: here the browser
// is asked what a person would hit at the option's centre. The letters are typed one by one (none may be lost).
import { expect, test, type Page } from './settled';
import { mockApi } from './mock-api';
import { DEMO_ITEMS } from '../src/apps/ventes/fixtures';

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'catalog.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view'];

/** True when the element on top at the centre of the option is that option (the person sees it and can tap it). */
async function onTop(page: Page, name: string): Promise<boolean> {
  const option = page.getByRole('option', { name });
  await expect(option).toBeVisible();
  return option.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit !== null && (hit === el || el.contains(hit));
  });
}

/** Types one key at a time into the line's product field, then picks with the mouse (a tap on the phone). */
async function typeAndPick(page: Page, field: string, text: string, name: string) {
  const product = page.locator(field);
  await product.click();
  await product.pressSequentially(text, { delay: 30 });
  await expect(product).toHaveValue(text);
  expect(await onTop(page, name)).toBe(true);
  const option = page.getByRole('option', { name });
  if (test.info().project.name === 'phone') await option.tap();
  else await option.click();
  await expect(product).toHaveValue(name);
}

for (const width of [375, 894, 1280]) {
  test(`new quote at ${width} px: the product list of a line shows on top of the page, picked by mouse or touch`, async ({ page }) => {
    await mockApi(page);
    await page.setViewportSize({ width, height: 700 });
    await page.goto('/a/ventes/devis/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Nouveau devis' })).toBeVisible();
    // the second line too (a longer table): each line's list is on top
    await page.getByRole('button', { name: 'Ajouter un produit' }).click();
    await typeAndPick(page, '#product-1', 'lampe', 'Lampe en cuivre');
    await typeAndPick(page, '#product-2', 'lampe', 'Lampe en cuivre');
  });
}

test('new quote in Arabic: the product list is on top of the page', async ({ page }) => {
  await mockApi(page);
  await page.goto('/a/ventes/devis/new?lang=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await typeAndPick(page, '#product-1', 'lampe', 'Lampe en cuivre');
});

test('new quote: a tap or click on the empty product field lists products at once, nothing typed (lead ruling 2026-11-30)', async ({ page }) => {
  await mockApi(page);
  await page.goto('/a/ventes/devis/new');
  const product = page.locator('#product-1');
  if (test.info().project.name === 'phone') await product.tap();
  else await product.click();
  expect(await onTop(page, 'Lampe en cuivre')).toBe(true);
  await expect(product).toHaveValue('');
});

test('new quote: opens with one empty product line, ready to type in', async ({ page }) => {
  await mockApi(page);
  await page.goto('/a/ventes/devis/new');
  await expect(page.getByRole('heading', { level: 1, name: 'Nouveau devis' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Produit 1' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Produit 1' })).toHaveValue('');
});

test('new purchase order (Achats, demande de prix) at 894 px: the product list of a line is on top too', async ({ page }) => {
  await mockApi(page, { permissions: BUYER });
  await page.setViewportSize({ width: 894, height: 700 });
  await page.goto('/a/achats/demandes/new');
  await page.getByRole('button', { name: 'Ajouter un produit' }).click();
  await typeAndPick(page, '#product-1', 'Lampe', DEMO_ITEMS[2]!.name);
});
