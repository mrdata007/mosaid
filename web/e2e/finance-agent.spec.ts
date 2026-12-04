// Finance agent V1 E2E specs (spec §12, §13):
//   1. Accueil letter tile FR & AR (375 px phone + Arabic RTL), open letter, figures >= 28 px, copy/share (no wa.me)
//   2. Alert flow: list, overflow "et N autres", detail, decide "C'est normal" with note, request bill check
//   3. Permission re-check by id: opening a hidden alert id answers 404 not_found and leaks no facts
import {
  billsRequestCheck,
  financeAgentStatus,
  financeAlertsCount,
  financeAlertsDecide,
  financeAlertsGet,
  financeAlertsList,
  financeLettersList,
  financeLettersLatest,
  financeLettersMarkShared,
  type FinanceAlert,
  type FinanceLetter,
} from '@erp/contract';
import { failure, fixture } from '../src/api/transport';
import { ACCUEIL_NOW, accueilServer, OWNER } from '../src/apps/accueil/fixtures';
import { defaultOps, mockApi } from './mock-api';
import { expect, test } from './settled';

const LETTER_ID = '00000000-0000-4000-8000-000000007001';
const ALERT_ID = '00000000-0000-4000-8000-000000007002';
const HIDDEN_ALERT_ID = '00000000-0000-4000-8000-000000007099';
const BILL_ID = '00000000-0000-4000-8000-000000007010';
const SUPPLIER_ID = '00000000-0000-4000-8000-000000007020';

const DEMO_LETTER: FinanceLetter = {
  id: LETTER_ID,
  weekStart: '2026-11-16',
  weekEnd: '2026-11-22',
  createdAt: '2026-11-23T07:00:00Z',
  notEnoughData: false,
  sections: {
    cashFlow: {
      inTotalCentimes: 4_820_000,
      inCashCentimes: 1_820_000,
      inBankCentimes: 3_000_000,
      outTotalCentimes: 5_190_000,
      outSuppliersCashCentimes: 1_000_000,
      outSuppliersBankCentimes: 4_000_000,
      outExpensesCashCentimes: 190_000,
      outExpensesBankCentimes: 0,
    },
    cashPosition: { cashCentimes: 1_200_000, bankCentimes: 6_400_000, bankAsOf: '2026-11-03', bankStale: true },
    lateCustomers: {
      totalCount: 3,
      totalCentimes: 1_240_000,
      moreCount: 0,
      visibleForYou: false,
      top: [
        {
          customerId: '00000000-0000-4000-8000-000000007030',
          customerName: 'Atlas Distribution',
          openCentimes: 1_240_000,
          overdueDays: 23,
          invoiceCount: 2,
        },
      ],
    },
    billsDue: {
      count: 1,
      totalCentimes: 650_000,
      moreCount: 0,
      top: [
        {
          billId: BILL_ID,
          supplierId: SUPPLIER_ID,
          supplierName: 'Fournisseur Test',
          supplierRef: 'FA-2026-88',
          dueDate: '2026-11-30',
          openCentimes: 650_000,
        },
      ],
    },
    vat: {
      computed: true,
      source: 'vat_settled_summary_range',
      collectedCentimes: 800_000,
      deductibleCentimes: 350_000,
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      deadline: '2026-11-30',
      regime: 'encaissement',
      periodKind: 'monthly',
    },
    openAlertsCount: 2,
  },
  rendered: {
    fr: {
      title: 'Point de la semaine',
      asOfLine: 'Semaine arrêtée au dimanche 22/11',
      lines: [
        'Entrées : 48 200 DH, sorties : 51 900 DH.',
        '3 clients en retard (12 400 DH).',
        'TVA de la période (estimation) : collectée 8 000 DH, déductible 3 500 DH, hors crédit reporté.',
      ],
      shareText: 'Point de la semaine\nSemaine arrêtée au dimanche 22/11\n\nEntrées : 48 200 DH, sorties : 51 900 DH.',
    },
    ar: {
      title: 'ملخص الأسبوع المالي',
      asOfLine: 'أسبوع موقوف يوم الأحد \u206622/11\u2069',
      lines: [
        'المداخيل: \u206648 200 د.م\u2069، المصاريف والأداءات: \u206651 900 د.م\u2069.',
        '\u20663\u2069 زبناء متأخرون (\u206612 400 د.م\u2069).',
      ],
      shareText: 'ملخص الأسبوع المالي\nأسبوع موقوف يوم الأحد \u206622/11\u2069\n\nالمداخيل: \u206648 200 د.م\u2069',
    },
  },
};

const DEMO_ALERT: FinanceAlert = {
  id: ALERT_ID,
  rule: 'A2_bill',
  severity: 'high',
  status: 'nouveau',
  detectedDay: '2026-11-22',
  createdAt: '2026-11-23T02:00:00Z',
  subjectType: 'supplier_invoice',
  links: [{ type: 'supplier_invoice', id: BILL_ID, parentId: BILL_ID }],
  supplierId: SUPPLIER_ID,
  supplierName: 'Fournisseur Test',
  itemId: null,
  itemName: null,
  locationId: null,
  locationName: null,
  amountCentimes: 650_000,
  metrics: { amountCentimes: 650_000, daysApart: 3, matchKind: 'same_lines' },
  decidedBy: null,
  decidedAt: null,
  reason: null,
  canDecide: true,
  isSelfActor: false,
  reasonRequired: true,
  canRequestBillCheck: true,
  summary: {
    fr: 'Facture fournisseur peut-être en double (Fournisseur Test, 6 500 DH, 3 jours d’écart) — à vérifier.',
    ar: 'فاتورة مورد يحتمل تكرارها (Fournisseur Test، \u20666 500 د.م\u2069) — يرجى المراجعة.',
  },
};

const STATUS_ON = {
  available: true,
  enabled: true,
  isOwner: true,
  paused: false,
  pausedReason: null,
  letterWeekday: 1,
  vatRegime: 'encaissement' as const,
  vatPeriod: 'monthly' as const,
  vatDeadlineDay: null,
  vatConfirmedAt: '2026-11-01T08:00:00Z',
  runs: [],
  mutes: [],
};

test.describe('Finance agent V1', () => {
  test('Accueil letter tile FR and AR RTL + letter page on 375 px phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.clock.setFixedTime(new Date(ACCUEIL_NOW));
    const financeOps = [
      fixture(financeAgentStatus, STATUS_ON),
      fixture(financeLettersLatest, { letter: DEMO_LETTER }),
      fixture(financeLettersList, { rows: [DEMO_LETTER], total: 1 }),
      fixture(financeAlertsCount, { count: 2 }),
      fixture(financeLettersMarkShared, { ok: true }),
    ];
    const seen = await mockApi(page, {
      ops: [
        ...financeOps,
        ...accueilServer(OWNER),
        ...defaultOps({ permissions: OWNER }).filter((e) => !financeOps.some((f) => f.op === e.op)),
      ],
    });

    // FR: tile appears with date, figures, VAT line, and alert badge
    await page.goto('/a/accueil/accueil');
    const tile = page.locator('[data-finance-week-tile]');
    await expect(tile).toBeVisible();
    await expect(tile).toContainText('Semaine arrêtée au dimanche 22/11');
    await expect(tile).toContainText('TVA de la période (estimation)');
    await expect(tile.locator('[data-finance-alert-badge]')).toContainText('2');

    // Open full letter page
    await tile.getByRole('link', { name: 'Lire la lettre' }).click();
    await expect(page).toHaveURL(/\/a\/comptabilite\/lettres-finance/);
    await expect(page.locator('[data-letter-asof]')).toContainText('Semaine arrêtée au dimanche 22/11');
    // Figures >= 28 px
    const fontSize = await page.locator('.mo-fin-metric__big').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(28);
    // No wa.me link anywhere
    await expect(page.locator('a[href*="wa.me"]')).toHaveCount(0);

    // Copy triggers mark_shared
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async () => {} },
        configurable: true,
      });
    });
    await page.getByRole('button', { name: 'Copier' }).click();
    await expect.poll(() => seen.some((r) => r.path === '/v1/op/finance_letters.mark_shared')).toBe(true);

    // Arabic RTL on Accueil tile
    await page.goto('/a/accueil/accueil?lang=ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('[data-finance-week-tile]')).toContainText('هذا الأسبوع');
    await expect(page.locator('[data-finance-week-tile]')).toContainText('أسبوع موقوف يوم الأحد');
  });

  test('alert flow: decide normal with note + request bill check', async ({ page }) => {
    let status: FinanceAlert['status'] = 'nouveau';
    // The agent must stay ON for every call (menu + page): its answer goes in `ops` and replaces the demo default (agent off).
    const alertOps = [
        fixture(financeAgentStatus, STATUS_ON),
        fixture(financeAlertsList, () => ({
          rows: [{ ...DEMO_ALERT, status }],
          total: 1,
          overflow: [{ rule: 'A2_bill' as const, detectedDay: '2026-11-22', extraCount: 4 }],
        })),
        fixture(financeAlertsGet, () => ({ ...DEMO_ALERT, status })),
        fixture(financeAlertsDecide, (i) => {
          status = i.status;
          return { id: i.alertId };
        }),
        fixture(billsRequestCheck, { checkId: '00000000-0000-4000-8000-000000007055' }),
    ];
    const seen = await mockApi(page, {
      ops: [...alertOps, ...defaultOps({ permissions: OWNER }).filter((e) => !alertOps.some((f) => f.op === e.op))],
    });

    await page.goto('/a/comptabilite/alertes-finance');
    await expect(page.locator('[data-finance-alerts]')).toContainText('et 4 autres');
    await expect(page.locator(`[data-alert-detail="${ALERT_ID}"]`)).toBeVisible();

    await page.fill('#fin-alert-reason', 'Factures distinctes vérifiées');
    await page.getByRole('button', { name: 'C’est normal' }).click();
    await expect.poll(() => seen.some((r) => r.path === '/v1/op/finance_alerts.decide')).toBe(true);

    await page.getByRole('button', { name: 'Demander une vérification' }).click();
    await expect.poll(() => seen.some((r) => r.path === '/v1/op/bills.request_check')).toBe(true);
  });

  test('permission re-check by id: hidden alert id returns not_found and leaks no facts', async ({ page }) => {
    await mockApi(page, {
      permissions: ['payments.view'],
      first: [
        fixture(financeAgentStatus, { ...STATUS_ON, isOwner: false }),
        fixture(financeAlertsList, { rows: [], total: 0, overflow: [] }),
        failure(financeAlertsGet, 404, 'not_found'),
      ],
    });

    await page.goto(`/a/comptabilite/alertes-finance?id=${HIDDEN_ALERT_ID}`);
    await expect(page.locator('[data-alert-not-found]')).toBeVisible();
    await expect(page.locator('[data-alert-detail]')).toHaveCount(0);
  });
});
