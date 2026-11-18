// V4b in the built app (customers.list / customers.update answered by invented fixtures): open Clients from
// the menu, filter Sociétés, switch to the list, open a customer, change the ICE (goes to the Checker).
import { expect, test } from '@playwright/test';
import { demoCustomers } from '../src/apps/ventes/clients.fixtures';
import { mockApi } from './mock-api';

const all = demoCustomers();
const active = all.filter((c) => c.active);

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test('Clients: open from the menu, filter Sociétés, list view, open a customer, legal change to the Checker', async ({ page, isMobile }) => {
  test.skip(isMobile, 'menus on the desktop frame');
  await page.goto('/a/ventes/devis');
  await page.getByRole('button', { name: 'Commandes', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Clients', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/clients$/);
  await expect(page.getByText(`1-${active.length} / ${active.length}`)).toBeVisible();
  await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Sociétés' }).click();
  const companies = active.filter((c) => c.isCompany).length;
  await expect(page.getByText(`1-${companies} / ${companies}`)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Liste' }).click();
  await expect(page.locator('tr.o-list__row')).toHaveCount(companies);
  await page.getByRole('cell', { name: 'Atelier Atlas', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/clients\/0{8}-/);
  await expect(page.getByRole('textbox', { name: 'Nom' })).toHaveValue('Atelier Atlas');
  await expect(page.getByRole('radio', { name: 'Société' })).toBeChecked();
  await page.getByRole('textbox', { name: 'ICE' }).fill('009988776000011');
  await page.getByRole('button', { name: 'Enregistrer manuellement' }).click();
  await expect(page.getByText(/envoyées au Contrôleur/)).toBeVisible();
});

test('baseline: clients kanban', async ({ page }) => {
  await page.goto('/a/ventes/clients');
  await expect(page.getByText(`1-${active.length} / ${active.length}`)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('clients-kanban.png');
});

test('baseline: customer form', async ({ page }) => {
  await page.goto(`/a/ventes/clients/${all[0]!.id}`);
  await expect(page.getByRole('textbox', { name: 'Nom' })).toHaveValue('Atelier Atlas');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('customer-form.png');
});
