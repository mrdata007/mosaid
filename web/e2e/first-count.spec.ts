// 0741 first count of an imported company in the built app (invented servers of src/apps/inventaire/l3.fixtures.ts):
// on a 375 px phone, a keeper starts a count for ONE AREA (the Quincaillerie category, 20 imported items), counts a few
// lines with + and by typing (no reason asked on a first-count line), and the owner's PIN validates it: the sheet
// becomes INV-2026-0007; the uncounted lines stay "non comptés". The same new-sheet screen in Arabic (RTL).
// Pictures go to test-results (for a person to look at), never compared as baselines here.
import { expect, test, type Page } from './settled';
import { mePermissions, stockCountsPost, stockCountsStart } from '@erp/contract';
import { failure, fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { inventaireServer } from '../src/apps/inventaire/fixtures';
import { l3Server } from '../src/apps/inventaire/l3.fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

// the person who counts and validates sees the costs (review S1: flagged costs need costs.view to validate)
const KEEPER = ['stock.view_movements', 'stock.post', 'stock.correct', 'costs.view', 'purchases.view', 'partners.view'];

function server(page: Page, first: FixtureEntry[] = []): Promise<SeenRequest[]> {
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    ops: [...first, fixture(mePermissions, KEEPER), ...companyServer(), ...planFixtures(), ...l3Server({ costs: true }).entries, ...inventaireServer().entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('first count of one area on a phone (375)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('one category, a few lines counted, one PIN, posted; uncounted lines left alone', async ({ page }, info) => {
    const seen = await server(page, [failure(stockCountsPost, 401, 'pin_required')]);
    await page.goto('/a/inventaire/ajustements/new');
    await settle(page);
    await page.getByRole('combobox', { name: 'Emplacement' }).selectOption({ label: 'Dépôt principal' });
    await page.getByRole('combobox', { name: 'Produits' }).selectOption({ label: 'Une zone' });
    await page.getByRole('combobox', { name: 'Catégorie' }).selectOption({ label: 'Quincaillerie (20)' });
    await expect(page.getByText('20 produits à compter dans cette zone.')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`first-count-new-${info.project.name}.png`), fullPage: false });
    await page.getByRole('button', { name: 'Commencer le comptage' }).click();
    await expect(page.getByText('Zone : Quincaillerie')).toBeVisible();
    await settle(page);
    await expect(page.locator('.o-count__card')).toHaveCount(20);
    // three lines: + three times on the first, typing on the next two
    const plus = page.getByRole('button', { name: /^Ajouter 1 Charnière 1$/ });
    for (let i = 0; i < 3; i++) await plus.click();
    for (const [n, qty] of [[10, '7'], [11, '2,5']] as const) {
      const input = page.getByRole('textbox', { name: new RegExp(`^Compté Charnière ${n}$`) });
      await input.fill(qty);
      await input.blur();
    }
    await expect(page.locator('.o-count__summary')).toContainText('3 comptés sur 20');
    // a first-count line asks no reason
    await expect(page.getByRole('combobox', { name: /^Motif / })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`first-count-sheet-${info.project.name}.png`), fullPage: false });
    await page.getByRole('button', { name: 'Valider l’inventaire' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('dialog').getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'INV-2026-0007' })).toBeVisible();
    const starts = seen.filter((r) => r.path === `/v1/op/${stockCountsStart.name}`).map((r) => r.body as { area: unknown; itemIds: unknown });
    expect(starts).toEqual([expect.objectContaining({ itemIds: null, area: { category: 'Quincaillerie', codePrefix: null, search: null } })]);
    const posts = seen.filter((r) => r.path === `/v1/op/${stockCountsPost.name}`).map((r) => (r.body as { clientEventId: string }).clientEventId);
    expect(posts).toHaveLength(2);
    expect(new Set(posts).size).toBe(1);
    await expect(page.getByText(/Inventaire validé : il ne peut plus être modifié/)).toBeVisible();
    await expect(page.locator('.o-count__summary')).toContainText('17 non comptés');
  });

  test('the new sheet for one area in Arabic, right to left', async ({ page }, info) => {
    await server(page);
    await page.goto('/a/inventaire/ajustements/new?lang=ar');
    await settle(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await page.getByRole('combobox', { name: 'المنتجات' }).selectOption({ label: 'منطقة واحدة' });
    await page.getByRole('combobox', { name: 'الفئة' }).selectOption({ label: 'Quincaillerie (20)' });
    await expect(page.getByText('20 منتجًا للعدّ في هذه المنطقة.')).toBeVisible();
    await page.screenshot({ path: info.outputPath(`first-count-new-ar-${info.project.name}.png`), fullPage: false });
  });
});
