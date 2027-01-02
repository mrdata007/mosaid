// G6 small fixes (UI review 2026-11-30) in the built app, at 894 px and 375 px, French and Arabic (RTL). Invented data only.
import { expect, test, type Page } from '@playwright/test';
import { bankAccountsList, bankDepositsList, mePermissions, stockItems, stockReorder, usagesToConfirm } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { CRM_ROLE_CODES, crmServer } from '../src/apps/crm/fixtures';
import { fabricationServer } from '../src/apps/fabrication/fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { INV_RETURNS, inventaireServer, invItemId } from '../src/apps/inventaire/fixtures';
import { formServer, mockApi, signedIn, type SeenRequest } from './mock-api';

const ALL = ['stock.view_movements', 'stock.post', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'sales.view', 'sales.manage', 'sales.post', 'partners.view', 'partners.edit', 'catalog.edit', 'payments.view', 'payments.record', 'cash.manage', 'production.manage', 'production.confirm', 'production.draft', 'costs.view', 'stock_value.view', 'supplier_payments.view', 'purchase_prices.view'];

function inventaire(page: Page, first: FixtureEntry[] = []): Promise<SeenRequest[]> {
  return mockApi(page, { routes: signedIn, ops: [...first, fixture(mePermissions, ALL), ...companyServer(), ...planFixtures(), ...inventaireServer().entries.filter((e) => !first.some((f) => f.op === e.op)), ...chatterServer().entries] });
}

async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}

const UNDER_MIN = [
  { itemId: invItemId(1), code: 'IT-0101', name: 'Carreau 60x60 gris', unitCode: 'Unité', qtyBase: '51.000', minQtyBase: '100.000', onOrderQtyBase: '0.000', suggestedQtyBase: '49.000' },
  { itemId: invItemId(3), code: 'IT-0103', name: 'Robinet mitigeur', unitCode: 'Unité', qtyBase: '2.000', minQtyBase: '10.000', onOrderQtyBase: '0.000', suggestedQtyBase: '8.000' },
];

test.describe('G6 Stock and Réassort', () => {
  test('Stock opens with "Produits disponibles" on, and the list asks the server for it', async ({ page }) => {
    const seen = await inventaire(page);
    await page.goto('/a/inventaire/stock');
    await expect(page.locator('.o-facet', { hasText: 'Produits disponibles' })).toBeVisible();
    const asked = seen.filter((r) => r.path === `/v1/op/${stockItems.name}`).map((r) => (r.body as { filters: string[] }).filters);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((f) => f.includes('in_stock'))).toBe(true);
  });

  test('Réassort: Commander opens the order dialog for every product under its minimum (no row to tick first)', async ({ page }) => {
    await inventaire(page, [fixture(stockReorder, () => UNDER_MIN)]);
    await page.goto('/a/inventaire/reassort');
    await expect(page.getByText('2 produits sous le minimum')).toBeVisible();
    await page.getByRole('button', { name: 'Commander', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Commande ponctuelle' });
    await expect(dialog.getByRole('textbox', { name: /Quantité à acheter.*Carreau/ })).toHaveValue('49');
    await expect(dialog.getByRole('textbox', { name: /Quantité à acheter.*Robinet/ })).toHaveValue('8');
  });

  test('Réassort in Arabic: the button and the count are translated', async ({ page }) => {
    await inventaire(page, [fixture(stockReorder, () => UNDER_MIN.slice(1))]);
    await page.goto('/a/inventaire/reassort?lang=ar');
    await expect(page.getByRole('button', { name: 'طلب الشراء', exact: true })).toBeVisible();
    await expect(page.getByText('منتج واحد تحت الحد الأدنى')).toBeVisible();
    await noSideScroll(page);
  });
});

test.describe('G6 Retours', () => {
  test('the note is on the sheet without opening a tab', async ({ page }) => {
    await inventaire(page);
    await page.goto(`/a/inventaire/retours/${INV_RETURNS.draft}`);
    await expect(page.getByRole('textbox', { name: 'Note' })).toHaveValue('Deux cartons écrasés');
    await expect(page.getByRole('tab', { name: 'Note' })).toHaveCount(0);
    await noSideScroll(page);
  });
});

test.describe('G6 Consommations à valider', () => {
  test('a slow answer shows "Chargement…" in words, then the lines', async ({ page }) => {
    await mockApi(page, { routes: signedIn, ops: [fixture(mePermissions, ALL), ...companyServer(), ...planFixtures(), ...fabricationServer().entries, ...chatterServer().entries] });
    await page.route(`**/v1/op/${usagesToConfirm.name}`, async (route) => {
      await new Promise((r) => setTimeout(r, 6000));
      await route.fallback();
    });
    await page.goto('/a/fabrication/consommations');
    await expect(page.getByText('Chargement…', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '2026/0001' })).toBeVisible();
    await expect(page.getByText('Chargement…', { exact: true })).toHaveCount(0);
  });
});

test.describe('G6 Comptabilité', () => {
  test('Avoirs: the Paiement column says "Imputé sur la facture" for a posted credit note', async ({ page }) => {
    await mockApi(page, { permissions: ALL });
    await page.goto('/a/comptabilite/avoirs');
    await expect(page.getByText('Imputé sur la facture').first()).toBeVisible();
  });

  test('Avoirs in Arabic', async ({ page }) => {
    await mockApi(page, { permissions: ALL });
    await page.goto('/a/comptabilite/avoirs?lang=ar');
    await expect(page.getByText('مخصوم من الفاتورة').first()).toBeVisible();
  });

  test('Comptes bancaires: the button ends the title row, as on the list screens', async ({ page, isMobile }) => {
    const account = { id: '00000000-0000-4000-8000-000000000a01', label: 'Compte principal', bankName: 'Banque Démo', ribLast4: '1234', isDefault: true, active: true };
    await mockApi(page, { permissions: ALL, first: [fixture(bankAccountsList, [account])] });
    await page.goto('/a/comptabilite/comptes-bancaires');
    const button = page.getByRole('button', { name: 'Nouveau compte bancaire' });
    await expect(button).toBeVisible();
    // DESIGN.md "Page header": title first, Nouveau at the far end; on a phone Nouveau stays first in the DOM only
    const title = page.locator('.o-cp').getByText('Comptes bancaires', { exact: true }).first();
    const place = page.locator(isMobile ? '.o-cp__start' : '.o-cp__actions');
    await expect(place.locator('> *').first()).toContainText('Nouveau compte bancaire');
    const b = (await button.boundingBox())!;
    const t = (await title.boundingBox())!;
    if (isMobile) expect(t.x < b.x || t.y < b.y).toBe(true); // beside the title, or under a long one
    else {
      expect(b.x).toBeGreaterThan(t.x + t.width);
      expect(Math.abs(b.y + b.height / 2 - (t.y + t.height / 2))).toBeLessThanOrEqual(2);
    }
    await noSideScroll(page);
  });

  test('Remises: an empty list says why, without "Cliquez sur Nouveau"', async ({ page }) => {
    await mockApi(page, { permissions: ALL, first: [fixture(bankDepositsList, [])] });
    await page.goto('/a/comptabilite/remises');
    await expect(page.getByText('Aucune remise en banque')).toBeVisible();
    await expect(page.getByText(/Cliquez sur/)).toHaveCount(0);
  });
});

test.describe('G6 Achats Analyse', () => {
  test('both filter chips are fully visible (they wrap in the box, they do not scroll inside it)', async ({ page }, testInfo) => {
    await mockApi(page, { permissions: ALL });
    await page.goto('/a/achats/analyse');
    const chips = page.locator('.o-searchview .o-facet');
    await expect(chips).toHaveCount(2);
    const outer = (await page.locator('.o-searchview__box').boundingBox())!;
    const [first, second] = await chips.all();
    const a = (await first!.boundingBox())!;
    const b = (await second!.boundingBox())!;
    for (const r of [a, b]) {
      expect(r.x).toBeGreaterThanOrEqual(outer.x - 1);
      expect(r.x + r.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
      expect(r.y + r.height).toBeLessThanOrEqual(outer.y + outer.height + 1);
    }
    // never on top of each other: side by side or one under the other
    expect(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('analyse-after.png') });
    await noSideScroll(page);
  });
});

test.describe('G6 CRM pipeline', () => {
  function crm(page: Page) {
    const codes = [...CRM_ROLE_CODES.owner];
    const sales = formServer();
    const server = crmServer({ codes, customers: () => sales.customers.customers, createQuote: () => '00000000-0000-4000-8155-000000000001' });
    return mockApi(page, { routes: signedIn, sales, permissions: codes, first: server.entries });
  }

  test('a drag hint over the board; the four stages share a tablet width', async ({ page }) => {
    await crm(page);
    await page.goto('/a/crm/pipeline');
    await expect(page.getByText('Glissez une carte vers une autre étape pour la déplacer.')).toBeVisible();
    const width = page.viewportSize()!.width;
    const stage = page.getByRole('region', { name: 'Gagné' });
    await expect(stage).toBeAttached();
    if (width >= 768) {
      // all four stages are inside the screen: nothing to scroll sideways
      const r = (await stage.boundingBox())!;
      expect(r.x + r.width).toBeLessThanOrEqual(width + 1);
      expect(await page.locator('.o-dragboard').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  });

  test('the hint in Arabic', async ({ page }) => {
    await crm(page);
    await page.goto('/a/crm/pipeline?lang=ar');
    await expect(page.getByText('اسحب البطاقة إلى مرحلة أخرى لنقلها.')).toBeVisible();
  });
});

test.describe('G6 Clients cards', () => {
  test('initials in a circle, no grey placeholder picture', async ({ page }) => {
    await mockApi(page, { permissions: ALL });
    await page.goto('/a/ventes/clients');
    await expect(page.locator('.o-directory-avatar').first()).toBeVisible();
    await expect(page.locator('.o-directory-card img, .o-kanban__picture svg')).toHaveCount(0);
    await expect(page.locator('.o-directory-card', { hasText: 'Atelier Atlas' }).locator('.o-directory-avatar')).toHaveText('AA');
    await noSideScroll(page);
  });
});
