// Plan Block 2 V7 in the built app (orders.aggregate answered by the invented fixtures): Analyse › Ventes opens
// on the graph with the reference's facets; the pivot's numbers are the SQL sums of the fixture orders
// (summed here with the server's rule written out again, not by the fixture); a filter is kept when the view
// changes; Analyse › Clients opens grouped by Client. Gate 3 baselines of the graph and the pivot.
import { expect, test, type Page } from './settled';
import { demoOrders } from '../src/apps/ventes/commandes.fixtures';
import { mockApi, type SeenRequest } from './mock-api';
import { pickView } from './view-switch';

const ORDERS = demoOrders();
/** Orders of the last 365 days (2025-11-18 .. 2026-11-18), cancelled left out (0058), as the database sums them. */
const sql = (toInvoiceOnly = false) => {
  const rows = ORDERS.filter((r) => r.status !== 'cancelled' && r.orderDate >= '2025-11-18' && r.orderDate <= '2026-11-18' && (!toInvoiceOnly || r.invoiceStatus === 'to_invoice'));
  return { ht: rows.reduce((n, r) => n + r.htCentimes, 0), ttc: rows.reduce((n, r) => n + r.ttcCentimes, 0) };
};
/** "377 786,93 DH" with plain spaces (the screen's narrow no-break spaces compared as spaces). */
const fr = (centimes: number) =>
  new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .formatToParts(centimes / 100)
    .map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.value))
    .join('') + ' DH';
const plain = (s: string | null) => (s ?? '').replace(/\s/g, ' ');
const aggregates = (seen: SeenRequest[]) => seen.filter((r) => r.path === '/v1/op/orders.aggregate').map((r) => r.body as Record<string, unknown>);

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-18T09:00:00Z'));
});

test('Analyse › Ventes: graph with the reference facets; pivot total = the SQL sum; À facturer kept across the views', async ({ page, isMobile }) => {
  test.skip(isMobile, 'menus on the desktop frame');
  const seen = await mockApi(page);
  await page.goto('/a/ventes/devis');
  await page.getByRole('button', { name: 'Analyse', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Ventes', exact: true }).click();
  await expect(page).toHaveURL(/\/a\/ventes\/analyse-ventes$/);
  await expect(page.locator('.o-breadcrumbs')).toHaveText('Analyse des ventes');
  await expect(page.locator('.o-facet')).toHaveText(['Bons de commande', 'Date de la commande : 365 derniers jours']);
  await expect(page.locator('.o-graph-summary')).toContainText('octobre 2026');
  expect(aggregates(seen)[0]).toMatchObject({ rows: 'month', filters: ['open', 'closed'], dateFrom: '2025-11-18', dateTo: '2026-11-18' });
  // the pivot: grand total and the one month = the SQL sum (Total hors taxes)
  await page.getByRole('button', { name: 'Tableau croisé dynamique' }).click();
  const total = page.locator('.o-pivot tbody tr').first().locator('td');
  await expect(total).toHaveCount(1);
  expect(plain(await total.textContent())).toBe(`${fr(sql().ht)} DH`);
  await expect(page.locator('.o-pivot tbody tr').nth(1)).toContainText('octobre 2026');
  // À facturer: narrowed by the server, kept when going back to the graph and again to the pivot
  await page.getByRole('button', { name: 'Afficher les options de recherche' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'À facturer' }).click();
  await page.keyboard.press('Escape');
  await expect.poll(async () => plain(await total.textContent())).toBe(`${fr(sql(true).ht)} DH`);
  await pickView(page, 'Graphique');
  await expect(page.locator('.o-facet').filter({ hasText: 'À facturer' })).toBeVisible();
  await page.getByRole('button', { name: 'Tableau croisé dynamique' }).click();
  await expect.poll(async () => plain(await page.locator('.o-pivot tbody tr').first().locator('td').textContent())).toBe(`${fr(sql(true).ht)} DH`);
  expect(aggregates(seen).at(-1)).toMatchObject({ filters: ['open', 'closed', 'to_invoice'], dateFrom: '2025-11-18', dateTo: '2026-11-18' });
  // Mesures: Total (TTC) added -> the SQL sum as well
  await page.getByRole('button', { name: 'Mesures' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Total', exact: true }).click();
  await expect.poll(async () => plain(await page.locator('.o-pivot tbody tr').first().textContent())).toContain(fr(sql(true).ttc));
});

test('Analyse › Clients opens grouped by Client, sorted descending; removing the facet keeps it removed', async ({ page, isMobile }) => {
  await mockApi(page);
  await page.goto('/a/ventes/analyse-clients');
  await expect(page.locator('.o-facet')).toHaveText(['Date de la commande : 365 derniers jours', 'Client']);
  if (isMobile) {
    await page.getByRole('button', { name: 'Affichage' }).click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'Décroissant' })).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
  } else await expect(page.getByRole('button', { name: 'Décroissant' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.o-graph-bars li').first()).toBeVisible();
  await page.getByRole('button', { name: 'Supprimer Client' }).click();
  await expect(page.locator('.o-facet')).toHaveText(['Date de la commande : 365 derniers jours']);
  await expect(page).not.toHaveURL(/g=customer/);
});

test('gate 3: Analyse des ventes graph and pivot (invented orders)', async ({ page }) => {
  await mockApi(page);
  await page.goto('/a/ventes/analyse-ventes');
  await settle(page);
  await expect(page.locator('.o-graph-summary')).toContainText('octobre 2026');
  await expect(page).toHaveScreenshot('analyse-ventes-graph.png');
  await page.goto('/a/ventes/analyse-ventes?view=pivot');
  await settle(page);
  await expect(page.locator('.o-pivot')).toBeVisible();
  await expect(page).toHaveScreenshot('analyse-ventes-pivot.png');
});
