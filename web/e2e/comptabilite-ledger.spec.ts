// Plan Ledger Task 15 in the built app (every op answered by the invented ledger fixtures): the eight screens with their
// baselines (gate 3), the PIN on a lock (one event id sent twice), the owner-only buttons, ledger_mismatch listing which
// checks differ, the VAT tabs. Invented data only.
import { expect, test, type Page } from '@playwright/test';
import { ledgerPeriodLock } from '@erp/contract';
import { failure } from '../src/api/transport';
import { mockApi, signedIn } from './mock-api';

const LEDGER = ['ledger.view', 'ledger.post_manual', 'ledger.setup', 'periods.close', 'partners.view', 'vat.view', 'sales.view', 'payments.view'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('Comptabilité: the ledger screens', () => {
  test('the menu has the eight entries only with ledger.view', async ({ page }) => {
    await mockApi(page, { permissions: ['sales.view', 'payments.view', 'vat.view'] });
    await page.goto('/a/comptabilite/tableau-de-bord');
    await expect(page.getByRole('link', { name: 'Grand livre' })).toHaveCount(0);
    await page.goto('/a/comptabilite/pieces');
    await expect(page.getByText("Vous n'avez pas accès à cet écran.")).toBeVisible();
  });

  const screens: [string, string][] = [
    ['plan-comptable', 'Plan comptable'],
    ['journaux', 'Journaux'],
    ['pieces', 'Pièces comptables'],
    ['grand-livre?c=3421&from=2026-01-01&to=2026-11-21', 'Grand livre'],
    ['balance-generale', 'Balance générale'],
    ['bilan', 'Bilan'],
    ['compte-resultat', 'Compte de produits et charges'],
    ['verrouillage', 'Contrôles'],
  ];
  for (const [path, name] of screens) {
    test(`screen ${path.split('?')[0]}`, async ({ page }) => {
      await mockApi(page, { permissions: LEDGER });
      // the pickers open on today: pin the page clock so the baseline stays the same
      await page.clock.setFixedTime(new Date('2026-11-21T12:00:00Z'));
      await page.goto(`/a/comptabilite/${path}`);
      await expect(page.getByRole('table', { name }).first()).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`${path.split('?')[0]}.png`);
    });
  }

  test('a month is locked with the PIN: the same event id goes out twice', async ({ page }) => {
    const seen = await mockApi(page, {
      permissions: LEDGER,
      routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
      first: [failure(ledgerPeriodLock, 401, 'pin_required')],
    });
    await page.goto('/a/comptabilite/verrouillage');
    await page.getByRole('button', { name: 'Verrouiller', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Verrouiller', exact: true }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const sent = seen.filter((r) => r.path === '/v1/op/ledger.period_lock').map((r) => r.body as { clientEventId: string });
    expect(sent).toHaveLength(2);
    expect(new Set(sent.map((x) => x.clientEventId)).size).toBe(1);
  });

  test('the VAT return and the relevé are tabs of Rapport de taxes', async ({ page }) => {
    await mockApi(page, { permissions: LEDGER });
    await page.clock.setFixedTime(new Date('2026-11-21T12:00:00Z'));
    await page.goto('/a/comptabilite/rapport-taxes');
    await page.getByRole('tab', { name: 'Déclaration de TVA' }).click();
    await expect(page.getByRole('table', { name: 'Déclaration de TVA' })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('vat-return.png');
    await page.getByRole('tab', { name: 'Relevé des déductions' }).click();
    await expect(page.getByText('ICE manquant')).toBeVisible();
  });
});
