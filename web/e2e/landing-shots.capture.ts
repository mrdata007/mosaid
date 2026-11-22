// Landing-page screenshots of the REAL app on invented fixtures (company "Atelier Démo"; never live data).
//   npx vite build && LANDING_SHOT_DIR=../landing/.ref/shots npx playwright test -c playwright.landing-shots.config.ts
// Writes <screen>-<lang>-<size>.png; landing/tools/optimize-shots.mjs turns them into the site's WebP files.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { accountingDashboard, mePermissions, ordersAggregate } from '@erp/contract';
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

// Landing captures only (Ali, 2026-11-22): the demo names become an invented, believable Moroccan business so the
// shots read like a real company. A quick web search found no company called "Menuiserie Tadla Métal"; private
// customers and suppliers are invented too; public buyers stay public-body types. Display-only: the text on screen
// is rewritten after rendering; the app and the shared fixtures are untouched.
const NAMES: [string, string][] = [
  ['Société Privée Démo SARL', 'Immobilière Tadla Habitat SARL'],
  ['Société Privée Démo', 'Immobilière Tadla Habitat'],
  ['Office Démo de Formation', 'OFPPT Béni Mellal'],
  ['Atelier Démo', 'Menuiserie Tadla Métal'],
  ['Samir Démo', 'Samir El Amrani'],
  ['Karim Démo', 'Karim Sbai'],
  ['Chef Démo', 'Hamid Ait Ali'],
  ['Commune Démo', 'Commune de Béni Mellal'],
  ['Office Démo', 'ORMVA du Tadla'],
  ['Banque Démo', 'Banque du Tadla'],
  ['Université Démo', 'Université Sultan Moulay Slimane'],
  ['Région Démo', 'Région Béni Mellal-Khénifra'],
  ['Conseil Démo', 'Conseil provincial de Fquih Ben Salah'],
  ['Chantier Démo', 'Chantier Hay Riad'],
  ['Villa Démo', 'Villa Anfa'],
  ['Commune Test', 'Commune de Kasba Tadla'],
  ['Banque Test', 'Banque du Tadla'],
  ['Tapis Ourika', 'Riad Tamesna'],
  ['Riad Essaouira SARL', 'Hôtel Oum Rabia SARL'],
  ['Atelier Atlas SARL', 'Ferronnerie Amlal SARL'],
  ['Ciments Oriental SA', 'Matériaux Ait Attab SARL'],
];
async function rename(page: Page) {
  const left = await page.evaluate((names) => {
    const fix = (s: string) => names.reduce((t, [a, b]) => t.split(a).join(b), s);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue) n.nodeValue = fix(n.nodeValue);
    for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) el.value = fix(el.value);
    for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]'))
      for (const a of ['title', 'aria-label', 'placeholder']) { const v = el.getAttribute(a); if (v) el.setAttribute(a, fix(v)); }
    const seen = document.body.innerText + ' ' + [...document.querySelectorAll<HTMLInputElement>('input, textarea')].map((e) => e.value).join(' ');
    return seen.match(/[^\s]*\s?(Démo|Demo|Exemple|Fictif|fictif|fictives?)\b[^\n]{0,20}|\bTest\b[^\n]{0,20}/g) ?? [];
  }, NAMES);
  expect(left, 'demo words left on screen').toEqual([]);
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(1, 1);
  await page.waitForTimeout(400);
  await rename(page);
}
async function shot(page: Page, name: string) {
  if (!DIR) return;
  mkdirSync(DIR, { recursive: true });
  await page.screenshot({ path: join(DIR, `${name}.png`) });
}
// Landing captures only (Ali, 2026-11-22): a calm Accueil. No overdue invoice on either side, so the strip shows the
// greeting instead of the red alert, and no deadline "today" (the nearest becomes J-2, orange). The app and the shared
// fixtures are untouched; only this capture overrides them.
// Figures in scale with ~120-240 k DH HT of sales a month: about 1.3 months of sales still owed by customers,
// about one month of purchases owed to suppliers.
function calmDashboard() {
  const d = dashboardFor(FULL);
  return {
    ...d,
    sales: d.sales && { ...d.sales, unpaid: { count: 18, centimes: 28_645_000 }, overdue: { count: 0, centimes: 0 } },
    bills: d.bills && { ...d.bills, unpaid: d.bills.unpaid && { count: 9, centimes: 9_632_000 }, overdue: d.bills.overdue && { count: 0, centimes: 0 } },
  };
}
// "Ventes HT" chart: a believable year (DH HT per month, Dec 2025 -> Nov 2026): gentle growth, dips in March
// (Ramadan) and August (summer), November partial (the 18th); a small "reste à facturer" on the last months.
const SALES_HT: Record<string, [number, number]> = {
  '2025-12': [142_000, 0], '2026-01': [128_000, 0], '2026-02': [151_000, 0], '2026-03': [118_000, 0],
  '2026-04': [163_000, 0], '2026-05': [178_000, 0], '2026-06': [186_000, 0], '2026-07': [171_000, 0],
  '2026-08': [134_000, 0], '2026-09': [205_000, 6_200], '2026-10': [238_000, 18_400], '2026-11': [121_500, 31_600],
};
const salesHistory = () =>
  fixture(ordersAggregate, (q) => {
    const keys = Object.keys(SALES_HT).filter((k) => (!q.dateFrom || k >= q.dateFrom.slice(0, 7)) && (!q.dateTo || k <= q.dateTo.slice(0, 7)));
    const cells = keys.map((k) => {
      const [ht, rest] = SALES_HT[k]!;
      return { rowKey: k, rowLabel: k, colKey: null, colLabel: null, count: Math.round(ht / 9_000), htCentimes: ht * 100, vatCentimes: ht * 20, ttcCentimes: ht * 120, toInvoiceHtCentimes: rest * 100 };
    });
    const sum = (f: 'count' | 'htCentimes' | 'vatCentimes' | 'ttcCentimes' | 'toInvoiceHtCentimes') => cells.reduce((n, c) => n + (c[f] ?? 0), 0);
    return { cells, truncated: false, totals: { count: sum('count'), htCentimes: sum('htCentimes'), vatCentimes: sum('vatCentimes'), ttcCentimes: sum('ttcCentimes'), toInvoiceHtCentimes: sum('toInvoiceHtCentimes') } };
  });
const CALM_TENDERS = TENDERS.map((t) => (t.deadlineChip === 'red' ? { ...t, daysLeft: 2, deadlineChip: 'orange' as const } : t));

function accueil(page: Page) {
  const mine = [...accueilServer(FULL, { tenders: CALM_TENDERS }).map((e) => (e.op === accountingDashboard ? fixture(accountingDashboard, calmDashboard()) : e)), salesHistory()];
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
