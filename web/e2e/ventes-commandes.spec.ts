// V4a in the built app (orders.list / orders.get answered by invented fixtures): open the Commandes list,
// filter "À facturer", open an order; the form shows the order's state and smart button.
import { expect, test } from '@playwright/test';
import { demoOrders, FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { mockApi } from './mock-api';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Commandes: open the list from the menu, filter À facturer, open an order', async ({ page, isMobile }) => {
  test.skip(isMobile, 'menus on the desktop frame');
  await page.goto('/a/ventes/devis');
  await page.getByRole('button', { name: 'Commandes', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Commandes', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/commandes$/);
  await expect(page.getByText('1-80 / 95')).toBeVisible();
  await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'À facturer' }).click();
  const n = demoOrders().filter((o) => o.invoiceStatus === 'to_invoice').length;
  await expect(page.getByText(`1-${n} / ${n}`)).toBeVisible();
  await page.keyboard.press('Escape');
  const first = page.locator('tr.o-list__row').first();
  await expect(first.locator('.o-badge')).toHaveText('À facturer');
  const number = (await first.locator('td[data-col="number"]').textContent())!.trim();
  await first.click();
  await expect(page).toHaveURL(/\/a\/ventes\/commandes\/0{8}-/);
  await expect(page.getByRole('heading', { level: 1, name: number })).toBeVisible();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Bon de commande');
  await expect(page.getByRole('button', { name: /Livraison\s*1/ })).toBeVisible();
  // back to the filtered list
  await page.getByRole('link', { name: 'Bons de commandes' }).click();
  await expect(page.getByText(`1-${n} / ${n}`)).toBeVisible();
});

// gate 3: our own drift (invented data)
test('baseline: commandes list', async ({ page }) => {
  await page.goto('/a/ventes/commandes');
  await expect(page.getByText('1-80 / 95')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('commandes-list.png');
});

for (const [kind, id] of Object.entries(FORM_ORDERS)) {
  test(`baseline: order ${kind}`, async ({ page }) => {
    await page.goto(`/a/ventes/commandes/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
    await expect(page.locator('.o-field__hint, .o-lines__row').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`order-${kind}.png`);
  });
}
