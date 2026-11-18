// W3 Comptabilité in the built app (every op answered by the invented fixtures): the home cards (null section =
// no card), the customer invoices with their payment pills and filters, payments (status with PIN, allocate,
// release), vendor bills without a file ("sans pièce", Checker, attach once), suppliers, Paramètres (owner).
import { expect, test, type Page } from '@playwright/test';
import { demoDashboard } from '../src/apps/comptabilite/fixtures';
import { mockApi } from './mock-api';

const ACCOUNTANT = ['sales.view', 'sales.manage', 'sales.post', 'partners.view', 'partners.edit', 'payments.view', 'payments.record', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'supplier_payments.view', 'supplier_payments.record', 'cash.view'];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('C-01 Tableau de bord', () => {
  test('the tile opens the cards; each count leads to the list with its filter', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT });
    await page.goto('/');
    await page.getByRole('link', { name: 'Comptabilité' }).click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/tableau-de-bord$/);
    const sales = page.getByRole('article', { name: 'Factures clients' });
    await expect(sales.locator('[data-stat="unpaid"]')).toContainText('7 Factures impayées');
    await expect(sales.locator('[data-stat="unpaid"]')).toContainText('45 175,50');
    await expect(page.getByRole('article', { name: 'Espèces' })).toContainText('12 500,75');
    await settle(page);
    await expect(page).toHaveScreenshot('dashboard.png');
    await sales.getByRole('link', { name: '2 Factures en retard' }).click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/factures\?f=overdue$/);
  });

  test('a section the person may not see has no card (never a 0)', async ({ page }) => {
    await mockApi(page, { permissions: ACCOUNTANT, compta: { dashboard: demoDashboard(['bills']) } });
    await page.goto('/a/comptabilite/tableau-de-bord');
    await expect(page.getByRole('article', { name: 'Factures fournisseurs' })).toBeVisible();
    await expect(page.getByRole('article')).toHaveCount(1);
    await expect(page.getByRole('article', { name: 'Factures fournisseurs' }).locator('[data-stat]')).toHaveCount(1);
  });
});
