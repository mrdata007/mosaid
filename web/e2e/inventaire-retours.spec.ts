// GW5 bons de retour in the built app (the invented Inventaire server answers every op): a posted BL -> Retourner 3
// of 10 -> the draft BR -> Valider with the PIN (one clientEventId across the PIN retry) -> BR-2026-0008, and the BL
// shows Retourné 3; an over-return said in plain words; the Retours list grouped by reason. Our own baselines of
// the M-I-60 dialog and the posted BR at desktop and phone sizes.
import { expect, test, type Page } from './settled';
import { deliveryReturnsPost, mePermissions } from '@erp/contract';
import { failure, fixture, type FixtureEntry } from '../src/api/transport';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { INV_DELIVERIES, INV_RETURNS, inventaireServer } from '../src/apps/inventaire/fixtures';
import { mockApi, signedIn, type SeenRequest } from './mock-api';

const OFFICE = ['stock.view_movements', 'sales.view', 'sales.manage', 'sales.post', 'partners.view'];

function retours(page: Page, first: FixtureEntry[] = []): Promise<SeenRequest[]> {
  return mockApi(page, {
    routes: { ...signedIn, 'POST /v1/auth/step-up': { status: 200, body: { ok: true } } },
    ops: [...first, fixture(mePermissions, OFFICE), ...companyServer(), ...planFixtures(), ...inventaireServer().entries, ...chatterServer().entries],
  });
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test.describe('GW5 bon de retour (I-11 Retourner, M-I-60)', () => {
  test('posted BL -> Retourner 3 of 10 -> Valider with the PIN -> BR number; the BL shows Retourné 3', async ({ page }) => {
    const seen = await retours(page, [failure(deliveryReturnsPost, 401, 'pin_required')]);
    await page.goto(`/a/inventaire/livraisons/${INV_DELIVERIES.postedTen}`);
    await page.getByRole('button', { name: 'Retourner' }).click();
    const dialog = page.getByRole('dialog', { name: 'Retourner des produits' });
    await dialog.getByRole('textbox', { name: 'Qté à retourner 1' }).fill('3');
    await settle(page);
    await expect(page).toHaveScreenshot('retourner-dialog.png');
    await dialog.getByRole('button', { name: 'Créer le retour' }).click();
    await expect(page).toHaveURL(/\/a\/inventaire\/retours\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Brouillon' })).toBeVisible();
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await page.getByLabel(/^Code PIN/).fill('482913');
    await page.getByRole('dialog').getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'BR-2026-0008' })).toBeVisible();
    await expect(page.locator('.o-statusbar__step[aria-current="step"]')).toHaveText('Validé');
    const posts = seen.filter((r) => r.path === `/v1/op/${deliveryReturnsPost.name}`).map((r) => (r.body as { clientEventId: string }).clientEventId);
    expect(posts).toHaveLength(2);
    expect(new Set(posts).size).toBe(1);
    await settle(page);
    // the toast's timing is not the screen's: masked
    await expect(page).toHaveScreenshot('bon-de-retour-fait.png', { mask: [page.locator('.o-toasts')] });
    await page.locator('.o-smart', { hasText: 'Bon de livraison' }).click();
    await expect(page).toHaveURL(new RegExp(`/a/inventaire/livraisons/${INV_DELIVERIES.postedTen}$`));
    const row = page.getByRole('row', { name: /Carreau 60x60 gris/ });
    await expect(row.locator('td[data-col="returned"]')).toHaveText('3');
    await expect(page.locator('.o-smart', { hasText: 'Retours' })).toBeVisible();
  });

  test('an over-return is said in plain words; the BR stays a draft', async ({ page }) => {
    await retours(page, [failure(deliveryReturnsPost, 400, 'over_returned')]);
    await page.goto(`/a/inventaire/retours/${INV_RETURNS.draft}`);
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(page.getByText('Quantité supérieure au reste à retourner sur ce bon de livraison (livré moins déjà retourné ou déjà passé en avoir).')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Brouillon' })).toBeVisible();
  });

  test('Retours list: grouped by reason, searched by number', async ({ page }) => {
    await retours(page);
    await page.goto('/a/inventaire/retours?g=reason');
    await expect(page.getByRole('button', { name: /Refus \(1\)/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Abîmé \(1\)/ })).toBeVisible();
    await page.goto('/a/inventaire/retours?q=number:BR-2026-0007');
    await expect(page.getByRole('row', { name: /BR-2026-0007/ })).toBeVisible();
    await expect(page.getByRole('row', { name: /Brouillon/ })).toHaveCount(0);
  });
});
