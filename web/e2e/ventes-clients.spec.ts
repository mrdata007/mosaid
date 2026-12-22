// V4b + verdict V4 Brief B in the built app (customers.* answered by invented fixtures): open Clients from
// the menu, filter Sociétés, switch to the list, open a customer, change the ICE (goes to the Checker);
// create a customer (no picture field); find an archived one with "Archivé" and un-archive it.
import { expect, test } from './settled';
import { demoCustomers } from '../src/apps/ventes/clients.fixtures';
import { mockApi } from './mock-api';
import { pickView } from './view-switch';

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
  await pickView(page, 'Liste');
  await expect(page.locator('tr.o-list__row')).toHaveCount(companies);
  await page.getByRole('cell', { name: 'Atelier Atlas', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/clients\/0{8}-/);
  await expect(page.getByRole('textbox', { name: 'Nom' })).toHaveValue('Atelier Atlas');
  await expect(page.getByRole('radio', { name: 'Société' })).toBeChecked();
  await page.getByRole('textbox', { name: 'ICE' }).fill('009988776000011');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText(/envoyées au Vérificateur/)).toBeVisible();
});

test('create a customer: no picture field, drawn silhouette; saved -> the Checker toast and status line', async ({ page }) => {
  const seen = await mockApi(page);
  await page.goto('/a/ventes/clients');
  await page.getByRole('link', { name: 'Nouveau' }).first().click();
  await expect(page).toHaveURL(/\/a\/ventes\/clients\/new$/);
  await expect(page.locator('.o-sheet input[type="file"], .o-sheet img')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Particulier' }).check();
  await expect(page.locator('.o-sheet__picture svg')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Nom' }).fill('Hassan K.');
  await page.getByRole('textbox', { name: 'Ville', exact: true }).fill('Fès');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText(/Client créé/)).toBeVisible();
  await expect(page).toHaveURL(/\/a\/ventes\/clients\/0{8}-/);
  await expect(page.getByText(/En attente du Vérificateur/)).toBeVisible();
  const created = seen.filter((r) => r.path === '/v1/op/customers.create').map((r) => r.body);
  expect(created).toEqual([{ name: 'Hassan K.', legal: { isCompany: false, city: 'Fès' } }]);
});

test('find an archived customer with the Archivé filter and un-archive it from the gear', async ({ page, isMobile }) => {
  test.skip(isMobile, 'search panel on the desktop frame');
  const archived = all.filter((c) => !c.active);
  await mockApi(page);
  await page.goto('/a/ventes/clients?view=list');
  await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Archivé' }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.o-searchview__box')).toContainText('Archivé');
  await expect(page.locator('tr.o-list__row')).toHaveCount(archived.length);
  await page.getByRole('cell', { name: archived[0]!.name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: archived[0]!.name })).toBeVisible();
  await page.getByRole('button', { name: 'Actions' }).click();
  await page.getByRole('menuitem', { name: 'Désarchiver' }).click();
  await expect(page.getByRole('textbox', { name: 'Nom' })).toHaveValue(archived[0]!.name);
});

// The two looks of a kanban: the plain one of Ventes, and the directory of Contacts with its "Par ville" button.
for (const path of ['/a/ventes/clients', '/a/contacts/contacts'])
  test(`${path} grouped by city: each column says its city, whole, behind a small arrow`, async ({ page }) => {
    await page.goto(`${path}?view=kanban&g=city`);
    const heads = page.locator('.o-kanban__column-toggle');
    await expect(heads).toHaveText([...new Set(active.map((c) => c.city))].sort().map((city) => city ?? 'Aucun'));
    for (const head of await heads.all()) {
      const arrow = (await head.locator('svg').boundingBox())!;
      expect(Math.max(arrow.width, arrow.height)).toBeLessThan(20);
      const name = await head.locator('.o-kanban__column-title').evaluate((el) => ({ shown: el.clientWidth, needed: el.scrollWidth }));
      expect(name.shown).toBeGreaterThan(20);
      expect(name.needed).toBeLessThanOrEqual(name.shown);
    }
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
