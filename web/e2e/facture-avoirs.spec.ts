// MONEY (2026-12-22): an invoice with a posted credit note, in a real browser. The reported screen read Total TTC
// 70 176,00 and Montant dû 68 640,00 with nothing between them. Here: what lies between the two is on screen, whole,
// in the order a person adds it up, and a button big enough for a thumb opens the credit note. No pictures: the
// figures, their order and their boxes are asserted (src/apps/ventes/__tests__/invoice-credit-notes.test.tsx has the
// cases: over-credited, rights, no credit note).
import { invoicesGet, invoicesList, type OpOutput } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { demoOrder } from '../src/apps/ventes/commandes.fixtures';
import { demoInvoice } from '../src/apps/ventes/factures.fixtures';
import { defaultOps, mockApi } from './mock-api';
import { expect, test, type Page } from './settled';
import { fullForm } from './full-form';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;
type Lang = 'fr' | 'ar';

const INV = '00000000-0000-4000-8002-00000000e033';
const DEP = '00000000-0000-4000-8002-00000000e013';
const AV = '00000000-0000-4000-8002-00000000e0a1';
const base = demoInvoice('posted', demoOrder('invoiced'));
const line = { ...base.lines[0]!, qty: '1.000', unitPriceCentimes: 5_848_000, vatRateBp: 2000, htCentimes: 5_848_000, vatCentimes: 1_169_600, ttcCentimes: 7_017_600 };

/** 70 176,00 TTC, a credit note of 1 536,00, no payment: 68 640,00 owed. */
const reported: Invoice = {
  ...base,
  id: INV, number: 33, displayNumber: 'FA-2026-0033', htCentimes: 5_848_000, vatCentimes: 1_169_600, ttcCentimes: 7_017_600,
  openCentimes: 6_864_000, paymentState: 'partial', creditCentimes: 0, payments: [], lines: [line],
  creditNotes: [{ creditNoteId: AV, displayNumber: 'AV-2026-0001', invoiceDate: '2026-11-28', ttcCentimes: 153_600 }],
};
const creditNote: Invoice = {
  ...reported,
  id: AV, kind: 'credit_note', number: 1, displayNumber: 'AV-2026-0001', invoiceDate: '2026-11-28', dueDate: null, salesOrderId: null,
  htCentimes: 128_000, vatCentimes: 25_600, ttcCentimes: 153_600, openCentimes: null, paymentState: null, creditCentimes: null, creditNotes: undefined,
  corrects: { invoiceId: INV, displayNumber: 'FA-2026-0033', invoiceDate: '2026-11-16', isDeposit: false },
};
/** 12 000,00 - a deposit of 3 600,00 = 8 400,00; two credit notes, a payment and the VAT withheld on it: 4 650,00 owed. */
const everything: Invoice = {
  ...reported,
  htCentimes: 700_000, vatCentimes: 140_000, ttcCentimes: 840_000, openCentimes: 465_000,
  deductions: [{ invoiceId: DEP, displayNumber: 'FA-2026-0013', invoiceDate: '2026-12-01', htCentimes: -300_000, vatCentimes: -60_000, ttcCentimes: -360_000, vatBreakdown: [{ vatRateBp: 2000, htCentimes: -300_000, vatCentimes: -60_000 }] }],
  creditNotes: [
    { creditNoteId: AV, displayNumber: 'AV-2026-0001', invoiceDate: '2026-12-16', ttcCentimes: 120_000 },
    { creditNoteId: '00000000-0000-4000-8002-00000000e0a2', displayNumber: 'AV-2026-0002', invoiceDate: '2026-12-18', ttcCentimes: 30_000 },
  ],
  payments: [{ allocationId: '00000000-0000-4000-8005-00000000f110', paymentId: '00000000-0000-4000-8005-00000000f210', number: 1, year: 2026, method: 'transfer', status: 'cleared', paidOn: '2026-12-17', amountCentimes: 200_000, withheldCentimes: 25_000, released: false }],
  lines: [
    { ...line, unitPriceCentimes: 1_000_000, htCentimes: 1_000_000, vatCentimes: 200_000, ttcCentimes: 1_200_000, deductsInvoiceId: null },
    { ...line, lineId: '00000000-0000-4000-8007-00000000e099', position: 2, itemId: null, unitId: null, description: 'Acompte FA-2026-0013', unitPriceCentimes: -360_000, htCentimes: -300_000, vatCentimes: -60_000, ttcCentimes: -360_000, salesOrderLineId: null, deductsInvoiceId: DEP },
  ],
};

const W = {
  fr: { credit: (n: number, d: string) => `Avoir AV-2026-000${n} du ${d}`, button: /^Avoir\s*AV-2026-0001$/, ht: 'Montant hors taxes :', vat: 'TVA :', gross: 'Montant TTC :', ttc: 'Total TTC :', read: 'Total TTC', deposit: 'Acompte FA-2026-0013 du 01/12/2026', net: 'Net à payer :', paid: 'Payé le 17/12/2026', withheld: 'Retenue à la source', due: 'Montant dû :' },
  ar: { credit: (n: number, d: string) => `إشعار دائن AV-2026-000${n} بتاريخ ${d}`, button: /^إشعار دائن\s*AV-2026-0001$/, ht: null, vat: null, gross: 'المبلغ شامل الضريبة (TTC):', ttc: null, read: null, deposit: null, net: 'الصافي للأداء:', paid: 'تم الأداء في 17/12/2026', withheld: 'الحجز في المنبع', due: 'المبلغ المستحق:' },
} as const;

/** The invented API with these invoices served (and the first one alone in the list). */
async function serve(page: Page, invoices: Invoice[]) {
  const records = invoices.map((x) => invoicesGet.output.parse(x)!);
  const ops = defaultOps({ invoicingLive: true, permissions: [...DEMO_PERMISSIONS, 'payments.view'] }).filter((e) => e.op !== invoicesGet && e.op !== invoicesList);
  const { pricesIncludeVat: _p, creditCentimes: _c, creditNotes: _n, payments: _y, lines: _l, depositOf: _d, deductions: _x, corrects: _r, vatBreakdown: _v, ...row } = records[0]!;
  await mockApi(page, {
    ops: [
      fixture(invoicesGet, (i) => records.find((r) => r.id === i.invoiceId) ?? null),
      fixture(invoicesList, { rows: [row], total: 1, groups: [], totals: { count: 1, htCentimes: row.htCentimes, ttcCentimes: row.ttcCentimes, openCentimes: row.openCentimes } }),
      ...ops,
    ],
  });
}

async function open(page: Page, path: string, lang: Lang) {
  await page.goto(`${path}${lang === 'ar' ? '?lang=ar' : ''}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
}

/** The rows of the totals in the order a person reads them: line by line from the top, each from the reading side. */
async function rowsAsRead(page: Page): Promise<{ label: string; amount: string }[]> {
  return page.locator('.o-bureau-totals .o-totals__row:visible').evaluateAll((rows) => {
    const rtl = document.documentElement.dir === 'rtl';
    const plain = (el: Element | null) => (el?.textContent ?? '').replace(/[\u2066-\u2069\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim();
    return rows
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .sort((a, b) => {
        const down = (a.r.top + a.r.bottom) / 2 - (b.r.top + b.r.bottom) / 2;
        if (Math.abs(down) > 10) return down;
        return rtl ? b.r.right - a.r.right : a.r.left - b.r.left;
      })
      .map(({ el }) => ({ label: plain(el.querySelector('dt')), amount: plain(el.querySelector('dd')) }));
  });
}
const centimes = (amount: string) => Number(amount.replace(/[^\d-]/g, ''));

/** What is wrong with the boxes of the totals: a row out of its card, two rows over each other, a number or an amount cut in two. */
async function boxProblems(page: Page): Promise<string[]> {
  return page.locator('.o-bureau-totals:visible').evaluate((card) => {
    const out: string[] = [];
    const box = card.getBoundingClientRect();
    const rows = [...card.querySelectorAll<HTMLElement>('.o-totals__row')].filter((x) => x.getBoundingClientRect().height > 0);
    const name = (x: Element) => (x.textContent ?? '').trim();
    rows.forEach((row, i) => {
      const a = row.getBoundingClientRect();
      if (a.left < box.left - 1 || a.right > box.right + 1) out.push(`out of the card: ${name(row)}`);
      for (const other of rows.slice(i + 1)) {
        const b = other.getBoundingClientRect();
        const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (across > 1 && down > 1) out.push(`over each other: ${name(row)} / ${name(other)}`);
      }
      for (const whole of row.querySelectorAll('.o-totals__keep, dd')) {
        const range = document.createRange();
        range.selectNodeContents(whole);
        const tops = new Set([...range.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top / 4)));
        if (tops.size > 1) out.push(`cut over two lines: ${name(whole)}`);
      }
    });
    if (document.documentElement.scrollWidth > window.innerWidth) out.push('the page scrolls sideways');
    return out;
  });
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-22T10:00:00Z'));
});

for (const lang of ['fr', 'ar'] as const) {
  const w = W[lang];

  test(`the reported invoice: the credit note is between the total and Montant dû, and opens (${lang})`, async ({ page, isMobile }) => {
    await serve(page, [reported, creditNote]);
    await open(page, `/a/ventes/factures/${INV}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeVisible();
    if (!isMobile) {
      // the reading page the address opens on a computer: the credit note sits just above Montant dû there too
      const read = await rowsAsRead(page);
      const at = read.findIndex((x) => x.label === w.credit(1, '28/11/2026'));
      expect(read.slice(at, at + 2)).toEqual([{ label: w.credit(1, '28/11/2026'), amount: '-1 536,00 DH' }, { label: w.due, amount: '68 640,00 DH' }]);
    }
    await fullForm(page, isMobile, lang);
    // a phone folds the totals: closed, the bar keeps what is still to pay, alone
    if (isMobile) {
      expect(await rowsAsRead(page)).toEqual([{ label: w.due, amount: '68 640,00 DH' }]);
      await page.locator('.o-bureau-expand').click();
    }
    const rows = await rowsAsRead(page);
    const credit = rows.findIndex((x) => x.label === w.credit(1, '28/11/2026'));
    expect(rows[credit]).toEqual({ label: w.credit(1, '28/11/2026'), amount: '-1 536,00 DH' });
    expect(rows[credit + 1]).toEqual({ label: w.due, amount: '68 640,00 DH' });
    const total = rows.find((x) => centimes(x.amount) === 7_017_600)!;
    if (w.ttc) expect(total.label).toBe(w.ttc);
    expect(centimes(total.amount) + centimes(rows[credit]!.amount)).toBe(centimes(rows[credit + 1]!.amount));
    expect(await boxProblems(page)).toEqual([]);

    const link = page.getByRole('link', { name: w.button });
    await expect(link).toBeVisible();
    if (isMobile) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await link.click();
    await expect(page.getByRole('heading', { level: 1, name: 'AV-2026-0001' })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(`/a/comptabilite/avoirs/${AV}`);
  });

  test(`opened from the list: the same credit note line and button (${lang})`, async ({ page }) => {
    await serve(page, [reported, creditNote]);
    await open(page, '/a/ventes/factures', lang);
    await page.getByText('FA-2026-0033').first().click();
    await expect(page.locator('.o-desk .o-bureau-totals')).toBeVisible();
    const rows = await rowsAsRead(page);
    const credit = rows.findIndex((x) => x.label === w.credit(1, '28/11/2026'));
    expect(rows.slice(credit, credit + 2)).toEqual([{ label: w.credit(1, '28/11/2026'), amount: '-1 536,00 DH' }, { label: w.due, amount: '68 640,00 DH' }]);
    if (w.read) expect(rows).toContainEqual({ label: w.read, amount: '70 176,00 DH' });
    expect(await boxProblems(page)).toEqual([]);
    await expect(page.getByRole('link', { name: w.button })).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV}`);
  });

  test(`a deposit, two credit notes, a payment and VAT withheld: read top to bottom they come to Montant dû (${lang})`, async ({ page, isMobile }) => {
    await serve(page, [everything]);
    for (const width of isMobile ? [390, 375] : [1280, 894, 1440]) {
      await page.setViewportSize({ width, height: isMobile ? 844 : 631 });
      await open(page, `/a/ventes/factures/${INV}`, lang);
      await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeVisible();
      await fullForm(page, isMobile, lang);
      if (isMobile) await page.locator('.o-bureau-expand').click();
      const all = await rowsAsRead(page);
      // Net à payer is the big figure: on a phone it is where it is reached, on a wider screen it has its own place
      const rows = isMobile ? all : all.filter((x) => x.label !== w.net);
      if (!isMobile) expect(all, `${width} px`).toContainEqual({ label: w.net, amount: '8 400,00 DH' });
      const from = rows.findIndex((x) => x.label === w.gross);
      expect(rows.slice(from).map((x) => x.amount), `${width} px`).toEqual([
        '12 000,00 DH', '-3 600,00 DH', ...(isMobile ? ['8 400,00 DH'] : []), '-1 200,00 DH', '-300,00 DH', '2 000,00 DH', '250,00 DH', '4 650,00 DH',
      ]);
      expect(rows.slice(-5).map((x) => x.label), `${width} px`).toEqual([w.credit(1, '16/12/2026'), w.credit(2, '18/12/2026'), w.paid, w.withheld, w.due]);
      if (w.deposit) expect(rows[from + 1]!.label).toBe(w.deposit);
      expect(await boxProblems(page), `${width} px`).toEqual([]);
    }
  });
}
