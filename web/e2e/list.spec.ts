// W7 in the built app (quotes.list answered by invented fixtures): the Devis list, the search panel,
// keyboard, phone width, and gate 3 baselines (list LTR + RTL, search panel open, grouped).
import { expect, test, type Page } from './settled';
import { mockApi } from './mock-api';
import { expectPager } from './pager';

test.beforeEach(async ({ page }) => {
  await mockApi(page, { plan: [{ state: 'active', access: 'full', daysLeft: null, trialEndsOn: null, isOwner: false }] });
});

async function ready(page: Page, path: string) {
  await page.goto(path);
  await expectPager(page, '1-80', 95);
  await page.evaluate(() => document.fonts.ready);
}

test('Devis list: 80 rows, sort by Total, next page, open a row', async ({ page, isMobile }) => {
  await ready(page, '/a/ventes/devis');
  await expect(page.locator('tr.o-list__row')).toHaveCount(80);
  // A-05: a phone's cards have one labelled sort button
  if (isMobile) {
    await page.getByRole('button', { name: /^Trier par/ }).click();
    await page.getByRole('menuitemradio', { name: 'Total', exact: true }).click();
  } else await page.getByRole('button', { name: 'Total', exact: true }).click();
  await expect(page).toHaveURL(/sort=total/);
  await page.getByRole('button', { name: 'Suivant' }).click();
  await expectPager(page, '81-95', 95);
  await page.locator('tr.o-list__row').first().click();
  await expect(page).toHaveURL(/\/a\/ventes\/devis\/0{8}-/);
  // the mock has no quotes.get: the record says it does not exist, and its one way back keeps the list's page
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("Cet enregistrement n'existe pas ou n'est plus disponible.");
  await page.getByRole('link', { name: 'Retour à la liste' }).click();
  await expectPager(page, '81-95', 95);
});

test('keyboard: the search panel opens with Enter, arrows move, Esc returns focus', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard on the desktop frame');
  await ready(page, '/a/ventes/devis');
  const toggle = page.getByRole('button', { name: 'Afficher les options de recherche' });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemcheckbox', { name: 'Mes devis' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('f')?.split(',')).toEqual(['mine', 'draft']);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
});

test('phone sales records show the customer, amount and full status without scrolling sideways', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone frame only');
  await ready(page, '/a/ventes/devis');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const row = page.locator('.o-list__row').filter({ hasText: 'Bon de commande' }).first();
  for (const selector of ['[data-col="customer"]', '[data-col="total"]', '[data-col="status"] .o-badge']) {
    const bounds = await row.locator(selector).boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  }

});

for (const rtl of [false, true]) {
  const tag = rtl ? '-rtl' : '';
  test(`baseline: devis list${tag}`, async ({ page }) => {
    await ready(page, `/a/ventes/devis${rtl ? '?rtl=1' : ''}`);
    await expect(page).toHaveScreenshot(`devis-list${tag}.png`);
  });
}

test('baseline: search panel open', async ({ page }) => {
  await ready(page, '/a/ventes/devis');
  await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  await expect(page).toHaveScreenshot('search-panel.png');
});

test('baseline: grouped by Client, first group open, two rows selected', async ({ page }) => {
  await page.goto('/a/ventes/devis?g=customer');
  await page.getByRole('button', { name: 'Atelier Atlas (19)' }).click();
  const rows = page.locator('tr.o-list__row');
  await rows.nth(0).getByRole('checkbox').check();
  await rows.nth(1).getByRole('checkbox').check();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('devis-grouped-selected.png');
});

test('the owner opens all quotes and can still ask for Mes devis', async ({ page }) => {
  const seen = await mockApi(page);
  await page.goto('/a/ventes/devis');
  await expect(page.locator('.o-list__row').first()).toBeVisible();
  await expect(page.locator('.o-searchview__facets')).toBeEmpty();
  expect(seen.filter((r) => r.path.endsWith('/quotes.list')).at(-1)?.body).toMatchObject({ filters: [] });
  await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Mes devis' }).click();
  await expect(page).toHaveURL(/f=mine/);
});
