// W7b Fabrication in the built app (every op answered by the invented Fabrication server): the tile opens the runs
// on À faire, a new run, Clôturer refused while a line waits then done once it is decided, the run's Vue
// d'ensemble (minutes, no labour without costs.view), Consommations à valider, Atelier en direct, a product's steps.
// Gate 3 baselines of the main screens (desktop).
import { expect, test, type Page } from './settled';
import { mePermissions, runsClose, runsCreate, usagesConfirm } from '@erp/contract';
import { fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { FAB_PRODUCTS, FAB_RUNS, fabricationServer, type FabricationOptions } from '../src/apps/fabrication/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const MANAGER = ['production.manage', 'production.confirm', 'production.draft', 'catalog.edit', 'stock.view_movements', 'stock.post'];

function fabrication(page: Page, o: { permissions?: string[]; first?: FixtureEntry[]; server?: FabricationOptions } = {}): Promise<SeenRequest[]> {
  return mockApi(page, {
    routes: { ...signedIn },
    ops: [...(o.first ?? []), fixture(mePermissions, o.permissions ?? MANAGER), ...companyServer(), ...planFixtures(), ...fabricationServer(o.server).entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const isDesktop = () => test.info().project.name === 'desktop';
const opCalls = (seen: SeenRequest[], name: string) => seen.filter((r) => r.path === `/v1/op/${name}`);

test.describe('F-00 / F-01 Ordres de fabrication', () => {
  test('the tile opens the runs on À faire (open runs only)', async ({ page }) => {
    await fabrication(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Fabrication', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/fabrication\/ordres$/);
    await expect(page.getByRole('row', { name: /Table chêne 180/ })).toHaveCount(2);
    await expect(page.getByRole('row', { name: /Meuble vasque/ })).toHaveCount(0);
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('ordres.png');
  });

  test('a person without production codes has no Fabrication tile', async ({ page }) => {
    await fabrication(page, { permissions: ['stock.view_movements', 'production.draft', 'sales.view'] });
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Ventes', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Fabrication', exact: true })).toHaveCount(0);
  });

  test('Nouveau: a run of 3 tables -> runs.create once, the run opens En cours', async ({ page }) => {
    const seen = await fabrication(page);
    await page.goto('/a/fabrication/ordres/new');
    await page.getByRole('combobox', { name: 'Produit' }).fill('Table');
    await page.getByRole('option', { name: 'Table chêne 180' }).click();
    await page.getByLabel('Quantité').fill('3');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page).not.toHaveURL(/\/new$/);
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('En cours');
    const creates = opCalls(seen, runsCreate.name);
    expect(creates).toHaveLength(1);
    // W2-E: the run's store goes with it (none chosen = the default warehouse)
    expect(creates[0]!.body).toEqual({ productId: FAB_PRODUCTS.table, quantity: 3, projectId: null, locationId: null });
  });

  test('Clôturer: refused while a line waits; after Valider on Consommations, the run closes into stock', async ({ page }) => {
    const seen = await fabrication(page);
    await page.goto(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    await expect(page.getByRole('heading', { level: 1, name: '2026/0001' })).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('ordre-form.png');
    await page.getByRole('button', { name: 'Clôturer' }).click();
    let dialog = page.getByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    await dialog.getByRole('button', { name: 'Clôturer' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Impossible de clôturer');
    await dialog.getByRole('button', { name: 'Retour' }).click();

    await page.goto('/a/fabrication/consommations');
    const line = page.getByRole('row', { name: /IT-0104 Plinthe chêne/ });
    await expect(line).toBeVisible();
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('consommations.png');
    await line.getByRole('button', { name: 'Valider' }).click();
    await page.getByRole('dialog', { name: 'Valider la consommation' }).getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByRole('row', { name: /IT-0104/ })).toHaveCount(0);
    expect(opCalls(seen, usagesConfirm.name)).toHaveLength(1);
  });

  test('Clôturer a run with nothing waiting: quantity and depot sent once, the run shows Terminé', async ({ page }) => {
    const server: FabricationOptions = {};
    const fab = fabricationServer(server);
    const d = fab.runs.get(FAB_RUNS.open)!;
    d.run.usages = d.run.usages.filter((u) => u.status === 'confirmed');
    d.running = {};
    const seen = await mockApi(page, { routes: { ...signedIn }, ops: [fixture(mePermissions, MANAGER), ...companyServer(), ...planFixtures(), ...fab.entries, ...chatterServer().entries] });
    await page.goto(`/a/fabrication/ordres/${FAB_RUNS.open}`);
    await page.getByRole('button', { name: 'Clôturer' }).click();
    const dialog = page.getByRole('dialog', { name: "Clôturer l'ordre de fabrication" });
    await dialog.getByLabel('Quantité produite').fill('4');
    await dialog.getByRole('button', { name: 'Clôturer' }).click();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Terminé');
    const closes = opCalls(seen, runsClose.name);
    expect(closes).toHaveLength(1);
    expect(closes[0]!.body).toMatchObject({ runId: FAB_RUNS.open, outputQty: 4 });
  });
});

test.describe('F-03 Vue d’ensemble and the shop floor', () => {
  test('minutes per step and per employee; no labour without costs.view', async ({ page }) => {
    await fabrication(page, { server: { costs: true } });
    await page.goto(`/a/fabrication/ordres/${FAB_RUNS.closed}`);
    await page.getByRole('link', { name: /Vue d'ensemble/ }).click();
    await expect(page).toHaveURL(/\/a\/fabrication\/vue-ensemble\?run=/);
    const steps = page.getByRole('table', { name: 'Étapes' });
    await expect(steps.getByRole('row', { name: /2\. Assemblage/ })).toContainText('4 h 00');
    await expect(page.getByRole('table', { name: 'Temps par employé' }).getByRole('row', { name: /Hamid/ })).toBeVisible();
    await expect(page.getByText(/Main-d'œuvre/)).toHaveCount(0);
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('vue-ensemble.png');
    await page.getByRole('link', { name: 'Retour', exact: true }).click();
    await expect(page).toHaveURL('/a/fabrication/ordres/' + FAB_RUNS.closed);
  });

  test('with costs.view the labour shows', async ({ page }) => {
    await fabrication(page, { permissions: [...MANAGER, 'costs.view'], server: { costs: true } });
    await page.goto(`/a/fabrication/vue-ensemble?run=${FAB_RUNS.closed}`);
    await expect(page.getByRole('table', { name: 'Étapes' }).getByText("Main-d'œuvre (HT)")).toBeVisible();
  });

  test('Atelier en direct: who is on which step now', async ({ page }) => {
    await fabrication(page);
    await page.goto('/a/fabrication/atelier');
    // C18: each person has their initials circle and name
    await expect(page.locator('.o-fab-run__step', { hasText: 'Hamid' }).locator('bdi')).toHaveText(['Hamid', 'Rachid']);
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('atelier.png');
  });
});

test.describe('Produits fabriqués', () => {
  test('a product and its steps; no inline step row (a new step needs its picture: "Ajouter une étape")', async ({ page }) => {
    const seen = await fabrication(page);
    await page.goto('/a/fabrication/fiches');
    await page.getByRole('row', { name: /Table chêne 180/ }).getByText('Table chêne 180').click();
    await expect(page.getByLabel('Étape 1')).toHaveValue('Découpe');
    await settle(page);
    if (isDesktop()) await expect(page).toHaveScreenshot('produit-fabrique.png');
    // W2-E (FAB-05): the steps table adds no row in place; the hint points to the header button
    await expect(page.getByRole('button', { name: 'Ajouter un produit' })).toHaveCount(0);
    await expect(page.getByText(/utilisez « Ajouter une étape » en haut/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ajouter une étape' })).toBeVisible();
    expect(seen.filter((r) => r.path.startsWith('/v1/op/products.save'))).toHaveLength(0);
  });
});
