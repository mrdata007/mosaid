// V4a + verdict V4 Brief B + plan 4b Brief W in the built app (orders.* answered by invented fixtures): open
// the Commandes list, filter "À facturer", open an order; cancel an order; turn on "Verrouiller les ventes
// confirmées", lock, unlock, cancel; the calendar keeps the list's filter and search.
import { expect, test, type Page } from './settled';
import { fullForm } from './full-form';
import { demoOrders, FORM_ORDERS } from '../src/apps/ventes/commandes.fixtures';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { mockApi, formAction } from './mock-api';
import { expectPager } from './pager';
import { pickView } from './view-switch';

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Commandes: open the list from the menu, filter À facturer, open an order', async ({ page, isMobile }) => {
  test.skip(isMobile, 'menus on the desktop frame');
  await page.goto('/a/ventes/devis');
  await page.getByRole('button', { name: 'Commandes', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Commandes clients', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/commandes$/);
  await expectPager(page, '1-80', 95);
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
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Commande client');
  await expect(page.getByRole('button', { name: /Livraison\s*1/ })).toBeVisible();
  // back to the filtered list
  await page.getByRole('link', { name: 'Commandes clients' }).click();
  await expect(page.getByText(`1-${n} / ${n}`)).toBeVisible();
});

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
}

test('cancel an order: the dialog names it and its customer; confirm -> Annulé, same BC number, no PIN', async ({ page }) => {
  const seen = await mockApi(page);
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}`);
  await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
  await expect(page.locator('.o-form-view .o-btn--primary:visible')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Annuler', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Annuler', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Annuler la commande BC-2026-0087 de Atelier Atlas ?');
  await expect(dialog).toContainText('Elle garde son numéro. Un bon de livraison en brouillon est annulé avec elle.');
  await expect(dialog.locator('input')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Annuler la commande' }).click();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Annulée');
  await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Annuler', exact: true })).toHaveCount(0);
  expect(seen.filter((r) => r.path === '/v1/op/orders.cancel').map((r) => r.body)).toEqual([{ orderId: FORM_ORDERS.open }]);
});

test('an order with a posted delivery note: cancel answers in a plain sentence', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Annuler', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Annuler la commande' }).click();
  await expect(page.getByRole('alert')).toContainText('Un bon de livraison ou une facture existe déjà pour cette commande.');
});

/** The open order's buttons; on a phone two stay in the bar and the rest are under "Actions" (B12). */
async function expectButtons(page: Page, isMobile: boolean, lock: string) {
  const names = ['Créer une livraison', 'Créer une facture', 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu', lock];
  await expect(page.locator('.o-statusbar__buttons button')).toHaveText(isMobile ? names.slice(0, 2) : names);
  if (!isMobile) return;
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  for (const name of names.slice(2)) await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
}

test('lock as Odoo: tick the setting in Paramètres, Verrouiller (no dialog) -> badge, no Annuler; Déverrouiller; then cancel', async ({ page, isMobile }) => {
  const seen = await mockApi(page, { permissions: [...DEMO_PERMISSIONS, 'company.edit'] });
  // setting off: the open order has no Verrouiller
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}`);
  await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Annuler', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Verrouiller', exact: true })).toHaveCount(0);
  // Ventes › Configuration › Paramètres: tick, Enregistrer
  if (isMobile) await page.goto('/a/ventes/parametres');
  else {
    await page.getByRole('button', { name: 'Configuration', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Paramètres', exact: true }).click();
  }
  await expect(page).toHaveURL(/\/a\/ventes\/parametres$/);
  const tick = page.getByRole('checkbox', { name: 'Verrouiller les ventes confirmées' });
  await expect(tick).not.toBeChecked();
  await tick.check();
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText('Enregistré', { exact: true })).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/company.set_lock_confirmed_orders').map((r) => r.body)).toEqual([{ on: true }]);
  // back on the order: Verrouiller after Annuler, one click, no dialog
  await page.goto(`/a/ventes/commandes/${FORM_ORDERS.open}`);
  await expectButtons(page, isMobile, 'Verrouiller');
  await formAction(page, isMobile, 'Verrouiller');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.o-sheet__badge')).toHaveText('Verrouillé');
  await expectButtons(page, isMobile, 'Déverrouiller');
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Commande client');
  // unlock, then cancel works
  await formAction(page, isMobile, 'Déverrouiller');
  await expect(page.locator('.o-sheet__badge')).toHaveCount(0);
  await page.getByRole('button', { name: 'Actions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Annuler', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Annuler la commande' }).click();
  await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Annulée');
  const ops = seen.filter((r) => /orders\.(lock|unlock|cancel)$/.test(r.path)).map((r) => r.path.replace('/v1/op/', ''));
  expect(ops).toEqual(['orders.lock', 'orders.unlock', 'orders.cancel']);
  // no "Clôturer" anywhere
  await expect(page.getByText(/Clôturer/)).toHaveCount(0);
});

test('Commandes calendar keeps the filter and the search: each orders.calendar request carries them', async ({ page, isMobile }) => {
  test.skip(isMobile, 'view switcher on the desktop frame');
  const seen = await mockApi(page);
  await page.goto('/a/ventes/commandes?f=to_invoice&q=customer:Zitoune');
  await settle(page);
  const box = page.locator('.o-searchview__box');
  await expect(box).toContainText('À facturer');
  await expect(box).toContainText('Zitoune');
  await pickView(page, 'Calendrier');
  await settle(page);
  await expect(box).toContainText('À facturer');
  await expect(box).toContainText('Zitoune');
  await expect(page.locator('.o-not-applied[role="note"]')).toHaveCount(0);
  const cal = () => seen.filter((r) => r.path === '/v1/op/orders.calendar');
  await expect.poll(() => cal().length).toBeGreaterThan(0);
  for (const r of cal()) expect(r.body).toMatchObject({ filters: ['to_invoice'], search: { field: 'customer', text: 'Zitoune' } });
  await pickView(page, 'Liste');
  await settle(page);
  await expect(box).toContainText('Zitoune');
});

// gate 3: our own drift (invented data)
test('baseline: commandes list', async ({ page }) => {
  await page.goto('/a/ventes/commandes');
  await expectPager(page, '1-80', 95);
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('commandes-list.png');
});

for (const [kind, id] of Object.entries(FORM_ORDERS)) {
  test(`baseline: order ${kind}`, async ({ page, isMobile }) => {
    await page.goto(`/a/ventes/commandes/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeVisible();
    // a confirmed order opens on its reading page on a computer: the fields and the lines table are behind it
    // (a locked one is still in the full form)
    if (kind !== 'locked') await fullForm(page, isMobile);
    await expect(page.locator('.o-field__hint, .o-lines__row').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    await expect(page).toHaveScreenshot(`order-${kind}.png`);
  });
}
