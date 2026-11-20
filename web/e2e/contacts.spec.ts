// W12 Contacts in the built app: customers (the Ventes screens) and suppliers (the Comptabilité screens) in one
// Odoo-look app, over the invented sales / accounting servers of the default mock.
import { expect, test } from '@playwright/test';
import { mockApi } from './mock-api';

const BUYER = ['partners.view', 'partners.edit', 'sales.view', 'purchases.view', 'purchase_prices.view'];

test.describe('K-01 / K-02 Contacts', () => {
  test('the tile opens the customers kanban; the list; a customer form', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto('/');
    await page.getByRole('link', { name: 'Contacts', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/contacts\/contacts$/);
    await expect(page.locator('.o-kanban__card').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot('contacts-kanban.png');
    expect(seen.some((r) => r.path === '/v1/op/customers.list')).toBe(true);
    await page.goto('/a/contacts/contacts?view=list');
    const first = page.locator('.o-list tbody tr').first();
    await expect(first).toBeVisible();
    await first.click();
    await expect(page).toHaveURL(/\/a\/contacts\/contacts\/[0-9a-f-]{36}$/);
    await expect(page.locator('.o-sheet')).toBeVisible();
  });

  test('Fournisseurs: the suppliers list on suppliers.list', async ({ page }) => {
    const seen = await mockApi(page, { permissions: BUYER });
    await page.goto('/a/contacts/fournisseurs?view=list');
    await expect(page.getByText('Bois du Moyen Atlas')).toBeVisible();
    expect(seen.some((r) => r.path === '/v1/op/suppliers.list')).toBe(true);
  });

  test('without purchases.view: no Fournisseurs entry', async ({ page, isMobile }) => {
    await mockApi(page, { permissions: ['partners.view'] });
    await page.goto('/a/contacts/contacts');
    await expect(page.locator('.o-kanban__card').first()).toBeVisible();
    if (!isMobile) await expect(page.getByRole('link', { name: 'Fournisseurs' })).toHaveCount(0);
    await page.goto('/a/contacts/fournisseurs');
    // B6: a screen the person has no right to says so (same address), with the way back home; no silent redirect
    await expect(page.getByText(/Vous n.avez pas accès à cet écran/)).toBeVisible();
    await expect(page.getByRole('link', { name: /Retour à l.accueil/ })).toBeVisible();
  });
});
