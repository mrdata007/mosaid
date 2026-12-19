// UI Pass 2026-12-10 PR 2 (UI-10..UI-15): Comptabilité table fit, raw keys, VAT labels, balance search, bank actions, cheque shortcuts.
import { bankAccountsList, billsLateList, receivablesAging, vatRates } from '@erp/contract';
import { expect, test } from './settled';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { defaultOps, mockApi, signedIn } from './mock-api';

const COMPTA_PERMS = [
  ...DEMO_PERMISSIONS,
  'company.edit',
  'cash.view',
  'cash.manage',
  'bank.view',
  'payments.view',
  'supplier_payments.view',
  'cheques.prepare',
];

function comptaOps() {
  const override = new Set<unknown>([billsLateList, vatRates, bankAccountsList, receivablesAging]);
  return [
    fixture(vatRates, [
      { rateBp: 2000, label: 'TVA 20 %', active: true },
      { rateBp: 1000, label: 'TVA 10 %', active: true },
      { rateBp: 0, label: 'Exonéré (0 %)', active: true },
    ]),
    fixture(billsLateList, {
      asOf: '2026-12-10',
      firstDays: 60,
      secondDays: 120,
      rows: [
        {
          billId: '00000000-0000-4000-8000-00000000b101',
          kind: 'invoice',
          supplierId: '00000000-0000-4000-8000-00000000a101',
          supplierName: 'Société Générale de Bois, Panneaux & Quincaillerie Industrielle SARL',
          supplierRef: 'BP-2026-0118',
          number: 118,
          year: 2026,
          invoiceDate: '2026-01-25',
          dueDate: '2026-03-26',
          totalCentimes: 2_366_231_245,
          openCentimes: 2_366_231_245,
          settledOn: null,
          daysToPay: 319,
          band: 'over_second',
        },
      ],
    }),
    fixture(bankAccountsList, [
      {
        id: '00000000-0000-4000-8000-00000000ba01',
        label: 'Compte Attijariwafa Commercial Principal',
        bankName: 'Attijariwafa Bank',
        ribLast4: '4921',
        active: true,
        isDefault: false,
      },
    ]),
    fixture(receivablesAging, [
      {
        partnerId: '00000000-0000-4000-8000-00000000c101',
        partnerName: 'Établissements Travaux Tensift Construction & Menuiserie SA',
        totalOpenCentimes: 2_366_231_245,
        notDueCentimes: 0,
        d1To30Centimes: 0,
        d31To60Centimes: 0,
        d61To90Centimes: 0,
        d90PlusCentimes: 2_366_231_245,
        pendingInstrumentsCentimes: 0,
        unallocatedCentimes: 0,
        creditCentimes: 0,
      },
    ]),
    ...defaultOps({ permissions: COMPTA_PERMS, invoicingLive: true }).filter((e) => !override.has(e.op)),
  ];
}

test.describe('UI pass PR 2: Comptabilité at 1280x631', () => {
  test('UI-10..UI-14: Factures hors délai fits without clipping, Paramètres hides raw kind_prefix & duplicate VAT %, Balance search is full width, bank actions stay inline, dashboard links cheques', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 631 });
    await mockApi(page, { ops: comptaOps(), routes: signedIn });

    // UI-10: Factures hors délai all 9 columns fit inside 1280px scroll container without horizontal overflow
    await page.goto('/a/comptabilite/factures-hors-delai');
    await expect(page.locator('.o-pf-table--late')).toBeVisible();
    const lateGeom = await page.evaluate(() => {
      const scroll = document.querySelector('.o-pf-scroll')!;
      const lastTh = document.querySelector('.o-pf-table--late thead th:last-child')!.getBoundingClientRect();
      return {
        scrollOverflow: scroll.scrollWidth - scroll.clientWidth,
        lastThRight: lastTh.right,
        vw: window.innerWidth,
      };
    });
    expect(lateGeom.scrollOverflow).toBeLessThanOrEqual(2);
    expect(lateGeom.lastThRight).toBeLessThanOrEqual(lateGeom.vw);

    // UI-11: Paramètres hides raw {kind_prefix} when invoicing is live and does not duplicate VAT %
    await page.goto('/a/comptabilite/parametres');
    await expect(page.getByText('FA-2026-0001').first()).toBeVisible();
    // rates carry a no-break space before % (visual audit T1): compare with plain spaces
    const paramsText = (await page.evaluate(() => document.body.innerText)).replace(/[  ]/g, ' ');
    expect(paramsText).not.toContain('kind_prefix');
    expect(paramsText).not.toContain('(20 %) (20 %)');
    expect(paramsText).not.toContain('(0 %) (0 %)');
    expect(paramsText).toContain('TVA 20 %');
    expect(paramsText).toContain('Exonéré (0 %)');

    // UI-12: Balance âgée search input is wide enough for placeholder and contains no "base de données" jargon
    await page.goto('/a/comptabilite/balance-clients');
    const searchInput = page.getByRole('searchbox', { name: 'Rechercher' });
    await expect(searchInput).toBeVisible();
    const searchBox = await searchInput.boundingBox();
    expect(searchBox!.width).toBeGreaterThanOrEqual(180);
    const agingText = await page.evaluate(() => document.body.innerText);
    expect(agingText).not.toMatch(/base de données/i);

    // UI-13: Comptes bancaires row actions sit on ONE horizontal row at 1280x631
    await page.goto('/a/comptabilite/comptes-bancaires');
    await expect(page.locator('.o-bank-table .o-actions-inline button').first()).toBeVisible();
    const actionTops = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.o-bank-table .o-actions-inline button')).map((b) => Math.round(b.getBoundingClientRect().top)),
    );
    expect(actionTops.length).toBeGreaterThanOrEqual(2);
    expect(new Set(actionTops).size).toBe(1);

    // UI-14: Dashboard Banque card exposes direct cheque links (Portefeuille, Chèques émis, Carnets)
    await page.goto('/a/comptabilite/tableau-de-bord');
    await expect(page.locator('a[href="/a/comptabilite/portefeuille"]').first()).toBeVisible();
    await expect(page.locator('a[href="/a/comptabilite/cheques-emis"]').first()).toBeVisible();
    await expect(page.locator('a[href="/a/comptabilite/carnets"]').first()).toBeVisible();
  });
});
