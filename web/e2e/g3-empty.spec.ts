// G3 Empty and dead-end screens, in the built app at 894 and 375 px, French and Arabic: Ordres de fabrication names its
// default filter, "Sur le chantier" with no site is one empty state, Documents has no Charger beside "vous ne pouvez pas
// charger", Alertes financières draws no agent action while the finance agent is off. Baselines: ours only.
import { mePermissions, financeAgentStatus, financeAlertsGet, financeAlertsList, type FinanceAlert } from '@erp/contract';
import { expect, test, type Page } from '@playwright/test';
import { fixture } from '../src/api/transport';
import { chantiersServer, ROLE_CODES } from '../src/apps/chantiers/fixtures';
import { chatterServer } from '../src/apps/chatter-fixtures';
import { companyServer, planFixtures } from '../src/apps/fixtures';
import { fabricationServer } from '../src/apps/fabrication/fixtures';
import { mockApi } from './mock-api';

const LANGS = [
  { lang: 'fr', q: '' },
  { lang: 'ar', q: 'lang=ar' },
] as const;

const url = (path: string, q: string) => (q ? `${path}${path.includes('?') ? '&' : '?'}${q}` : path);

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.o-state--loading')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

const ALERT: FinanceAlert = {
  id: '00000000-0000-4000-8000-000000008002', rule: 'A3_cash_limit', severity: 'high', status: 'nouveau', detectedDay: '2026-11-22', createdAt: '2026-11-23T02:00:00Z',
  subjectType: 'supplier', links: [], supplierId: '00000000-0000-4000-8000-000000008020', supplierName: 'Fournisseur A', itemId: null, itemName: null,
  locationId: null, locationName: null, amountCentimes: 700_000, metrics: { excessCentimes: 200_000, periodKind: 'day' },
  decidedBy: null, decidedAt: null, reason: null, canDecide: true, isSelfActor: false, reasonRequired: true, canRequestBillCheck: false,
  summary: { fr: 'Paiements en espèces au-delà de la limite.', ar: 'أداءات نقدية.' },
};
const AGENT_OFF = { available: true, enabled: false, isOwner: true, paused: false, pausedReason: null, letterWeekday: 1, vatRegime: null, vatPeriod: null, vatDeadlineDay: null, vatConfirmedAt: null, runs: [], mutes: [] };

for (const { lang, q } of LANGS) {
  test.describe(`G3 empty screens (${lang})`, () => {
    test('Ordres de fabrication: a filter the person chose is named, Tout afficher clears it', async ({ page }) => {
      const perms = ['production.manage', 'production.confirm', 'production.draft', 'catalog.edit', 'stock.view_movements', 'stock.post'];
      await mockApi(page, { ops: [fixture(mePermissions, perms), ...companyServer(), ...planFixtures(), ...fabricationServer({ empty: true }).entries, ...chatterServer({ items: [] }).entries] });
      await page.goto(url('/a/fabrication/ordres?f=open', q));
      await expect(page.locator('[data-filter-active]')).toBeVisible();
      await expect(page.locator('[data-filter-active] button')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`fabrication-filter-active-${lang}.png`);
    });

    test('Sur le chantier with no site: one empty state, no stray line, one next step', async ({ page }) => {
      const codes = ROLE_CODES.owner;
      await mockApi(page, { ops: [fixture(mePermissions, [...codes]), ...companyServer(), ...planFixtures(), ...chantiersServer({ codes, empty: true }).entries, ...chatterServer({ items: [] }).entries] });
      await page.goto(url('/a/chantiers/terrain', q));
      await expect(page.locator('.o-cw-phone__body .o-state--empty')).toBeVisible();
      await expect(page.locator('.o-cw-lead')).toHaveCount(0);
      await expect(page.locator('.o-cw-phone__body a.o-btn')).toHaveCount(1);
      await settle(page);
      await expect(page).toHaveScreenshot(`terrain-no-site-${lang}.png`);
    });

    test('Documents on Tous: the sentence stays, no Charger button', async ({ page }) => {
      const perms = ['drive.view', 'drive.upload', 'drive.manage', 'sales.view'];
      await mockApi(page, { permissions: perms });
      await page.goto(url('/a/documents/documents', q));
      await expect(page.locator('.o-docs__upload-help')).toBeVisible();
      await expect(page.locator('.o-docs__upload-btn')).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`documents-no-upload-${lang}.png`);
    });

    test('Alertes financières with the agent off: readable, no agent action', async ({ page }) => {
      await mockApi(page, {
        ops: [fixture(mePermissions, ['cash.view', 'ledger.view', 'payments.view']), ...companyServer(), ...planFixtures(), fixture(financeAgentStatus, AGENT_OFF), fixture(financeAlertsList, { rows: [ALERT], total: 1, overflow: [] }), fixture(financeAlertsGet, ALERT)],
      });
      await page.goto(url('/a/comptabilite/alertes-finance', q));
      await expect(page.locator('[data-agent-off]')).toBeVisible();
      await expect(page.locator('#fin-alert-reason')).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`alerts-agent-off-${lang}.png`);
    });
  });
}
