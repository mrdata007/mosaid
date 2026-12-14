// L3 Stock in the built app (invented servers of src/apps/inventaire/l3.fixtures.ts answer every op):
// - a keeper counts a 30-line sheet on a 375 px phone (cards, large field, - / +), validates with one PIN, the
//   sheet becomes INV-2026-0007; the same screen in Arabic (RTL);
// - a supplier return from a posted receipt at 1440 px: Retourner au fournisseur -> draft -> Valider (no PIN).
// Pictures go to test-results (for a person to look at), never compared as baselines here.
import { expect, test, type Page } from './settled';
import { mePermissions, stockCountsPost } from '@erp/contract';
import { failure, fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { INV_RECEIPTS, inventaireServer } from '../src/apps/inventaire/fixtures';
import { countId, l3Server } from '../src/apps/inventaire/l3.fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const KEEPER = ['stock.view_movements', 'stock.post', 'stock.correct', 'stock_value.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'partners.view'];

function l3(page: Page, first: FixtureEntry[] = []): Promise<SeenRequest[]> {
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    ops: [...first, fixture(mePermissions, KEEPER), ...companyServer(), ...planFixtures(), ...l3Server().entries, ...inventaireServer().entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

for (const lang of ['fr', 'ar']) {
  test(`count controls fit before and after Tab (${lang})`, async ({ page }) => {
    await l3(page);
    await page.goto(`/a/inventaire/ajustements/${countId(1)}?lang=${lang}`);
    const group = page.locator('.o-count__qty').first();
    await expect(group).toBeVisible();
    const check = async () => {
      const rects = await group.evaluate((el) => {
        const cell = el.closest('td, li')!.getBoundingClientRect();
        return [...el.querySelectorAll('input, button')].map((control) => {
          const box = control.getBoundingClientRect();
          return { width: box.width, height: box.height, y: box.top, inset: Math.min(box.left - cell.left, cell.right - box.right) };
        });
      });
      expect(rects).toHaveLength(3);
      for (const rect of rects) {
        expect(rect.inset).toBeGreaterThanOrEqual(0);
        expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(48);
        expect(Math.abs(rect.y - rects[0]!.y)).toBeLessThan(2);
      }
    };
    await check();
    await group.locator('input').fill('4');
    await page.keyboard.press('Tab');
    await expect(group.locator('button').last()).toBeFocused();
    await check();
  });
}

test.describe('L3 count sheet on a phone (375)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('30 lines counted with - / + and typing, one PIN, posted', async ({ page }, info) => {
    const seen = await l3(page, [failure(stockCountsPost, 401, 'pin_required')]);
    await page.goto(`/a/inventaire/ajustements/${countId(1)}`);
    await settle(page);
    await expect(page.locator('.o-count__card')).toHaveCount(30);
    // every line counted: the first 29 as expected (typed), the last one more by + (a difference, a reason)
    const inputs = page.getByRole('textbox', { name: /^Compté / });
    for (let i = 0; i < 29; i++) {
      await inputs.nth(i).fill(String(i + 1));
      await inputs.nth(i).blur();
    }
    await page.getByRole('button', { name: /^Ajouter 1 .* · L-030$/ }).click();
    await page.getByRole('combobox', { name: /^Motif .* · L-030$/ }).selectOption('count');
    await expect(page.locator('.o-count__summary')).toContainText('30 comptés sur 30');
    await page.screenshot({ path: info.outputPath(`count-phone-fr-${info.project.name}.png`), fullPage: false });
    await page.getByRole('button', { name: 'Valider l’inventaire' }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('dialog').getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'INV-2026-0007' })).toBeVisible();
    const posts = seen.filter((r) => r.path === `/v1/op/${stockCountsPost.name}`).map((r) => (r.body as { clientEventId: string }).clientEventId);
    expect(posts).toHaveLength(2);
    expect(new Set(posts).size).toBe(1);
    await expect(page.getByText(/Inventaire validé : il ne peut plus être modifié/)).toBeVisible();
  });

  test('the sheet in Arabic, right to left', async ({ page }, info) => {
    await l3(page);
    await page.goto(`/a/inventaire/ajustements/${countId(1)}?lang=ar`);
    await settle(page);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('button', { name: 'المصادقة على الجرد' })).toBeVisible();
    await expect(page.locator('.o-count__card')).toHaveCount(30);
    await page.screenshot({ path: info.outputPath(`count-phone-ar-${info.project.name}.png`), fullPage: false });
  });
});

test.describe('L3 supplier return at 1440', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('from a posted receipt: draft, then Valider without a PIN', async ({ page }, info) => {
    const seen = await l3(page);
    await page.goto(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`);
    await settle(page);
    await page.getByRole('button', { name: 'Retourner au fournisseur' }).click();
    const dialog = page.getByRole('dialog', { name: 'Retourner au fournisseur' });
    await dialog.getByRole('textbox', { name: 'À retourner 1' }).fill('12,5');
    await page.screenshot({ path: info.outputPath(`return-dialog-${info.project.name}.png`) });
    await dialog.getByRole('button', { name: 'Créer le retour' }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/retours-fournisseurs\/[0-9a-f-]{36}$/);
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'RTF-2026-0003' })).toBeVisible();
    expect(seen.some((r) => r.path === '/v1/auth/step-up')).toBe(false);
    await settle(page);
    await page.screenshot({ path: info.outputPath(`return-posted-${info.project.name}.png`) });
    await page.goto('/a/inventaire/retours-fournisseurs');
    await expect(page.getByRole('row', { name: /RTF-2026-0003/ })).toBeVisible();
  });
});
