// Landing-page screenshots of the REAL app on invented fixtures (company "Atelier Démo"; never live data).
//   npx vite build && LANDING_SHOT_DIR=../landing/.ref/shots npx playwright test -c playwright.landing-shots.config.ts
// Writes <screen>-<lang>-<size>.png; landing/tools/optimize-shots.mjs turns them into the site's WebP files.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { accountingDashboard, mePermissions } from '@erp/contract';
import { expect, test, type Page } from './settled';
import { fixture } from '../src/api/transport';
import { ACCUEIL_NOW, accueilServer, dashboardFor, OWNER, TENDERS } from '../src/apps/accueil/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { ledgerInvoiceId } from '../src/apps/comptabilite/fixtures';
import { companyServer, demoFixtures, planFixtures } from '../src/apps/fixtures';
import { pointageServer, POINTAGE_NOW, SITES } from '../src/apps/pointage/fixtures';
import { inventaireServer } from '../src/apps/inventaire/fixtures';
import { marchesServer, ROLE_CODES } from '../src/apps/marches/fixtures';
import { noticesServer } from '../src/apps/marches/notice-fixtures';
import { recoServer } from '../src/apps/marches/reco-fixtures';
import { adminServer } from '../src/apps/parametres/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';

const DIR = process.env.LANDING_SHOT_DIR ?? '';
const FULL = [...new Set([...OWNER, 'sales.view', 'sales.manage', 'payments.view', 'vat.view', 'cash.view', 'purchases.view', 'stock.view_movements', 'tenders.view', 'tenders.manage', 'contracts.view', 'projects.manage', 'drive.view', 'employees.view', 'crm.view', 'inbox.view', 'production.manage', 'sites.view_all'])];

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(1, 1);
  await page.waitForTimeout(400);
}
async function shot(page: Page, name: string) {
  if (!DIR) return;
  mkdirSync(DIR, { recursive: true });
  await page.screenshot({ path: join(DIR, `${name}.png`) });
}
// Landing captures only (Ali, 2026-11-22): a calm Accueil. No overdue invoice on either side, so the strip shows the
// greeting instead of the red alert, and no deadline "today" (the nearest becomes J-2, orange). The app and the shared
// fixtures are untouched; only this capture overrides them.
function calmDashboard() {
  const d = dashboardFor(FULL);
  return {
    ...d,
    sales: d.sales && { ...d.sales, overdue: { count: 0, centimes: 0 } },
    bills: d.bills && { ...d.bills, overdue: d.bills.overdue && { count: 0, centimes: 0 } },
  };
}
const CALM_TENDERS = TENDERS.map((t) => (t.deadlineChip === 'red' ? { ...t, daysLeft: 2, deadlineChip: 'orange' as const } : t));

function accueil(page: Page) {
  const mine = accueilServer(FULL, { tenders: CALM_TENDERS }).map((e) => (e.op === accountingDashboard ? fixture(accountingDashboard, calmDashboard()) : e));
  const names = new Set(mine.map((e) => e.op.name));
  return mockApi(page, { ops: [...mine, ...defaultOps({ permissions: FULL }).filter((e) => !names.has(e.op.name))] });
}
function reco(page: Page) {
  const codes = ROLE_CODES.owner;
  const mp = marchesServer({ codes });
  const ns = noticesServer({ codes, mp });
  const rs = recoServer({ codes, ns });
  return mockApi(page, { routes: signedIn, ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...rs.entries, ...ns.entries, ...mp.entries, ...chatterServer().entries] });
}
function all(page: Page) {
  const extra = [...inventaireServer().entries, ...marchesServer().entries, ...adminServer().entries];
  const seen = new Set(extra.map((e) => e.op.name));
  return mockApi(page, { ops: [...extra, ...defaultOps({ permissions: FULL }).filter((e) => !seen.has(e.op.name))] });
}

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

for (const lang of ['fr', 'ar'] as const) {
  const q = lang === 'ar' ? '?lang=ar' : '';
  test(`accueil ${lang} desktop + phone`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(ACCUEIL_NOW));
    await accueil(page);
    await page.setViewportSize(DESK);
    await page.goto(`/a/accueil/accueil${q}`);
    await settle(page);
    await shot(page, `accueil-${lang}-desktop`);
    await page.setViewportSize(PHONE);
    await settle(page);
    await shot(page, `accueil-${lang}-phone`);
  });
  test(`reco ${lang} desktop`, async ({ page }) => {
    await reco(page);
    await page.setViewportSize(DESK);
    await page.goto(`/a/marches/recommandes${q}`);
    await settle(page);
    await shot(page, `reco-${lang}-desktop`);
  });
  test(`invoice ${lang} desktop`, async ({ page }) => {
    await all(page);
    await page.setViewportSize(DESK);
    await page.goto(`/a/comptabilite/factures/${ledgerInvoiceId(4)}${q}`);
    await settle(page);
    await shot(page, `invoice-${lang}-desktop`);
  });
  test(`stock ${lang} desktop`, async ({ page }) => {
    await all(page);
    await page.setViewportSize(DESK);
    await page.goto(`/a/inventaire/stock${q}`);
    await settle(page);
    await shot(page, `stock-${lang}-desktop`);
  });
  test(`pointage ${lang} phone`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(POINTAGE_NOW));
    const ops = [fixture(mePermissions, ['attendance.draft', 'sites.view']), ...demoFixtures().filter((f) => f.op !== mePermissions), ...pointageServer({}).entries];
    await mockApi(page, { ops, routes: signedIn });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWNcAAQMQMDEAAUAJvYChG52FJAAAAAASUVORK5CYII=', 'base64');
    await page.route('**/v1/files/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
    await page.setViewportSize(PHONE);
    await page.goto(`/a/pointage/appel${q}`);
    await page.getByRole('combobox').first().selectOption(SITES.anfa.id);
    await settle(page);
    await shot(page, `pointage-${lang}-phone`);
  });
  test(`apps grid ${lang} phone`, async ({ page }) => {
    await all(page);
    await page.setViewportSize(PHONE);
    await page.goto(`/${q}`);
    await settle(page);
    await shot(page, `apps-${lang}-phone`);
  });
}
