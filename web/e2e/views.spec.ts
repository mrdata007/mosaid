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

test('each W14 view switches from the list and keeps the search facets', async ({ page, isMobile }) => {
  test.skip(isMobile, 'view switcher on the desktop frame');
  await page.goto('/a/ventes/devis?f=mine,accepted');
  for (const name of ['Calendrier', 'Tableau croisé dynamique', 'Graphique', 'Activité']) {
    await page.getByRole('button', { name, exact: true }).click();
    await settle(page);
    await expect(page.locator('.o-searchview__box')).toContainText('Mes devis');
    await expect(page.locator('.o-searchview__box')).toContainText('Bons de commandes');
  }
  await expect(page).toHaveURL(/view=activity/);
  await expect(page).toHaveURL(/f=mine%2Caccepted|f=mine,accepted/);
});

test('graph: Chart.js draws under the app CSP (no style or script refused)', async ({ page }) => {
  const refused: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text());
  });
  await page.goto('/a/ventes/devis?view=graph');
  await settle(page);
  await expect(page.locator('.o-graph canvas')).toBeVisible();
  expect(refused).toEqual([]);
});

test('pivot: open the columns by Statut, then flip the axes', async ({ page }) => {
  await page.goto('/a/ventes/devis?view=pivot&f=');
  await settle(page);
  await page.locator('thead').getByRole('button', { name: /Déplier Total/ }).click();
  await page.getByRole('menuitem', { name: 'Statut' }).click();
  await expect(page.locator('thead')).toContainText('Bon de commande');
  await page.getByRole('button', { name: 'Inverser les axes' }).click();
  await expect(page.locator('tbody')).toContainText('Bon de commande');
});

for (const view of ['calendar', 'pivot', 'graph', 'activity'] as const) {
  for (const rtl of [false, true]) {
    const tag = rtl ? '-rtl' : '';
    test(`baseline: devis ${view}${tag}`, async ({ page, isMobile }) => {
      test.skip(rtl && isMobile, 'RTL on the desktop frame');
      await page.goto(`/a/ventes/devis?view=${view}${rtl ? '&rtl=1' : ''}`);
      await settle(page);
      await expect(page).toHaveScreenshot(`devis-${view}${tag}.png`);
    });
  }
}
