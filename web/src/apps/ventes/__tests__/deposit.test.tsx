// 1568 Facture d'acompte, web side (REVIEW STOP: money): the rules of "Créer une facture" for a deposit (when the two
// Acompte choices are live, the bounds of the figure, the body sent, the event id kept on Réessayer, the refusals said
// in FR and AR), the invoice form (title, deposit lines read-only, deductions under the lines, Net à payer) and the
// order's deposits panel. Every figure the screens show comes from the invented server (factures.fixtures.ts).
import { invoicesCreateDeposit, invoicesGet, mePermissions, ordersGet, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { createQueryClient } from '../../../api/query';
import { ApiFailure } from '../../../api/errors';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import ar from '../../../i18n/ar/ventes.json';
import fr from '../../../i18n/fr/ventes.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoOrder, FORM_ORDERS, ordersServer, ordersState } from '../commandes.fixtures';
import { CreateInvoicesDialog } from '../factures.dialog';
import { DeductionLines, depositLeftOver, grossOf, OrderDeposits } from '../factures.deposit';
import { typedLinesOf } from '../factures.draft';
import { demoInvoice, invoicingServer } from '../factures.fixtures';
import { invoiceTotals } from '../factures.form';
import {
  depositAvailability,
  depositBasisOf,
  depositOfPercent,
  depositRefusalOf,
  DepositWrite,
  percentBpOf,
  planDeposit,
  type DepositBasis,
} from '../factures.logic';
import { copiedInvoiceLines } from '../factures.new';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view'];
type Invoice = NonNullable<OpOutput<typeof invoicesGet>>;
type Order = NonNullable<OpOutput<typeof ordersGet>>;

function setup(first: FixtureEntry[] = [], live = false) {
  const orders = ordersState();
  const inv = invoicingServer(orders, { live });
  const transport = fixtureTransport(
    [fixture(mePermissions, ALL), ...companyServer({ invoicingLive: live }), ...first, ...ordersServer(undefined, orders), ...inv.entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  return { orders, inv, transport, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

function renderAt(path: string, first: FixtureEntry[] = [], live = false) {
  const s = setup(first, live);
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={s.transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { ...s, router, user: userEvent.setup() };
}

/** The dialog alone (several orders, delivery notes): no page around it. */
function renderDialog(kind: 'orders' | 'deliveries', ids: string[]) {
  const s = setup();
  const router = createMemoryRouter([{ path: '*', element: <CreateInvoicesDialog kind={kind} ids={ids} onClose={() => undefined} /> }], { initialEntries: ['/'] });
  render(
    <SessionGate transport={s.transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return s;
}

const basis = (live = 0): DepositBasis => ({ orderId: FORM_ORDERS.toInvoice, orderTtcCentimes: 1704000, liveDepositsCentimes: live });

describe('deposit logic', () => {
  it('a typed percentage -> basis points (2 decimals at most), else null', () => {
    expect(percentBpOf('30')).toBe(3000);
    expect(percentBpOf('12,5')).toBe(1250);
    expect(percentBpOf('12.25 %')).toBe(1225);
    expect(percentBpOf(' 1 ')).toBe(100);
    for (const bad of ['', 'abc', '12,345', '-5', '1e2']) expect(percentBpOf(bad)).toBeNull();
  });

  it('the deposit TTC of a percentage is rounded half up, exact for large orders', () => {
    expect(depositOfPercent(1704000, 3000)).toBe(511200);
    expect(depositOfPercent(1, 5000)).toBe(1);
    expect(depositOfPercent(3, 5000)).toBe(2);
    expect(depositOfPercent(999_999_999_999_99, 3333)).toBe(Number((99999999999999n * 3333n * 2n + 10000n) / 20000n));
  });

  it('the Acompte choices are live only for one open, unlocked order with room left', () => {
    const open = { status: 'open', locked: false };
    expect(depositAvailability('deliveries', 1, open, basis())).toBe('deliveries');
    expect(depositAvailability('orders', 2, open, basis())).toBe('several');
    expect(depositAvailability('orders', 1, undefined, undefined)).toBe('loading');
    expect(depositAvailability('orders', 1, open, undefined)).toBe('loading');
    expect(depositAvailability('orders', 1, null, null)).toBe('notOpen');
    expect(depositAvailability('orders', 1, { status: 'closed', locked: false }, basis())).toBe('notOpen');
    expect(depositAvailability('orders', 1, { status: 'open', locked: true }, basis())).toBe('locked');
    expect(depositAvailability('orders', 1, open, basis(1704000 - 1))).toBe('full');
    expect(depositAvailability('orders', 1, open, basis(), true)).toBe('unreadable');
    expect(depositAvailability('orders', 1, open, basis(1000))).toBe('live');
  });

  it('percentage: 1 to 99 %, sent as basis points, the TTC shown; over the room refused', () => {
    expect(planDeposit(basis(), 'percent', '30')).toEqual({ input: { salesOrderId: FORM_ORDERS.toInvoice, mode: 'percent', percentBp: 3000, invoiceDate: null }, ttcCentimes: 511200 });
    expect(planDeposit(basis(), 'percent', '1')).toMatchObject({ input: { percentBp: 100 } });
    expect(planDeposit(basis(), 'percent', '99')).toMatchObject({ input: { percentBp: 9900 } });
    expect(planDeposit(basis(), 'percent', '0,5')).toEqual({ error: 'percentRange' });
    expect(planDeposit(basis(), 'percent', '99,5')).toEqual({ error: 'percentRange' });
    expect(planDeposit(basis(), 'percent', '100')).toEqual({ error: 'percentRange' });
    expect(planDeposit(basis(), 'percent', 'trente')).toEqual({ error: 'percentInvalid' });
    // 60 % already taken: 40 % would reach the order TTC
    expect(planDeposit(basis(1022400), 'percent', '40')).toEqual({ error: 'percentOver' });
    expect(planDeposit(basis(1022400), 'percent', '39')).toMatchObject({ ttcCentimes: 664560 });
  });

  it('fixed amount: TTC above 0 and strictly under the order TTC minus live deposits', () => {
    expect(planDeposit(basis(), 'amount', '5000')).toEqual({ input: { salesOrderId: FORM_ORDERS.toInvoice, mode: 'amount', amountTtcCentimes: 500000, invoiceDate: null }, ttcCentimes: 500000 });
    expect(planDeposit(basis(), 'amount', '5 000,50')).toMatchObject({ input: { amountTtcCentimes: 500050 } });
    expect(planDeposit(basis(), 'amount', '0')).toEqual({ error: 'amountZero' });
    expect(planDeposit(basis(), 'amount', '-5')).toEqual({ error: 'amountInvalid' });
    expect(planDeposit(basis(), 'amount', '1.500')).toEqual({ error: 'amountInvalid' });
    expect(planDeposit(basis(), 'amount', '17040')).toEqual({ error: 'amountOver' });
    expect(planDeposit(basis(), 'amount', '17039,99')).toMatchObject({ ttcCentimes: 1703999 });
    expect(planDeposit(basis(1000000), 'amount', '7040')).toEqual({ error: 'amountOver' });
    expect(planDeposit(basis(1000000), 'amount', '7039,99')).toMatchObject({ ttcCentimes: 703999 });
  });

  it('refusals: the deposit codes and the order state get their own reason', () => {
    expect(depositRefusalOf(new ApiFailure(400, 'deposit_over_order'))).toBe('over');
    expect(depositRefusalOf(new ApiFailure(409, 'deposit_changed'))).toBe('changed');
    expect(depositRefusalOf(new ApiFailure(409, 'invalid_transition'))).toBe('state');
    expect(depositRefusalOf(new ApiFailure(400, 'invalid_event'))).toBe('event');
    expect(depositRefusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(depositRefusalOf(new ApiFailure(503, 'internal'))).toBe('network');
    expect(depositRefusalOf(new ApiFailure(403, 'permission_denied' as never))).toBe('forbidden');
    expect(depositRefusalOf(new Error('x'))).toBe('other');
  });

  it('DepositWrite: a retry after no answer sends the same id and body; a refusal that wrote nothing makes a new id', async () => {
    const s = setup([failure(invoicesCreateDeposit, 503, 'internal')]);
    const client = createClient(s.transport);
    const ids = ['00000000-0000-4000-8000-00000000e001', '00000000-0000-4000-8000-00000000e002'];
    let n = 0;
    const w = new DepositWrite(() => ids[n++]!);
    const plan = () => planDeposit(basis(), 'percent', '30');
    expect(await w.send(client, plan)).toEqual({ refusal: 'network' });
    expect(w.fixed).toBe(true);
    // a changed plan is ignored: the fixed body goes again
    const done = await w.send(client, () => planDeposit(basis(), 'percent', '50'));
    expect('invoiceId' in done).toBe(true);
    const sent = s.calls('invoices.create_deposit').map((c) => c.input);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toEqual({ clientEventId: ids[0], salesOrderId: FORM_ORDERS.toInvoice, mode: 'percent', percentBp: 3000, invoiceDate: null });

    const refused = setup([failure(invoicesCreateDeposit, 400, 'deposit_over_order')]);
    let m = 0;
    const w2 = new DepositWrite(() => ids[m++]!);
    expect(await w2.send(createClient(refused.transport), plan)).toEqual({ refusal: 'over' });
    expect(w2.fixed).toBe(false);
    expect(w2.eventId).toBe(ids[1]);
    // a problem sends nothing
    expect(await w2.send(createClient(refused.transport), () => planDeposit(basis(), 'amount', '0'))).toEqual({ problem: 'amountZero' });
    expect(refused.calls('invoices.create_deposit')).toHaveLength(1);
  });

  it('live deposits: the order deposit invoices not cancelled, minus posted credit notes on them', async () => {
    const order = demoOrder('toInvoice');
    const dep = (id: string, status: Invoice['status'], ttc: number): Invoice => ({ ...demoInvoice('draft', order), id, status, ttcCentimes: ttc, isDeposit: true });
    const ids = ['00000000-0000-4000-8002-00000000d001', '00000000-0000-4000-8002-00000000d002', '00000000-0000-4000-8002-00000000d003', '00000000-0000-4000-8002-00000000d004'];
    const byId: Record<string, Invoice> = {
      [ids[0]!]: dep(ids[0]!, 'posted', 300000),
      [ids[1]!]: dep(ids[1]!, 'draft', 100000),
      [ids[3]!]: { ...demoInvoice('draft', order), id: ids[3]!, kind: 'credit_note', status: 'posted', ttcCentimes: 50000, corrects: { invoiceId: ids[0]!, displayNumber: 'FA-2026-0010', invoiceDate: '2026-11-17' } },
    };
    const t = fixtureTransport([fixture(invoicesGet, (i) => byId[i.invoiceId] ?? null)]);
    const withDeposits: Order = {
      ...order,
      invoices: [
        { id: ids[0]!, kind: 'invoice', displayNumber: 'FA-2026-0010', status: 'posted', isDeposit: true },
        { id: ids[1]!, kind: 'invoice', displayNumber: null, status: 'draft', isDeposit: true },
        { id: ids[2]!, kind: 'invoice', displayNumber: null, status: 'cancelled', isDeposit: true },
        { id: ids[3]!, kind: 'credit_note', displayNumber: 'AV-2026-0001', status: 'posted' },
      ],
    };
    expect(await depositBasisOf(createClient(t), withDeposits)).toEqual({ orderId: order.id, orderTtcCentimes: 1704000, liveDepositsCentimes: 350000 });
    // no deposit: nothing read
    const none = fixtureTransport([]);
    expect(await depositBasisOf(createClient(none), order)).toEqual({ orderId: order.id, orderTtcCentimes: 1704000, liveDepositsCentimes: 0 });
    expect(none.calls).toHaveLength(0);
  });
});

/** A final invoice of the demo order deducting one posted deposit of 3 000,00 TTC (2 500,00 HT + 500,00 TVA). */
function finalWithDeduction(): Invoice {
  const base = demoInvoice('draft', demoOrder('invoiced'));
  const depositId = '00000000-0000-4000-8002-00000000d010';
  return {
    ...base,
    htCentimes: base.htCentimes - 250000,
    vatCentimes: base.vatCentimes - 50000,
    ttcCentimes: base.ttcCentimes - 300000,
    deductions: [{ invoiceId: depositId, displayNumber: 'FA-2026-0010', invoiceDate: '2026-11-17', htCentimes: -250000, vatCentimes: -50000, ttcCentimes: -300000, vatBreakdown: [{ vatRateBp: 2000, htCentimes: -250000, vatCentimes: -50000 }] }],
    lines: [
      ...base.lines.map((l) => ({ ...l, deductsInvoiceId: null })),
      { ...base.lines[0]!, lineId: '00000000-0000-4000-8007-00000000d099', position: 3, itemId: null, unitId: null, description: 'Acompte FA-2026-0010', qty: '1.000', unitPriceCentimes: -300000, htCentimes: -250000, vatCentimes: -50000, ttcCentimes: -300000, salesOrderLineId: null, deductsInvoiceId: depositId },
    ],
  };
}

describe('final invoice: deductions', () => {
  it('the totals read Montant TTC, each deposit deducted, then Net à payer (the stored header TTC)', () => {
    const r = finalWithDeduction();
    expect(grossOf(r, r.deductions!)).toEqual({ htCentimes: 1420000, vatCentimes: 284000, ttcCentimes: 1704000 });
    const rows = invoiceTotals(r).map((x) => [x.labelKey, x.centimes, x.text ?? null, x.big ?? false]);
    expect(rows.slice(0, 5)).toEqual([
      ['ventes:factureForm.totals.ht', 1420000, null, false],
      ['ventes:factureForm.totals.vat', 284000, null, false],
      ['ventes:factureForm.totals.gross', 1704000, null, false],
      ['ventes:factureForm.totals.deduction', -300000, 'Acompte FA-2026-0010 du 17/11/2026', false],
      ['ventes:factureForm.totals.net', 1404000, null, true],
    ]);
  });

  it('deduction lines are never typed, sent back nor copied', () => {
    const r = finalWithDeduction();
    expect(typedLinesOf(r, { qty: (q) => q, price: (c) => String(c) })).toHaveLength(2);
    expect(copiedInvoiceLines(r, false)).toHaveLength(2);
  });
});

describe('Créer une facture: the Acompte choices', () => {
  it('several orders: disabled, the reason said', async () => {
    renderDialog('orders', [FORM_ORDERS.toInvoice, FORM_ORDERS.open]);
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    expect(within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeDisabled();
    expect(within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ })).toBeDisabled();
    expect(within(dialog).getByText("Facture d'acompte disponible pour un seul bon de commande.")).toBeInTheDocument();
  });

  it('delivery notes: disabled, the reason said', async () => {
    renderDialog('deliveries', ['00000000-0000-4000-8000-0000000000aa']);
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    expect(within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeDisabled();
    expect(within(dialog).getByText("Facture d'acompte disponible depuis un bon de commande uniquement.")).toBeInTheDocument();
  });

  it('a locked order: disabled, the reason said', async () => {
    renderDialog('orders', [FORM_ORDERS.locked]);
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    expect(await within(dialog).findByText("Facture d'acompte indisponible : bon de commande verrouillé.")).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ })).toBeDisabled();
  });

  it('one open order: percentage checked first, then one create_deposit (double click), the draft deposit opens', async () => {
    const { user, router, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    // nothing delivered yet: Créer une facture is offered for the deposit
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    const percent = within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ });
    await waitFor(() => expect(percent).toBeEnabled());
    await user.click(percent);
    const field = within(dialog).getByRole('textbox', { name: 'Pourcentage' });
    expect(within(dialog).getByText(/Montant TTC de la commande/)).toHaveTextContent('17 040,00');
    const create = within(dialog).getByRole('button', { name: "Créer la facture d'acompte" });
    // empty, then out of bounds: said, nothing sent
    await user.click(create);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Valeur obligatoire.');
    await user.type(field, '150');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Le pourcentage doit être compris entre 1 et 99 %.');
    await user.click(create);
    expect(calls('invoices.create_deposit')).toHaveLength(0);
    await user.clear(field);
    await user.type(field, '30');
    expect(within(dialog).getByRole('status')).toHaveTextContent("Montant TTC de l'acompte : 5 112,00");
    await user.dblClick(create);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    expect(calls('invoices.create_deposit').map((c) => c.input)).toEqual([
      { clientEventId: expect.any(String), salesOrderId: FORM_ORDERS.open, mode: 'percent', percentBp: 3000, invoiceDate: null },
    ]);
    // the form: Facture d'acompte, its order named, its line read-only (no line added)
    expect(await screen.findByText("Facture d'acompte")).toBeInTheDocument();
    expect(screen.getByText(/BC-2026-0087 du 16\/11\/2026 \(acompte de 30 %\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ajouter/ })).toBeNull();
  });

  it('fixed amount: at or over the order TTC refused before sending; deposit_over_order said in plain words, fields open again with a new id', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, [failure(invoicesCreateDeposit, 400, 'deposit_over_order')]);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    const fixed = within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ });
    await waitFor(() => expect(fixed).toBeEnabled());
    await user.click(fixed);
    const field = within(dialog).getByRole('textbox', { name: 'Montant TTC' });
    await user.type(field, '17040');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Le total des acomptes doit rester inférieur au montant TTC de la commande.');
    await user.clear(field);
    await user.type(field, '5000');
    await user.click(within(dialog).getByRole('button', { name: "Créer la facture d'acompte" }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Le total des acomptes doit rester inférieur au montant TTC de la commande.'));
    expect(field).toBeEnabled();
    // the next try is a new event (the refused one wrote nothing)
    await user.click(within(dialog).getByRole('button', { name: "Créer la facture d'acompte" }));
    await waitFor(() => expect(calls('invoices.create_deposit')).toHaveLength(2));
    const [a, b] = calls('invoices.create_deposit').map((c) => c.input as { clientEventId: string; amountTtcCentimes: number });
    expect(a!.amountTtcCentimes).toBe(500000);
    expect(b!.clientEventId).not.toBe(a!.clientEventId);
  });

  it('no answer: Réessayer sends the same event id and body, fields locked meanwhile', async () => {
    const { user, router, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, [failure(invoicesCreateDeposit, 503, 'internal')]);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    const percent = within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ });
    await waitFor(() => expect(percent).toBeEnabled());
    await user.click(percent);
    await user.type(within(dialog).getByRole('textbox', { name: 'Pourcentage' }), '20');
    await user.click(within(dialog).getByRole('button', { name: "Créer la facture d'acompte" }));
    const retry = await within(dialog).findByRole('button', { name: 'Réessayer' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Serveur sans réponse');
    expect(within(dialog).getByRole('textbox', { name: 'Pourcentage' })).toBeDisabled();
    await user.click(retry);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\//));
    const sent = calls('invoices.create_deposit').map((c) => c.input);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  it('the deposit words exist in Arabic, Western digits only', () => {
    const d = ar.invoiceDialog.deposit;
    const all = [...Object.values(d.why), ...Object.values(d.problem), ...Object.values(d.refusal), d.percentLabel, d.amountLabel, d.orderTtc, d.room, d.ttc, ar.invoiceDialog.createDeposit, ...Object.values(ar.commandeForm.deposits)];
    for (const text of all) {
      expect(text).toMatch(/[\u0600-\u06ff]/);
      expect(text).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/);
    }
    expect(Object.keys(d.refusal).sort()).toEqual(Object.keys(fr.invoiceDialog.deposit.refusal).sort());
    expect(ar.factureForm.depositSubtitle).toBe('فاتورة دفعة مسبقة');
    expect(ar.factureForm.totals.net).toBe('الصافي المستحق:');
  });
});

describe('the order: its deposits', () => {
  const withDeposit = (patch: Partial<Order> = {}): Order => ({
    ...demoOrder('toInvoice'),
    invoices: [{ id: '00000000-0000-4000-8002-00000000d010', kind: 'invoice', displayNumber: 'FA-2026-0010', status: 'posted', isDeposit: true }],
    depositsAvailableCentimes: 300000,
    ...patch,
  });
  const show = (rec: Order) => render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <OrderDeposits rec={rec} /> }])} />);

  it('lists the deposit invoices and the amount still to deduct; no warning while something is left to invoice', () => {
    show(withDeposit());
    const panel = screen.getByTestId('order-deposits');
    expect(within(panel).getByRole('link', { name: 'FA-2026-0010' })).toHaveAttribute('href', '/a/ventes/factures/00000000-0000-4000-8002-00000000d010');
    expect(panel).toHaveTextContent('Acomptes à déduire : 3 000,00');
    expect(within(panel).queryByText(/Acompte non déduit/)).toBeNull();
  });

  it('closed or fully invoiced with a deposit left over: the warning', () => {
    expect(depositLeftOver(withDeposit({ invoiceStatus: 'fully_invoiced' }))).toBe(true);
    expect(depositLeftOver(withDeposit({ status: 'closed' }))).toBe(true);
    expect(depositLeftOver(withDeposit({ status: 'closed', depositsAvailableCentimes: 0 }))).toBe(false);
    show(withDeposit({ status: 'closed' }));
    expect(screen.getByText(/Acompte non déduit sans montant restant à facturer/)).toBeInTheDocument();
  });

  it('no deposit: nothing drawn', () => {
    const { container } = show(demoOrder('toInvoice'));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('final invoice form', () => {
  it('shows each deposit deducted read-only (link, HT, TVA, TTC, negative)', () => {
    const r = finalWithDeduction();
    render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <DeductionLines deductions={r.deductions!} /> }])} />);
    const block = screen.getByTestId('deposit-deductions');
    expect(within(block).getByRole('heading', { name: 'Acomptes déduits' })).toBeInTheDocument();
    expect(within(block).getByRole('link', { name: 'Acompte FA-2026-0010 du 17/11/2026' })).toBeInTheDocument();
    expect(block).toHaveTextContent('-2 500,00');
    expect(block).toHaveTextContent('-500,00');
    expect(block).toHaveTextContent('-3 000,00');
    expect(within(block).queryByRole('textbox')).toBeNull();
  });
});
