// W4 Achats in the built app (every op answered by the invented fixtures): the tile and the RFQ list with its
// KPI header (list and kanban only), the order form by state (Confirmer la commande, Verrouiller), Recevoir les
// produits with the PIN (one event id kept across the PIN retry), the receipt, Fournisseurs, the purchase
// history of a product, Analyse des achats; A3d: printed numbers, the activity clock, the late tile, priced lines
// (an older typed line read only), Créer une facture, Aperçu and the receipts of one order.
import { expect, test, type Page } from './settled';
import { locationsList } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { INV_LOCATIONS } from '../src/apps/inventaire/fixtures';
import { FORM_POS } from '../src/apps/achats/fixtures';
import { DEMO_ITEMS } from '../src/apps/ventes/fixtures';
import { mockApi, formAction } from './mock-api';

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'catalog.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('A-01 / A-02 Commandes', () => {
  for (const lang of ['fr', 'ar'] as const) {
    test('phone sorting retains a hidden deadline after reload · ' + lang, async ({ page }) => {
      await mockApi(page, { permissions: BUYER });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('/a/achats/demandes?lang=' + lang);
      const table = page.locator('table.o-list');
      const heading = table.locator('.o-list__mobile-sort');
      const toggle = heading.getByRole('button');
      const name = lang === 'fr' ? 'Échéance de commande' : 'أجل الطلبية';
      const label = lang === 'fr' ? 'Trier par Échéance' : 'ترتيب حسب أجل الطلبية';
      await expect(toggle).toHaveAccessibleName(label);
      await table.locator('.o-list__opt-btn').click();
      const option = table.getByRole('menuitemcheckbox', { name, exact: true });
      await expect(option).toHaveAttribute('aria-checked', 'true');
      await option.click();
      await expect(option).toHaveAttribute('aria-checked', 'false');
      await page.keyboard.press('Escape');
      await expect(toggle).toHaveAccessibleName(label);
      await page.reload();
      await expect(toggle).toHaveAccessibleName(label);
      await expect(heading).toHaveAttribute('aria-sort', 'descending');
      await expect(table.locator('td[data-col="orderDate"]')).toHaveCount(0);
      await toggle.click();
      await expect(heading.getByRole('menuitemradio')).toHaveCount(5);
      const selected = heading.getByRole('menuitemradio', { checked: true });
      await expect(selected).toHaveAccessibleName(name);
      await selected.click();
      await expect(heading).toHaveAttribute('aria-sort', 'ascending');
      await expect(toggle).toHaveAccessibleName(label);
      await expect(table.locator('td[data-col="orderDate"]')).toHaveCount(0);
    });
  }

  test('phone sorting keeps all five choices, date labels and both directions', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/demandes?lang=fr');
    const table = page.locator('table.o-list');
    await expect(table.getByRole('row', { name: /BCF-2026-0041/ })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const sort = table.locator('.o-list__mobile-sort');
    const toggle = sort.getByRole('button');
    await expect(toggle).toHaveAccessibleName('Trier par Échéance');
    await expect(sort).toHaveAttribute('aria-sort', 'descending');
    await expect(table.locator('thead .o-list__sort')).toHaveCount(0);
    await expect(table.locator('[data-phone-label="Échéance"]').filter({ hasText: '03/11/2026' })).toHaveCount(1);
    await toggle.click();
    const choices = sort.getByRole('menuitemradio');
    await expect(choices).toHaveText(['Référence', 'Total', 'Statut', 'Fournisseur', 'Échéance de commande']);
    await expect(choices.last()).toHaveAttribute('aria-checked', 'true');
    await choices.last().click();
    await expect(sort).toHaveAttribute('aria-sort', 'ascending');
    await toggle.click();
    await choices.last().click();
    await expect(sort).toHaveAttribute('aria-sort', 'descending');
    await toggle.click();
    await sort.getByRole('menuitemradio', { name: 'Total' }).click();
    await expect(toggle).toHaveAccessibleName('Trier par Total');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(sort).toHaveCount(0);
    await expect(table.locator('thead [data-col="total"]')).toHaveAttribute('aria-sort', 'ascending');
  });

  test('the tile opens Demandes de prix with the KPI header; a tile filters; kanban keeps it, pivot does not', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto('/');
    await page.getByRole('link', { name: 'Achats', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/achats\/demandes$/);
    const kpis = page.getByRole('region', { name: 'Tableau de bord des achats' });
    await expect(kpis.locator('[data-kpi="late"]')).toContainText('1');
    await expect(page.getByRole('row', { name: /BCF-2026-0041/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /BCF-2026-0041/ }).locator('.o-activity-clock')).toHaveAttribute('data-state', 'overdue');
    await settle(page);
    await expect(page).toHaveScreenshot('demandes-de-prix.png');
    const draftQueue = kpis.locator('[data-kpi="toSend"]');
    await expect(draftQueue).toHaveAttribute('aria-pressed', 'false');
    await draftQueue.click();
    await expect(draftQueue).toHaveAttribute('aria-pressed', 'true');
    await draftQueue.click();
    await expect(draftQueue).toHaveAttribute('aria-pressed', 'false');
    await draftQueue.click();
    // "À envoyer" excludes already emailed RFQs even while their order is still a draft.
    await expect(page).toHaveURL(/[?&]f=to_send(?:&|$)/);
    await expect(page.getByRole('row', { name: /Brouillon/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /BCF-2026-0041/ })).toHaveCount(0);
    await expect.poll(() => seen.filter(r => r.path === '/v1/op/purchase_orders.list').at(-1)?.body).toMatchObject({ filters: ['to_send'] });
    // En retard = the late filter: exactly the late order
    await kpis.locator('[data-kpi="late"]').click();
    await expect(page).toHaveURL(/f=late/);
    await expect(page.getByRole('row', { name: /BCF-2026-0041/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /BCF-2026-0042/ })).toHaveCount(0);
    await page.goto('/a/achats/demandes?view=kanban');
    await expect(page.getByRole('region', { name: 'Tableau de bord des achats' })).toBeVisible();
    await page.goto('/a/achats/demandes?view=pivot');
    await expect(page.locator('.o-pivot')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tableau de bord des achats' })).toHaveCount(0);
  });

  test('the shareable draft filter still opens all draft RFQs independently of the send queue', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/demandes?f=draft');
    await expect(page).toHaveURL(/f=draft/);
    await expect(page.getByRole('row', { name: /Brouillon/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /BCF-2026-0041/ })).toHaveCount(0);
    expect(seen.filter(r => r.path === '/v1/op/purchase_orders.list').at(-1)?.body).toMatchObject({ filters: ['draft'] });
  });

  test('Bons de commande: confirmed orders, billing status, no KPI header', async ({ page }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/bons');
    await expect(page.getByRole('row', { name: /BCF-2026-0043.*À facturer/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Demande de prix/ })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Tableau de bord des achats' })).toHaveCount(0);
  });
});

test.describe('A-03 order form', () => {
  test('a request is confirmed: numbered, "Commande fournisseur", Recevoir les produits appears', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto(`/a/achats/demandes/${FORM_POS.draft}`);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Demande de prix');
    await settle(page);
    await expect(page).toHaveScreenshot('demande-de-prix-form.png');
    await page.getByRole('button', { name: 'Confirmer la commande', exact: true }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Commande fournisseur');
    await expect(page.getByRole('button', { name: 'Recevoir les produits' })).toBeVisible();
    expect(seen.filter((r) => r.path === '/v1/op/purchase_orders.send')).toHaveLength(1);
  });

  test('a new request: supplier, a line as unit price x quantity, saved as a draft (amounts from the server)', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/demandes/new');
    await page.getByRole('combobox', { name: 'Fournisseur' }).fill('Cuivre');
    await page.getByRole('option', { name: 'Cuivrerie Fès' }).click();
    await page.getByRole('button', { name: 'Ajouter un produit' }).click();
    await page.getByRole('combobox', { name: 'Produit 1' }).fill('Lampe');
    await page.getByRole('option', { name: DEMO_ITEMS[2]!.name }).click();
    await page.getByRole('textbox', { name: 'Quantité 1' }).fill('3');
    await page.getByRole('combobox', { name: 'Unité 1' }).selectOption({ label: 'Unité' });
    await page.getByRole('textbox', { name: 'Prix unitaire 1' }).fill('600,00');
    await page.getByRole('textbox', { name: 'Référence fournisseur' }).fill('DEV-12');
    await page.getByRole('button', { name: 'Enregistrer' }).first().click();
    await expect(page).toHaveURL(/\/a\/achats\/demandes\/[0-9a-f-]{36}$/);
    const create = seen.filter((r) => r.path === '/v1/op/purchase_orders.create').map((r) => r.body as { lines: unknown[]; supplierRef: string });
    expect(create).toHaveLength(1);
    expect(create[0]!.supplierRef).toBe('DEV-12');
    expect(create[0]!.lines).toEqual([expect.objectContaining({ qty: 3, unitPriceCentimes: 60_000, vatRateBp: 2000 })]);
    expect(create[0]!.lines[0]).not.toHaveProperty('lineTotalCentimes');
    // Sous-total and totals come back from the server (the demo: 3 x 600,00 HT, 20 %)
    await expect(page.locator('.o-lines__row [data-col="ht"]').first()).toContainText(/1\s800,00/);
  });

  test('an older typed line stays read only with its note; Créer une facture opens the new bill in Comptabilité', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto(`/a/achats/demandes/${FORM_POS.draft}`);
    await expect(page.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('2000,00');
    await expect(page.getByRole('textbox', { name: 'Prix unitaire 2' })).toHaveCount(0);
    await expect(page.getByText(/ancienne ligne, montant saisi/i)).toBeVisible();
    await page.goto(`/a/achats/bons/${FORM_POS.toBill}`);
    await page.getByRole('button', { name: 'Créer une facture' }).click();
    await page.getByRole('dialog', { name: 'Créer une facture' }).getByRole('button', { name: 'Créer la facture' }).click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/factures-fournisseurs\/[0-9a-f-]{36}$/);
    const propose = seen.filter((r) => r.path === '/v1/op/bills.propose').map((r) => r.body as { purchaseOrderId: string; lines: unknown[] });
    expect(propose).toEqual([expect.objectContaining({ purchaseOrderId: FORM_POS.toBill, lines: [] })]);
  });

  test('Aperçu: the order as the supplier reads it, server figures; Reçu 2 lists the receipts of that order', async ({ page, isMobile }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto(`/a/achats/bons/${FORM_POS.partial}`);
    await formAction(page, isMobile, 'Aperçu');
    await expect(page).toHaveURL(/\/apercu$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Bon de commande BCF-2026-0042' })).toBeVisible();
    await expect(page.getByTestId('preview-totals')).toContainText(/27\s600,00/);
    await page.goto(`/a/achats/bons/${FORM_POS.partial}`);
    await page.locator('.o-smart', { hasText: 'Réceptions' }).click();
    await expect(page).toHaveURL(/\/a\/achats\/receptions\?po=/);
    await expect(page.getByText(/Réceptions de la commande BCF-2026-0042/)).toBeVisible();
    await expect(page.locator('.o-list tbody').getByRole('row')).toHaveCount(2);
  });

  test('Recevoir les produits without a PIN (2026-12-04): partial, one call; Reçu 1 opens the receipt', async ({ page }) => {
    const seen = await mockApi(page, {
      permissions: BUYER,
      // W2-C: the store the goods go into (the default depot first; Rebut is never offered)
      first: [fixture(locationsList, INV_LOCATIONS)],
    });
    await page.goto(`/a/achats/bons/${FORM_POS.late}`);
    await page.getByRole('button', { name: 'Recevoir les produits' }).click();
    const dialog = page.getByRole('dialog', { name: 'Recevoir les produits' });
    await dialog.getByRole('textbox', { name: /Quantité reçue/ }).fill('4');
    // W2-C: the demo lamp follows lots: its lot and expiry are asked in the dialog
    await dialog.getByRole('textbox', { name: /^Lot / }).fill('LOT-LAMPE-1');
    await dialog.getByRole('textbox', { name: /^Péremption/ }).fill('30/06/2027');
    await settle(page);
    await expect(dialog.getByRole('combobox', { name: 'Emplacement de destination' })).toHaveValue(INV_LOCATIONS[0]!.id);
    await expect(page).toHaveScreenshot('recevoir-les-produits.png');
    await dialog.getByRole('button', { name: 'Valider la réception' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel(/^Code PIN/)).toHaveCount(0);
    const posts = seen.filter((r) => r.path === '/v1/op/receipts.post').map((r) => r.body as { clientEventId: string });
    expect(posts).toHaveLength(1);
    await page.locator('.o-smart', { hasText: 'Réceptions' }).click();
    await expect(page).toHaveURL(/\/a\/achats\/receptions\//);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Validée');
  });

  test('0732 GA-03: receiving beyond the order is asked first (Corriger sends nothing); Recevoir quand même sends the yes; the line says Reçu en trop', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER, first: [fixture(locationsList, INV_LOCATIONS)] });
    await page.goto(`/a/achats/bons/${FORM_POS.late}`);
    await page.getByRole('button', { name: 'Recevoir les produits' }).click();
    const dialog = page.getByRole('dialog', { name: 'Recevoir les produits' });
    await dialog.getByRole('textbox', { name: /Quantité reçue/ }).fill('999');
    await dialog.getByRole('textbox', { name: /^Lot / }).fill('LOT-LAMPE-2');
    await dialog.getByRole('textbox', { name: /^Péremption/ }).fill('30/06/2027');
    await dialog.getByRole('button', { name: 'Valider la réception' }).click();
    const ask = page.getByRole('dialog', { name: 'Quantité supérieure à la commande' });
    await expect(ask.getByText('Lampe en cuivre : commandé 6, déjà reçu 0, vous recevez 999 (+993)')).toBeVisible();
    // Corriger is the default button: Enter on it sends nothing and brings the quantities back
    await expect(ask.getByRole('button', { name: 'Corriger' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(ask).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: /Quantité reçue/ })).toHaveValue('999');
    expect(seen.filter((r) => r.path === '/v1/op/receipts.draft' || r.path === '/v1/op/receipts.post')).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Valider la réception' }).click();
    await ask.getByRole('button', { name: 'Recevoir quand même' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const posts = seen.filter((r) => r.path === '/v1/op/receipts.post').map((r) => r.body as { confirmOver?: boolean });
    expect(posts).toHaveLength(1);
    expect(posts[0]!.confirmOver).toBe(true);
    await expect(page.getByText('999 · Reçu en trop +993')).toBeVisible();
  });

  test('Verrouiller: asked first, then the order is Verrouillé with no button left', async ({ page, isMobile }) => {
    await mockApi(page, { permissions: BUYER });
    await page.goto(`/a/achats/bons/${FORM_POS.toBill}`);
    await formAction(page, isMobile, 'Verrouiller');
    await page.getByRole('dialog', { name: 'Verrouiller la commande' }).getByRole('button', { name: 'Verrouiller' }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Verrouillée');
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
    await expect(dialog.getByRole('row', { name: /BCF-2026-0044/ })).toContainText('200,00');
  });

  test('Analyse des achats: graph by default, the "Commandes fournisseurs" facet', async ({ page }) => {
    // the screen opens on the current month: pin the day so the invented November orders are in it
    await page.clock.setFixedTime(new Date('2026-11-29T12:00:00Z'));
    await mockApi(page, { permissions: BUYER });
    await page.goto('/a/achats/analyse');
    await expect(page.locator('.o-graph-summary strong')).toBeVisible();
    await expect(page.locator('.o-facet').getByText('Commandes fournisseurs').first()).toBeVisible();
  });
});

test('#121: Achats Analyse renders the selected month in Arabic', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-29T12:00:00Z'));
  await mockApi(page, { permissions: BUYER });
  await page.goto('/a/achats/analyse?lang=ar');

  const html = page.locator('html');
  await expect(html).toHaveAttribute('lang', 'ar');
  await expect(html).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.o-graph-summary strong')).toBeVisible();
  await expect(page.locator('.o-facet').getByText('طلبيات المورّدين', { exact: true })).toBeVisible();
  await page.locator('.o-searchview__toggle').click();
  await page.getByRole('menuitem', { name: 'تاريخ الطلبية', exact: true }).click();
  const selectedMonth = page.locator('.o-search-panel__item--option[aria-checked="true"]');
  await expect(selectedMonth).toBeVisible();
  const displayed = (await selectedMonth.innerText()).trim();
  expect(displayed).toMatch(/\S/);

  const november = new Intl.DateTimeFormat('ar-MA', { month: 'long', timeZone: 'UTC' }).format(new Date('2026-11-15T12:00:00Z'));
  expect(displayed).toBe(november);
});
