// W13 / W14 in the built app (quotes answered by invented fixtures): each view switches from the list,
// keeps the search, and has its gate 3 baselines (desktop and phone; RTL for the generic components).
import { expect, test, type Page } from './settled';
import { mockApi } from './mock-api';
import { pickView } from './view-switch';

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
  await pickView(page, 'Kanban');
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
    await expect(page.locator('.o-kanban__card').first()).toBeVisible();
    await expect(page).toHaveScreenshot(`devis-kanban${tag}.png`);
  });
}

test('baseline: devis kanban grouped by Statut', async ({ page }) => {
  await page.goto('/a/ventes/devis?view=kanban&g=status&f=');
  await settle(page);
  await expect(page.locator('.o-kanban__card').first()).toBeVisible();
  await expect(page).toHaveScreenshot('devis-kanban-grouped.png');
});

test('each W14 view switches from the list and keeps the search facets', async ({ page, isMobile }) => {
  test.skip(isMobile, 'view switcher on the desktop frame');
  await page.goto('/a/ventes/devis?f=mine,accepted');
  for (const name of ['Calendrier', 'Tableau croisé dynamique', 'Graphique', 'Activité']) {
    await page.getByRole('button', { name, exact: true }).click();
    await settle(page);
    await expect(page.locator('.o-searchview__box')).toContainText('Mes devis');
    await expect(page.locator('.o-searchview__box')).toContainText('Commandes clients');
  }
  await expect(page).toHaveURL(/view=activity/);
  await expect(page).toHaveURL(/f=mine%2Caccepted|f=mine,accepted/);
});

test('search + filter kept across six views: list -> kanban -> calendar -> pivot -> graph -> activity -> list; each request carries them (0057)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'view switcher on the desktop frame');
  const seen = await mockApi(page);
  const sent = (op: string) => seen.filter((r) => r.path === `/v1/op/${op}`);
  const search = { field: 'customer', text: 'Zitoune' };
  await page.goto('/a/ventes/devis?f=mine,accepted&q=customer:Zitoune');
  await settle(page);
  const box = page.locator('.o-searchview__box');
  let view = 'list';
  const facetsKept = async () => {
    await expect(box).toContainText('Mes devis');
    await expect(box).toContainText('Commandes clients');
    await expect(box).toContainText('Zitoune');
    await expect(page.locator('.o-not-applied[role="note"]')).toHaveCount(view === 'activity' ? 1 : 0);
  };
  await facetsKept();
  // the list shows only that customer's accepted quotes (19 of 95 invented)
  await expect(page.locator('.o-list__row')).toHaveCount(19);
  // Kanban reads the same quotes.list answer (same op, same input: cached), so its cards are the proof there
  const ops: Record<string, string | null> = { Kanban: null, Calendrier: 'quotes.calendar', 'Tableau croisé dynamique': 'quotes.aggregate', Graphique: 'quotes.aggregate', Activité: null };
  for (const [name, op] of Object.entries(ops)) {
    view = name === 'Activité' ? 'activity' : name;
    await page.getByRole('button', { name, exact: true }).click();
    await settle(page);
    await facetsKept();
    if (name === 'Kanban') await expect(page.locator('.o-kanban__card')).toHaveCount(19);
    // activities.mine takes no record filter yet (verdict §5 d): the view says so (checked in facetsKept)
    if (op) await expect.poll(() => sent(op).length, name).toBeGreaterThan(0);
  }
  // every request of the tour carried the filters and the search
  for (const op of ['quotes.list', 'quotes.calendar', 'quotes.aggregate']) {
    expect(sent(op).length, op).toBeGreaterThan(0);
    for (const r of sent(op)) expect(r.body, op).toMatchObject({ filters: ['mine', 'accepted'], search });
  }
  await pickView(page, 'Liste');
  view = 'list';
  await settle(page);
  await facetsKept();
  await expect(page.locator('.o-list__row')).toHaveCount(19);
  await expect(page).toHaveURL(/q=customer%3AZitoune|q=customer:Zitoune/);
});

test('calendar: only the searched customer is drawn (server-filtered)', async ({ page, isMobile }) => {
  test.skip(isMobile, 'desktop frame');
  await page.goto('/a/ventes/devis?view=calendar&f=&q=customer:Zitoune');
  await settle(page);
  await expect(page.locator('.o-cal__event').first()).toBeVisible();
  for (const label of await page.locator('.o-cal__event').allTextContents()) expect(label).toContain('Ferronnerie Zitoune');
});

test('graph: Chart.js draws under the app CSP (no style or script refused)', async ({ page, isMobile }) => {
  const refused: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) refused.push(m.text());
  });
  await page.goto('/a/ventes/devis?view=graph');
  await settle(page);
  await expect(page.locator('.o-graph-bars li').first()).toBeVisible();
  if (isMobile) await page.getByRole('button', { name: 'Affichage' }).click();
  await page.getByRole(isMobile ? 'menuitemradio' : 'button', { name: 'Graphique linéaire' }).click();
  await expect(page.locator('.o-graph canvas')).toBeVisible();
  expect(refused).toEqual([]);
});

test('pivot: open the columns by Statut, then flip the axes', async ({ page }) => {
  await page.goto('/a/ventes/devis?view=pivot&f=');
  await settle(page);
  await page.locator('thead').getByRole('button', { name: /Déplier Total/ }).click();
  await page.getByRole('menuitem', { name: 'Statut' }).click();
  await expect(page.locator('thead')).toContainText('Commande client');
  await page.getByRole('button', { name: 'Inverser les axes' }).click();
  await expect(page.locator('tbody')).toContainText('Commande client');
});

for (const view of ['calendar', 'pivot', 'graph', 'activity'] as const) {
  for (const rtl of [false, true]) {
    const tag = rtl ? '-rtl' : '';
    test(`baseline: devis ${view}${tag}`, async ({ page, isMobile }) => {
      test.skip(rtl && isMobile, 'RTL on the desktop frame');
      await page.goto(`/a/ventes/devis?view=${view}${rtl ? '&rtl=1' : ''}`);
      await settle(page);
      const loaded = {
        // A-03: a phone day is a count with status marks, not chips
        calendar: isMobile ? '.o-cal__summary' : '.o-cal__event',
        pivot: '.o-pivot__cell',
        graph: '.o-graph-bars li',
        activity: '.o-activity-content .o-state--empty',
      };
      await expect(page.locator(loaded[view]).first()).toBeVisible();
      await expect(page).toHaveScreenshot(`devis-${view}${tag}.png`);
    });
  }
}
