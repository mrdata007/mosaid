// W3 Clients: the money rules (event id made when a dialog opens, kept on retry after a network failure, renewed
// after a refusal that wrote nothing; the status moves the database allows; inputs copied, nothing summed) and
// the screens: Factures clients (Paiement pill, "il y a N jours", nothing without payments.view), payment form
// (status with PIN, Allouer), invoice form (Enregistrer un paiement, Annuler le lettrage).
import { demoInvoice } from '../../ventes/factures.fixtures';
import { demoOrder } from '../../ventes/commandes.fixtures';
import { invoiceTotals } from '../../ventes/factures.form';
import { invoicesList, mePermissions, paymentsAllocate, paymentsList, paymentsRecord, paymentsReleaseAllocation, paymentsSetStatus, supplierPaymentsList } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { oldMoroccoZoneData } from '../../../../../contract/test/old-zone-data';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { ordersServer, ordersState } from '../../ventes/commandes.fixtures';
import { FORM_INVOICES, invoicingServer } from '../../ventes/factures.fixtures';
import { salesServer } from '../../ventes/fixtures';
import { dueCell, PAIEMENT_FORM, PAIEMENT_FOURNISSEUR_FORM } from '../clients';
import { comptaServer, ledgerInvoiceId, paymentId } from '../fixtures';
import { liveAllocations, MoneyEvent, openInvoicesOf, recordInput, refusalOf, statusMoves, todayIso } from '../money';
import { checkAllocations, newPaymentInput } from '../payment.new';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ACCOUNTANT = ['sales.view', 'sales.manage', 'sales.post', 'partners.view', 'payments.view', 'payments.record', 'cash.view'];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; paymentsView?: boolean; paymentTotals?: typeof paymentsList | typeof supplierPaymentsList } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders, { paymentsView: opts.paymentsView ?? true });
  const compta = comptaServer({ invoices: inv.invoices, paymentsView: opts.paymentsView ?? true });
  // The demo payment lists omit totals. Supply the fixture page's sum here so a
  // stale status changes both displayed totals as it would on the real list.
  const list = opts.paymentTotals;
  const entries = compta.entries.map((entry) => {
    if (!list || entry.op.name !== list.name) return entry;
    return fixture(list, (query) => {
      const { data } = entry.answer(query).body as { data: unknown };
      const page = list.output.parse(data);
      const ttcCentimes = page.rows.reduce((sum, row) => sum + row.amountCentimes, 0);
      return { ...page, totals: { count: page.total, htCentimes: null, ttcCentimes } };
    });
  });
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? ACCOUNTANT), ...companyServer(), ...ordersServer(undefined, orders), ...inv.entries, ...entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), compta, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('money rules', () => {
  it('MoneyEvent renews its id only after a refusal certain to have written nothing', () => {
    let n = 0;
    const e = new MoneyEvent(() => `ev-${++n}`);
    expect(e.current).toBe('ev-1');
    for (const kept of ['network', 'pin', 'other', 'invalid_event', 'already_decided'] as const) {
      e.afterFailure(kept);
      expect(e.current).toBe('ev-1');
    }
    for (const renew of ['over_allocated', 'partner_mismatch', 'invalid_transition', 'invalid_date', 'invalid_amount', 'not_found', 'forbidden', 'invalid_input', 'period_locked', 'year_closed'] as const) {
      const before = e.current;
      e.afterFailure(renew);
      expect(e.current).not.toBe(before);
    }
    // a 2xx with a broken body (bad_answer) or an unknown code: it may have been written -> 'other' -> kept
    expect(refusalOf(new ApiFailure(200, 'bad_answer'))).toBe('other');
    expect(refusalOf(new ApiFailure(400, 'unknown_code'))).toBe('other');
  });

  it('status moves are the database ones', () => {
    expect(statusMoves('cheque', 'recorded')).toEqual(['deposited', 'cleared', 'bounced', 'cancelled']);
    expect(statusMoves('lcn', 'deposited')).toEqual(['cleared', 'bounced']);
    expect(statusMoves('cheque', 'cleared')).toEqual(['bounced']);
    expect(statusMoves('transfer', 'cleared')).toEqual(['cancelled']);
    expect(statusMoves('cash', 'cleared')).toEqual(['cancelled']);
    expect(statusMoves('cheque', 'bounced')).toEqual([]);
    expect(statusMoves('transfer', 'cancelled')).toEqual([]);
  });

  it('refusalOf reads the server code; network and 5xx are retryable', () => {
    expect(refusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(refusalOf(new ApiFailure(500, 'internal'))).toBe('network');
    expect(refusalOf(new ApiFailure(401, 'pin_required'))).toBe('pin');
    expect(refusalOf(new ApiFailure(400, 'over_allocated'))).toBe('over_allocated');
    expect(refusalOf(new ApiFailure(409, 'period_locked'))).toBe('period_locked');
    expect(refusalOf(new ApiFailure(409, 'year_closed'))).toBe('year_closed');
    expect(refusalOf(new ApiFailure(403, 'forbidden_role'))).toBe('forbidden');
    expect(refusalOf(new ApiFailure(400, 'value_changed'))).toBe('other');
  });

  it('recordInput: the typed payment, allocated up to the open amount, instrument only for cheque / LCN', () => {
    const t = { direction: 'in' as const, partnerId: 'c1', documentId: 'd1', openCentimes: 50_000 };
    const cheque = recordInput(t, { method: 'cheque', amountCentimes: 80_000, paidOn: '2026-11-18', number: ' 4471 ', bank: '', dueDate: null, cashRegisterId: 'r1' }, 'ev');
    expect(cheque).toEqual({ clientEventId: 'ev', customerId: 'c1', method: 'cheque', amountCentimes: 80_000, paidOn: '2026-11-18', instrument: { instrumentNumber: '4471' }, cashRegisterId: null, allocations: [{ documentId: 'd1', amountCentimes: 50_000 }] });
    const cash = recordInput({ ...t, direction: 'out' }, { method: 'cash', amountCentimes: 20_000, paidOn: '2026-11-18', number: 'x', bank: 'y', dueDate: null, cashRegisterId: 'r1' }, 'ev');
    expect(cash).toMatchObject({ supplierId: 'c1', instrument: {}, cashRegisterId: 'r1', allocations: [{ documentId: 'd1', amountCentimes: 20_000 }] });
    // open amount not visible (null): no allocation is sent, never a 0
    expect(recordInput({ ...t, openCentimes: null }, { method: 'transfer', amountCentimes: 100, paidOn: '2026-11-18', number: '', bank: '', dueDate: null, cashRegisterId: null }, 'ev').allocations).toEqual([]);
  });

  it('open documents: only this partner, only something owed; live allocations only', () => {
    const row = (customerId: string, open: number | null) => ({ id: `${customerId}-${open}`, customerId, displayNumber: 'FA', invoiceDate: null, openCentimes: open }) as never;
    expect(openInvoicesOf([row('a', 10), row('b', 10), row('a', 0), row('a', null)], 'a').map((d) => d.id)).toEqual(['a-10']);
    const pay = (released: boolean) => ({ allocationId: String(released), paidOn: '2026-11-01', method: 'cash' as const, amountCentimes: 1, released });
    expect(liveAllocations([pay(true), pay(false)]).map((a) => a.allocationId)).toEqual(['false']);
  });

  it('dueCell: "il y a N jours" while overdue, else the date', () => {
    expect(dueCell({ dueDate: '2026-10-20', overdueDays: 29 })).toBe('il y a 29\u00a0jours');
    expect(dueCell({ dueDate: '2026-12-30', overdueDays: null })).toMatch(/30\/12\/2026/);
    expect(todayIso(new Date('2026-11-18T12:00:00Z'))).toBe('2026-11-18');
  });
});

describe('Factures clients (C-10)', () => {
  it('filters overdue invoices in one click and restores the full list', async () => {
    const { user } = renderAt('/a/comptabilite/factures');
    await screen.findByText('FA-2026-0003');
    await user.click(screen.getByRole('button', { name: 'En retard' }));
    await waitFor(() => expect(screen.queryByText('FA-2026-0003')).toBeNull());
    expect(await screen.findByText('FA-2026-0005')).toBeVisible();
    expect(screen.getByRole('button', { name: 'En retard' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Toutes' }));
    expect(await screen.findByText('FA-2026-0003')).toBeVisible();
  });

  it('C05: says "Toutes" once, as the tab (no second plain "Toutes" line under the tabs)', async () => {
    renderAt('/a/comptabilite/factures');
    await screen.findByText('FA-2026-0003');
    expect(screen.getAllByText('Toutes')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Toutes' })).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.o-summary-controls')).toBeNull();
  });

  it('C05: with a filter active, the line under the tabs still names it', async () => {
    const { user } = renderAt('/a/comptabilite/factures');
    await screen.findByText('FA-2026-0003');
    await user.click(screen.getByRole('button', { name: 'En retard' }));
    await waitFor(() => expect(document.querySelector('.o-summary-controls')).toHaveTextContent('En retard'));
    expect(screen.queryAllByText('Toutes').filter((el) => !el.closest('button'))).toHaveLength(0);
  });

  it('keeps document filters available without exposing payment shortcuts', async () => {
    renderAt('/a/comptabilite/factures', { permissions: ['sales.view'], paymentsView: false });
    await screen.findByText('FA-2026-0005');
    expect(screen.queryByRole('button', { name: 'En retard' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Brouillons' })).toBeVisible();
  });

  it('shows the Paiement pill and "il y a N jours" from the server', async () => {
    renderAt('/a/comptabilite/factures');
    const row = (await screen.findByText('FA-2026-0005')).closest('tr')!;
    expect(within(row).getByText('Non payée')).toBeInTheDocument();
    expect(within(row).getByText('il y a 29 jours')).toBeInTheDocument();
    expect(within(row).getByText('il y a 29 jours').closest('td')).toHaveAttribute('data-danger');
    const paid = screen.getByText('FA-2026-0003').closest('tr')!;
    expect(within(paid).getByText('Payée')).toBeInTheDocument();
    // credit notes are on their own menu
    expect(screen.queryByText('AV-2026-0001')).toBeNull();
  });

  it.each(['/a/comptabilite/factures', '/a/ventes/factures'])('%s: summary bar: HT and TTC over the same invoices, the opening balances as their own figure (tester 2026-12-14)', async (path) => {
    const row = (over: Record<string, unknown>) => ({
      kind: 'invoice', status: 'posted', number: null, year: null, displayNumber: null, openingRef: null, invoiceDate: '2026-11-16', dueDate: null,
      customerId: '00000000-0000-4000-8000-0000000000c1', customerName: 'Client Barre', salesOrderId: null,
      createdAt: '2026-11-16T12:00:00Z', paymentState: 'not_paid', overdueDays: null, ...over,
    });
    const page = {
      rows: [
        row({ id: '00000000-0000-4000-8000-0000000000a1', number: 1, year: 2026, displayNumber: 'FA-2026-0001', htCentimes: 14_900, vatCentimes: 2980, ttcCentimes: 17_880, openCentimes: 17_880 }),
        row({ id: '00000000-0000-4000-8000-0000000000a2', kind: 'opening', openingRef: 'ODOO-77', htCentimes: 0, vatCentimes: 0, ttcCentimes: 31_102_500, openCentimes: 31_102_500 }),
      ],
      total: 2,
      groups: [],
      totals: { count: 2, htCentimes: 14_900, ttcCentimes: 31_120_380, openingCentimes: 31_102_500, openCentimes: 31_120_380 },
    };
    const { calls } = renderAt(path, { first: [fixture(invoicesList, () => page as never)] });
    await screen.findByText('FA-2026-0001');
    // the list asks for the openings apart (opt-in: an older tab keeps the old totals shape)
    expect(calls('invoices.list').every((c) => (c.input as { withOpening?: boolean }).withOpening === true)).toBe(true);
    const bar = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.o-bureau-summary');
      expect(el).not.toBeNull();
      return el!;
    });
    const figure = (name: string) => within(bar).getByText(name).closest('div')!.querySelector('dd')!.textContent;
    expect(figure('Total HT')).toMatch(/^149,00\sDH$/);
    // the invoices' own TTC (149,00 + 29,80), not the 311 203,80 that mixed in the openings
    expect(figure('Total TTC')).toMatch(/^178,80\sDH$/);
    expect(figure("Soldes d'ouverture")).toMatch(/^311\s025,00\sDH$/);
    // 178,80 + 311 025,00 = 311 203,80: the Total column's footer still sums every posted row
    // Ventes' list has no Reste à payer column
    if (path.startsWith('/a/comptabilite')) expect(figure('Montant dû')).toMatch(/^311\s203,80\sDH$/);
    expect(bar.querySelector('[data-sum="ttcCentimes"] dd')).not.toHaveTextContent('311');
  });

  it('without payments.view: no Paiement column, no pill, no "il y a"', async () => {
    renderAt('/a/comptabilite/factures', { permissions: ['sales.view'], paymentsView: false });
    const row = (await screen.findByText('FA-2026-0005')).closest('tr')!;
    expect(within(row).queryByText('Non payée')).toBeNull();
    expect(within(row).queryByText(/il y a/)).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Paiement' })).toBeNull();
  });

  it('Notes de crédit lists the credit notes', async () => {
    renderAt('/a/comptabilite/avoirs');
    expect(await screen.findByText('AV-2026-0001')).toBeInTheDocument();
    expect(screen.queryByText('FA-2026-0005')).toBeNull();
  });

  it('D1: Factures clients (?f=unpaid) shows Montant dû by default with footer total matching open amounts (1000 invoice with 300 paid -> due 700)', async () => {
    const partialId = '00000000-0000-4000-8012-000000000099';
    const orders = ordersState();
    const inv = invoicingServer(orders, { paymentsView: true });
    inv.invoices.clear();
    const base = demoInvoice('posted', demoOrder('invoiced'), true);
    inv.invoices.set(partialId, {
      ...base,
      id: partialId,
      displayNumber: 'FA-2026-0099',
      htCentimes: 83_333,
      vatCentimes: 16_667,
      ttcCentimes: 100_000,
      openCentimes: 70_000,
      paymentState: 'partial',
      overdueDays: null,
    });
    // Even if a browser had saved old column prefs without 'open', ?f=unpaid still shows Montant dû.
    window.localStorage.setItem('mosaid:compta.invoices.list.columns', JSON.stringify(['invoiceDate', 'dueDate', 'ht', 'total', 'payment', 'status']));
    try {
      const transport = fixtureTransport(
        [fixture(mePermissions, ACCOUNTANT), ...companyServer(), ...ordersServer(undefined, orders), ...inv.entries, ...salesServer().entries, ...chatterServer().entries],
        { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
      );
      const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/factures?f=unpaid'] });
      render(
        <SessionGate transport={transport} queryClient={createQueryClient()}>
          <ShellConfigProvider views={VIEWS}>
            <RouterProvider router={router} />
          </ShellConfigProvider>
        </SessionGate>,
      );
      expect(await screen.findByRole('columnheader', { name: 'Montant dû' })).toBeInTheDocument();
      const row = screen.getByText('FA-2026-0099').closest('tr')!;
      expect(row.querySelector('td[data-col="total"]')?.textContent?.replace(/\s/g, ' ')).toContain('1 000,00 DH');
      expect(row.querySelector('td[data-col="open"]')?.textContent?.replace(/\s/g, ' ')).toContain('700,00 DH');
      const foot = document.querySelector('tfoot')!;
      expect(foot.querySelector('td[data-col="total"]')?.textContent?.replace(/\s/g, ' ')).toContain('1 000,00 DH');
      expect(foot.querySelector('td[data-col="open"]')?.textContent?.replace(/\s/g, ' ')).toContain('700,00 DH');
    } finally {
      window.localStorage.removeItem('mosaid:compta.invoices.list.columns');
    }
  });
});

describe('payments (C-15)', () => {
  // The fixture server's "today" is 2026-11-18; pin the clock (Date only) so the dialog's Casablanca today matches it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-18T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { path: 'paiements', op: paymentsList, from: 'cancelled', method: '', count: 3, amount: '19 000,00 DH' },
    { path: 'paiements', op: paymentsList, from: 'endorsed', method: 'transfer', count: 2, amount: '13 000,00 DH' },
    { path: 'paiements-fournisseurs', op: supplierPaymentsList, from: 'cancelled', method: 'transfer', count: 1, amount: '5 000,00 DH' },
    { path: 'paiements-fournisseurs', op: supplierPaymentsList, from: 'endorsed', method: '', count: 1, amount: '5 000,00 DH' },
  ])('$path replaces $from with cleared and keeps the method and exact total', async ({ path, op, from, method, count, amount }) => {
    const initial = [from, method].filter(Boolean);
    const { router, user, calls } = renderAt(`/a/comptabilite/${path}?f=${initial.join(',')}`, {
      permissions: [...ACCOUNTANT, 'supplier_payments.view'],
      paymentTotals: op,
    });
    // money paid out reads "Payés"; "Encaissés" is money received
    const word = path === 'paiements' ? 'Encaissés' : 'Payés';
    const cleared = await screen.findByRole('option', { name: word });
    expect(screen.queryByRole('option', { name: path === 'paiements' ? 'Payés' : 'Encaissés' })).toBeNull();
    await waitFor(() => expect(calls(op.name).at(-1)?.input).toMatchObject({ filters: initial }));
    if (path === 'paiements' && from === 'cancelled') {
      expect(await screen.findByText('2026/0009')).toBeVisible();
      expect(document.querySelector('tfoot [data-col="amount"]')).toHaveTextContent(/^1 500,00 DH$/);
    }

    await user.selectOptions(cleared.closest('select')!, cleared);
    const expected = ['cleared', method].filter(Boolean).sort();
    await waitFor(() => {
      const input = calls(op.name).at(-1)?.input as { filters: string[] };
      expect([...input.filters].sort()).toEqual(expected);
    });
    expect(new URLSearchParams(router.state.location.search).get('f')?.split(',').sort()).toEqual(expected);
    expect(await screen.findByRole('button', { name: word })).toHaveAttribute('aria-pressed', 'true');
    const exactAmount = new RegExp(`^${amount}$`);
    await waitFor(() => expect(document.querySelector('tfoot [data-col="amount"]')).toHaveTextContent(exactAmount));
    expect(document.querySelector('.o-bureau-summary .mo-money')).toHaveTextContent(exactAmount);
    expect(document.querySelectorAll('tbody tr.o-list__row')).toHaveLength(count);
    expect(screen.queryByText('2026/0009')).toBeNull();
  });

  it('a recorded cheque: Marquer comme encaissé asks the date, a retry after a network failure sends the same event id', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/paiements/${paymentId(10)}`, { first: [failure(paymentsSetStatus, 503, 'internal')] });
    await user.click(await screen.findByRole('button', { name: 'Marquer comme encaissé' }));
    const dialog = screen.getByRole('dialog', { name: 'Paiement encaissé' });
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme encaissé' }));
    await within(dialog).findByText(/Pas de réponse du serveur/);
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = calls('payments.set_status').map((c) => c.input as { clientEventId: string; status: string; statusOn: string });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.clientEventId).toBe(sent[1]!.clientEventId);
    expect(sent[1]).toMatchObject({ status: 'cleared', statusOn: todayIso() });
    expect(await screen.findByRole('button', { name: 'Marquer comme impayé' })).toBeInTheDocument();
  });

  it('the big button is the next step: Déposé on a recorded cheque, none on a cashed payment (never Rejeté or Annuler)', async () => {
    renderAt(`/a/comptabilite/paiements/${paymentId(10)}`);
    expect(await screen.findByRole('button', { name: 'Marquer comme déposé' })).toHaveClass('o-btn--primary');
    expect(screen.getByRole('button', { name: 'Marquer comme encaissé' })).not.toHaveClass('o-btn--primary');
    cleanup();
    renderAt(`/a/comptabilite/paiements/${paymentId(11)}`);
    expect(await screen.findByRole('button', { name: 'Annuler le paiement' })).not.toHaveClass('o-btn--primary');
    expect(document.querySelector('.o-statusbar__buttons .o-btn--primary')).toBeNull();
  });

  it('the next step depends on the direction: money in is deposited first, our own cheque is cashed', () => {
    const main = (form: typeof PAIEMENT_FORM, status: string) => form.actions!({ method: 'cheque', status, amountCentimes: 100, allocatedCentimes: 100 } as never, undefined as never).filter((a) => a.primary).map((a) => a.id);
    expect(main(PAIEMENT_FORM, 'recorded')).toEqual(['status-deposited']);
    expect(main(PAIEMENT_FORM, 'deposited')).toEqual(['status-cleared']);
    expect(main(PAIEMENT_FOURNISSEUR_FORM, 'recorded')).toEqual(['status-cleared']);
    expect(main(PAIEMENT_FOURNISSEUR_FORM, 'deposited')).toEqual(['status-cleared']);
    expect(main(PAIEMENT_FOURNISSEUR_FORM, 'cleared')).toEqual([]);
    const label = (form: typeof PAIEMENT_FORM) => form.actions!({ method: 'cheque', status: 'deposited', amountCentimes: 100, allocatedCentimes: 100 } as never, undefined as never).find((a) => a.id === 'status-cleared')?.labelKey;
    expect(label(PAIEMENT_FORM)).toBe('compta:paiements.actions.cleared');
    expect(label(PAIEMENT_FOURNISSEUR_FORM)).toBe('compta:paiements.actions.paidOut');
    expect(PAIEMENT_FOURNISSEUR_FORM.steps!.map((s) => s.labelKey)).toContain('compta:paiements.status.paidOut');
  });

  it('a 2xx with a broken body (bad_answer): the retry sends the SAME event id', async () => {
    const broken = { op: paymentsSetStatus, answer: () => ({ status: 200, body: { data: { nope: true } } }) };
    const { user, calls } = renderAt(`/a/comptabilite/paiements/${paymentId(10)}`, { first: [broken] });
    await user.click(await screen.findByRole('button', { name: 'Marquer comme déposé' }));
    const dialog = screen.getByRole('dialog', { name: 'Chèque déposé' });
    await user.click(within(dialog).getByRole('button', { name: 'Marquer comme déposé' }));
    await within(dialog).findByText(/Réponse inattendue du serveur/);
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(calls('payments.set_status')).toHaveLength(2));
    const ids = calls('payments.set_status').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids[0]).toBe(ids[1]);
  });

  it('invalid_event: no new id, "peut-être déjà enregistrée", the button is blocked', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/paiements/${paymentId(12)}`, { first: [failure(paymentsAllocate, 400, 'invalid_event')] });
    await user.click(await screen.findByRole('button', { name: 'Affecter' }));
    const dialog = screen.getByRole('dialog', { name: 'Affecter le paiement' });
    await user.click(await within(dialog).findByRole('radio', { name: /FA-2026-0005/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Affecter' }));
    expect(await within(dialog).findByText(/peut-être déjà été enregistrée/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Affecter' })).toBeDisabled();
    expect(calls('payments.allocate')).toHaveLength(1);
  });

  it('Allouer: the free amount of a payment on an open invoice of the same customer', async () => {
    const { user, calls, compta } = renderAt(`/a/comptabilite/paiements/${paymentId(12)}`);
    await user.click(await screen.findByRole('button', { name: 'Affecter' }));
    const dialog = screen.getByRole('dialog', { name: 'Affecter le paiement' });
    await user.click(await within(dialog).findByRole('radio', { name: /FA-2026-0005/ }));
    expect(within(dialog).getByLabelText('Montant à affecter')).toHaveValue('3000,00');
    await user.click(within(dialog).getByRole('button', { name: 'Affecter' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('payments.allocate').map((c) => c.input)).toEqual([expect.objectContaining({ paymentId: paymentId(12), documentId: ledgerInvoiceId(2), amountCentimes: 300_000 })]);
    expect(compta.invoices.get(ledgerInvoiceId(2))!.paymentState).toBe('partial');
  });

  it('an over-allocation refusal is said plainly and the next try has a new event id', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/paiements/${paymentId(12)}`, { first: [failure(paymentsAllocate, 400, 'over_allocated')] });
    await user.click(await screen.findByRole('button', { name: 'Affecter' }));
    const dialog = screen.getByRole('dialog', { name: 'Affecter le paiement' });
    await user.click(await within(dialog).findByRole('radio', { name: /FA-2026-0005/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Affecter' }));
    await within(dialog).findByText(/Montant trop élevé/);
    await user.click(within(dialog).getByRole('button', { name: 'Affecter' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const ids = calls('payments.allocate').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('without payments.record: no status or allocation button', async () => {
    renderAt(`/a/comptabilite/paiements/${paymentId(12)}`, { permissions: ['sales.view', 'payments.view'] });
    expect(await screen.findByRole('heading', { level: 1, name: '2026/0007' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Affecter' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annuler le paiement' })).toBeNull();
  });
});

describe('invoice form: payments (C-11)', () => {
  it('Enregistrer un paiement records the payment with its allocation (one event id), the invoice is then paid', async () => {
    const { user, calls, compta } = renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    expect(within(dialog).getByLabelText('Montant (DH)')).toHaveValue('4800,00');
    await user.dblClick(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = calls('payments.record').map((c) => c.input as { clientEventId: string; allocations: unknown[] });
    expect(new Set(sent.map((s) => s.clientEventId)).size).toBe(1);
    expect(sent[0]).toMatchObject({ method: 'transfer', amountCentimes: 480_000, allocations: [{ documentId: ledgerInvoiceId(4), amountCentimes: 480_000 }] });
    expect(compta.invoices.get(ledgerInvoiceId(4))!.paymentState).toBe('paid');
  });

  it('at 23:30 on a device that still puts Morocco at UTC+1, the payment is dated today (tomorrow was refused: 400 invalid_date)', async () => {
    const restore = oldMoroccoZoneData();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-18T23:30:00Z') });
    try {
      const { user, calls } = renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
      await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
      const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
      await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
      await waitFor(() => expect(calls('payments.record')).toHaveLength(1));
      expect(calls('payments.record')[0]!.input).toMatchObject({ paidOn: '2026-11-18' });
    } finally {
      vi.useRealTimers();
      restore();
    }
  });

  it.each([
    { code: 'period_locked', says: /Ce mois est verrouillé : choisissez une date dans un mois ouvert/ },
    { code: 'year_closed', says: /Cet exercice est clôturé : choisissez une date dans un exercice ouvert/ },
  ] as const)('dated in a closed month or year ($code): the reason is said, no "Réessayer", and the next try has a new event id', async ({ code, says }) => {
    const { user, calls } = renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`, { first: [failure(paymentsRecord, 409, code)] });
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(says);
    expect(within(dialog).queryByRole('button', { name: 'Réessayer' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('payments.record')).toHaveLength(2));
    const ids = calls('payments.record').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids[1]).not.toBe(ids[0]);
  });

  // Live test 2026-12-22: 31/11/2026 typed, then "Enregistrer le paiement": stored as of today, said only as "Paiement
  // enregistré". The date decides the VAT month.
  it('a mistyped date stops the payment, with the cursor in the box; corrected, it is recorded with that date', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    const day = within(dialog).getByRole('textbox', { name: 'Date de paiement' });
    await user.clear(day);
    await user.type(day, '31/11/2026');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(calls('payments.record').map((c) => c.input)).toEqual([]);
    expect(day).toHaveFocus();
    expect(day).toHaveValue('31/11/2026');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
    await user.clear(day);
    await user.type(day, '30/11/2026');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('payments.record')).toHaveLength(1));
    expect(calls('payments.record')[0]!.input).toMatchObject({ paidOn: '2026-11-30' });
  });

  it('FIN-01: more than the amount due (99 999 typed on 4 800 due): the excess is said, nothing sent until confirmed', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    const amount = within(dialog).getByLabelText('Montant (DH)');
    await user.clear(amount);
    await user.type(amount, '99999');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent?.replace(/\s/g, '')).toContain('95199,00DH');
    expect(alert).toHaveTextContent(/au crédit du client/);
    expect(calls('payments.record')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer le trop-perçu' }));
    await waitFor(() => expect(calls('payments.record')).toHaveLength(1));
    // only the amount due is allocated; the rest stays free on the customer
    expect(calls('payments.record')[0]!.input).toMatchObject({ amountCentimes: 9_999_900, allocations: [{ documentId: ledgerInvoiceId(4), amountCentimes: 480_000 }] });
  });

  it('a cheque needs its number before anything is sent', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.selectOptions(within(dialog).getByLabelText('Mode de paiement'), 'cheque');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(within(dialog).getByText(/numéro du chèque/)).toBeInTheDocument();
    expect(calls('payments.record')).toHaveLength(0);
  });

  it('Annuler le lettrage (gear) releases the allocation: the invoice is owed again', async () => {
    const { user, calls, compta } = renderAt(`/a/comptabilite/factures/${FORM_INVOICES.posted}`);
    await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler le lettrage' }));
    const dialog = screen.getByRole('dialog', { name: 'Annuler le lettrage' });
    await user.click(within(dialog).getByRole('button', { name: 'Annuler le lettrage' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls(paymentsReleaseAllocation.name)).toHaveLength(1);
    expect(compta.invoices.get(FORM_INVOICES.posted)!.paymentState).toBe('not_paid');
  });

  it('a posted invoice without payments.view: no Enregistrer un paiement, no Montant dû', async () => {
    renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`, { permissions: ['sales.view', 'payments.record'], paymentsView: false });
    await screen.findByRole('heading', { level: 1, name: 'FA-2026-0009' });
    expect(screen.queryByRole('button', { name: 'Enregistrer un paiement' })).toBeNull();
    expect(screen.queryByText('Montant dû')).toBeNull();
    expect(paymentsRecord.name).toBe('payments.record');
  });
});

describe('Nouveau paiement (N4): from the partner, over several invoices or kept free', () => {
  it('checkAllocations: blank skips, a bad amount is refused, the sum may not pass the payment', () => {
    expect(checkAllocations({ a: '100', b: '', c: '50,50' }, 20_000)).toEqual({ allocations: [{ documentId: 'a', amountCentimes: 10_000 }, { documentId: 'c', amountCentimes: 5_050 }] });
    expect(checkAllocations({}, 100)).toEqual({ allocations: [] });
    expect(checkAllocations({ a: 'x' }, 100)).toEqual({ error: 'allocation' });
    expect(checkAllocations({ a: '0' }, 100_000)).toEqual({ error: 'allocation' });
    expect(checkAllocations({ a: '60', b: '50' }, 10_000)).toEqual({ error: 'allocTooMuch' });
    expect(checkAllocations({ a: '100' }, 10_000)).toHaveProperty('allocations');
  });

  it('newPaymentInput: the partner side by direction, the instrument only for a cheque / LCN, the allocations as typed', () => {
    const f = { method: 'cheque' as const, amountCentimes: 5000, paidOn: '2026-11-20', number: ' 123 ', bank: '', dueDate: null, cashRegisterId: 'r1' };
    expect(newPaymentInput('in', 'c1', f, [{ documentId: 'd1', amountCentimes: 5000 }], 'e1')).toEqual({
      clientEventId: 'e1', method: 'cheque', amountCentimes: 5000, paidOn: '2026-11-20', instrument: { instrumentNumber: '123' }, cashRegisterId: null, allocations: [{ documentId: 'd1', amountCentimes: 5000 }], customerId: 'c1',
    });
    expect(newPaymentInput('out', 's1', { ...f, method: 'transfer' }, [], 'e2')).toMatchObject({ supplierId: 's1', instrument: {}, allocations: [] });
  });

  it('the list offers Nouveau only with the right to record; the dialog finds the customer, takes the payment as an advance (no allocation), one event id', async () => {
    const { user, calls, compta } = renderAt('/a/comptabilite/paiements');
    const open = [...compta.invoices.values()].find((i) => i.status === 'posted' && (i.openCentimes ?? 0) > 0)!;
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau paiement' });
    await user.type(within(dialog).getByRole('searchbox'), open.customerName.slice(0, 4));
    await user.click(await within(dialog).findByRole('button', { name: open.customerName }));
    await user.type(within(dialog).getByLabelText('Montant (DH)'), '1500');
    await user.dblClick(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('payments.record')).toHaveLength(1));
    const sent = calls('payments.record')[0]!.input as { customerId: string; amountCentimes: number; allocations: unknown[] };
    expect(sent).toMatchObject({ customerId: open.customerId, amountCentimes: 150_000, allocations: [] });
  });

  it('shares one payment over two invoices; a total above the payment is said before anything is sent', async () => {
    const { user, calls, compta } = renderAt('/a/comptabilite/paiements');
    // the invented ledger has one open invoice per customer: a second one for the same customer (read when the dialog opens)
    const first = [...compta.invoices.values()].find((i) => i.status === 'posted' && i.kind === 'invoice' && (i.openCentimes ?? 0) > 0)!;
    const second = { ...first, id: '00000000-0000-4000-8000-0000000fb099', number: 999, displayNumber: 'FA-2026-0999' };
    compta.invoices.set(second.id, second);
    const two = [
      { id: first.id, customerName: first.customerName, number: first.displayNumber ?? '' },
      { id: second.id, customerName: first.customerName, number: second.displayNumber },
    ];
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau paiement' });
    await user.type(within(dialog).getByRole('searchbox'), two[0]!.customerName.slice(0, 4));
    await user.click(await within(dialog).findByRole('button', { name: two[0]!.customerName }));
    await user.type(within(dialog).getByLabelText('Montant (DH)'), '100');
    await user.type(await within(dialog).findByLabelText(`Montant à affecter ${two[0]!.number}`), '80');
    await user.type(within(dialog).getByLabelText(`Montant à affecter ${two[1]!.number}`), '40');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await within(dialog).findByText('Les montants répartis dépassent le paiement. Baissez-les.');
    expect(calls('payments.record')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText(`Montant à affecter ${two[1]!.number}`));
    await user.type(within(dialog).getByLabelText(`Montant à affecter ${two[1]!.number}`), '20');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('payments.record')).toHaveLength(1));
    const sent = calls('payments.record')[0]!.input as { allocations: { documentId: string; amountCentimes: number }[] };
    expect(sent.allocations).toEqual([
      { documentId: two[0]!.id, amountCentimes: 8000 },
      { documentId: two[1]!.id, amountCentimes: 2000 },
    ]);
  });

  it('no Nouveau without payments.record', async () => {
    renderAt('/a/comptabilite/paiements', { permissions: ['sales.view', 'payments.view', 'partners.view'] });
    await screen.findByRole('heading', { level: 1 }).catch(() => null);
    await screen.findByText(/Paiements/);
    expect(screen.queryByRole('button', { name: 'Nouveau' })).toBeNull();
  });
});

it('groups the stored bases and taxes of a mixed-rate customer invoice', () => {
  const invoice = demoInvoice('draft', demoOrder('invoiced'));
  const line = invoice.lines[0]!;
  const lines = [
    { ...line, vatRateBp: 2000, htCentimes: 60001, vatCentimes: 12000 },
    { ...line, vatRateBp: 1400, htCentimes: 50000, vatCentimes: 7000 },
    { ...line, vatRateBp: 2000, htCentimes: 2300, vatCentimes: 460 },
  ];
  const rows = invoiceTotals({ ...invoice, lines });
  expect(rows.filter((row) => row.labelKey.endsWith('rateBase')).map((row) => row.centimes)).toEqual([50000, 62301]);
  expect(rows.filter((row) => row.labelKey.endsWith('rateTax')).map((row) => row.centimes)).toEqual([7000, 12460]);
});

describe('Opening invoices (BUG-003, BUG-019)', () => {
  it('shows the imported amount and remaining debt without reconstructing a taxable base or a rate', () => {
    const invoice = demoInvoice('draft', demoOrder('invoiced'));
    const rows = invoiceTotals({ ...invoice, kind: 'opening', status: 'posted', ttcCentimes: 12550, openCentimes: 2550, payments: [] });
    expect(rows).toEqual([
      { labelKey: 'ventes:factureForm.openingSubtitle', centimes: 12550, big: true },
      { labelKey: 'ventes:factureForm.totals.due', centimes: 2550, due: true },
    ]);
  });

  const openingId = '00000000-0000-4000-8012-000000000091';

  function addOpening(compta: ReturnType<typeof comptaServer>, customerId: string, customerName: string, openingRef: string | null = 'F-2025-0042') {
    compta.invoices.set(openingId, {
      id: openingId,
      kind: 'opening',
      status: 'posted',
      number: null,
      year: null,
      displayNumber: null,
      openingRef,
      invoiceDate: '2025-11-15',
      dueDate: '2025-12-15',
      customerId,
      customerName,
      salesOrderId: null,
      htCentimes: 500_000,
      vatCentimes: 0,
      ttcCentimes: 500_000,
      createdAt: '2026-11-17T08:00:00Z',
      openCentimes: 500_000,
      paymentState: 'not_paid',
      overdueDays: 338,
      pricesIncludeVat: false,
      creditCentimes: 0,
      payments: [],
      lines: [],
    });
  }

  it('openInvoicesOf formats imported opening invoices with openingRef and opening marker', () => {
    const openingWithRef = { id: 'o1', kind: 'opening', customerId: 'a', displayNumber: null, openingRef: 'F-2025-0042', invoiceDate: '2025-11-15', openCentimes: 500_000 } as never;
    const openingLump = { id: 'o2', kind: 'opening', customerId: 'a', displayNumber: null, openingRef: null, invoiceDate: '2025-12-31', openCentimes: 100_000 } as never;
    expect(openInvoicesOf([openingWithRef, openingLump], 'a')).toEqual([
      { id: 'o1', number: "F-2025-0042 (Solde d'ouverture)", date: '2025-11-15', openCentimes: 500_000 },
      { id: 'o2', number: "Solde d'ouverture", date: '2025-12-31', openCentimes: 100_000 },
    ]);
  });

  it('shows imported opening invoices in Factures clients with original number and opening status badge', async () => {
    const { compta } = renderAt('/a/comptabilite/factures');
    const existing = compta.invoices.get(ledgerInvoiceId(2))!;
    addOpening(compta, existing.customerId, existing.customerName);
    const row = (await screen.findByText('F-2025-0042')).closest('tr')!;
    expect(within(row).getByText("Solde d'ouverture")).toBeInTheDocument();
    expect(within(row).getByText('Non payée')).toBeInTheDocument();
  });

  it('opens the customer source reference with a balance and no taxable lines', async () => {
    const { user, compta } = renderAt('/a/comptabilite/factures');
    const existing = compta.invoices.get(ledgerInvoiceId(2))!;
    addOpening(compta, existing.customerId, existing.customerName, 'TEST/2026/00041');
    await user.click(await screen.findByText('TEST/2026/00041'));
    expect(await screen.findByRole('heading', { name: 'TEST/2026/00041' })).toBeVisible();
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveTextContent("Solde d'ouverture");
    expect(panel).toHaveTextContent('5 000,00');
    expect(panel).not.toHaveTextContent(/hors taxes|\bHT\b|TVA|TTC/i);
    expect(within(panel).queryByRole('table')).toBeNull();
  });

  it('allows selecting an imported opening invoice in Affecter and recording a payment on it', async () => {
    const { user, calls, compta } = renderAt(`/a/comptabilite/paiements/${paymentId(12)}`);
    const existing = compta.invoices.get(ledgerInvoiceId(2))!;
    addOpening(compta, existing.customerId, existing.customerName);
    const opening = compta.invoices.get(openingId)!;
    for (let n = 0; n < 80; n++) {
      const id = crypto.randomUUID();
      compta.invoices.set(id, { ...opening, id, openingRef: 'PLUS-' + n, createdAt: '2026-12-01T00:00:00Z' });
    }
    await user.click(await screen.findByRole('button', { name: 'Affecter' }));
    const dialog = screen.getByRole('dialog', { name: 'Affecter le paiement' });
    await user.click(await within(dialog).findByRole('radio', { name: /F-2025-0042 \(Solde d'ouverture\)/ }));
    expect(calls('invoices.list').map((c) => c.input)).toEqual(expect.arrayContaining([
      expect.objectContaining({ search: { field: 'customerId', text: existing.customerId }, offset: 0 }),
      expect.objectContaining({ search: { field: 'customerId', text: existing.customerId }, offset: 80 }),
    ]));
    await user.click(within(dialog).getByRole('button', { name: 'Affecter' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('payments.allocate').map((c) => c.input)).toEqual([expect.objectContaining({ paymentId: paymentId(12), documentId: openingId, amountCentimes: 300_000 })]);
    expect(compta.invoices.get(openingId)!.openCentimes).toBe(200_000);
    expect(compta.invoices.get(openingId)!.paymentState).toBe('partial');
  });

  it('opens an opening invoice in FACTURE_FORM with its original number and Enregistrer un paiement only', async () => {
    const orders = ordersState();
    const inv = invoicingServer(orders, { paymentsView: true });
    const compta = comptaServer({ invoices: inv.invoices, paymentsView: true });
    const existing = compta.invoices.get(ledgerInvoiceId(2))!;
    addOpening(compta, existing.customerId, existing.customerName);
    const transport = fixtureTransport(
      [fixture(mePermissions, ACCOUNTANT), ...companyServer(), ...ordersServer(undefined, orders), ...inv.entries, ...compta.entries, ...salesServer().entries, ...chatterServer().entries],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
    );
    const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/comptabilite/factures/${openingId}`] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={VIEWS}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'F-2025-0042' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer un paiement' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Avoir' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Aperçu' })).toBeNull();
  });
});
