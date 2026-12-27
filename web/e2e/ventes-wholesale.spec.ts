// GW1 + GW2 in the built app (the wholesale ops answered by invented fixtures, the server's price function
// imitated there only): a scanned barcode fills a quote line (item + carton) and the price list rule applies
// (3 cartons of 10 reach "from 10 units: 10 %", I-100); a price under the limit is refused in French; the
// owner sets the sales office to 5 % in Limites de remise and the same quote then saves; a rule is added to
// the price list from the dialog.
import { expect, test, type Page } from '@playwright/test';
import { mePermissions, quotesCreate, quotesUpdate } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { DEMO_CUSTOMERS } from '../src/apps/ventes/fixtures';
import { CARTON, LIST_ID, TABLE, TABLE_CARTON_CODE, wholesaleServer } from '../src/apps/ventes/wholesale/fixtures';
import { defaultOps, mockApi } from './mock-api';

const OWNER = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'catalog.edit', 'pricelists.manage'];

/** The default op list with the wholesale server first (its quotes.create / update check the limit). */
function ops() {
  const base = defaultOps({ permissions: OWNER });
  // the quotes are the default sales server's (quotes.get reads what quotes.create made)
  const ws = wholesaleServer({ create: base.find((e) => e.op === quotesCreate)!, update: base.find((e) => e.op === quotesUpdate)! });
  const mine = new Set([mePermissions.name, ...ws.entries.map((e) => e.op.name)]);
  return [fixture(mePermissions, OWNER), ...ws.entries, ...base.filter((e) => !mine.has(e.op.name))];
}

async function newQuoteWithScan(page: Page) {
  await page.goto('/a/ventes/devis/new');
  await page.getByRole('combobox', { name: 'Client' }).fill(DEMO_CUSTOMERS[0]!.name.slice(0, 5));
  await page.getByRole('option', { name: DEMO_CUSTOMERS[0]!.name }).click();
  await page.getByRole('button', { name: 'Ajouter un produit' }).click();
  // a keyboard scanner types the code and Enter
  await page.getByRole('combobox', { name: 'Produit 1' }).fill(TABLE_CARTON_CODE);
  await page.getByRole('combobox', { name: 'Produit 1' }).press('Enter');
  await expect(page.getByRole('combobox', { name: 'Produit 1' })).toHaveValue(TABLE.name);
  await expect(page.getByRole('combobox', { name: 'Unité 1' })).toHaveValue(CARTON.id);
  await page.getByRole('textbox', { name: 'Quantité 1' }).fill('3');
  await expect(page.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('1000,00');
  await expect(page.getByRole('textbox', { name: 'Rem. % 1' })).toHaveValue('10');
}

test('Wholesale: scan into a quote line, the rule applies, under the limit refused, Limites de remise, then saved', async ({ page, isMobile }) => {
  test.skip(isMobile, 'lines editor on the desktop frame');
  // one wholesale server for both tabs (its state lives in the entries)
  const shared = ops();
  const seen = await mockApi(page, { ops: shared });
  await newQuoteWithScan(page);
  // 14 % under the list price (4 % under the proposal): refused while the sales office has 0 %
  await page.getByRole('textbox', { name: 'Rem. % 1' }).fill('14');
  await expect(page.locator('td[data-col="discount"]').first()).toHaveAttribute('data-mark', 'warning');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText(/Remise refusée : une ligne est sous le prix proposé/)).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/quotes.create')).toHaveLength(1);

  // Limites de remise: the owner gives the sales office 5 % (in a second tab, the quote stays as typed)
  const limits = await page.context().newPage();
  await mockApi(limits, { ops: shared });
  await limits.goto('/a/ventes/limites-remise');
  await limits.getByRole('textbox', { name: 'Remise max. Ventes' }).fill('5');
  await limits.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(limits.getByRole('textbox', { name: 'Remise max. Ventes' })).toHaveValue('5');
  await expect(limits.getByRole('row', { name: /Nadia Bureau/ })).toContainText('5,00 %');
  await limits.close();

  // the same quote now saves: net 860,00 is within 5 % of the proposal 900,00 (855,00)
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('status').getByText('Enregistré', { exact: true })).toBeVisible();
  const sent = seen.filter((r) => r.path === '/v1/op/quotes.create').at(-1)!.body as { lines: unknown[] };
  expect(sent.lines[0]).toMatchObject({ itemId: TABLE.id, unitId: CARTON.id, qty: 3, unitPriceCentimes: 86000, listPriceCentimes: 100000, discountBp: 1400 });
});

test('Wholesale: unknown code says "introuvable"; the Remise button puts 5 % on every line', async ({ page, isMobile }) => {
  test.skip(isMobile, 'lines editor on the desktop frame');
  await mockApi(page, { ops: ops() });
  await newQuoteWithScan(page);
  await page.getByRole('button', { name: 'Ajouter un produit' }).click();
  await page.getByRole('combobox', { name: 'Produit 2' }).fill('XX-404');
  await page.getByRole('combobox', { name: 'Produit 2' }).press('Enter');
  await expect(page.getByText('Code « XX-404 » introuvable')).toBeVisible();
  await page.getByRole('button', { name: 'Remise', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Remise' });
  await dialog.getByRole('textbox').fill('5');
  await dialog.getByRole('button', { name: 'Appliquer' }).click();
  await expect(page.getByRole('textbox', { name: 'Rem. % 1' })).toHaveValue('5');
});

test('Wholesale: the price list rule dialog (Prix fixe needs a product) and today\'s price', async ({ page, isMobile }) => {
  test.skip(isMobile, 'dialog on the desktop frame');
  const seen = await mockApi(page, { ops: ops() });
  await page.goto('/a/ventes/listes-prix');
  await page.getByRole('cell', { name: 'Revendeurs' }).click();
  await expect(page).toHaveURL(new RegExp(`/a/ventes/listes-prix/${LIST_ID}$`));
  await expect(page.getByText('10 % de remise sur le prix de vente')).toBeVisible();
  await expect(page.getByRole('cell', { name: /90,00/ })).toBeVisible();
  await page.getByRole('button', { name: 'Ajouter une ligne' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Enregistrer et fermer' }).click();
  await expect(dialog.getByText('Un prix fixe doit indiquer un produit.')).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Produit' }).fill('Table');
  await dialog.getByRole('option', { name: TABLE.name, exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Prix fixe' }).fill('80');
  await dialog.getByLabel('Quantité minimum').fill('50');
  await dialog.getByRole('button', { name: 'Enregistrer et fermer' }).click();
  await expect(dialog).toBeHidden();
  expect(seen.filter((r) => r.path === '/v1/op/price_list_rules.save').at(-1)!.body).toMatchObject({ priceListId: LIST_ID, itemId: TABLE.id, minQty: 50, fixedPriceCentimes: 8000 });
  await expect(page.getByRole('cell', { name: /80,00/ }).first()).toBeVisible();
});
