// MONEY (1601): giving money back to a customer, in a real browser, French and Arabic, desktop and phone. From the credit
// note: the refund window fits the screen, its fields and buttons are big enough for a thumb, the method and the box are
// asked; once sent, the invoice says what was given back and its lines come down to 0. The customer's page keeps its list
// inside the screen. No pictures: figures, order and boxes are asserted (src/apps/ventes/__tests__/refund.test.tsx has the
// refusals, the lost answer, the cancellation and the rights).
import { readFileSync } from 'node:fs';
import { customersGet, invoicesGet, ordersGet, quotesGet, type OpOutput } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { DEMO_PERMISSIONS } from '../src/apps/fixtures';
import { demoOrder } from '../src/apps/ventes/commandes.fixtures';
import { demoInvoice } from '../src/apps/ventes/factures.fixtures';
import { DEMO_CUSTOMERS } from '../src/apps/ventes/fixtures';
import { demoRefund, REFUND_BANK, REFUND_BOX, refundsServer } from '../src/apps/ventes/refund.fixtures';
import { creditRepsServer, withRepFields } from '../src/apps/ventes/wholesale/credit-reps.fixtures';
import { defaultOps, mockApi } from './mock-api';
import { expect, test, type Locator, type Page } from './settled';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;
// the words as they are on screen (Node cannot import the JSON files here)
const words = (path: string) => JSON.parse(readFileSync(new URL(`../src/i18n/${path}.json`, import.meta.url), 'utf8')) as unknown;
type Ventes = typeof import('../src/i18n/fr/ventes.json');
type Compta = typeof import('../src/i18n/fr/compta.json');
const INV = '00000000-0000-4000-8002-00000000e033';
const AV = '00000000-0000-4000-8002-00000000e0a1';
const base = demoInvoice('posted', demoOrder('invoiced'));

/** 1 500,00 paid in full, 300,00 of it credited. */
const invoice: Invoice = {
  ...base,
  id: INV, number: 33, displayNumber: 'FA-2026-0033', htCentimes: 125_000, vatCentimes: 25_000, ttcCentimes: 150_000,
  openCentimes: 0, paymentState: 'paid', creditCentimes: 30_000,
  lines: [{ ...base.lines[0]!, qty: '1.000', unitPriceCentimes: 125_000, vatRateBp: 2000, htCentimes: 125_000, vatCentimes: 25_000, ttcCentimes: 150_000 }],
  payments: [{ allocationId: '00000000-0000-4000-8005-00000000f110', paymentId: '00000000-0000-4000-8005-00000000f210', number: 1, year: 2026, method: 'cash', status: 'cleared', paidOn: '2026-11-20', amountCentimes: 150_000, released: false }],
  creditNotes: [{ creditNoteId: AV, displayNumber: 'AV-2026-0001', invoiceDate: '2026-11-28', ttcCentimes: 30_000 }],
};
const creditNote: Invoice = {
  ...invoice,
  id: AV, kind: 'credit_note', number: 1, displayNumber: 'AV-2026-0001', invoiceDate: '2026-11-28', dueDate: null, salesOrderId: null, payments: [],
  htCentimes: 25_000, vatCentimes: 5_000, ttcCentimes: 30_000, openCentimes: null, paymentState: null, creditCentimes: null, creditNotes: undefined,
  corrects: { invoiceId: INV, displayNumber: 'FA-2026-0033', invoiceDate: '2026-11-16', isDeposit: false },
};

/** The invented API: one server for the refunds, and an invoice whose credit and refunds follow it. */
async function serve(page: Page, start: Parameters<typeof refundsServer>[0], refunds: Parameters<typeof refundsServer>[1] = []) {
  const server = refundsServer(start, refunds);
  const permissions = [...new Set([...DEMO_PERMISSIONS, 'payments.view', 'payments.record', 'supplier_payments.record'])];
  const reps = creditRepsServer();
  const ops = defaultOps({ invoicingLive: true, permissions });
  const first = [
    fixture(invoicesGet, (i) => (i.invoiceId === AV ? creditNote : {
      ...invoice, creditCentimes: server.options.creditCentimes,
      refunds: server.refunds.filter((r) => r.cancelledOn === null).map((r) => ({ refundId: r.id, number: r.number, refundedOn: r.refundedOn, amountCentimes: r.amountCentimes })),
    })),
    ...server.entries,
    ...[customersGet, quotesGet, ordersGet].map((op) => withRepFields(ops.find((e) => e.op === op)!, reps)),
  ];
  const own = new Set(first.map((e) => e.op.name));
  await mockApi(page, { ops: [...first, ...[...reps.entries, ...ops].filter((e) => !own.has(e.op.name))] });
  return server;
}
async function open(page: Page, path: string, lang: 'fr' | 'ar') {
  await page.goto(`${path}${lang === 'ar' ? '?lang=ar' : ''}`);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
}
const plain = (s: string | null) => (s ?? '').replace(/[\u2066-\u2069\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim();

/** What a person could not read or touch: a part outside its box, a control smaller than 44 px on a phone, a page that scrolls sideways. */
async function problems(box: Locator, phone: boolean): Promise<string[]> {
  return box.evaluate((el, thumb) => {
    const out: string[] = [];
    const edge = el.getBoundingClientRect();
    const name = (x: Element) => (x.getAttribute('aria-label') ?? x.textContent ?? x.id).trim().slice(0, 60);
    if (edge.left < -1 || edge.right > window.innerWidth + 1) out.push('the box is wider than the screen');
    for (const x of el.querySelectorAll<HTMLElement>('p, h2, h3, li, label, input, select, button, a')) {
      const r = x.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < edge.left - 1 || r.right > edge.right + 1) out.push(`outside: ${name(x)}`);
      if (thumb && x.matches('input, select, button') && r.height < 43.5) out.push(`${Math.round(r.height)} px high: ${name(x)}`);
    }
    if (document.documentElement.scrollWidth > window.innerWidth) out.push('the page scrolls sideways');
    return out;
  }, phone);
}

/** A refusal is written in the refusal colour, not like the rest of the window (its styles are loaded wherever it opens). */
const inRed = (alert: Locator): Promise<boolean> => alert.evaluate((el) => getComputedStyle(el).color !== getComputedStyle(el.parentElement!).color);

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-02T10:00:00Z'));
});

for (const lang of ['fr', 'ar'] as const) {
  const w = words(`${lang}/ventes`) as Ventes;
  const c = words(`${lang}/compta`) as Compta;

  test(`from the credit note: 300,00 given back from the box, then the invoice adds up to 0 (${lang})`, async ({ page, isMobile }) => {
    const server = await serve(page, { creditCentimes: 30_000, refundableCentimes: 30_000, since: '2026-11-28' });
    await open(page, `/a/comptabilite/avoirs/${AV}`, lang);
    await page.getByRole('button', { name: w.factureForm.actions.payment }).click();
    await page.getByRole('dialog').getByRole('button', { name: w.refund.action }).click();
    const dlg = page.getByRole('dialog', { name: w.refund.title });
    await expect(dlg.getByLabel(c.money.register.amount)).toHaveValue('300,00');
    await expect(dlg.getByLabel(c.money.register.method)).toHaveValue('');
    await dlg.getByLabel(c.money.register.method).selectOption('cash');
    await expect(dlg.getByLabel(c.money.register.register)).toHaveValue('');
    // refused on screen: the sentence is in view with the window's buttons
    await dlg.getByRole('button', { name: w.refund.confirm, exact: true }).click();
    await expect(dlg.getByRole('alert')).toHaveText(w.refund.invalid.box);
    await expect(dlg.getByRole('alert')).toBeInViewport();
    expect(await inRed(dlg.getByRole('alert'))).toBe(true);
    await expect(dlg.getByRole('button', { name: w.refund.confirm, exact: true })).toBeInViewport();
    expect(await problems(dlg, isMobile)).toEqual([]);
    await dlg.getByLabel(c.money.register.register).selectOption(REFUND_BOX.id);
    await dlg.getByRole('button', { name: w.refund.confirm, exact: true }).click();
    await expect(dlg).toBeHidden();
    expect(server.refunds).toMatchObject([{ amountCentimes: 30_000, method: 'cash', refundedOn: '2026-12-02', cashRegisterName: REFUND_BOX.name }]);

    await open(page, `/a/ventes/factures/${INV}`, lang);
    await expect(page.getByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeVisible();
    if (isMobile) await page.locator('.o-bureau-expand').click();
    const totals = page.locator('.o-bureau-totals:visible');
    const row = totals.locator('.o-totals__row', { hasText: w.factureForm.totals.refundedOn.replace('{{date}}', '').trim() });
    await expect(row).toBeVisible();
    expect(plain(await row.locator('dt').textContent())).toBe(plain(w.factureForm.totals.refundedOn.replace('{{date}}', '02/12/2026')));
    expect(plain(await row.locator('dd').textContent())).toBe('300,00 DH');
    // 1 500,00 - 300,00 credited - 1 500,00 paid + 300,00 given back: nothing owed, and no credit line left
    expect((await totals.locator('.o-totals__row:visible dd').allTextContents()).map(plain).slice(-4)).toEqual(['-300,00 DH', '1 500,00 DH', '300,00 DH', '0,00 DH']);
    expect(await problems(totals, false)).toEqual([]);
  });

  test(`on the customer's page: the credit, what waits, the refunds and their cancellation fit the screen (${lang})`, async ({ page, isMobile }) => {
    await serve(page, { creditCentimes: 1_250_000, refundableCentimes: 1_000_000, waitingCentimes: 250_000, since: '2026-11-28', openCentimes: 480_000 }, [
      demoRefund({ id: '00000000-0000-4000-8000-000000004702', number: '2026/0002', amountCentimes: 12_345_678, refundedOn: '2026-12-01', method: 'transfer', cashRegisterName: null, bankAccountLabel: REFUND_BANK.label }),
      demoRefund({ cancelledOn: '2026-11-25', cancelReason: 'Le client a préféré garder son crédit pour la prochaine commande' }),
    ]);
    for (const width of isMobile ? [390, 360] : [1280, 894]) {
      await page.setViewportSize({ width, height: isMobile ? 844 : 631 });
      await open(page, `/a/ventes/clients/${DEMO_CUSTOMERS[0]!.id}`, lang);
      await page.getByRole('tab', { name: w.credit.tab }).click();
      const list = page.locator('section.o-refunds', { has: page.locator('.o-refunds__list') });
      await expect(list.getByRole('listitem')).toHaveCount(2);
      const credit = page.locator('section.o-refunds').first();
      expect(plain(await credit.locator('.o-refunds__credit').textContent())).toBe(`${w.refund.credit} 12 500,00 DH`);
      await expect(credit.getByRole('button', { name: w.refund.action })).toBeVisible();
      expect(plain(await list.getByRole('listitem').first().textContent())).toContain('123 456,78 DH');
      // the cancelled one says why and has no button any more
      await expect(list.getByRole('button')).toHaveCount(1);
      for (const part of [credit, list]) expect(await problems(part, isMobile), `${width} px`).toEqual([]);
      // the refund window opened from here, with all it has to say above its fields
      await credit.getByRole('button', { name: w.refund.action }).click();
      const form = page.getByRole('dialog', { name: w.refund.title });
      // the same credit as on the page: 12 500,00, of which 2 500,00 wait, so 10 000,00 are filled in
      await expect(form.getByLabel(c.money.register.amount)).toHaveValue('10000,00');
      expect(plain(await form.locator('.o-refunds__intro').textContent())).toContain(`${w.refund.credit} 12 500,00 DH`);
      await form.getByRole('button', { name: w.refund.confirm, exact: true }).click();
      await expect(form.getByRole('alert')).toHaveText(w.refund.invalid.method);
      expect(await inRed(form.getByRole('alert'))).toBe(true);
      expect(await problems(form, isMobile), `${width} px`).toEqual([]);
      await form.getByRole('button', { name: c.money.cancel, exact: true }).click();
      await expect(form).toBeHidden();
      await list.getByRole('button').click();
      const dlg = page.getByRole('dialog');
      await dlg.getByRole('button', { name: w.refund.cancel.confirm, exact: true }).click();
      await expect(dlg.getByRole('alert')).toHaveText(w.refund.cancel.missing);
      expect(await inRed(dlg.getByRole('alert'))).toBe(true);
      expect(await problems(dlg, isMobile), `${width} px`).toEqual([]);
      await dlg.getByRole('button', { name: w.refund.cancel.back, exact: true }).click();
    }
  });
}
