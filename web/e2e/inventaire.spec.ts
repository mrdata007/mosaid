// W7a Inventaire in the built app (every op answered by the invented Inventaire server): the tile and the
// operation-type cards, receipts (Valider with the PIN op, a new receipt), delivery notes, an internal transfer
// and a scrap (the save IS the stock move), stock on hand with and without the site store, the ledger, the
// product smart buttons, a location. Gate 3 baselines of the main screens (desktop).
import { expect, test, type Page } from './settled';
import { locationsList, mePermissions, receiptsPost, stockFirstCountProgress, stockTransfer } from '@erp/contract';
import { failure, fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { INV_DELIVERIES, INV_LOCATIONS, INV_RECEIPTS, invReceiptId, inventaireServer, type InventaireOptions } from '../src/apps/inventaire/fixtures';
import { l3Server } from '../src/apps/inventaire/l3.fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const STOREKEEPER = ['stock.view_movements', 'stock.post', 'stock_value.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'sales.view', 'sales.post', 'partners.view', 'catalog.edit'];

function inventaire(page: Page, o: { permissions?: string[]; first?: FixtureEntry[]; server?: InventaireOptions } = {}): Promise<SeenRequest[]> {
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    ops: [...(o.first ?? []), fixture(mePermissions, o.permissions ?? STOREKEEPER), ...companyServer(), ...planFixtures(), ...inventaireServer({ valueView: true, ...o.server }).entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** Gate 3 baselines are made on the desktop frame only. */
const isDesktop = () => test.info().project.name === 'desktop';

test.describe('I-01 Vue d’ensemble', () => {
  test('the tile opens the cards; "N À traiter" leads to the drafts', async ({ page }) => {
    await inventaire(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Inventaire', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/apercu$/);
    const receipts = page.getByRole('article', { name: 'Réceptions' });
    await expect(receipts.getByRole('link', { name: '2 à traiter' })).toBeVisible();
    await expect(page.getByRole('article', { name: 'Livraisons' }).getByRole('link', { name: '1 à traiter' })).toBeVisible();
    await expect(page.locator('.o-opcards .o-btn--primary')).toHaveCount(1);
    await expect(page.getByRole('article', { name: 'Transferts internes' }).getByRole('link', { name: 'Voir les transferts' })).toHaveAttribute('href', '/a/inventaire/interne');
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('apercu.png');
    await receipts.getByRole('link', { name: '2 à traiter' }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/receptions\?f=draft$/);
    await expect(page.getByRole('row', { name: /Brouillon/ })).toHaveCount(2);
  });

  test('a person without stock.view_movements has no Inventaire tile', async ({ page }) => {
    await inventaire(page, { permissions: ['sales.view', 'purchases.view'] });
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Ventes', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Inventaire', exact: true })).toHaveCount(0);
  });
});

test.describe('I-10 / I-11 Réceptions', () => {
  test('list, then Valider on a draft (PIN op, one event id): the receipt shows Validé', async ({ page }) => {
    const seen = await inventaire(page);
    await page.goto('/a/inventaire/receptions');
    await expect(page.getByRole('row', { name: /BRF-2026-0041/ })).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('receptions.png');
    await page.goto(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`);
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByText('Réception validée : les produits sont en stock')).toBeVisible();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Validée');
    const posts = seen.filter((r) => r.path === `/v1/op/${receiptsPost.name}`);
    expect(posts).toHaveLength(1);
    expect((posts[0]!.body as { clientEventId: string }).clientEventId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('a network failure on Valider then a retry: the same clientEventId', async ({ page }) => {
    const seen = await inventaire(page, { first: [failure(receiptsPost, 503, 'internal')] });
    await page.goto(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`);
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect.poll(() => seen.filter((r) => r.path === `/v1/op/${receiptsPost.name}`).length).toBe(1);
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Validée');
    const ids = seen.filter((r) => r.path === `/v1/op/${receiptsPost.name}`).map((r) => (r.body as { clientEventId: string }).clientEventId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  test('a posted receipt (Validé): its order, Annuler with a reason; refused when the goods already left', async ({ page }) => {
    await inventaire(page);
    await page.goto(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Validée');
    await expect(page.getByRole('link', { name: /Commande fournisseur/ })).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('reception-faite.png');
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Annuler' }).click();
    const dialog = page.getByRole('dialog', { name: 'Annuler le transfert' });
    await dialog.getByRole('button', { name: 'Annuler le transfert' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(/motif/);
    await dialog.getByRole('textbox', { name: 'Motif' }).fill('Erreur de saisie');
    await dialog.getByRole('button', { name: 'Annuler le transfert' }).click();
    // 500 received, 480 left in the depot: the mirror would go below zero
    await expect(dialog.getByRole('alert')).toHaveText('Stock insuffisant à cet emplacement pour cette quantité. Vérifiez le stock, puis recommencez.');
    await dialog.getByRole('button', { name: 'Retour' }).click();
    await page.goto(`/a/inventaire/receptions/${invReceiptId(5)}`);
    await page.getByRole('button', { name: 'Actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Annuler' }).click();
    await dialog.getByRole('textbox', { name: 'Motif' }).fill('Erreur de saisie');
    await dialog.getByRole('button', { name: 'Annuler le transfert' }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Annulée');
  });

  test('Nouveau: a receipt without an order (receipts.draft), a line, saved as Brouillon', async ({ page }) => {
    await inventaire(page);
    await page.goto('/a/inventaire/receptions');
    await page.getByRole('link', { name: 'Nouveau' }).click();
    await page.getByRole('button', { name: 'Ajouter un produit' }).click();
    await page.getByRole('combobox', { name: 'Produit 1' }).fill('robinet');
    await page.getByRole('option', { name: 'Robinet mitigeur' }).click();
    await page.getByRole('textbox', { name: 'Quantité 1' }).fill('5');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/receptions\/[0-9a-f-]{36}$/);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Brouillon');
    await expect(page.getByRole('button', { name: 'Valider' })).toBeVisible();
  });
});

test.describe('I-15 Livraisons', () => {
  test('list with the BL numbers; Valider a draft note (PIN op)', async ({ page }) => {
    await inventaire(page);
    await page.goto('/a/inventaire/livraisons');
    await expect(page.getByRole('row', { name: /BL-2026-0211/ })).toBeVisible();
    await page.goto(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`);
    await expect(page.getByRole('cell', { name: 'Carreau 60x60 gris' })).toBeVisible();
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'BL-2026-0212' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Imprimer', exact: true })).toBeVisible();
  });
});

test.describe('I-16 Interne, I-21 Rebut', () => {
  test('a new internal transfer moves the stock at save; not enough stock is said in plain words', async ({ page }) => {
    const seen = await inventaire(page, { first: [failure(stockTransfer, 409, 'insufficient_stock')] });
    await page.goto('/a/inventaire/interne');
    await page.getByRole('link', { name: 'Nouveau' }).click();
    await page.getByRole('combobox', { name: 'Produit 1' }).fill('ciment');
    await page.getByRole('option', { name: 'Ciment CPJ 45' }).click();
    await page.getByRole('combobox', { name: "Emplacement d'origine" }).selectOption({ label: 'Dépôt principal' });
    await page.getByRole('combobox', { name: 'Emplacement de destination' }).selectOption({ label: 'Camion 1' });
    await page.getByRole('textbox', { name: 'Quantité 1' }).fill('9999');
    await page.getByRole('button', { name: 'Transférer le stock' }).click();
    await expect(page.getByText('Stock insuffisant à cet emplacement pour cette quantité. Vérifiez le stock, puis recommencez.')).toBeVisible();
    await page.getByRole('textbox', { name: 'Quantité 1' }).fill('25');
    await page.getByRole('button', { name: 'Transférer le stock' }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/interne\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Ciment CPJ 45' })).toBeVisible();
    const ids = seen.filter((r) => r.path === `/v1/op/${stockTransfer.name}`).map((r) => (r.body as { clientEventId: string }).clientEventId);
    // renewed after the refusal that wrote nothing (the edited quantity is a new write)
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
    await page.goto('/a/inventaire/interne');
    // G1: on a phone the destination is said under the date (its column goes), so the two words may come in either order
    await expect(page.getByRole('row').filter({ hasText: 'Ciment CPJ 45' }).filter({ hasText: 'Camion 1' })).toBeVisible();
  });

  test('a scrap needs a reason and lands in Rebut', async ({ page }) => {
    await inventaire(page);
    await page.goto('/a/inventaire/rebut/new');
    await page.getByRole('combobox', { name: 'Produit' }).fill('plinthe');
    await page.getByRole('option', { name: 'Plinthe chêne' }).click();
    await page.getByRole('textbox', { name: 'Quantité' }).fill('2');
    await page.getByRole('combobox', { name: "Emplacement d'origine" }).selectOption({ label: 'Dépôt principal' });
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.locator('[data-field="reason"] [role="alert"]')).toBeVisible();
    await page.getByRole('textbox', { name: 'Motif' }).fill('Lames fendues');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    // Plinthe chêne has 0 in the main depot: refused, nothing moved
    await expect(page.getByText('Stock insuffisant à cet emplacement pour cette quantité. Vérifiez le stock, puis recommencez.')).toBeVisible();
    await page.getByRole('combobox', { name: 'Produit' }).fill('carreau');
    await page.getByRole('option', { name: 'Carreau 60x60 gris' }).click();
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/rebut\/[0-9a-f-]{36}$/);
    await page.goto('/a/inventaire/rebut');
    await expect(page.getByRole('row', { name: /Lames fendues/ })).toBeVisible();
  });
});

test.describe('I-40 / I-41 / I-42 stock', () => {
  test('Emplacements: the site store when the server sends it; none for a person its rule keeps out', async ({ page }) => {
    await inventaire(page);
    await page.goto('/a/inventaire/emplacements');
    await expect(page.getByRole('row', { name: /Chantier Villa Anfa/ })).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('emplacements.png');
    await page.unrouteAll();
    await inventaire(page, { server: { hideSites: true } });
    await page.reload();
    await expect(page.getByRole('row', { name: /Dépôt principal/ }).first()).toBeVisible();
    await expect(page.getByRole('row', { name: /Chantier/ })).toHaveCount(0);
  });

  test('Analyse › Stock: values with stock_value.view; a row opens the product with its smart buttons', async ({ page }) => {
    await inventaire(page);
    await page.goto('/a/inventaire/stock');
    const row = page.getByRole('row', { name: /IT-0101/ });
    await expect(row).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('analyse-stock.png');
    await row.click();
    await expect(page.getByRole('link', { name: /Disponible/ })).toHaveAttribute('href', '/a/inventaire/emplacements?q=item%3AIT-0101');
    await page.getByRole('link', { name: /Sortie/ }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/historique\?q=item%3AIT-0101&f=outgoing$/);
    await expect(page.getByRole('row', { name: /Carreau 60x60 gris/ }).first()).toBeVisible();
  });

  test('Historique: outgoing in red', async ({ page }) => {
    await inventaire(page);
    await page.goto('/a/inventaire/historique?f=outgoing');
    await expect(page.locator('td[data-col="qty"][data-danger]').first()).toBeVisible();
  });
});

test.describe('I-51 / I-52 configuration', () => {
  test('Entrepôts lists the depots; a location form saves its name (catalog.edit)', async ({ page }) => {
    const seen = await inventaire(page);
    await page.goto('/a/inventaire/entrepots');
    await page.getByRole('row', { name: /Dépôt Ain Sebaâ/ }).click();
    await page.getByRole('textbox', { name: 'Lieu' }).fill('Dépôt Ain Sebaâ 2');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect.poll(() => seen.filter((r) => r.path === '/v1/op/locations.save').map((r) => r.body)).toEqual([{ id: expect.any(String), name: 'Dépôt Ain Sebaâ 2' }]);
  });
});

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Start a count with long depot and value visible · ' + lang + ' · ' + theme, async ({ page }) => {
      const depot = 'Dépôt principal de matériaux et fournitures – Casablanca Aïn Sebaâ';
      await page.emulateMedia({ colorScheme: theme });
      await inventaire(page, { first: [
        fixture(locationsList, INV_LOCATIONS.map(l => l.isDefault ? { ...l, name: depot } : l)),
        fixture(stockFirstCountProgress, { countedItems: 138, totalItems: 216, valueCentimes: 12_600_312_450, damagedValueCentimes: 123_241_260 }),
        ...l3Server().entries,
      ] });
      await page.goto('/a/inventaire/apercu?lang=' + lang);
      const start = page.locator('.o-stock-first a');
      await expect(page.locator('.o-opcard__sub').first()).toHaveText(depot);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      await expect(start).toBeInViewport({ ratio: 1 });
      expect(await start.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(page.viewportSize()!.width < 768 ? 44 : 36);
      await expect(page.locator('.o-stock-first__value')).toContainText(/126\s*003\s*124,50/);
      expect(await page.locator('.o-stock-first, .o-stock-first__values, .o-opcard, .o-opcard__sub').evaluateAll(nodes =>
        nodes.every(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1))).toBe(true);
      await start.click();
      await expect(page).toHaveURL(/\/a\/inventaire\/ajustements\/new/);
      await expect(page.locator('[data-field="scope"] select')).toHaveValue('area');
    });
  }
}

test('Stock overview respects read-only movement access', async ({ page }) => {
  await inventaire(page, { permissions: ['stock.view_movements'], server: { valueView: false } });
  await page.goto('/a/inventaire/apercu');
  await expect(page.locator('.o-stock-first__counted')).toBeVisible();
  await expect(page.locator('.o-stock-first__values, .o-stock-first a')).toHaveCount(0);
  await page.locator('.o-stock-recent header a').click();
  await expect(page).toHaveURL(/\/a\/inventaire\/historique$/);
});
