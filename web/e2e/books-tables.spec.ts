// Books tables: on a phone, a tablet and a small laptop nothing scrolls sideways, every word and number stays whole, and a
// reference too long for its column goes to the next line instead of being cut (general ledger, trial balance, deductions of the VAT return).
import { ledgerAccountLines, ledgerAccounts, ledgerPeriods, ledgerSettings, ledgerTrialBalance, ledgerVatHistory, ledgerVatReview } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { vatTotals } from '../src/apps/comptabilite/ledger/vat';
import { mockApi } from './mock-api';
import { expect, test, type Page } from './settled';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LONG = 'REFCMD20261012ABCDEFGHJKLMNPQRSTUV12';
const settings = {
  live: true, paused: false, liveAt: '2026-10-01', booksStart: '2026-10-01', fiscalStartMonth: 1, stockPosting: 'monthly', vatRegime: 'encaissement', vatPeriod: 'monthly',
  instrumentVatDate: 'cleared', vatProrataBp: 10000, advanceVatRateBp: 2000, defaultExemptionKind: 'out_of_scope', cashDeductionMode: 'off', cashDeductionDayLimitCentimes: 0,
  cashDeductionMonthLimitCentimes: 0, penaltyVatDue: false, expenseVatNeedsSupplier: false, defaultItemNature: 'goods',
} as const;
const move = (n: number, label: string) => ({
  cursor: 'c' + n, entryId: id(100 + n), lineId: id(200 + n), lineNo: 1, entryDate: '2026-10-12', seq: n, journal: 'AC', number: n, label,
  debitCentimes: '0', creditCentimes: '118525040', runningCentimes: '-1185250400', customerId: null, supplierId: null,
});
const deduction = (orderNo: number, more: object) => ({
  orderNo, status: 'deducted', missing: null, kind: 'bill', invoiceNo: 'F-2026-01', invoiceNoInternal: false, description: 'Fournitures', htCentimes: 12500000, vatCentimes: 2500000,
  lostCentimes: 0, ttcCentimes: 15000000, supplierIf: '12345678', supplierIce: '001234567000089', supplierName: 'Menuiserie Exemple SARL', vatRateBp: 2000, paymentMode: '4',
  paymentDate: '2026-10-12', invoiceDate: '2026-10-02', flag: null, ...more,
});

async function books(page: Page) {
  await page.clock.setFixedTime(new Date('2026-11-19T10:00:00Z'));
  await mockApi(page, { permissions: ['ledger.view', 'vat.view'], first: [
    fixture(ledgerSettings, settings), fixture(ledgerPeriods, []), fixture(ledgerVatHistory, []),
    fixture(ledgerAccounts, [{ id: id(1), code: '44110000', name: 'Fournisseurs', isGroup: false, parentId: null, active: true, fromTemplate: true, technical: false, partnerKind: 'supplier', isNonDeductible: false }] as never),
    fixture(ledgerAccountLines, ['Facture fournisseur F-2026-0012', 'Approvisionnement Quincaillerie', 'Régularisation de TVA après avoir', LONG].map((x, i) => move(i + 1, x)) as never),
    fixture(ledgerTrialBalance, [['44110000', 'Fournisseurs'], ['34552000', LONG]].map(([code, name]) => ({
      accountCode: code!, accountName: name!, openingDebit: '118525040', openingCredit: '1185250400', periodDebit: '2370500800', periodCredit: '1185250400',
      closingDebit: '2370500800', closingCredit: '1185250400',
    })) as never),
    fixture(ledgerVatReview, {
      revision: 'a'.repeat(64), filed: false,
      deductions: [deduction(1, { flag: 'credit_note', supplierName: 'Approvisionnements Industriels du Nord' }), deduction(2, { invoiceNo: LONG }), deduction(3, { status: 'excluded', missing: 'ICE manquant, IF manquant' })],
      figures: [{ side: 'collected', line: 'taxable', vatRateBp: 2000, baseCentimes: '625000000', vatCentimes: '125000000', flag: null },
        ...vatTotals.map((line) => ({ side: 'total', line, vatRateBp: 0, baseCentimes: '0', vatCentimes: '125000000', flag: null }))],
    } as never),
  ] });
}
const PAGES = ['grand-livre-cgnc?from=2026-10-01&to=2026-10-31&account=44110000', 'balance-cgnc?from=2026-10-01&to=2026-10-31', 'declaration-tva?asOf=2026-11-01'];

for (const lang of ['fr', 'ar']) test(`books figures stand under their heading (${lang})`, async ({ page }) => {
  await books(page);
  await page.setViewportSize({ width: 1280, height: 844 });
  for (const url of PAGES) {
    await page.goto(`/a/comptabilite/${url}&lang=${lang}`);
    await expect(page.locator('.mo-books-grid td').filter({ hasText: LONG })).toBeVisible();
    const read = () => page.evaluate(() => [...document.querySelectorAll('.mo-books-grid table')].flatMap((table) => {
      const text = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect();
      };
      const heads = [...table.querySelectorAll('thead th')];
      return [...table.querySelectorAll('tbody tr')].flatMap((row) => [...row.querySelectorAll('td[data-money]')].flatMap((cell) => {
        const head = heads[(cell as HTMLTableCellElement).cellIndex]!;
        if (!cell.textContent) return [];
        const [h, c] = [text(head), text(cell)];
        const off = Math.round(Math.min(Math.abs(h.left - c.left), Math.abs(h.right - c.right)));
        const own = getComputedStyle(cell).unicodeBidi === 'plaintext';
        return off > 2 || own ? [`${head.textContent}: ${cell.textContent} off ${off} px${own ? ', takes its own direction' : ''}`] : [];
      }));
    }));
    await expect.poll(read, url).toEqual([]);
  }
});

for (const lang of ['fr', 'ar']) test(`books tables fit with whole words (${lang})`, async ({ page }) => {
  await books(page);
  for (const url of PAGES) {
    await page.goto(`/a/comptabilite/${url}&lang=${lang}`);
    await expect(page.locator('.mo-books-grid td').filter({ hasText: LONG })).toBeVisible();
    for (const width of [375, 700, 768, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      const read = () => page.evaluate(() => [...document.querySelectorAll('.mo-books-grid')].flatMap((grid) => {
        const box = grid.getBoundingClientRect();
        const bad = grid.scrollWidth > grid.clientWidth ? [`scrolls ${grid.scrollWidth - grid.clientWidth} px`] : [];
        const texts = document.createTreeWalker(grid.querySelector('tbody')!, NodeFilter.SHOW_TEXT);
        for (let n = texts.nextNode(); n; n = texts.nextNode())
          for (const word of n.textContent!.matchAll(/[\p{L}\p{N}]+/gu)) {
            const range = document.createRange();
            range.setStart(n, word.index);
            range.setEnd(n, word.index + word[0].length);
            const parts = [...range.getClientRects()].filter((r) => r.width > 0);
            if (word[0].length <= 20 && new Set(parts.map((r) => Math.round(r.top))).size > 1) bad.push(`broken ${word[0]}`);
            if (parts.some((r) => r.left < box.left - 1 || r.right > box.right + 1)) bad.push(`cut ${word[0]}`);
          }
        return bad;
      }));
      await expect.poll(read, `${url} at ${width}`).toEqual([]);
    }
  }
});
