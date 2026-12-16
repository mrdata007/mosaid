// Poste de travail (Mosaid only, no Odoo reference, gate 3 baselines only) in the built app, every op answered by
// the invented shop-floor server; photos are plain drawn SVGs (no picture of anybody), faces are initials. Phone
// width first (the shared shop phone), desktop too. Worker day: the tile -> "Sélection du profil" -> Mon travail ->
// Commencer the next job -> Terminé -> the run -> Matière utilisée (a proposed line) -> back to the run; reload and
// back keep the worker and the screen (URL).
import { expect, test, type Page } from './settled';
import { mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { photoSvg, posteServer, POSTE_NOW, PS_ITEMS, PS_RUNS, PS_STEPS, PS_UNITS, PS_WORKERS } from '../src/apps/poste/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const SHOP = ['production.draft'];
const ME = PS_WORKERS.youssef;

async function open(page: Page, path: string): Promise<SeenRequest[]> {
  await page.clock.setFixedTime(new Date(POSTE_NOW));
  const seen = await mockApi(page, { routes: { ...signedIn }, ops: [fixture(mePermissions, SHOP), ...companyServer({ isOwner: false }), ...planFixtures(), ...posteServer().entries] });
  // registered after mockApi: answers first. Every photo = a plain drawn SVG.
  await page.route(
    (url) => url.pathname.startsWith('/v1/files/'),
    (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: photoSvg(new URL(r.request().url()).pathname.split('/').pop() ?? '') }),
  );
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  // the action scrolls inside .o-content: every shot from its top
  await page.locator('.o-content').evaluate((e) => e.scrollTo(0, 0));
  await page.evaluate(() => Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((ok) => i.addEventListener('load', ok, { once: true }))))));
}

const bodies = (seen: SeenRequest[], op: string) => seen.filter((r) => r.path === `/v1/op/${op}`).map((r) => r.body as Record<string, unknown>);
const region = (page: Page, name: string) => page.getByRole('region', { name });

test.describe('Poste de travail', () => {
  test('a worker day: face, start the next job, done, material sent to the office', async ({ page }) => {
    const seen = await open(page, '/');
    await page.getByRole('link', { name: 'Poste de travail', exact: true }).click();
    await expect(page).toHaveURL(/\/a\/poste\/travail/);
    await expect(page.getByRole('heading', { name: 'Sélection du profil' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Ouvriers' }).getByRole('button')).toHaveCount(4);
    await settle(page);
    await expect(page).toHaveScreenshot('poste-who.png');

    await page.getByRole('button', { name: ME.displayName }).click();
    await expect(page).toHaveURL(new RegExp(`\\?w=${ME.id}$`));
    const next = region(page, 'Prochain travail');
    await expect(next).toContainText('Tente structure 6 m × 3 m');
    // big buttons: at least 56 px tall
    const start = next.getByRole('button', { name: 'Commencer' });
    expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    // long names with their sizes wrap: nothing is cut on a phone
    const cut = await page.locator('.o-ps-runcard__name, .o-ps-job__step, .o-ps-job__product').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
    expect(cut).toEqual([]);
    await settle(page);
    await expect(page).toHaveScreenshot('poste-work.png');

    await start.click();
    const now = region(page, 'En cours');
    await expect(now.getByRole('button', { name: 'Terminé' })).toBeVisible();
    expect(bodies(seen, 'steps.record')[0]).toMatchObject({ runId: PS_RUNS.tente6, stepId: PS_STEPS.tente6Decoupe, employeeId: ME.id, kind: 'start' });
    await settle(page);
    await expect(page).toHaveScreenshot('poste-started.png');

    await now.getByRole('button', { name: 'Terminé' }).click();
    await expect(next).toContainText('2. Montage');
    expect(bodies(seen, 'steps.done')).toHaveLength(1);

    await region(page, 'Tous les travaux').getByRole('button', { name: /Tente pliante/ }).click();
    await expect(page.getByRole('heading', { name: 'Tente pliante 3 m × 3 m' })).toBeVisible();
    await expect(page.getByRole('listitem', { name: 'Soudure' })).toContainText('Hamid');
    await settle(page);
    await expect(page).toHaveScreenshot('poste-run.png');

    await page.getByRole('button', { name: 'Matière utilisée' }).click();
    await expect(page.getByRole('list', { name: 'Matières' }).getByRole('button')).toHaveCount(5);
    await settle(page);
    await expect(page).toHaveScreenshot('poste-items.png');
    await page.getByRole('button', { name: 'Tube acier 40 × 40 mm' }).click();
    for (const k of ['2', 'Virgule', '5']) await page.getByRole('button', { name: k, exact: true }).click();
    await expect(page.getByRole('status', { name: 'Quantité' })).toHaveText('2,5m');
    await settle(page);
    await expect(page).toHaveScreenshot('poste-qty.png');
    await page.getByRole('button', { name: 'Envoyer' }).click();
    await expect(page.getByText('Envoyé au bureau pour validation.')).toBeVisible();
    expect(bodies(seen, 'usages.propose')[0]).toMatchObject({ runId: PS_RUNS.tente3, itemId: PS_ITEMS[0]!.id, unitId: PS_UNITS[1]!.id, qty: 2.5, direction: 'used', employeeId: ME.id });
    await expect(page.getByRole('heading', { name: 'Étapes' })).toBeVisible();
  });

  test('reload and back keep the worker and the screen', async ({ page }) => {
    await open(page, `/a/poste/travail?w=${ME.id}`);
    await region(page, 'Tous les travaux').getByRole('button', { name: /Estrade/ }).click();
    await expect(page.getByRole('heading', { name: 'Estrade 200 × 100 cm' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Estrade 200 × 100 cm' })).toBeVisible();
    await expect(page.getByText(ME.displayName)).toBeVisible();
    await page.goBack();
    await expect(region(page, 'Prochain travail')).toBeVisible();
  });
});
