// V8 in the built app (invented fixtures): Configuration › Unités de mesure opens our units list
// (units.list, page cut in the web), Nouveau / rename through units.save; Paramètres shows its sections, the
// Facturation boxes read-only; the stub lists (no table in the database) are absent from the pilot build.
import { expect, test } from './settled';
import { mockApi } from './mock-api';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { DEMO_UNITS } from '../src/apps/ventes/fixtures';

const ADMIN = [...DEMO_PERMISSIONS, 'catalog.edit', 'company.edit'];
const codes = (page: import('@playwright/test').Page) => page.locator('tr.o-list__row td[data-col="code"]');

test('Unités de mesure: open from the menu, rows from units.list, Nouveau saves a unit, rename one', async ({ page, isMobile }) => {
  const seen = await mockApi(page, { permissions: ADMIN });
  if (isMobile) await page.goto('/a/ventes/categories-udm');
  else {
    await page.goto('/a/ventes/devis');
    await page.getByRole('button', { name: 'Configuration', exact: true }).click();
    const menu = page.getByRole('menu');
    // pilot build: only what the database backs
    await expect(menu.getByRole('menuitem', { name: "Modes d'expédition" })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Étiquettes' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Attributs' })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Catégories de produits' })).toHaveCount(0);
    await menu.getByRole('menuitem', { name: "Unités de mesure" }).click();
  }
  await expect(page).toHaveURL(/\/a\/ventes\/categories-udm$/);
  await expect(codes(page)).toHaveText(['m²', 'Unité']);
  await expect(page.locator('tr.o-list__blank')).toHaveCount(0);
  expect(seen.filter((r) => r.path === '/v1/op/units.list').map((r) => r.body)).toEqual([{}]);
  // Nouveau
  await page.getByRole('link', { name: 'Nouveau' }).click();
  await page.getByRole('textbox', { name: 'Nom de l’unité' }).fill('kg');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('Enregistré')).toBeVisible();
  await expect(page).toHaveURL(/\/a\/ventes\/categories-udm\/[0-9a-f-]{36}$/);
  // back to the list: three units, sorted
  await page.goto('/a/ventes/categories-udm');
  await expect(codes(page)).toHaveText(['kg', 'm²', 'Unité']);
  // rename m²
  await page.getByRole('cell', { name: 'm²', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/a/ventes/categories-udm/${DEMO_UNITS[1]!.id}$`));
  const code = page.getByRole('textbox', { name: 'Nom de l’unité' });
  await expect(code).toHaveValue('m²');
  await code.fill('Mètre carré');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('Enregistré')).toBeVisible();
  expect(seen.filter((r) => r.path === '/v1/op/units.save').map((r) => r.body)).toEqual([{ code: 'kg' }, { id: DEMO_UNITS[1]!.id, code: 'Mètre carré' }]);
});

test('Unités de mesure without catalog.edit: no Nouveau, read-only unit', async ({ page }) => {
  await mockApi(page, { permissions: DEMO_PERMISSIONS });
  await page.goto('/a/ventes/categories-udm');
  await expect(codes(page)).toHaveText(['m²', 'Unité']);
  await expect(page.getByRole('link', { name: 'Nouveau' })).toHaveCount(0);
  await page.getByRole('cell', { name: 'Unité', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Unité' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Nom de l’unité' })).toHaveCount(0);
});

test('Paramètres: the pilot sections (Devis & Commandes, Facturation); Prix TTC editable; Facturation en service read-only; TVA rates', async ({ page }) => {
  const seen = await mockApi(page, { permissions: ADMIN });
  await page.goto('/a/ventes/parametres');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['Devis et commandes', 'Facturation']);
  await expect(page.getByRole('checkbox', { name: 'Verrouiller les ventes confirmées' })).toBeEnabled();
  await expect(page.getByRole('checkbox', { name: 'Prix TTC' })).toBeEnabled();
  await expect(page.getByRole('checkbox', { name: 'Prix TTC' })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Facturation en service' })).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: 'Facturation en service' })).not.toBeChecked();
  await expect(page.getByText('Lecture seule', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Facturation' }).locator('.o-settings__box').filter({ has: page.getByRole('checkbox', { name: 'Facturation en service' }) }).getByText('Lecture seule')).toBeVisible();
  await expect(page.getByText('20 %, 14 % (plus en vigueur en 2026), Exonéré (0 %)')).toBeVisible();
  // pilot build: no stub box
  await expect(page.getByText('Variantes', { exact: true })).toHaveCount(0);
  // B31: nothing changed, so there is nothing to save
  await expect(page.getByRole('button', { name: 'Enregistrer', exact: true })).toBeDisabled();
  expect(seen.filter((r) => /company\.set_|vat\.save/.test(r.path))).toEqual([]);
});

test('stub lists (no table in the database) are "not built" in the pilot build, nothing asked', async ({ page }) => {
  const seen = await mockApi(page, { permissions: ADMIN });
  for (const action of ['config-equipes', 'modes-expedition', 'etiquettes', 'attributs', 'categories-produits']) {
    await page.goto(`/a/ventes/${action}`);
    await expect(page.getByText('Cet écran arrive bientôt.')).toBeVisible();
  }
  expect(seen.filter((r) => r.path === '/v1/op/web.no_data')).toEqual([]);
});

test('baseline: unités de mesure list', async ({ page }) => {
  await mockApi(page, { permissions: ADMIN });
  await page.goto('/a/ventes/categories-udm');
  await expect(codes(page)).toHaveText(['m²', 'Unité']);
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('unites-list.png');
});

test('baseline: unit form', async ({ page }) => {
  await mockApi(page, { permissions: ADMIN });
  await page.goto(`/a/ventes/categories-udm/${DEMO_UNITS[0]!.id}`);
  await expect(page.getByRole('textbox', { name: 'Nom de l’unité' })).toHaveValue('Unité');
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('unite-form.png');
});

test('baseline: paramètres (pilot sections)', async ({ page }) => {
  await mockApi(page, { permissions: ADMIN });
  await page.goto('/a/ventes/parametres');
  await expect(page.getByText('20 %, 14 % (plus en vigueur en 2026), Exonéré (0 %)')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('parametres-pilot.png');
});
