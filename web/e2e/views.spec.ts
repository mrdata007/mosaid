// W13 / W14 in the built app (quotes answered by invented fixtures): each view switches from the list,
// keeps the search, and has its gate 3 baselines (desktop and phone; RTL for the generic components).
import { expect, test, type Page } from '@playwright/test';
import { mockApi } from './mock-api';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-20T10:00:00Z'));
  await mockApi(page);
});

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

test('kanban: switched from the list with the search kept; a card opens its quote', async ({ page }) => {
  await page.goto('/a/ventes/devis?f=mine,draft');
  await page.getByRole('button', { name: 'Kanban' }).click();
  await expect(page.locator('.o-kanban__card')).toHaveCount(19);
  await expect(page.getByText('Mes devis')).toBeVisible();
  await page.locator('.o-kanban__card').first().click();
  await expect(page).toHaveURL(/\/a\/ventes\/devis\/0{8}-/);
});

test('phone width: kanban cards in one column, no sideways page scroll', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone frame only');
  await page.goto('/a/ventes/devis?view=kanban');
  await settle(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

for (const rtl of [false, true]) {
  const tag = rtl ? '-rtl' : '';
  test(`baseline: devis kanban${tag}`, async ({ page }) => {
    await page.goto(`/a/ventes/devis?view=kanban${rtl ? '&rtl=1' : ''}`);
    await settle(page);
    await expect(page).toHaveScreenshot(`devis-kanban${tag}.png`);
  });
}

test('baseline: devis kanban grouped by Statut', async ({ page }) => {
  await page.goto('/a/ventes/devis?view=kanban&g=status&f=');
  await settle(page);
  await expect(page).toHaveScreenshot('devis-kanban-grouped.png');
});
