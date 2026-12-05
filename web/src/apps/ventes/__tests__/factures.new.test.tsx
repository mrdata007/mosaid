// N2 (REVIEW STOP: money): a free-form draft invoice ("Nouveau" on Factures clients, invoices.create) and the edit of a
// DRAFT invoice from its form (invoices.update). The pure parts (what is sent, the refusals, the event id) are tested
// alone; the dialog and the form against the invented server: one event id survives a lost answer (same body), a
// refusal that wrote nothing renews it, nothing is sent while a field is invalid, a posted invoice stays read-only.
import { invoicesCreate, invoicesUpdate, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { moneyInput, qtyInput } from '../../../views/form/parse';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoCustomers } from '../clients.fixtures';
import { demoOrder, ordersServer, ordersState } from '../commandes.fixtures';
import {
  CREATE_NOTHING_WRITTEN,
  createRefusalOf,
  createRetryable,
  descriptionAfterItemChange,
  editableInvoice,
  NewInvoiceWrite,
  planNewInvoice,
  textChanged,
  typedLinesOf,
  updateInput,
  type TypedLine,
} from '../factures.draft';
import { demoInvoice, FORM_INVOICES, invoicingServer } from '../factures.fixtures';
import { FACTURE_FORM, type InvoiceLine } from '../factures.form';
import { DEMO_ITEMS, salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL = ['sales.view', 'sales.manage', 'sales.post'];
const CUSTOMER = demoCustomers()[0]!;
const ITEM = '00000000-0000-4000-8000-000000000301';
const line = (patch: Partial<TypedLine> = {}): TypedLine => ({ itemId: null, description: 'Pose sur chantier', qty: '2', unitId: null, price: '1 250,50', vatRateBp: '2000', ...patch });
const NO_DATES = { invoiceDate: null, dueDate: null };

describe('free-form draft: the request (pure)', () => {
  it('a typed line -> the op line: amounts only parsed, the item and unit left out when not chosen, no order', () => {
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line(), line({ itemId: ITEM, description: '  ', qty: '1,234', unitId: 'u1', price: '0', vatRateBp: '0' })])).toEqual({
      input: {
        customerId: CUSTOMER.id,
        salesOrderId: null,
        invoiceDate: null,
        dueDate: null,
        lines: [
          { description: 'Pose sur chantier', qty: 2, unitPriceCentimes: 125050, vatRateBp: 2000 },
          // an item line without a description takes the item's name (the database); 3 decimals as typed
          { itemId: ITEM, unitId: 'u1', qty: 1.234, unitPriceCentimes: 0, vatRateBp: 0 },
        ],
      },
    });
    // a free-form draft never names an order line, whatever the typed line carries
    const p = planNewInvoice(CUSTOMER.id, NO_DATES, [line({ salesOrderLineId: 'x' })]);
    expect('input' in p && p.input.lines[0]).not.toHaveProperty('salesOrderLineId');
  });

  it('#350: Arabic-Indic numerals typed in an Arabic session make the same request as 2 and 12,50', () => {
    const arabic = planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty: '\u0662', price: '\u0661\u0662\u066b\u0665\u0660' })]);
    const western = planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty: '2', price: '12,50' })]);
    expect(arabic).toEqual(western);
    expect('input' in arabic && arabic.input.lines).toEqual([{ description: 'Pose sur chantier', qty: 2, unitPriceCentimes: 1250, vatRateBp: 2000 }]);
    // Persian digits, the Arabic thousands mark and a mixed entry read the same way; an Arabic decimal with 3 digits is still refused
    const p = planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty: '\u06f1\u066b\u06f5', price: '\u0661\u066c\u0662\u0663\u0664\u066b\u0665' })]);
    expect('input' in p && p.input.lines[0]).toMatchObject({ qty: 1.5, unitPriceCentimes: 123450 });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ price: '\u0661\u0662\u066b\u0665\u0660\u0660' })])).toEqual({ error: 'price' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty: '\u0660' })])).toEqual({ error: 'qty' });
  });

  it('says why nothing is sent: customer, lines, description, quantity, price, rate, dates', () => {
    expect(planNewInvoice(null, NO_DATES, [line()])).toEqual({ error: 'customer' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [])).toEqual({ error: 'noLines' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, Array.from({ length: 201 }, () => line()))).toEqual({ error: 'tooMany' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ description: ' ' })])).toEqual({ error: 'description' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ description: 'x'.repeat(301) })])).toEqual({ error: 'description' });
    // a 4th decimal is refused, never rounded; above the contract's bound too
    for (const qty of ['', 'abc', '0', '-1', '0,0004', '1,2345', '100000000000']) expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty })])).toEqual({ error: 'qty' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty: '99 999 999 999' })])).toHaveProperty('input');
    for (const price of ['', '12,345', '-5', 'douze']) expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ price })])).toEqual({ error: 'price' });
    // a lone dot then 3 digits is ambiguous (12,50 or 12 500?): a comma is asked for; other forms are read as before
    for (const price of ['12.500', '1.234', ' 1.234 DH']) expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ price })])).toEqual({ error: 'priceDot' });
    for (const [price, cents] of [['12.50', 1250], ['1.234.567', 123456700], ['1 234,50', 123450], ['12500', 1250000]] as const) {
      const p = planNewInvoice(CUSTOMER.id, NO_DATES, [line({ price })]);
      expect('input' in p && p.input.lines[0]!.unitPriceCentimes).toBe(cents);
    }
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ vatRateBp: null })])).toEqual({ error: 'vat' });
    expect(planNewInvoice(CUSTOMER.id, { invoiceDate: '2026-11-20', dueDate: '2026-11-19' }, [line()])).toEqual({ error: 'dates' });
    expect(planNewInvoice(CUSTOMER.id, { invoiceDate: '2026-11-20', dueDate: '2026-11-20' }, [line()])).toHaveProperty('input');
  });

  it('refusals: only those certain to have written nothing renew the id; a lost answer is asked again', () => {
    expect(createRefusalOf(new ApiFailure(0, 'network'))).toBe('network');
    expect(createRefusalOf(new ApiFailure(503, 'internal'))).toBe('network');
    expect(createRefusalOf(new ApiFailure(403, 'forbidden_role'))).toBe('forbidden');
    expect(createRefusalOf(new ApiFailure(400, 'invalid_rate'))).toBe('invalid_rate');
    expect(createRefusalOf(new ApiFailure(200, 'bad_answer'))).toBe('other');
    expect(createRefusalOf(new Error('boom'))).toBe('other');
    for (const r of ['network', 'other', 'invalid_event'] as const) expect(CREATE_NOTHING_WRITTEN).not.toContain(r);
    expect(createRetryable('network')).toBe(true);
    expect(createRetryable('other')).toBe(true);
    expect(createRetryable('invalid_event')).toBe(false);
    expect(createRetryable('invalid_rate')).toBe(false);
  });
});

describe('item changed, text changed (pure)', () => {
  it("another item: the old item's name goes, a typed description stays and is said", () => {
    expect(descriptionAfterItemChange('Table en noyer', 'Table en noyer')).toEqual({ description: '', kept: false });
    expect(descriptionAfterItemChange(' Table en noyer ', 'Table en noyer')).toEqual({ description: '', kept: false });
    expect(descriptionAfterItemChange('', 'Table en noyer')).toEqual({ description: '', kept: false });
    expect(descriptionAfterItemChange('Table sur mesure', 'Table en noyer')).toEqual({ description: 'Table sur mesure', kept: true });
    expect(descriptionAfterItemChange('Table en noyer', null)).toEqual({ description: 'Table en noyer', kept: true });
  });

  it('a description or a rate changed, or a line added / removed -> the Checker may be needed again; a quantity or price alone -> no', () => {
    const before = [line(), line({ description: 'Autre' })];
    expect(textChanged(before, [line({ qty: '5', price: '9' }), line({ description: 'Autre' })])).toBe(false);
    expect(textChanged(before, [line({ description: 'Pose' }), line({ description: 'Autre' })])).toBe(true);
    expect(textChanged(before, [line({ vatRateBp: '1400' }), line({ description: 'Autre' })])).toBe(true);
    expect(textChanged(before, [line()])).toBe(true);
    // an item line emptied: the database writes the item's name again; no claim when that name is the old text
    const itemLine = line({ itemId: ITEM, description: 'Table en noyer' });
    const names = (id: string) => (id === ITEM ? 'Table en noyer' : undefined);
    expect(textChanged([itemLine], [{ ...itemLine, description: '' }], names)).toBe(false);
    expect(textChanged([itemLine], [{ ...itemLine, description: '' }])).toBe(true);
    expect(textChanged([line({ itemId: ITEM, description: 'Table sur mesure' })], [{ ...itemLine, description: '' }], names)).toBe(true);
  });

  it('the form says a kept description in a visible line under the table, naming the lines', () => {
    const LineDetails = FACTURE_FORM.lines!.extra!;
    const view = { editable: false, onChange: () => {} };
    const l = (n: number, kept: boolean): InvoiceLine => ({ key: `k${n}`, item: null, description: 'x', qty: '1', unitId: null, price: '1', vatRateBp: '2000', ht: null, salesOrderLineId: null, deliveryNoteLineId: null, descriptionKept: kept });
    const draft = { customer: null, invoiceDate: null, dueDate: null, lines: [l(1, false), l(2, true), l(3, true)] };
    const { unmount } = render(<LineDetails {...view} draft={draft} />);
    expect(screen.getByRole('note')).toHaveTextContent("Lignes 2, 3 : l'article a changé mais le libellé tapé est resté.");
    unmount();
    const { container } = render(<LineDetails {...view} draft={{ ...draft, lines: [l(1, false)] }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('the form: picking another item on a line clears the old name, keeps a typed description with its mark', () => {
    const col = FACTURE_FORM.lines!.columns.find((c) => c.id === 'product')!;
    const base: InvoiceLine = { key: 'n1', item: { value: DEMO_ITEMS[0]!.id, label: DEMO_ITEMS[0]!.name }, description: DEMO_ITEMS[0]!.name, qty: '1', unitId: null, price: '10', vatRateBp: '2000', ht: 1000, salesOrderLineId: null, deliveryNoteLineId: null };
    const other = { value: DEMO_ITEMS[1]!.id, label: DEMO_ITEMS[1]!.name };
    expect(col.set!(base, other)).toMatchObject({ item: other, description: '', descriptionKept: false, ht: null, unitId: null });
    expect(col.set!({ ...base, description: 'Table sur mesure' }, other)).toMatchObject({ description: 'Table sur mesure', descriptionKept: true });
    // a line made from an order keeps its item: the cell is read-only there
    expect(col.readOnlyFor!({ ...base, salesOrderLineId: 'x' })).toBe(true);
  });
});

describe('NewInvoiceWrite: one event id per dialog', () => {
  const made = ['00000000-0000-4000-8000-00000000e001', '00000000-0000-4000-8000-00000000e002', '00000000-0000-4000-8000-00000000e003'];
  const ids = () => {
    let n = 0;
    return () => made[n++]!;
  };
  const sends = (t: ReturnType<typeof fixtureTransport>) => t.calls.filter((c) => c.name === invoicesCreate.name).map((c) => c.input as { clientEventId: string; lines: { qty: number }[] });
  const server = () => invoicingServer(ordersState());

  it('a lost answer keeps the id and the body (a changed field is not sent); the server answers the same draft', async () => {
    const t = fixtureTransport([failure(invoicesCreate, 503, 'internal'), ...server().entries]);
    const w = new NewInvoiceWrite(ids());
    const first = await w.send(createClient(t), () => planNewInvoice(CUSTOMER.id, NO_DATES, [line()]));
    expect(first).toEqual({ refusal: 'network' });
    expect(w.fixed).toBe(true);
    // the person typed another quantity meanwhile: the fixed body goes out again, not the new one
    const again = await w.send(createClient(t), () => planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty: '9' })]));
    expect(again).toHaveProperty('id');
    const [a, b] = sends(t);
    expect(b).toEqual(a);
    expect(a!.clientEventId).toBe(made[0]);
    expect(b!.lines[0]!.qty).toBe(2);
  });

  it('a refusal that wrote nothing frees the body and makes a new id', async () => {
    const t = fixtureTransport([failure(invoicesCreate, 400, 'invalid_rate'), ...server().entries]);
    const w = new NewInvoiceWrite(ids());
    expect(await w.send(createClient(t), () => planNewInvoice(CUSTOMER.id, NO_DATES, [line({ vatRateBp: '700' })]))).toEqual({ refusal: 'invalid_rate' });
    expect(w.fixed).toBe(false);
    expect(await w.send(createClient(t), () => planNewInvoice(CUSTOMER.id, NO_DATES, [line()]))).toHaveProperty('id');
    const [a, b] = sends(t);
    expect([a!.clientEventId, b!.clientEventId]).toEqual([made[0], made[1]]);
    expect(b).not.toEqual(a);
  });

  it('invalid_event keeps the id and the body (it may already be written)', async () => {
    const t = fixtureTransport([failure(invoicesCreate, 400, 'invalid_event')]);
    const w = new NewInvoiceWrite(ids());
    expect(await w.send(createClient(t), () => planNewInvoice(CUSTOMER.id, NO_DATES, [line()]))).toEqual({ refusal: 'invalid_event' });
    expect(w.fixed).toBe(true);
    expect(w.eventId).toBe(made[0]);
  });

  it('an invalid field sends nothing and keeps the id', async () => {
    const t = fixtureTransport(server().entries);
    const w = new NewInvoiceWrite(ids());
    expect(await w.send(createClient(t), () => planNewInvoice(CUSTOMER.id, NO_DATES, [line({ price: 'abc' })]))).toEqual({ problem: 'price' });
    expect(sends(t)).toHaveLength(0);
    expect(w.fixed).toBe(false);
    expect(w.eventId).toBe(made[0]);
  });
});

describe('invoices.update: what changed only (pure)', () => {
  const rec = demoInvoice('draft', demoOrder('invoiced'));
  const before = typedLinesOf(rec, { qty: qtyInput, price: moneyInput });
  const draft = { invoiceDate: rec.invoiceDate, dueDate: rec.dueDate, lines: before };

  it('nothing changed -> the invoice id alone; a date -> that key only, never the lines', () => {
    expect(updateInput(rec, draft, before)).toEqual({ input: { invoiceId: rec.id } });
    expect(updateInput(rec, { ...draft, dueDate: '2026-12-31' }, before)).toEqual({ input: { invoiceId: rec.id, dueDate: '2026-12-31' } });
  });

  it('a line changed -> every line, the order lines named as invoices.get gave them, prices exactly as saved', () => {
    const lines = [{ ...before[0]!, qty: '1' }, before[1]!];
    const r = updateInput(rec, { ...draft, lines }, before);
    expect(r).toEqual({
      input: {
        invoiceId: rec.id,
        lines: rec.lines.map((l, i) => ({
          ...(l.itemId ? { itemId: l.itemId } : {}),
          description: l.description,
          ...(l.unitId ? { unitId: l.unitId } : {}),
          qty: i === 0 ? 1 : Number(l.qty),
          unitPriceCentimes: l.unitPriceCentimes,
          vatRateBp: l.vatRateBp,
          salesOrderLineId: l.salesOrderLineId,
        })),
      },
    });
  });

  it('refuses dates the wrong way round and a line that is not valid', () => {
    expect(updateInput(rec, { ...draft, invoiceDate: '2026-12-01', dueDate: '2026-11-01' }, before)).toEqual({ error: 'dates' });
    expect(updateInput(rec, { ...draft, lines: [{ ...before[0]!, price: 'abc' }] }, before)).toEqual({ error: 'price' });
    expect(updateInput(rec, { ...draft, lines: [] }, before)).toEqual({ error: 'noLines' });
  });

  it('only a draft invoice is editable', () => {
    expect(editableInvoice(rec)).toBe(true);
    expect(editableInvoice({ kind: 'invoice', status: 'posted' })).toBe(false);
    expect(editableInvoice({ kind: 'invoice', status: 'cancelled' })).toBe(false);
    expect(editableInvoice({ kind: 'credit_note', status: 'draft' })).toBe(false);
    expect(editableInvoice(null)).toBe(false);
  });
});

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; prepare?: (inv: ReturnType<typeof invoicingServer>) => void } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders);
  opts.prepare?.(inv);
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? ALL), ...(opts.first ?? []), ...companyServer(), ...ordersServer(undefined, orders), ...inv.entries, ...salesServer().entries, ...chatterServer().entries],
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
  return { router, inv, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>) };
}

/** Nouveau -> the dialog with the customer picked and one line typed (description, quantity, price, rate). */
async function openAndFill(user: ReturnType<typeof userEvent.setup>, l: { qty?: string; price?: string } = {}) {
  await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
  const dialog = await screen.findByRole('dialog', { name: 'Nouvelle facture' });
  await user.type(within(dialog).getByRole('searchbox', { name: 'Client' }), 'Atelier');
  await user.click(await within(dialog).findByRole('button', { name: CUSTOMER.name }));
  await user.type(within(dialog).getByRole('textbox', { name: 'Libellé, ligne 1' }), 'Pose sur chantier');
  const qty = within(dialog).getByRole('textbox', { name: 'Quantité, ligne 1' });
  await user.clear(qty);
  await user.type(qty, l.qty ?? '2');
  await user.type(within(dialog).getByRole('textbox', { name: 'Prix unitaire, ligne 1' }), l.price ?? '1250,50');
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'TVA, ligne 1' }), '2000');
  return dialog;
}

describe('Nouveau on Factures clients (dialog)', () => {
  it('needs sales.manage', async () => {
    renderAt('/a/ventes/factures', { permissions: ['sales.view'] });
    await screen.findAllByText('FA-2026-0012');
    expect(screen.queryByRole('button', { name: 'Nouveau' })).toBeNull();
  });

  it('makes one draft from the typed lines (no order, no amount computed) and opens it; never posts', async () => {
    const { user, router, calls } = renderAt('/a/ventes/factures');
    const dialog = await openAndFill(user);
    await user.dblClick(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    const sent = calls(invoicesCreate.name);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      customerId: CUSTOMER.id,
      salesOrderId: null,
      invoiceDate: null,
      dueDate: null,
      lines: [{ description: 'Pose sur chantier', qty: 2, unitPriceCentimes: 125050, vatRateBp: 2000 }],
    });
    expect(calls('invoices.post')).toHaveLength(0);
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    expect(screen.getByText(CUSTOMER.name)).toBeInTheDocument();
  });

  it('#350: Arabic-Indic numerals (quantity ٢, price ١٢٫٥٠) make the same draft as 2 and 12,50; totals 25.00 / 5.00 / 30.00', async () => {
    const { user, router, calls } = renderAt('/a/ventes/factures');
    const dialog = await openAndFill(user, { qty: '٢', price: '١٢٫٥٠' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    const sent = calls(invoicesCreate.name);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.lines).toEqual([{ description: 'Pose sur chantier', qty: 2, unitPriceCentimes: 1250, vatRateBp: 2000 }]);
    // 2 x 12.50 = 25.00 before VAT; 20 % = 5.00; 30.00 with VAT
    const lines = sent[0]!.lines as { qty: number; unitPriceCentimes: number; vatRateBp: number }[];
    const ht = lines.reduce((n, l) => n + l.qty * l.unitPriceCentimes, 0);
    const vat = lines.reduce((n, l) => n + (l.qty * l.unitPriceCentimes * l.vatRateBp) / 10000, 0);
    expect([ht, vat, ht + vat]).toEqual([2500, 500, 3000]);
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
  });

  it('nothing is sent while a field is not valid; the reason is said', async () => {
    const { user, calls } = renderAt('/a/ventes/factures');
    const dialog = await openAndFill(user, { price: 'douze' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    // FW1 (MOS-UX-008): the reason is said on its own line and field (it was one sentence for the whole dialog)
    expect(await within(dialog).findByText('Ligne 1 : prix manquant ou non valable (ex. 1 250,50).')).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'TVA, ligne 1' }), '');
    const price = within(dialog).getByRole('textbox', { name: 'Prix unitaire, ligne 1' });
    await user.clear(price);
    await user.type(price, '10');
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText('Ligne 1 : choisissez le taux de TVA.')).toBeInTheDocument();
    expect(calls(invoicesCreate.name)).toHaveLength(0);
    // the fields stay open: nothing went out
    expect(price).toBeEnabled();
  });

  it('a lost answer: the fields lock, Réessayer sends the same body with the same event id', async () => {
    const { user, router, calls } = renderAt('/a/ventes/factures', { first: [failure(invoicesCreate, 503, 'internal')] });
    const dialog = await openAndFill(user);
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/Pas de réponse du serveur/)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Quantité, ligne 1' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    const [a, b] = calls(invoicesCreate.name);
    expect(b).toEqual(a);
  });

  it('a refusal that wrote nothing: the fields open again and the next send has a new event id', async () => {
    const { user, calls } = renderAt('/a/ventes/factures', { first: [failure(invoicesCreate, 400, 'invalid_rate')] });
    const dialog = await openAndFill(user);
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/Un taux de TVA n'est plus actif/)).toBeInTheDocument();
    const qty = within(dialog).getByRole('textbox', { name: 'Quantité, ligne 1' });
    expect(qty).toBeEnabled();
    await user.clear(qty);
    await user.type(qty, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    await waitFor(() => expect(calls(invoicesCreate.name)).toHaveLength(2));
    const [a, b] = calls(invoicesCreate.name) as { clientEventId: string; lines: { qty: number }[] }[];
    expect(b!.clientEventId).not.toBe(a!.clientEventId);
    expect(b!.lines[0]!.qty).toBe(3);
  });

  it('invalid_event: the button is blocked (a draft may exist under this id); "Fermer et revoir la liste" closes and reads the list again', async () => {
    const { user, calls } = renderAt('/a/ventes/factures', { first: [failure(invoicesCreate, 400, 'invalid_event')] });
    const dialog = await openAndFill(user);
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/une facture a peut-être déjà été créée/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' })).toBeDisabled();
    expect(calls(invoicesCreate.name)).toHaveLength(1);
    const reads = calls('invoices.list').length;
    await user.click(within(dialog).getByRole('button', { name: 'Fermer et revoir la liste' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nouvelle facture' })).toBeNull());
    await waitFor(() => expect(calls('invoices.list').length).toBeGreaterThan(reads));
  });

  it('a refusal the dialog cannot settle (an unknown code): Réessayer with the same id, and a way out to the list', async () => {
    const { user, calls } = renderAt('/a/ventes/factures', { first: [failure(invoicesCreate, 409, 'quota_exceeded')] });
    const dialog = await openAndFill(user);
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/Réponse inattendue du serveur/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Réessayer' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Fermer et revoir la liste' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Annuler' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(calls(invoicesCreate.name)).toHaveLength(2));
    const [a, b] = calls(invoicesCreate.name);
    expect(b).toEqual(a);
  });

  it("another item on a line: the old item's name is cleared, a typed description stays and is said", async () => {
    const { user } = renderAt('/a/ventes/factures');
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle facture' });
    const item = within(dialog).getByRole('combobox', { name: 'Article, ligne 1' });
    const description = within(dialog).getByRole('textbox', { name: 'Libellé, ligne 1' });
    // GA-04: the item is found by typing (items.pick), not chosen in a list of the whole catalogue
    const pick = async (name: string) => {
      // the typed text replaces the shown name (never emptied: an emptied picker clears the item)
      await user.tripleClick(item);
      await user.keyboard(name.slice(0, 5));
      await user.click(await within(dialog).findByRole('option', { name }));
    };
    await pick(DEMO_ITEMS[0]!.name);
    expect(item).toHaveValue(DEMO_ITEMS[0]!.name);
    await user.type(description, DEMO_ITEMS[0]!.name);
    await pick(DEMO_ITEMS[1]!.name);
    expect(description).toHaveValue('');
    expect(within(dialog).queryByRole('note')).toBeNull();
    await user.type(description, 'Chaise sur mesure');
    await pick(DEMO_ITEMS[2]!.name);
    expect(description).toHaveValue('Chaise sur mesure');
    expect(within(dialog).getByRole('note')).toHaveTextContent("L'article a changé mais le libellé tapé est resté");
  });

  it('a price typed with a dot then 3 digits ("12.500") asks for a comma; nothing is sent', async () => {
    const { user, calls } = renderAt('/a/ventes/factures');
    const dialog = await openAndFill(user, { price: '12.500' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/tapez une virgule pour les centimes/)).toBeInTheDocument();
    expect(calls(invoicesCreate.name)).toHaveLength(0);
  });

  it('a quantity with 4 decimals is refused, not rounded', async () => {
    const { user, calls } = renderAt('/a/ventes/factures');
    const dialog = await openAndFill(user, { qty: '1,2345' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/3 décimales au plus/)).toBeInTheDocument();
    expect(calls(invoicesCreate.name)).toHaveLength(0);
  });
});

describe('editing a draft invoice (invoices.update)', () => {
  const save = () => screen.getByRole('button', { name: 'Enregistrer' });

  it('a draft: a quantity changed -> every line sent with its order line, the server HT shown after the save', async () => {
    const { user, calls, inv } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '1');
    // an edited line shows no HT until saved
    expect(screen.getAllByText('—').length).toBeGreaterThan(0);
    await user.click(save());
    await waitFor(() => expect(calls(invoicesUpdate.name)).toHaveLength(1));
    const sent = calls(invoicesUpdate.name)[0] as { invoiceId: string; lines: { qty: number; salesOrderLineId?: string }[] };
    const rec = demoInvoice('draft', demoOrder('invoiced'));
    expect(sent.invoiceId).toBe(FORM_INVOICES.draft);
    expect(sent).not.toHaveProperty('invoiceDate');
    expect(sent.lines.map((l) => [l.qty, l.salesOrderLineId])).toEqual(rec.lines.map((l, i) => [i === 0 ? 1 : Number(l.qty), l.salesOrderLineId]));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(inv.invoices.get(FORM_INVOICES.draft)!.lines[0]!.qty).toBe('1.000');
  });

  it('nothing sent while a line is not valid', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    const price = await screen.findByRole('textbox', { name: 'Prix 1' });
    await user.clear(price);
    await user.type(price, 'abc');
    await user.click(save());
    expect(await screen.findByText('Montant invalide (ex. 1 234,50)')).toBeInTheDocument();
    expect(calls(invoicesUpdate.name)).toHaveLength(0);
  });

  it('a refusal is said in plain French (over_invoiced), nothing else changes', async () => {
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { first: [failure(invoicesUpdate, 400, 'over_invoiced')] });
    const qty = await screen.findByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '50');
    await user.click(save());
    expect(await screen.findByText(/Une ligne dépasse ce qui reste à facturer sur la commande/)).toBeInTheDocument();
  });

  it('a description changed: saved, and a line says the Checker may be needed again', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    const description = await screen.findByRole('textbox', { name: 'Libellé 1' });
    await user.type(description, ' (noyer massif)');
    await user.click(save());
    await waitFor(() => expect(calls(invoicesUpdate.name)).toHaveLength(1));
    expect(await screen.findByText(/le Vérificateur devra peut-être approuver la facture à nouveau/)).toBeInTheDocument();
  });

  it("an item line's description emptied (the item's name comes back): saved without the Checker line", async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    await screen.findByText('Table en noyer', { selector: 'td[data-col="product"] span' });
    const description = screen.getByRole('textbox', { name: 'Libellé 1' });
    expect(description).toHaveValue('Table en noyer');
    await user.clear(description);
    await user.click(save());
    await waitFor(() => expect(calls(invoicesUpdate.name)).toHaveLength(1));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(screen.queryByText(/le Vérificateur devra peut-être/)).toBeNull();
  });

  it('a draft made from delivery notes: no line added or removed, its lines read-only; a date still saves without lines', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, {
      prepare: (inv) => {
        const d = inv.invoices.get(FORM_INVOICES.draft)!;
        inv.invoices.set(d.id, { ...d, lines: d.lines.map((l, i) => ({ ...l, deliveryNoteLineId: `00000000-0000-4000-8003-00000000000${i + 1}` })) });
      },
    });
    await screen.findByRole('heading', { level: 1, name: 'Brouillon' });
    const due = await screen.findByRole('textbox', { name: "Date d'échéance" });
    expect(screen.queryByRole('button', { name: 'Ajouter une ligne' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Supprimer la ligne/ })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Quantité 1' })).toBeNull();
    await user.type(due, '31/12/2026{Enter}');
    await user.click(save());
    await waitFor(() => expect(calls(invoicesUpdate.name)).toEqual([{ invoiceId: FORM_INVOICES.draft, dueDate: '2026-12-31' }]));
  });

  it('a price typed "12.500" in the form is refused before anything is sent, with its mark', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    const price = await screen.findByRole('textbox', { name: 'Prix 1' });
    await user.clear(price);
    await user.type(price, '12.500');
    expect(price.closest('td')).toHaveAttribute('title', expect.stringMatching(/tapez une virgule pour les centimes/));
    await user.click(save());
    expect(await screen.findByText('Montant invalide (ex. 1 234,50)')).toBeInTheDocument();
    expect(calls(invoicesUpdate.name)).toHaveLength(0);
  });

  it('a posted invoice and a draft without sales.manage stay read-only', async () => {
    renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`);
    await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' });
    expect(screen.queryByRole('textbox', { name: 'Quantité 1' })).toBeNull();
    document.body.innerHTML = '';
    renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { permissions: ['sales.view', 'sales.post'] });
    await screen.findByRole('heading', { level: 1, name: 'Brouillon' });
    expect(screen.queryByRole('textbox', { name: 'Quantité 1' })).toBeNull();
  });
});
