// 1568 Facture d'acompte, web side (REVIEW STOP: money): the rules of "Créer une facture" for a deposit (when the two
// Acompte choices are live, the bounds of the figure, the body sent, the event id kept on Réessayer, the refusals said
// in FR and AR), the invoice form (title, deposit lines read-only, deductions under the lines, Net à payer) and the
// order's deposits panel. Every figure the screens show comes from the invented server (factures.fixtures.ts).
import { invoicesCreateDeposit, invoicesGet, invoicesList, mePermissions, ordersGet, type OpOutput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { createQueryClient } from '../../../api/query';
import { ApiFailure } from '../../../api/errors';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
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
import { FACTURE_FORM, invoiceTotals } from '../factures.form';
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
function renderDialog(kind: 'orders' | 'deliveries', ids: string[], tweak?: (orders: ReturnType<typeof ordersState>) => void) {
  const s = setup();
  tweak?.(s.orders);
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

/** The deposit figures as orders.get gives them: room = the largest TTC a new deposit may have (inclusive). */
const basis = (room = 1704000 - 1, live = 0): DepositBasis => ({ orderId: FORM_ORDERS.toInvoice, orderTtcCentimes: 1704000, liveCentimes: live, roomCentimes: room });
const order = (patch: Partial<Order> = {}): Order => ({ ...demoOrder('toInvoice'), ...patch });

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

  it('the figures come from orders.get (depositRoomCentimes, depositsLiveCentimes); none computed here', () => {
    expect(depositBasisOf(order({ depositsLiveCentimes: 300000, depositRoomCentimes: 1103999 }))).toEqual({ orderId: FORM_ORDERS.toInvoice, orderTtcCentimes: 1704000, liveCentimes: 300000, roomCentimes: 1103999 });
    // an older answer without the room: no deposit offered
    expect(depositBasisOf(order({ depositRoomCentimes: undefined }))).toBeNull();
  });

  it('the Acompte choices are live for one open order (locked too) with room left', () => {
    expect(depositAvailability('deliveries', 1, order())).toBe('deliveries');
    expect(depositAvailability('orders', 2, order())).toBe('several');
    expect(depositAvailability('orders', 1, undefined)).toBe('loading');
    expect(depositAvailability('orders', 1, null)).toBe('notOpen');
    expect(depositAvailability('orders', 1, order({ status: 'closed' }))).toBe('notOpen');
    expect(depositAvailability('orders', 1, order({ status: 'cancelled' }))).toBe('notOpen');
    expect(depositAvailability('orders', 1, order({ locked: true }))).toBe('live');
    expect(depositAvailability('orders', 1, order({ depositRoomCentimes: 0 }))).toBe('full');
    expect(depositAvailability('orders', 1, order({ depositRoomCentimes: undefined }))).toBe('unreadable');
    expect(depositAvailability('orders', 1, order(), true)).toBe('unreadable');
    expect(depositAvailability('orders', 1, order({ depositRoomCentimes: 1 }))).toBe('live');
  });

  it('percentage: 1 to 99 %, sent as basis points, the TTC shown; above the room refused', () => {
    expect(planDeposit(basis(), 'percent', '30')).toEqual({ input: { salesOrderId: FORM_ORDERS.toInvoice, mode: 'percent', percentBp: 3000, invoiceDate: null }, ttcCentimes: 511200 });
    expect(planDeposit(basis(), 'percent', '1')).toMatchObject({ input: { percentBp: 100 } });
    expect(planDeposit(basis(), 'percent', '99')).toMatchObject({ input: { percentBp: 9900 } });
    expect(planDeposit(basis(), 'percent', '0,5')).toEqual({ error: 'percentRange' });
    expect(planDeposit(basis(), 'percent', '99,5')).toEqual({ error: 'percentRange' });
    expect(planDeposit(basis(), 'percent', '100')).toEqual({ error: 'percentRange' });
    expect(planDeposit(basis(), 'percent', 'trente')).toEqual({ error: 'percentInvalid' });
    // room 5 112,00: 30 % (5 112,00) is allowed (inclusive), 31 % is not
    expect(planDeposit(basis(511200), 'percent', '30')).toMatchObject({ ttcCentimes: 511200 });
    expect(planDeposit(basis(511200), 'percent', '31')).toEqual({ error: 'percentOver' });
  });

  it('fixed amount: TTC above 0 and up to the room, inclusive', () => {
    expect(planDeposit(basis(), 'amount', '5000')).toEqual({ input: { salesOrderId: FORM_ORDERS.toInvoice, mode: 'amount', amountTtcCentimes: 500000, invoiceDate: null }, ttcCentimes: 500000 });
    expect(planDeposit(basis(), 'amount', '5 000,50')).toMatchObject({ input: { amountTtcCentimes: 500050 } });
    expect(planDeposit(basis(), 'amount', '0')).toEqual({ error: 'amountZero' });
    expect(planDeposit(basis(), 'amount', '-5')).toEqual({ error: 'amountInvalid' });
    expect(planDeposit(basis(), 'amount', '1.500')).toEqual({ error: 'amountInvalid' });
    expect(planDeposit(basis(), 'amount', '17040')).toEqual({ error: 'amountOver' });
    expect(planDeposit(basis(), 'amount', '17039,99')).toMatchObject({ ttcCentimes: 1703999 });
    expect(planDeposit(basis(703999), 'amount', '7040')).toEqual({ error: 'amountOver' });
    expect(planDeposit(basis(703999), 'amount', '7039,99')).toMatchObject({ ttcCentimes: 703999 });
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
    // T5: the deposit row is marked (phone: one column) and its number is kept whole
    expect(invoiceTotals(r).find((x) => x.deduction)).toMatchObject({ keep: 'FA-2026-0010', text: 'Acompte FA-2026-0010 du 17/11/2026' });
    expect(invoiceTotals(r).filter((x) => x.deduction)).toHaveLength(1);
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
    expect(within(dialog).getByText("Facture d'acompte disponible pour une seule commande.")).toBeInTheDocument();
  });

  it('delivery notes: disabled, the reason said', async () => {
    renderDialog('deliveries', ['00000000-0000-4000-8000-0000000000aa']);
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    expect(within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeDisabled();
    expect(within(dialog).getByText("Facture d'acompte disponible depuis une commande uniquement.")).toBeInTheDocument();
  });

  it('a locked order takes a deposit (it is still invoiced): the choices are live', async () => {
    renderDialog('orders', [FORM_ORDERS.locked]);
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ })).toBeEnabled());
    expect(within(dialog).queryByText(/verrouillé/)).toBeNull();
  });

  it('no room left (depositRoomCentimes 0): disabled, montant restant à facturer insuffisant', async () => {
    const s = renderDialog('orders', [FORM_ORDERS.toInvoice], (o) => o.put({ ...o.orderOf(FORM_ORDERS.toInvoice)!, depositRoomCentimes: 0 }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    expect(await within(dialog).findByText("Facture d'acompte indisponible : montant restant à facturer insuffisant.")).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeDisabled();
    // the order was read once; no invoice read for the deposit figures
    expect(s.calls('invoices.get')).toHaveLength(0);
  });

  it('one open order: percentage checked first, then one create_deposit (double click), the draft deposit opens', async () => {
    const { user, router, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    // nothing delivered yet: Créer une facture is offered for the deposit
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    const percent = within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ });
    await waitFor(() => expect(percent).toBeEnabled());
    // nothing to invoice yet: Facture normale is not possible (said), the percentage is chosen
    expect(within(dialog).getByRole('radio', { name: 'Facture normale' })).toBeDisabled();
    expect(within(dialog).getByText('Facture normale indisponible : aucune ligne à facturer.')).toBeInTheDocument();
    expect(percent).toBeChecked();
    const field = within(dialog).getByRole('textbox', { name: 'Pourcentage' });
    // the database's figures: order TTC and the room (17 039,99, inclusive)
    expect(within(dialog).getByText(/Total TTC de la commande/)).toHaveTextContent('17 040,00');
    // 1571 (tryout): a short label for the largest deposit accepted, never "… disponible"
    expect(within(dialog).getByText(/Total TTC de la commande/)).toHaveTextContent('Acompte maximum : 17 039,99');
    expect(within(dialog).getByText(/Total TTC de la commande/)).not.toHaveTextContent(/disponible/);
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
    // percentBp is null today (the percentage is in the line text): the order alone
    expect(screen.getByText('BC-2026-0087 du 16/11/2026')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ajouter/ })).toBeNull();
  });

  it('fixed amount: above the room refused before sending; deposit_over_order said in plain words, fields open again with a new id', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, [failure(invoicesCreateDeposit, 400, 'deposit_over_order')]);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    const fixed = within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ });
    await waitFor(() => expect(fixed).toBeEnabled());
    await user.click(fixed);
    const field = within(dialog).getByRole('textbox', { name: 'Montant TTC' });
    await user.type(field, '17040');
    expect(within(dialog).getByRole('alert')).toHaveTextContent("Le montant TTC de l'acompte ne peut pas dépasser l'acompte maximum.");
    await user.clear(field);
    await user.type(field, '5000');
    await user.click(within(dialog).getByRole('button', { name: "Créer la facture d'acompte" }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent("Le montant TTC de l'acompte dépasse l'acompte maximum : saisir un montant inférieur."));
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
    expect(within(dialog).getByRole('alert')).toHaveTextContent("Le serveur n'a pas répondu");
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
    expect(ar.factureForm.depositSubtitle).toBe('فاتورة تسبيق');
    // the on-screen preview is titled with the words the PDF prints
    const docKey = FACTURE_FORM.preview!.docKey as (r: Invoice) => string;
    expect(docKey({ kind: 'invoice', isDeposit: true } as Invoice)).toBe('ventes:factureForm.depositPrintTitle');
    expect(ar.factureForm.depositPrintTitle).toBe('فاتورة دفعة مسبقة');
    expect(ar.factureForm.totals.net).toBe('الصافي للأداء');
  });

  it('correctsOf, depositOfOrder, and depositOfPercent lead with RLM and isolate LTR tokens with LRI/PDI (Western digits)', () => {
    const f = ar.factureForm;
    for (const key of ['correctsOf', 'depositOfOrder', 'depositOfPercent'] as const) {
      const value = f[key];
      expect(value.startsWith('\u200F'), `${key} must start with RLM so dir="auto" resolves RTL`).toBe(true);
      expect(value).toContain('\u2066{{number}}\u2069');
      expect(value).toContain('\u2066{{date}}\u2069');
      expect(value).toContain('بتاريخ');
      expect(value).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/);
    }
    expect(f.depositOfPercent).toContain('\u2066{{rate}} %\u2069');
  });
});

describe('1571: a deposit invoice on the Arabic screen', () => {
  it('the stored line text stays as issued (French); every label around it is Arabic', async () => {
    const s = setup();
    const base = demoInvoice('posted', demoOrder('invoiced'));
    const text = 'Acompte de 30 % sur le bon de commande BC-2026-0087 du 16/11/2026 (TVA 20 %)';
    s.inv.invoices.set(base.id, {
      ...base,
      displayNumber: 'FA-2026-0001',
      isDeposit: true,
      pricesIncludeVat: true,
      depositOf: { salesOrderId: base.salesOrderId!, displayNumber: 'BC-2026-0087', orderDate: '2026-11-16', orderTtcCentimes: 1704000, percentBp: null },
      deductions: [],
      lines: [{ ...base.lines[0]!, itemId: null, unitId: null, description: text, qty: '1.000', unitPriceCentimes: 511200, vatRateBp: 2000, htCentimes: 426000, vatCentimes: 85200, ttcCentimes: 511200, salesOrderLineId: null, deductsInvoiceId: null }],
    });
    for (const ns of ['ventes', 'views', 'shell', 'compta']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      const router = createMemoryRouter(appRoutes(), { initialEntries: [`/a/ventes/factures/${base.id}`] });
      render(
        <SessionGate transport={s.transport} queryClient={createQueryClient()}>
          <ShellConfigProvider views={VIEWS}>
            <RouterProvider router={router} />
          </ShellConfigProvider>
        </SessionGate>,
      );
      expect(await screen.findByText('فاتورة تسبيق')).toBeInTheDocument();
      const all = document.body.textContent ?? '';
      // the document's own line text, as issued
      expect(all).toContain(text);
      // nothing else in French around it: once the line text is taken out, no French deposit words remain
      const rest = all.split(text).join(' ');
      expect(rest).not.toMatch(/Acompte|acompte|bon de commande|Facture|Montant|Quantité|Prix|Désignation/);
      expect(rest).not.toMatch(/[\u0660-\u0669]/);
    } finally {
      await i18n.changeLanguage('fr');
    }
  }, 60_000);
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
    expect(screen.getByText(/Acompte non déduit alors qu'il ne reste plus rien à facturer/)).toBeInTheDocument();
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

  it('1571 (phone): every amount cell carries its column label (shown when the block is narrow); the number sits in one unbreakable span', () => {
    const r = finalWithDeduction();
    const d = { ...r.deductions![0]!, vatBreakdown: [{ vatRateBp: 1000, htCentimes: -100000, vatCentimes: -10000 }, { vatRateBp: 2000, htCentimes: -150000, vatCentimes: -30000 }] };
    render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <DeductionLines deductions={[d]} /> }])} />);
    const block = screen.getByTestId('deposit-deductions');
    const labelled = [...block.querySelectorAll('td[data-num]')].filter((td) => td.textContent !== '');
    expect(labelled.length).toBe(3 + 2 * 2);
    for (const td of labelled) expect(['HT', 'TVA', 'TTC']).toContain(td.getAttribute('data-label'));
    expect(block.querySelector('td[data-label="TTC"]')).toHaveTextContent('-3 000,00');
    const number = block.querySelector('.o-deposit-deductions__number');
    expect(number).toHaveTextContent('FA-2026-0010');
    expect(within(block).getByRole('link', { name: 'Acompte FA-2026-0010 du 17/11/2026' })).toContainElement(number as HTMLElement);
  });
});

describe('1568 alignment: list tag, Acomptes rétablis, Avoir by money, Arabic terms', () => {
  it('invoices.list isDeposit: the Facture d\'acompte tag on that row only', async () => {
    const base = demoInvoice('posted', demoOrder('invoiced'));
    const { pricesIncludeVat: _p, creditCentimes: _c, payments: _y, lines: _l, ...row } = base;
    const rows = [
      { ...row, isDeposit: false },
      { ...row, id: '00000000-0000-4000-8002-00000000d020', displayNumber: 'FA-2026-0020', number: 20, isDeposit: true },
    ];
    renderAt('/a/ventes/factures', [fixture(invoicesList, { rows, total: 2, groups: [], totals: null })]);
    expect(await screen.findByText('FA-2026-0020')).toBeInTheDocument();
    const tags = screen.getAllByText("Facture d'acompte");
    expect(tags).toHaveLength(1);
    expect(tags[0]!.closest('tr')).toHaveTextContent('FA-2026-0020');
  });

  it('a credit note giving a deposit back titles its block Acomptes rétablis', () => {
    const r = finalWithDeduction();
    render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <DeductionLines deductions={r.deductions!} restored /> }])} />);
    expect(screen.getByRole('heading', { name: 'Acomptes rétablis' })).toBeInTheDocument();
  });

  it('several VAT rates: the deducted VAT per rate from invoices.get vatBreakdown', () => {
    const r = finalWithDeduction();
    const d = { ...r.deductions![0]!, vatBreakdown: [{ vatRateBp: 1000, htCentimes: -100000, vatCentimes: -10000 }, { vatRateBp: 2000, htCentimes: -150000, vatCentimes: -30000 }] };
    render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <DeductionLines deductions={[d]} /> }])} />);
    const block = screen.getByTestId('deposit-deductions');
    expect(within(block).getByText('TVA à 10 %').closest('tr')).toHaveTextContent('-100,00');
    expect(within(block).getByText('TVA à 20 %').closest('tr')).toHaveTextContent('-300,00');
  });

  it('Avoir on a deposit invoice: no quantity field, the amount said in money; the whole line is sent', async () => {
    const { user, router, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, [], true);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    const fixed = within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ });
    await waitFor(() => expect(fixed).toBeEnabled());
    await user.click(fixed);
    await user.type(within(dialog).getByRole('textbox', { name: 'Montant TTC' }), '3000');
    await user.click(within(dialog).getByRole('button', { name: "Créer la facture d'acompte" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\//));
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await user.click(await screen.findByRole('button', { name: 'Confirmer la facture' }));
    await user.click(await screen.findByRole('button', { name: 'Avoir' }));
    const avoir = await screen.findByRole('dialog', { name: 'Avoir' });
    expect(within(avoir).queryByRole('textbox')).toBeNull();
    // 1571: the amount this note takes (invoices.get creditLeftTtcCentimes), never a ceiling nor a quantity
    expect(avoir).toHaveTextContent('Remboursé par cet avoir : 3 000,00 DH TTC');
    expect(avoir).toHaveTextContent("Montant de l'avoir : 3 000,00 DH TTC");
    expect(avoir).not.toHaveTextContent(/Baissez|quantité/);
    await user.click(within(avoir).getByRole('button', { name: "Créer l'avoir" }));
    await waitFor(() => expect(calls('credit_notes.create')).toHaveLength(1));
    const sent = calls('credit_notes.create')[0]!.input as { lines: { qty: number }[] };
    expect(sent.lines).toEqual([expect.objectContaining({ qty: 1 })]);
    // a long flow (deposit, post, Avoir): more room than the default under a loaded machine
  }, 60_000);

  it('Arabic terms: Net à payer = الصافي للأداء, as the PDF; the total before deposits is Total TTC (glossary)', () => {
    expect(ar.factureForm.totals.net).toBe('الصافي للأداء');
    expect(ar.factureForm.totals.gross).toBe('المجموع مع الضريبة');
    expect(ar.invoiceDialog.deposit.amountLabel).toBe('المبلغ مع الضريبة');
    expect(ar.factureForm.restoredTitle).toBe('التسبيقات المسترجعة');
    expect(JSON.stringify(ar)).not.toContain('الصافي المستحق');
    // 1571: a short label for the largest deposit
    expect(fr.invoiceDialog.deposit.room).toBe('Acompte maximum :');
    expect(ar.invoiceDialog.deposit.room).toBe('الحد الأقصى للتسبيق:');
    expect('locked' in fr.invoiceDialog.deposit.why).toBe(false);
  });
});

describe('polish: gross rows, Net à rembourser', () => {
  /** A header of ordinary lines minus deductions per rate, as the server stores it. */
  const withDeductions = (rates: { bp: number; ht: number; vat: number; dHt: number; dVat: number }[]) => {
    const r = finalWithDeduction();
    const ht = rates.reduce((n, x) => n + x.ht + x.dHt, 0);
    const vat = rates.reduce((n, x) => n + x.vat + x.dVat, 0);
    const dHt = rates.reduce((n, x) => n + x.dHt, 0);
    const dVat = rates.reduce((n, x) => n + x.dVat, 0);
    return {
      ...r,
      htCentimes: ht,
      vatCentimes: vat,
      ttcCentimes: ht + vat,
      deductions: [{ ...r.deductions![0]!, htCentimes: dHt, vatCentimes: dVat, ttcCentimes: dHt + dVat, vatBreakdown: rates.map((x) => ({ vatRateBp: x.bp, htCentimes: x.dHt, vatCentimes: x.dVat })) }],
    };
  };

  it('gross - deductions = the stored header, 1 rate and 3 rates (integers, no re-rounding)', () => {
    for (const rates of [
      [{ bp: 2000, ht: 1420000, vat: 284000, dHt: -426000, dVat: -85200 }],
      [
        { bp: 700, ht: 100001, vat: 7000, dHt: -30000, dVat: -2100 },
        { bp: 1000, ht: 333333, vat: 33333, dHt: -99999, dVat: -10000 },
        { bp: 2000, ht: 77777, vat: 15555, dHt: -23333, dVat: -4667 },
      ],
    ]) {
      const r = withDeductions(rates);
      const g = grossOf(r, r.deductions);
      const d = r.deductions[0]!;
      expect(g.htCentimes + d.htCentimes).toBe(r.htCentimes);
      expect(g.vatCentimes + d.vatCentimes).toBe(r.vatCentimes);
      expect(g.ttcCentimes + d.ttcCentimes).toBe(r.ttcCentimes);
      expect(g.htCentimes).toBe(rates.reduce((n, x) => n + x.ht, 0));
      expect(g.vatCentimes).toBe(rates.reduce((n, x) => n + x.vat, 0));
      for (const v of Object.values(g)) expect(Number.isInteger(v)).toBe(true);
    }
  });

  it('a credit note giving deposits back, or on a deposit invoice, ends on Net à rembourser; an ordinary one does not', () => {
    const r = finalWithDeduction();
    const restoring = { ...r, kind: 'credit_note' as const };
    expect(invoiceTotals(restoring).at(-1)).toMatchObject({ labelKey: 'ventes:factureForm.totals.netRefund', big: true });
    const base = demoInvoice('posted', demoOrder('invoiced'));
    const onDeposit = { ...base, kind: 'credit_note' as const, corrects: { invoiceId: base.id, displayNumber: 'FA-2026-0010', invoiceDate: '2026-11-17', isDeposit: true }, payments: [], openCentimes: null };
    expect(invoiceTotals(onDeposit).map((x) => x.labelKey)).toContain('ventes:factureForm.totals.netRefund');
    const ordinary = { ...onDeposit, corrects: { ...onDeposit.corrects, isDeposit: false } };
    expect(invoiceTotals(ordinary).map((x) => x.labelKey)).not.toContain('ventes:factureForm.totals.netRefund');
    expect(invoiceTotals(r).map((x) => x.labelKey)).toContain('ventes:factureForm.totals.net');
    expect(ar.factureForm.totals.netRefund).toBe('الصافي للاسترداد');
  });

  it('Arabic deduction headers are words, not bare HT / TVA / TTC', () => {
    expect([ar.factureForm.deductionsHt, ar.factureForm.deductionsVat, ar.factureForm.deductionsTtc]).toEqual(['المبلغ (HT)', 'الضريبة', 'المبلغ مع الضريبة']);
  });
});
