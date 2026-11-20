// GW2c (credit, warn only) + GW3 (reps) in the built app, on invented fixtures (the server's figures imitated
// there only). Office path: the open quote over the customer's limit shows Odoo's orange alert (V-46) and
// Confirmer still works (V-50). Rep path at phone width: Mes clients shows his own customers only, a new
// order with + / −, Envoyer au bureau (rep.quote_create then rep.quote_submit). Our own baselines on the M-
// screens (Portée des vendeurs, Zones de livraison, Alerte de crédit, Mes clients, the credit card) at both sizes.
import { expect, test, type Page } from '@playwright/test';
import { customersGet, mePermissions, ordersGet, quotesCreate, quotesGet, quotesUpdate } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { DEMO_CUSTOMERS } from '../src/apps/ventes/fixtures';
import { creditRepsServer, OTHER_CUSTOMER, REP_CUSTOMERS, withRepFields } from '../src/apps/ventes/wholesale/credit-reps.fixtures';
import { TABLE, wholesaleServer } from '../src/apps/ventes/wholesale/fixtures';
import { defaultOps, FORM_QUOTES, mockApi } from './mock-api';

const OFFICE = ['sales.view', 'sales.manage', 'sale_prices.view', 'partners.view', 'partners.edit', 'payments.view', 'credit.manage', 'pricelists.manage', 'catalog.edit'];
const REP = ['sales.own', 'sale_prices.view', 'chatter.post'];

/** The default op list with the credit / reps and wholesale servers first; customers / quotes / orders .get gain the 0166 fields. */
function ops(permissions: string[]) {
  const base = defaultOps({ permissions });
  const credit = creditRepsServer();
  const ws = wholesaleServer({ create: base.find((e) => e.op === quotesCreate)!, update: base.find((e) => e.op === quotesUpdate)! });
  // the first answer of each op is the one the transport uses (one entry per op here)
  const wrapped = [customersGet, quotesGet, ordersGet].map((op) => withRepFields(base.find((e) => e.op === op)!, credit));
  const first: FixtureEntry[] = [fixture(mePermissions, permissions), ...credit.entries, ...ws.entries, ...wrapped];
  const taken = new Set(first.map((e) => e.op.name));
  return { list: [...first, ...base.filter((e) => !taken.has(e.op.name))], credit };
}

async function shot(page: Page, name: string) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot(name);
}

test('Credit (V-46): the open quote over the limit shows the orange alert; Confirmer still confirms', async ({ page, isMobile }) => {
  test.skip(isMobile, 'quote form on the desktop frame');
  const seen = await mockApi(page, { ops: ops(OFFICE).list });
  await page.goto(`/a/ventes/devis/${FORM_QUOTES.draft}`);
  const alert = page.locator('.o-credit-alert');
  await expect(alert).toContainText(`${DEMO_CUSTOMERS[0]!.name} a atteint sa limite de crédit de : 1 000,00`);
  await expect(alert).toContainText('Montant total dû (y compris ce document) : 17 840,00');
  await expect(page.getByText('Karim Terrain')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmer' }).click();
  await expect.poll(() => seen.filter((r) => r.path === '/v1/op/quotes.confirm').length).toBe(1);
});

test('Credit: the customer card (M-V-31) and the limits in the Comptabilité tab', async ({ page }) => {
  const seen = await mockApi(page, { ops: ops(OFFICE).list });
  await page.goto(`/a/ventes/clients/${DEMO_CUSTOMERS[0]!.id}`);
  await page.getByRole('tab', { name: 'Comptabilité' }).click();
  await expect(page.getByTestId('credit-colour')).toHaveText('Proche de la limite');
  await shot(page, 'client-credit.png');
  await page.getByLabel('Limite de crédit').fill('1500');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Enregistré' })).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/customers.set_credit').at(-1)!.body).toMatchObject({ creditLimitCentimes: 150_000, maxOverdueDays: 60 });
});

test('Reps (M-V-40, phone width): own customers only, a draft with + / −, Envoyer au bureau', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'the rep screen is built phone width first');
  const { list, credit } = ops(REP);
  const seen = await mockApi(page, { ops: list });
  await page.goto('/');
  // the rep's home: Ventes opens on Mes clients
  await page.goto('/a/ventes/mes-clients');
  await expect(page.getByRole('button', { name: REP_CUSTOMERS[0]!.name })).toBeVisible();
  await expect(page.getByRole('button', { name: REP_CUSTOMERS[1]!.name })).toBeVisible();
  await expect(page.getByRole('button', { name: OTHER_CUSTOMER.name })).toHaveCount(0);
  await shot(page, 'mes-clients.png');
  await page.getByRole('button', { name: REP_CUSTOMERS[0]!.name }).click();
  await page.getByRole('button', { name: 'Nouvelle commande' }).click();
  await page.getByRole('searchbox', { name: 'Rechercher un produit' }).fill('Table');
  await page.getByRole('button', { name: `${TABLE.name} · ${TABLE.code}` }).click();
  await page.getByRole('button', { name: `Plus ${TABLE.name}` }).click();
  await page.getByRole('button', { name: `Plus ${TABLE.name}` }).click();
  await page.getByRole('button', { name: `Moins ${TABLE.name}` }).click();
  await expect(page.getByRole('textbox', { name: `Quantité ${TABLE.name}` })).toHaveValue('2');
  await expect(page.getByTestId('rep-price')).toHaveText('100,00 DH');
  await page.getByRole('button', { name: 'Envoyer au bureau' }).click();
  await expect(page.getByText('Envoyé au bureau : il le confirmera.')).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/rep.quote_create')).toHaveLength(1);
  expect(seen.filter((r) => r.path === '/v1/op/rep.quote_submit')).toHaveLength(1);
  expect(credit.quotes).toHaveLength(1);
  // never an office op from the rep's screen
  expect(seen.filter((r) => /customers\.(list|exposure)|quotes\.(confirm|send)/.test(r.path))).toHaveLength(0);
});

test('M- screens: Portée des vendeurs, Zones de livraison, Alerte de crédit', async ({ page }) => {
  await mockApi(page, { ops: ops(OFFICE).list });
  await page.goto('/a/ventes/portee-vendeurs');
  await expect(page.getByRole('combobox', { name: 'Clients vus Vendeur terrain' })).toBeVisible();
  await shot(page, 'portee-vendeurs.png');
  await page.goto('/a/ventes/zones-livraison');
  await expect(page.getByRole('textbox', { name: 'Zone 1' })).toHaveValue('Maârif');
  await shot(page, 'zones-livraison.png');
  await page.goto('/a/ventes/alerte-credit');
  await expect(page.getByLabel('Orange à partir de')).toHaveValue('80');
  await shot(page, 'alerte-credit.png');
});
