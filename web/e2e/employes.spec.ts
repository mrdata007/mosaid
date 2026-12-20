// W12 Employés in the built app over the invented workers (drawn faces only, served by the file route): the kanban,
// the list filters, the form by right (wages only with wages.view, changed with wages.edit; a CIN change goes to the
// Checker) and a new employee with his face.
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { demoFixtures } from '../src/apps/fixtures';
import { demoWorkers, drawnAvatarSvg, workerId, workersServer } from '../src/apps/employes/fixtures';
import { faceUploadRoute } from '../src/apps/parametres/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const RH = ['employees.view', 'employees.edit', 'wages.view', 'wages.edit'];
const NAMES = new Map(demoWorkers().map((w, i) => [w.facePhotoPath.slice(5), { name: w.displayName, n: i }]));

async function open(page: Page, path: string, permissions = RH, workers = demoWorkers()): Promise<SeenRequest[]> {
  const w = workersServer({ permissions, workers });
  const own = [fixture(mePermissions, permissions), ...demoFixtures().filter((f) => f.op !== mePermissions), ...w.entries];
  // S3: the chatter under the employee form (the ops these servers do not answer themselves)
  const seen = await mockApi(page, { ops: [...own, ...chatterServer({ items: [] }).entries.filter((e) => !own.some((x) => x.op === e.op))], routes: { ...signedIn, 'POST /v1/files': faceUploadRoute } });
  // every face is a drawn avatar (no photo of anybody); registered after mockApi so it answers first
  await page.route('**/v1/files/*', (r) => {
    const id = new URL(r.request().url()).pathname.split('/').pop() ?? '';
    const who = NAMES.get(id) ?? { name: 'Nouveau', n: 0 };
    return r.fulfill({ status: 200, contentType: 'image/svg+xml', body: drawnAvatarSvg(who.name, who.n) });
  });
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('E-01 / E-02 Employés', () => {
  test('the tile opens the kanban with the faces; the list filters by kind', async ({ page }) => {
    await open(page, '/');
    await page.getByRole('link', { name: 'Employés', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/employes\/employes$/);
    await expect(page.getByText('Brahim Démo')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot('employes-kanban.png');
    await page.goto('/a/employes/employes?view=list&f=tacheron');
    await expect(page.getByRole('row', { name: /Hassan Fictif/ })).toContainText('Tâcheron');
    // 0106: the chantier of the latest roll call
    await expect(page.getByRole('row', { name: /Hassan Fictif/ })).toContainText('Chantier Démo Nord');
    await expect(page.getByRole('row', { name: /Brahim Démo/ })).toHaveCount(0);
  });
});

test.describe('E-10 employee form', () => {
  test('employees.view only: no Salaire tab', async ({ page }) => {
    await open(page, `/a/employes/employes/${workerId(1)}`, ['employees.view']);
    await expect(page.getByRole('heading', { name: 'Brahim Démo' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Salaire' })).toHaveCount(0);
  });

  test('wages.edit: the day rate and the CIN, one save; the CIN goes to the Checker', async ({ page }) => {
    const seen = await open(page, `/a/employes/employes/${workerId(1)}`);
    await page.getByRole('tab', { name: 'Salaire' }).click();
    await page.getByRole('textbox', { name: 'Taux' }).fill('260');
    await page.getByRole('tab', { name: 'Informations privées' }).click();
    await page.getByRole('textbox', { name: 'N° de CIN' }).fill('BK998877');
    await settle(page);
    await expect(page).toHaveScreenshot('employes-form-prive.png');
    // The labelled save button's cloud stays an icon: it once grew to fill the pinned phone button.
    const saveIcon = await page.getByRole('button', { name: 'Enregistrer' }).locator('svg').boundingBox();
    expect(saveIcon!.height).toBeLessThanOrEqual(32);
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.getByText('Enregistré. La CIN et le n° CNSS sont envoyés au Vérificateur.')).toBeVisible();
    expect(seen.filter((r) => r.path === '/v1/op/workers.save').map((r) => r.body)).toEqual([{ id: workerId(1), idNumber: 'BK998877', dayRateCentimes: 26_000 }]);
  });

  test('a new employee: name and face first', async ({ page }) => {
    const seen = await open(page, '/a/employes/nouveau');
    await page.getByLabel("Nom de l'employé").fill('Nouvel Ouvrier');
    await page.getByLabel("Type d'employé").selectOption('journalier');
    await page.getByLabel('Photo du visage').setInputFiles({ name: 'visage.png', mimeType: 'image/png', buffer: Buffer.from(drawnAvatarSvg('Nouvel Ouvrier', 4)) });
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page).toHaveURL(/\/a\/employes\/employes\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { name: 'Nouvel Ouvrier' })).toBeVisible();
    expect(seen.some((r) => r.path === '/v1/files' && String((r.body as { query: string }).query).includes('kind=face'))).toBe(true);
  });
});

for (const lang of ['fr', 'ar'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('Employee directory keeps the name and trade readable · ' + lang + ' · ' + theme, async ({ page }) => {
      const displayName = 'Amina El Amrani Ben Abdellah Benchekroun';
      const trade = 'Responsable des travaux de second œuvre';
      const workers = demoWorkers().map((w, i) => i === 0 ? { ...w, displayName, trade } : w);
      await page.emulateMedia({ colorScheme: theme });
      await open(page, '/a/employes/employes?lang=' + lang, RH, workers);
      const card = page.locator('.o-kanban__card').filter({ hasText: displayName });
      await expect(card).toBeInViewport({ ratio: 1 });
      await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.evaluate(() => document.fonts.ready);
      for (const text of [displayName, trade]) {
        expect(await card.getByText(text, { exact: true }).evaluate(el =>
          el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      }
      await card.click();
      await expect(page.locator('.o-sheet__title-input')).toHaveValue(displayName);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    });
  }
}
