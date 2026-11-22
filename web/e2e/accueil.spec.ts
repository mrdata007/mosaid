// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19; Mosaid only, gate 3 baselines only) in the built app,
// every op answered by invented fixtures: the owner, a sales person and the Checker see different tiles; a figure
// the server sends as null is never drawn (no 0 in its place); a tile opens its list; "Ouvrir cette page à la
// connexion" makes / land on Accueil after a reload.
import { voiceChatStatus } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { expect, test, type Page } from '@playwright/test';
import { ACCUEIL_NOW, accueilServer, CHECKER_ONLY, OWNER, VENTES_ONLY } from '../src/apps/accueil/fixtures';
import { defaultOps, mockApi, type SeenRequest } from './mock-api';

async function open(page: Page, path: string, permissions: string[]): Promise<SeenRequest[]> {
  await page.clock.setFixedTime(new Date(ACCUEIL_NOW));
  const mine = accueilServer(permissions);
  const names = new Set(mine.map((e) => e.op.name));
  const ops = [...mine, ...defaultOps({ permissions }).filter((e) => !names.has(e.op.name))];
  const seen = await mockApi(page, { ops });
  await page.goto(path);
  return seen;
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const tiles = (page: Page) => page.locator('.o-accueil__grid [data-tile]');
const ids = async (page: Page) => tiles(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-tile')));
const asked = (seen: SeenRequest[], op: string) => seen.some((r) => r.path === `/v1/op/${op}`);

test.describe('M-AC-01 Accueil by right', () => {
  test('owner: the nine tiles, first in the app grid, each figure from the server', async ({ page }) => {
    await open(page, '/', OWNER);
    const first = page.locator('.o-apps > li').first();
    await expect(first).toHaveText('Accueil');
    await first.getByRole('link').click();
    await expect(page).toHaveURL(/\/a\/accueil\/accueil$/);
    await expect(tiles(page)).toHaveCount(9);
    expect(await ids(page)).toEqual(['owed', 'owe', 'cash', 'check', 'tenders', 'reco', 'purchases', 'stock', 'sites']);
    await expect(page.locator('[data-tile="owed"]')).toContainText('7 factures');
    await expect(page.locator('[data-tile="owed"] [data-line="late"]')).toContainText('2 en retard');
    await expect(page.locator('[data-tile="tenders"] .o-accueil__chip')).toHaveText(["Aujourd'hui", 'J-3', 'J-12']);
    // Marchés recommandés (marches_reco.digest): the week's picks with score and J-n
    await expect(page.locator('[data-tile="reco"] .o-accueil__ref')).toHaveText(['92 / 100', '70 / 100', '64 / 100']);
    await expect(page.locator('[data-tile="reco"]')).toContainText('2 papiers à renouveler');
    await settle(page);
    // the pointer off the tiles (it clicked the grid tile here): no hover shadow in the baseline
    await page.mouse.move(1, (page.viewportSize()?.height ?? 600) - 1);
    await expect(page).toHaveScreenshot('accueil-owner.png');
  });

  test('ventes: On vous doit and the jobs only; purchases, checks, tenders, stock never asked', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', VENTES_ONLY);
    await expect(tiles(page)).toHaveCount(2);
    expect(await ids(page)).toEqual(['owed', 'sites']);
    await expect(page.getByText('Vous devez')).toHaveCount(0);
    await expect(page.getByText('Trésorerie')).toHaveCount(0);
    expect(asked(seen, 'purchase_orders.kpis') || asked(seen, 'checks.waiting') || asked(seen, 'tenders.list') || asked(seen, 'stock.reorder')).toBe(false);
    await settle(page);
    await expect(page).toHaveScreenshot('accueil-ventes.png');
  });

  test('checker: À vérifier and the jobs; the money figures are not even asked', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', CHECKER_ONLY);
    await expect(tiles(page)).toHaveCount(2);
    expect(await ids(page)).toEqual(['check', 'sites']);
    expect(asked(seen, 'accounting.dashboard')).toBe(false);
    await page.locator('[data-tile="check"] a').click();
    await expect(page).toHaveURL(/\/a\/verification\/attente$/);
  });

  test('null never shows 0: bills without supplier_payments.view, no cash.view', async ({ page }) => {
    await open(page, '/a/accueil/accueil', ['purchases.view', 'sales.view', 'payments.view']);
    await expect(tiles(page)).toHaveCount(3);
    expect(await ids(page)).toEqual(['owed', 'purchases', 'sites']);
    const amounts = await page.locator('.o-accueil .mo-money').allTextContents();
    expect(amounts.length).toBeGreaterThan(0);
    expect(amounts.filter((a) => /^0,00\s/.test(a.trim()))).toEqual([]);
    await expect(page.getByText('Vous devez')).toHaveCount(0);
  });
});

test.describe('M-AC-03 Marchés recommandés tile', () => {
  test('present with tenders.view and opens Recommandés; absent without (digest never asked)', async ({ page }) => {
    const seen = await open(page, '/a/accueil/accueil', OWNER);
    await page.locator('[data-tile="reco"] a').click();
    await expect(page).toHaveURL(/\/a\/marches\/recommandes$/);
    expect(asked(seen, 'marches_reco.digest')).toBe(true);
    const without = await open(page, '/a/accueil/accueil', OWNER.filter((c) => c !== 'tenders.view'));
    await expect(tiles(page).first()).toBeVisible();
    expect(await ids(page)).not.toContain('reco');
    expect(asked(without, 'marches_reco.digest')).toBe(false);
  });
});

test.describe('M-AC-02 tiles open their list, start page', () => {
  test('On vous doit opens the unpaid customer invoices', async ({ page }) => {
    await open(page, '/a/accueil/accueil', OWNER);
    await page.locator('[data-tile="owed"] a').click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/factures\?f=unpaid$/);
  });

  test('"Ouvrir cette page à la connexion": / lands on Accueil after a reload', async ({ page }) => {
    await open(page, '/a/accueil/accueil', OWNER);
    await page.getByRole('checkbox', { name: 'Ouvrir cette page à la connexion' }).check();
    await page.goto('/');
    await expect(page).toHaveURL(/\/a\/accueil\/accueil$/);
    await expect(tiles(page)).toHaveCount(9);
  });
});

test('the Mosaid IA card has a single mic, asks before starting, and follows the banner on phone', async ({ page, isMobile }) => {
  const seen = await mockApi(page, {
    first: [fixture(voiceChatStatus, { available: true, on: true, isOwner: true, monthSecondsLeft: 1200, daySecondsLeft: 300, busy: false, budgetBlocked: false }), ...accueilServer(OWNER)],
    permissions: OWNER,
  });
  await page.goto('/a/accueil/accueil?lang=ar');
  await expect(page.getByRole('heading', { name: 'مساعدك الذكي', exact: true })).toBeVisible();
  const mic = page.getByRole('button', { name: 'تحدّث مع مساعدك الذكي' });
  await expect(mic).toHaveCount(1);
  await expect(mic).toBeVisible();
  await expect(page.locator('.design-profile h2')).toHaveText('Samir Démo');
  if (isMobile) {
    const banner = await page.locator('.design-banner').boundingBox();
    const card = await page.locator('.design-said').boundingBox();
    const metrics = await page.locator('.design-metrics').boundingBox();
    expect(card!.y).toBeGreaterThanOrEqual(banner!.y + banner!.height - 1);
    expect(card!.y + card!.height).toBeLessThanOrEqual(metrics!.y + 1);
  }
  await mic.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('مساعدك الذكي');
  await expect(dialog).toContainText('Google');
  await dialog.getByRole('button', { name: 'إلغاء' }).click();
  await expect(dialog).toHaveCount(0);
  expect(seen.some(request => request.path.endsWith('/voice-chat/start'))).toBe(false);
});
