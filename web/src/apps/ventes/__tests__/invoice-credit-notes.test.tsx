// MONEY (2026-12-22): an invoice with a posted credit note says so. The reported screen read Total TTC 70 176,00, Montant
// dû 68 640,00, "Partiellement réglé" with no payment, and never named the credit note of 1 536,00. Now the totals list
// everything between the two (deposits, credit notes, payments, VAT withheld at source), one line each, and a button
// opens each credit note. Every figure is the server's (invoices.get); the screen lists them, it computes none.
import { invoicesGet, mePermissions, type OpOutput } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { screensOf } from '../../../shell/app-screens';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { linkAllowed } from '../../permissions';
import { APPS } from '../../registry';
import { demoOrder, ordersServer, ordersState } from '../commandes.fixtures';
import { demoInvoice, invoicingServer } from '../factures.fixtures';
import { invoiceSmartButtons, invoiceTotals } from '../factures.form';
import { salesServer } from '../fixtures';
import { fullForm } from './full-form';

type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view'];
const VENTES = APPS.find((a) => a.id === 'ventes')!;
const COMPTA = APPS.find((a) => a.id === 'comptabilite')!;

const INV = '00000000-0000-4000-8002-00000000e033';
const DEP = '00000000-0000-4000-8002-00000000e013';
const AV1 = '00000000-0000-4000-8002-00000000e0a1';
const AV2 = '00000000-0000-4000-8002-00000000e0a2';
const credit = (creditNoteId: string, n: number, invoiceDate: string, ttcCentimes: number) => ({ creditNoteId, displayNumber: `AV-2026-000${n}`, invoiceDate, ttcCentimes });
const payment = (n: number, paidOn: string, amountCentimes: number, more: object = {}): Invoice['payments'][number] => ({
  allocationId: `00000000-0000-4000-8005-00000000f1${n}0`, paymentId: `00000000-0000-4000-8005-00000000f2${n}0`,
  number: n, year: 2026, method: 'transfer', status: 'cleared', paidOn, amountCentimes, released: false, ...more,
});

/** The reported invoice: 58 480,00 HT + 11 696,00 TVA = 70 176,00, a credit note of 1 536,00, 68 640,00 owed, no payment. */
function reported(patch: Partial<Invoice> = {}): Invoice {
  const base = demoInvoice('posted', demoOrder('invoiced'));
  return {
    ...base,
    id: INV, number: 33, displayNumber: 'FA-2026-0033',
    htCentimes: 5_848_000, vatCentimes: 1_169_600, ttcCentimes: 7_017_600,
    openCentimes: 6_864_000, paymentState: 'partial', creditCentimes: 0, payments: [],
    creditNotes: [credit(AV1, 1, '2026-11-28', 153_600)],
    lines: [{ ...base.lines[0]!, qty: '1.000', unitPriceCentimes: 5_848_000, vatRateBp: 2000, htCentimes: 5_848_000, vatCentimes: 1_169_600, ttcCentimes: 7_017_600 }],
    ...patch,
  };
}
/** The credit note itself, as the server gives it (it names the invoice it corrects). */
const creditNote = (): Invoice => ({
  ...reported(),
  id: AV1, kind: 'credit_note', number: 1, displayNumber: 'AV-2026-0001', invoiceDate: '2026-11-28', dueDate: null, salesOrderId: null,
  htCentimes: 128_000, vatCentimes: 25_600, ttcCentimes: 153_600, openCentimes: null, paymentState: null, creditCentimes: null, creditNotes: undefined,
  corrects: { invoiceId: INV, displayNumber: 'FA-2026-0033', invoiceDate: '2026-11-16', isDeposit: false },
});
/**
 * A final invoice with all of it: 12 000,00 TTC - a deposit of 3 600,00 = 8 400,00; two credit notes (1 200,00 and
 * 300,00), a payment of 2 000,00 with 250,00 of VAT withheld at source, a bounced cheque that pays nothing: 4 650,00 owed.
 */
function everything(patch: Partial<Invoice> = {}): Invoice {
  const l = reported().lines[0]!;
  return reported({
    htCentimes: 700_000, vatCentimes: 140_000, ttcCentimes: 840_000, openCentimes: 465_000,
    deductions: [{ invoiceId: DEP, displayNumber: 'FA-2026-0013', invoiceDate: '2026-12-01', htCentimes: -300_000, vatCentimes: -60_000, ttcCentimes: -360_000, vatBreakdown: [{ vatRateBp: 2000, htCentimes: -300_000, vatCentimes: -60_000 }] }],
    creditNotes: [credit(AV1, 1, '2026-12-16', 120_000), credit(AV2, 2, '2026-12-18', 30_000)],
    payments: [payment(1, '2026-12-17', 200_000, { withheldCentimes: 25_000 }), payment(2, '2026-12-17', 99_900, { status: 'bounced', method: 'cheque', released: true, withheldCentimes: 5_000 })],
    lines: [
      { ...l, unitPriceCentimes: 1_000_000, htCentimes: 1_000_000, vatCentimes: 200_000, ttcCentimes: 1_200_000, deductsInvoiceId: null },
      { ...l, lineId: '00000000-0000-4000-8007-00000000e099', position: 2, itemId: null, unitId: null, description: 'Acompte FA-2026-0013', unitPriceCentimes: -360_000, htCentimes: -300_000, vatCentimes: -60_000, ttcCentimes: -360_000, salesOrderLineId: null, deductsInvoiceId: DEP },
    ],
    ...patch,
  });
}

/** The invoice's screen with these records served; `ids`: opened from a list (reading mode), else by its address. */
function open(path: string, records: Invoice[], opts: { permissions?: string[]; ids?: string[] } = {}) {
  const orders = ordersState();
  const transport = fixtureTransport(
    [
      fixture(mePermissions, opts.permissions ?? ALL),
      ...companyServer({ invoicingLive: true }),
      fixture(invoicesGet, (i) => records.find((r) => r.id === i.invoiceId) ?? null),
      ...ordersServer(undefined, orders),
      // the demo server's own invoices.get would answer from the second call on
      ...invoicingServer(orders, { live: true }).entries.filter((e) => e.op !== invoicesGet),
      ...salesServer().entries,
      ...chatterServer().entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [opts.ids ? { pathname: path, state: { ids: opts.ids } } : path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup() };
}
const INVOICE_PATH = `/a/ventes/factures/${INV}`;
/** The button of one credit note ("Avoir AV-2026-0001"; the label and the number are two elements). */
const creditButton = (n: number, word = 'Avoir') => screen.getByRole('link', { name: new RegExp(`^${word}\\s*AV-2026-000${n}$`) });

/** The totals as a person reads them, top to bottom: each label with its amount in centimes ("-1 536,00 DH" = -153600). */
function totalsOnScreen(): [label: string, centimes: number][] {
  return [...document.querySelectorAll('.o-bureau-totals .o-totals__row')].map((row) => {
    const amount = row.querySelector('dd')!.textContent!;
    expect(amount, 'Western digits, two decimals, DH').toMatch(/^-?\d{1,3}(\s\d{3})*,\d{2}\sDH$/);
    return [row.querySelector('dt')!.textContent!, Number(amount.replace(/[^\d-]/g, ''))];
  });
}
/** What a person gets by adding the lines up: the total, less the credit notes, less what is paid and withheld, plus what was given back. */
const addUp = (rows: [string, number][], total: string, less: RegExp[], more: RegExp[] = []) =>
  rows.reduce((n, [label, amount]) => (label === total || more.some((x) => x.test(label)) ? n + amount : less.some((x) => x.test(label)) ? n - Math.abs(amount) : n), 0);

// Every chunk these screens load is there before the first test: a busy PC can need longer for them than a findBy waits,
// and React drops the work a click leaves waiting for a chunk (user-event does not await its act()). The real first
// load, from a click, is checked in a browser: e2e/facture-avoirs.spec.ts.
beforeAll(async () => {
  await Promise.all([import('../../../shell/ActionPage'), import('../../../views/bureau/RecordDesk'), screensOf(VENTES, 'factures'), screensOf(COMPTA, 'avoirs')]);
}, 180_000);
afterEach(async () => {
  if (i18n.language !== 'fr') await i18n.changeLanguage('fr');
});

describe('an invoice with a posted credit note', () => {
  it('the reported invoice: Total TTC, the credit note with its number and date, Montant dû; its button opens it', async () => {
    const { user, router } = open(INVOICE_PATH, [reported(), creditNote()]);
    await fullForm();
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    expect(totalsOnScreen()).toEqual([
      ['Montant hors taxes :', 5_848_000],
      ['TVA :', 1_169_600],
      ['Total TTC :', 7_017_600],
      ['Avoir AV-2026-0001 du 28/11/2026', -153_600],
      ['Montant dû :', 6_864_000],
    ]);
    // the number is never cut at its hyphens on a narrow screen
    expect(document.querySelector('.o-bureau-totals .o-totals__keep')).toHaveTextContent('AV-2026-0001');
    const link = creditButton(1);
    expect(link).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV1}`);
    await user.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'AV-2026-0001' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/a/comptabilite/avoirs/${AV1}`);
    // and the credit note leads back to its invoice
    expect(screen.getByRole('link', { name: /Facture corrigée/ })).toHaveAttribute('href', INVOICE_PATH);
  }, 60_000);

  it('opened from the list (reading mode): the same lines and the same button', async () => {
    open(INVOICE_PATH, [reported()], { ids: [INV] });
    await waitFor(() => expect(document.querySelector('.o-desk .o-bureau-totals')).not.toBeNull());
    const rows = totalsOnScreen();
    expect(rows.slice(-3)).toEqual([['Total TTC', 7_017_600], ['Avoir AV-2026-0001 du 28/11/2026', -153_600], ['Montant dû :', 6_864_000]]);
    expect(addUp(rows, 'Total TTC', [/^Avoir/])).toBe(6_864_000);
    expect(creditButton(1)).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV1}`);
  }, 60_000);

  it('the reading page, opened by its address: the same money lines as the full form, the deposits and the buttons', async () => {
    open(INVOICE_PATH, [everything({ openCentimes: 0, creditCentimes: 35_000, payments: [payment(1, '2026-12-17', 700_000, { withheldCentimes: 25_000 })], refunds: [{ refundId: '00000000-0000-4000-8005-00000000f910', number: '2026/0001', refundedOn: '2026-12-20', amountCentimes: 10_000 }] })]);
    await waitFor(() => expect(document.querySelector('.o-desk[data-framed] .o-bureau-totals')).not.toBeNull(), { timeout: 15_000 });
    const reading = totalsOnScreen();
    // "Net à payer" keeps its name (it is not the Total TTC)
    expect(reading.map(([label]) => label)).toContain('Net à payer :');
    expect(screen.getByTestId('deposit-deductions')).toBeInTheDocument();
    expect(creditButton(1)).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV1}`);
    await fullForm();
    await waitFor(() => expect(document.querySelector('.o-desk')).toBeNull());
    expect(totalsOnScreen()).toEqual(reading);
  }, 60_000);

  it('deposit, two credit notes, a payment and VAT withheld together: every line is there and they add up to Montant dû', async () => {
    const { user } = open(INVOICE_PATH, [everything()]);
    await fullForm(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    const rows = totalsOnScreen();
    expect(rows).toEqual([
      ['Montant hors taxes :', 1_000_000],
      ['TVA :', 200_000],
      ['Montant TTC :', 1_200_000],
      ['Acompte FA-2026-0013 du 01/12/2026', -360_000],
      ['Net à payer :', 840_000],
      ['Avoir AV-2026-0001 du 16/12/2026', -120_000],
      ['Avoir AV-2026-0002 du 18/12/2026', -30_000],
      ['Payé le 17/12/2026', 200_000],
      ['Retenue à la source', 25_000],
      ['Montant dû :', 465_000],
    ]);
    // the bounced cheque (released) pays nothing and is not listed; from either total the lines come down to 4 650,00
    const less = [/^Avoir/, /^Payé/, /^Retenue/];
    expect(addUp(rows, 'Net à payer :', less)).toBe(465_000);
    expect(addUp(rows, 'Montant TTC :', [/^Acompte/, ...less])).toBe(465_000);
    // a button for each credit note
    expect(creditButton(1)).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV1}`);
    expect(creditButton(2)).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV2}`);
  }, 60_000);

  it('paid in full, then credited: Montant dû 0,00 and what the client is owed, so the lines still add up', async () => {
    const { user } = open(INVOICE_PATH, [reported({ openCentimes: 0, creditCentimes: 153_600, paymentState: 'paid', payments: [payment(1, '2026-11-20', 7_017_600)] })]);
    await fullForm(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    const rows = totalsOnScreen();
    expect(rows.slice(2)).toEqual([
      ['Total TTC :', 7_017_600],
      ['Avoir AV-2026-0001 du 28/11/2026', -153_600],
      ['Payé le 20/11/2026', 7_017_600],
      ['Montant dû :', 0],
      ['Crédit en faveur du client :', 153_600],
    ]);
    expect(addUp(rows, 'Total TTC :', [/^Avoir/, /^Payé/])).toBe(-153_600);
  }, 60_000);

  // 1601: customer refunds. Without this line the screen would again say one thing and owe another.
  const given = (n: number, refundedOn: string, amountCentimes: number) => ({ refundId: `00000000-0000-4000-8005-00000000f9${n}0`, number: `2026/000${n}`, refundedOn, amountCentimes });
  const small = (patch: Partial<Invoice>) => reported({
    htCentimes: 125_000, vatCentimes: 25_000, ttcCentimes: 150_000, openCentimes: 0, paymentState: 'paid', creditNotes: [credit(AV1, 1, '2026-11-28', 30_000)], payments: [payment(1, '2026-11-20', 150_000)], ...patch,
  });
  it('1 500 paid, 300 credited, 300 given back to the customer: the refund has its line and the total comes down to 0', async () => {
    const { user } = open(INVOICE_PATH, [small({ creditCentimes: 0, refunds: [given(1, '2026-12-02', 30_000)] })]);
    await fullForm(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    const rows = totalsOnScreen();
    expect(rows.slice(2)).toEqual([
      ['Total TTC :', 150_000],
      ['Avoir AV-2026-0001 du 28/11/2026', -30_000],
      ['Payé le 20/11/2026', 150_000],
      ['Remboursé au client le 02/12/2026', 30_000],
      ['Montant dû :', 0],
    ]);
    expect(addUp(rows, 'Total TTC :', [/^Avoir/, /^Payé/], [/^Remboursé/])).toBe(0);
  }, 60_000);

  it('given back in part, twice: one line each, and the rest is still the credit of the customer', async () => {
    const { user } = open(INVOICE_PATH, [small({ creditCentimes: 5_000, refunds: [given(1, '2026-12-02', 10_000), given(2, '2026-12-05', 15_000)] })]);
    await fullForm(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    const rows = totalsOnScreen();
    expect(rows.slice(5)).toEqual([
      ['Remboursé au client le 02/12/2026', 10_000],
      ['Remboursé au client le 05/12/2026', 15_000],
      ['Montant dû :', 0],
      ['Crédit en faveur du client :', 5_000],
    ]);
    expect(addUp(rows, 'Total TTC :', [/^Avoir/, /^Payé/], [/^Remboursé/])).toBe(-5_000);
  }, 60_000);

  it('in Arabic: the same lines in Arabic words, Western digits, the number and the date kept left to right', async () => {
    for (const ns of ['ventes', 'views', 'shell', 'compta', 'common']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await i18n.changeLanguage('ar');
    const { user } = open(INVOICE_PATH, [everything({ openCentimes: 0, creditCentimes: 35_000, payments: [payment(1, '2026-12-17', 700_000, { withheldCentimes: 25_000 })] })]);
    await fullForm(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    const rows = totalsOnScreen();
    expect(rows.slice(4)).toEqual([
      ['الصافي للأداء:', 840_000],
      ['إشعار دائن \u2066AV-2026-0001\u2069 بتاريخ \u206616/12/2026\u2069', -120_000],
      ['إشعار دائن \u2066AV-2026-0002\u2069 بتاريخ \u206618/12/2026\u2069', -30_000],
      ['تم الأداء في 17/12/2026', 700_000],
      ['الحجز في المنبع', 25_000],
      ['المبلغ المستحق:', 0],
      ['الرصيد لصالح الزبون:', 35_000],
    ]);
    expect(addUp(rows, 'الصافي للأداء:', [/^إشعار دائن/, /^تم الأداء/, /^الحجز/])).toBe(-35_000);
    expect(creditButton(2, 'إشعار دائن')).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV2}`);
    expect(document.querySelector('.o-bureau-totals')!.textContent).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/);
  }, 60_000);

  it('money given back, in Arabic: its line in Arabic words, and the total still comes down to what is left', async () => {
    for (const ns of ['ventes', 'views', 'shell', 'compta', 'common']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await i18n.changeLanguage('ar');
    const { user } = open(INVOICE_PATH, [small({ creditCentimes: 5_000, refunds: [given(1, '2026-12-02', 25_000)] })]);
    await fullForm(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    const rows = totalsOnScreen();
    expect(rows.slice(-3)).toEqual([['رُدّ للزبون في 02/12/2026', 25_000], ['المبلغ المستحق:', 0], ['الرصيد لصالح الزبون:', 5_000]]);
    expect(addUp(rows, rows[2]![0], [/^إشعار دائن/, /^تم الأداء/], [/^رُدّ/])).toBe(-5_000);
  }, 60_000);

  it('with sales.view alone: the credit note and its button, no payment, amount due or credit figure', async () => {
    const { user } = open(INVOICE_PATH, [reported({ openCentimes: null, creditCentimes: null, paymentState: null, payments: [] })], { permissions: ['sales.view'] });
    await fullForm(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0033' })).toBeInTheDocument();
    expect(totalsOnScreen().slice(2)).toEqual([['Total TTC :', 7_017_600], ['Avoir AV-2026-0001 du 28/11/2026', -153_600]]);
    expect(creditButton(1)).toHaveAttribute('href', `/a/comptabilite/avoirs/${AV1}`);
  }, 60_000);
});

describe('the lines and buttons, without the screen', () => {
  it('an invoice without a credit note is as before: no line, no button, no credit in the client\'s favour', () => {
    const plain = demoInvoice('posted', demoOrder('invoiced'));
    expect(invoiceTotals(plain).map((x) => x.labelKey)).toEqual(['ht', 'vat', 'ttc', 'paidOn', 'due'].map((x) => `ventes:factureForm.totals.${x}`));
    expect(invoiceSmartButtons(plain).map((b) => b.id)).toEqual(['orders', 'payments']);
    // on a phone its payment keeps its place too; beside a credit note, every line down to Montant dû has the whole width
    expect(invoiceTotals(plain).some((x) => x.wide)).toBe(false);
    expect(invoiceTotals(reported({ payments: [payment(1, '2026-12-17', 200_000, { withheldCentimes: 25_000 })] })).filter((x) => x.wide).map((x) => x.centimes)).toEqual([-153_600, 200_000, 25_000]);
    // a draft and a credit note have nothing owed nor credited (null from the server)
    for (const r of [demoInvoice('draft', demoOrder('invoiced')), creditNote()]) expect(invoiceTotals(r)).toHaveLength(3);
  });

  it('the button needs the right of the screen it opens; without it, it is drawn without its link', () => {
    const button = invoiceSmartButtons(reported()).find((b) => b.id === `credit-note-${AV1}`)!;
    expect(button).toMatchObject({ number: 'AV-2026-0001', to: `/a/comptabilite/avoirs/${AV1}`, needs: ['sales.view'] });
    expect([...COMPTA.needs, ...COMPTA.actions.avoirs!.needs]).toEqual(button.needs);
    expect(linkAllowed(button, new Set(['sales.view'])).to).toBe(button.to);
    const refused = linkAllowed(button, new Set(['partners.view']));
    expect(refused).toMatchObject({ inert: true, number: 'AV-2026-0001' });
    expect(refused).not.toHaveProperty('to');
  });

  it('a credit note the server gives without a number is still listed and opened (never a blank or a "null")', () => {
    const r = reported({ creditNotes: [{ creditNoteId: AV1, displayNumber: null, invoiceDate: null, ttcCentimes: 153_600 }] });
    const line = invoiceTotals(r).find((x) => x.centimes === -153_600)!;
    expect(line).toMatchObject({ labelKey: 'ventes:factureForm.smart.creditNote' });
    expect(line.text).toBeUndefined();
    expect(invoiceSmartButtons(r).find((b) => b.id === `credit-note-${AV1}`)).toMatchObject({ count: 1, number: null });
  });
});
