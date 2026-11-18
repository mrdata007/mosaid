// V6 in the built app (stock.items / items.list / items.save answered by invented fixtures): open Produits from
// the menu, filter Archivé, switch to the list, search a reference, open a product, change it; the permission
// case: without costs.view no Coût column or field (the server also sends no value without stock_value.view).
import { expect, test } from '@playwright/test';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { demoFixtures } from '../src/apps/fixtures';
import { demoProducts, productsServer } from '../src/apps/ventes/produits.fixtures';
import { unitCostCentimes } from '../src/apps/ventes/produits.values';
import { formServer, mockApi, withoutItems } from './mock-api';

const all = demoProducts();
const active = all.filter((p) => p.active);
const FIRST = all[0]!;
const WITH_COSTS = ['sales.view', 'catalog.edit', 'costs.view', 'stock_value.view'];

function ops(permissions: string[]) {
  return [
    ...demoFixtures().filter((f) => f.op !== mePermissions),
    fixture(mePermissions, permissions),
    ...withoutItems(formServer().entries),
    ...productsServer().entries,
    ...chatterServer().entries,
  ];
}

test('Produits: open from the menu, Archivé filter, list view, search a reference, open a product and save it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'menus on the desktop frame');
  const seen = await mockApi(page, { ops: ops(WITH_COSTS) });
  await page.goto('/a/ventes/devis');
  await page.getByRole('button', { name: 'Produits', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Produits', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/produits$/);
  await expect(page.getByText(`1-${active.length} / ${active.length}`)).toBeVisible();
  await expect(page.locator('.o-kanban__card--image')).toHaveCount(active.length);
  // Archivé: only the archived items, then back
  await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Archivé' }).click();
  const archived = all.filter((p) => !p.active).length;
  await expect(page.getByText(`1-${archived} / ${archived}`)).toBeVisible();
  await page.getByRole('menuitemcheckbox', { name: 'Archivé' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Liste' }).click();
  await expect(page.locator('tr.o-list__row')).toHaveCount(active.length);
  await expect(page.getByRole('columnheader', { name: 'Coût' })).toBeVisible();
  // search by internal reference
  await page.getByRole('combobox').first().fill('IT-0002');
  await page.getByRole('option', { name: /Référence interne/ }).click();
  await expect(page.locator('tr.o-list__row')).toHaveCount(1);
  expect(seen.filter((r) => r.path === '/v1/op/stock.items').at(-1)!.body).toMatchObject({ search: { field: 'code', text: 'IT-0002' } });
  await page.getByRole('cell', { name: all[1]!.name, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/a/ventes/produits/${all[1]!.id}$`));
  const name = page.getByRole('textbox', { name: 'Nom du produit' });
  await expect(name).toHaveValue(all[1]!.name);
  await expect(page.getByText(`par ${all[1]!.unitCode}`)).toBeVisible();
  await name.fill('Chaise paillée haute');
  await page.getByRole('button', { name: 'Enregistrer manuellement' }).click();
  await expect(page.getByText('Enregistré')).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/items.save').map((r) => r.body)).toEqual([{ id: all[1]!.id, name: 'Chaise paillée haute' }]);
});

test('Coût follows costs.view: shown with it, absent without it (list column, optional menu, form field)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'list columns on the desktop frame');
  await mockApi(page, { ops: ops(WITH_COSTS) });
  await page.goto('/a/ventes/produits?view=list');
  const row = page.locator('tr.o-list__row').filter({ has: page.getByRole('cell', { name: FIRST.name, exact: true }) });
  const cost = unitCostCentimes(FIRST.valueCentimes, FIRST.qtyBase)!;
  await expect(row.locator('td[data-col="cost"]')).toContainText(String(Math.floor(cost / 100)));

  // a salesperson without costs.view (and without stock_value.view)
  await mockApi(page, { ops: ops(['sales.view']) });
  await page.goto('/a/ventes/produits?view=list');
  await expect(page.getByRole('cell', { name: FIRST.name, exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Coût' })).toHaveCount(0);
  await expect(page.locator('td[data-col="cost"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Colonnes optionnelles' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Coût' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('cell', { name: FIRST.name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: FIRST.name })).toBeVisible();
  await expect(page.getByText('Coût', { exact: true })).toHaveCount(0);
  // read-only without catalog.edit
  await expect(page.getByRole('textbox', { name: 'Nom du produit' })).toHaveCount(0);
});

test('baseline: produits kanban', async ({ page }) => {
  await mockApi(page, { ops: ops(WITH_COSTS) });
  await page.goto('/a/ventes/produits');
  await expect(page.getByText(`1-${active.length} / ${active.length}`)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('produits-kanban.png');
});

test('baseline: produits list', async ({ page }) => {
  await mockApi(page, { ops: ops(WITH_COSTS) });
  await page.goto('/a/ventes/produits?view=list');
  await expect(page.locator('tr.o-list__row')).toHaveCount(active.length);
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('produits-list.png');
});

test('baseline: product form', async ({ page }) => {
  await mockApi(page, { ops: ops(WITH_COSTS) });
  await page.goto(`/a/ventes/produits/${FIRST.id}`);
  await expect(page.getByRole('textbox', { name: 'Nom du produit' })).toHaveValue(FIRST.name);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('product-form.png');
});
