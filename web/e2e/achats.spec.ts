// W4 Achats in the built app (every op answered by the invented fixtures): the tile and the RFQ list with its
// KPI header (list and kanban only), the order form by state (Confirmer la commande, Verrouiller), Recevoir les
// produits with the PIN (one event id kept across the PIN retry), the receipt, Fournisseurs, the purchase
// history of a product, Analyse des achats.
import { expect, test, type Page } from '@playwright/test';
import { receiptsPost } from '@erp/contract';
import { failure } from '../src/api/transport';
import { FORM_POS } from '../src/apps/achats/fixtures';
import { DEMO_ITEMS } from '../src/apps/ventes/fixtures';
import { mockApi, signedIn } from './mock-api';

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'catalog.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('A-01 / A-02 Commandes', () => {
  test('the tile opens Demandes de prix with the KPI header; a tile filters; kanban keeps it, pivot does not', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto('/');
    await page.getByRole('link', { name: 'Achats' }).click();
    await expect(page).toHaveURL(/\/a\/achats\/demandes$/);
    const kpis = page.getByRole('region', { name: 'Tableau de bord des achats' });
    await expect(kpis.locator('[data-kpi="late"]')).toContainText('1');
    await expect(page.getByRole('row', { name: /2026\/0041/ })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('demandes-de-prix.png');
    await kpis.locator('[data-kpi="toSend"]').click();
    await expect(page).toHaveURL(/f=draft/);
    await expect(page.getByRole('row', { name: /2026\/0041/ })).toHaveCount(0);
    await page.goto('/a/achats/demandes?view=kanban');
    await expect(page.getByRole('region', { name: 'Tableau de bord des achats' })).toBeVisible();
    await page.goto('/a/achats/demandes?view=pivot');
    await expect(page.locator('.o-pivot')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tableau de bord des achats' })).toHaveCount(0);
  });

  test('Bons de commande: confirmed orders, billing status, no KPI header', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/bons');
    await expect(page.getByRole('row', { name: /2026\/0043.*À facturer/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Demande de prix/ })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Tableau de bord des achats' })).toHaveCount(0);
  });
});

test.describe('A-03 order form', () => {
  test('a request is confirmed: numbered, "Bon de commande", Recevoir les produits appears', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto(`/a/achats/demandes/${FORM_POS.draft}`);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Demande de prix');
    await settle(page);
    await expect(page).toHaveScreenshot('demande-de-prix-form.png');
    await page.getByRole('button', { name: 'Confirmer la commande' }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Bon de commande');
    await expect(page.getByRole('button', { name: 'Recevoir les produits' })).toBeVisible();
    expect(seen.filter((r) => r.path === '/v1/op/purchase_orders.send')).toHaveLength(1);
  });

  test('a new request: supplier, a line typed as printed, saved as a draft', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/demandes/new');
    await page.getByRole('combobox', { name: 'Fournisseur' }).fill('Cuivre');
    await page.getByRole('option', { name: 'Cuivrerie Fès' }).click();
    await page.getByRole('button', { name: 'Ajouter un produit' }).click();
    await page.getByRole('combobox', { name: 'Produit 1' }).fill('Lampe');
    await page.getByRole('option', { name: DEMO_ITEMS[2]!.name }).click();
    await page.getByRole('textbox', { name: 'Quantité 1' }).fill('3');
    await page.getByRole('combobox', { name: 'UdM 1' }).selectOption({ label: 'Unité' });
    await page.getByRole('textbox', { name: 'TVA 1' }).fill('36,00');
    await page.getByRole('textbox', { name: 'Total TTC 1' }).fill('216,00');
    await page.getByRole('button', { name: 'Enregistrer' }).first().click();
    await expect(page).toHaveURL(/\/a\/achats\/demandes\/[0-9a-f-]{36}$/);
    const create = seen.filter((r) => r.path === '/v1/op/purchase_orders.create').map((r) => r.body as { lines: unknown[] });
    expect(create).toHaveLength(1);
    expect(create[0]!.lines).toEqual([expect.objectContaining({ qty: 3, lineTotalCentimes: 21_600, vatCentimes: 3_600 })]);
  });

  test('Recevoir les produits with the PIN: partial, one event id across the PIN retry; Reçu 1 opens the receipt', async ({ page }) => {
    const seen = await mockApi(page, {
      permissions: BUYER,
      routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
      first: [failure(receiptsPost, 401, 'pin_required')],
    });
    await page.goto(`/a/achats/bons/${FORM_POS.late}`);
    await page.getByRole('button', { name: 'Recevoir les produits' }).click();
    const dialog = page.getByRole('dialog', { name: 'Recevoir les produits' });
    await dialog.getByRole('textbox', { name: /Quantité reçue/ }).fill('4');
    await settle(page);
    await expect(page).toHaveScreenshot('recevoir-les-produits.png');
    await dialog.getByRole('button', { name: 'Valider la réception' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const posts = seen.filter((r) => r.path === '/v1/op/receipts.post').map((r) => r.body as { clientEventId: string });
    expect(posts).toHaveLength(2);
    expect(new Set(posts.map((p) => p.clientEventId)).size).toBe(1);
    await page.locator('.o-smart', { hasText: 'Reçu' }).click();
    await expect(page).toHaveURL(/\/a\/achats\/receptions\//);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Fait');
  });

  test('Verrouiller: asked first, then the order is Verrouillé with no button left', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto(`/a/achats/bons/${FORM_POS.toBill}`);
    await page.getByRole('button', { name: 'Verrouiller' }).click();
    await page.getByRole('dialog', { name: 'Verrouiller la commande' }).getByRole('button', { name: 'Verrouiller' }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Verrouillé');
    await expect(page.getByRole('button', { name: 'Annuler' })).toHaveCount(0);
  });
});

test.describe('Fournisseurs, Produits, Analyse', () => {
  test('Fournisseurs = the Comptabilité suppliers', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/fournisseurs');
    await expect(page.getByText('Cuivrerie Fès').first()).toBeVisible();
  });

  test('the purchase history of a product (gear): last orders with the unit price HT', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto(`/a/achats/produits/${DEMO_ITEMS[1]!.id}`);
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Historique des achats' }).click();
    const dialog = page.getByRole('dialog', { name: /Historique des achats/ });
    await expect(dialog.getByRole('row', { name: /2026\/0044/ })).toContainText('200,00');
  });

  test('Analyse des achats: graph by default, the "Bons de commande" facet', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/analyse');
    await expect(page.locator('canvas')).toBeVisible();
    await expect(page.locator('.o-facet').getByText('Bons de commande').first()).toBeVisible();
  });
});
