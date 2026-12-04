// GW4 (wholesale) in the built app, every op answered by the invented portfolio server: M-C-80 Portefeuille
// (filters, kanban by state), M-C-81 Remise en banque (pick cheques -> Enregistrer -> Valider with the PIN -> REM-
// number, one event id), M-C-82 Relevé client (balances), M-C-83 Factures hors délai (two bands). Our own baselines
// (Mosaid screens, no reference) at both sizes (desktop and phone projects).
import { expect, test, type Page } from './settled';
import { bankDepositsDone, vatSummary } from '@erp/contract';
import { failure, fixture } from '../src/api/transport';
import { slipId } from '../src/apps/comptabilite/portfolio.fixtures';
import { mockApi, signedIn } from './mock-api';

const ACCOUNTANT = ['sales.view', 'partners.view', 'payments.view', 'payments.record', 'supplier_payments.view', 'supplier_payments.record', 'purchases.view', 'company.edit'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.beforeEach(async ({ page }) => {
  // the fixture server's today is 2026-11-18 (a Wednesday): the page's dates agree
  await page.clock.setFixedTime(new Date('2026-11-18T12:00:00Z'));
});

test.describe('M-C-80 Portefeuille', () => {
  test('by agreed cashing day; En retard; Fournisseurs; kanban by state', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/portefeuille');
    await expect(page.getByRole('columnheader', { name: "Date d'encaissement convenue" })).toBeVisible();
    await expect(page.getByRole('row', { name: /3301/ })).toContainText('8 jours de retard');
    await settle(page);
    await expect(page).toHaveScreenshot('portefeuille-list.png');
    await page.goto('/a/comptabilite/portefeuille?f=late');
    await expect(page.getByRole('row', { name: /3301/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /7790/ })).toHaveCount(0);
    await page.goto('/a/comptabilite/portefeuille?f=week');
    await expect(page.getByRole('row', { name: /5512/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /7790/ })).toHaveCount(0);
    await page.goto('/a/comptabilite/portefeuille?f=suppliers');
    await expect(page.getByRole('row', { name: /0042/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /5512/ })).toHaveCount(0);
    await page.goto('/a/comptabilite/portefeuille?view=kanban');
    await expect(page.getByRole('region', { name: 'En portefeuille' })).toContainText('5512');
    await expect(page.getByRole('region', { name: 'Impayé' })).toContainText('0091');
    await settle(page);
    await expect(page).toHaveScreenshot('portefeuille-kanban.png');
  });
});

test.describe('M-C-81 Remise en banque', () => {
  test('pick two cheques, Enregistrer, Valider with the PIN: REM- number, one event id, cheques deposited', async ({ page }) => {
    // Allow time on the Windows runner for the draft reload, PIN confirmation and final portfolio check.
    test.setTimeout(60_000);
    const seen = await mockApi(page, {
      permissions: ACCOUNTANT,
      routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
      first: [failure(bankDepositsDone, 401, 'pin_required')],
    });
    await page.goto('/a/comptabilite/remises');
    await expect(page.getByRole('row', { name: /REM-2026-0001/ })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('remises-list.png');
    await page.getByRole('link', { name: 'Nouveau' }).click();
    for (const [n, number] of [[1, '5512'], [2, '3301']] as const) {
      await page.getByRole('button', { name: 'Ajouter un chèque ou une LCN' }).click();
      const picker = page.getByRole('combobox', { name: `Chèque / LCN ${n}` });
      await picker.click();
      await picker.fill(number);
      await page.getByRole('option', { name: new RegExp(number) }).click();
    }
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.locator('.o-lines')).toContainText('12 000,00');
    await expect(page.locator('.o-lines')).toContainText('8 450,50');
    // the saved draft as it is read back (and no "Enregistré" toast over the total)
    await page.reload();
    await expect(page.locator('.o-lines')).toContainText('8 450,50');
    await settle(page);
    await expect(page).toHaveScreenshot('remise-draft.png');
    await page.getByRole('button', { name: 'Valider' }).click();
    const dialog = page.getByRole('dialog', { name: 'Valider la remise' });
    await dialog.getByRole('button', { name: 'Valider' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider' }).last().click();
    await expect(page.getByText('REM-2026-0002').first()).toBeVisible();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Déposée');
    await expect(page.getByRole('button', { name: 'Valider' })).toHaveCount(0);
    const sent = seen.filter((r) => r.path === '/v1/op/bank_deposits.done').map((r) => r.body as { clientEventId: string });
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((x) => x.clientEventId)).size).toBe(1);
    await page.goto('/a/comptabilite/portefeuille?f=week');
    await expect(page.getByRole('row', { name: /5512/ })).toContainText('Déposé');
  });

  test('a done slip is read only with its REM- number and remittance PDF print button', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto(`/a/comptabilite/remises/${slipId(1)}`);
    await expect(page.getByText('REM-2026-0001').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Imprimer le bordereau (PDF)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Valider' })).toHaveCount(0);
    await settle(page);
    await expect(page).toHaveScreenshot('remise-done.png');
  });
});

test.describe('M-C-82 Relevé client', () => {
  test('a customer and a period: opening, running balance, closing', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/releve-client');
    await expect(page.getByText('Choisissez un client pour voir son relevé.')).toBeVisible();
    const box = page.getByRole('combobox', { name: 'Client' });
    await box.click();
    await box.fill('Atlas');
    await page.getByRole('option', { name: 'Atelier Atlas' }).click();
    await expect(page.getByTestId('statement-closing')).toContainText('10 500,00');
    await expect(page.getByRole('row', { name: /FA-2026-0057/ })).toContainText('24 000,00');
    await settle(page);
    await expect(page).toHaveScreenshot('releve-client.png');
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Client' })).toHaveValue('Atelier Atlas');
    await expect(page.getByTestId('statement-closing')).toContainText('10 500,00');
  });
});

test.describe('M-C-83 Factures fournisseurs hors délai', () => {
  test('two bands for the accountant, no penalty computed', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/a/comptabilite/factures-hors-delai');
    await expect(page.getByRole('region', { name: 'Plus de 120 jours' })).toContainText('CF-0912');
    await expect(page.getByRole('region', { name: 'De 61 à 120 jours' })).toContainText('F-221');
    await expect(page.getByRole('note')).toContainText("aucune pénalité n'est calculée");
    await settle(page);
    await expect(page).toHaveScreenshot('factures-hors-delai.png');
  });
});

test.describe('A2: Rapport de taxes on a 375 px phone (FR and AR)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const lang of ['fr', 'ar'] as const) {
    test(`stacked rows show rate, base HT and TVA without clipping or overflow (${lang})`, async ({ page }) => {
      await mockApi(page, {
        permissions: [...ACCOUNTANT, 'vat.view'],
        first: [
          fixture(vatSummary, {
            lines: [
              { side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 23_663_512_45, vatCentimes: 4_732_702_49 },
              { side: 'deductible', source: 'supplier_invoice', vatRateBp: 1000, baseHtCentimes: 1_250_000, vatCentimes: 125_000 },
            ],
            settled: [{ side: 'collected', vatCentimes: 4_732_702_49 }],
          }),
        ],
      });
      await page.goto(`/a/comptabilite/rapport-taxes?lang=${lang}`);
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await settle(page);
      const table = page.locator('.o-pf-table').first();
      await expect(table).toBeVisible();
      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(pageOverflow).toBeLessThanOrEqual(0);
      const numCells = table.locator('tbody td[data-num]');
      const count = await numCells.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) {
        const cell = numCells.nth(i);
        const box = (await cell.boundingBox())!;
        expect(box.width).toBeGreaterThan(20);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(376);
        const clipped = await cell.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(clipped, `${lang} cell ${i} clipped`).toBeLessThanOrEqual(1);
      }
    });
  }
});
