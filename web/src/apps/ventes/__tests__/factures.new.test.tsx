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
  editableInvoice,
  NewInvoiceWrite,
  planNewInvoice,
  typedLinesOf,
  updateInput,
  type TypedLine,
} from '../factures.draft';
import { demoInvoice, FORM_INVOICES, invoicingServer } from '../factures.fixtures';
import { salesServer } from '../fixtures';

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
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line(), line({ itemId: ITEM, description: '  ', qty: '1,2345', unitId: 'u1', price: '0', vatRateBp: '0' })])).toEqual({
      input: {
        customerId: CUSTOMER.id,
        salesOrderId: null,
        invoiceDate: null,
        dueDate: null,
        lines: [
          { description: 'Pose sur chantier', qty: 2, unitPriceCentimes: 125050, vatRateBp: 2000 },
          // an item line without a description takes the item's name (the database); 3 decimals as kept
          { itemId: ITEM, unitId: 'u1', qty: 1.235, unitPriceCentimes: 0, vatRateBp: 0 },
        ],
      },
    });
    // a free-form draft never names an order line, whatever the typed line carries
    const p = planNewInvoice(CUSTOMER.id, NO_DATES, [line({ salesOrderLineId: 'x' })]);
    expect('input' in p && p.input.lines[0]).not.toHaveProperty('salesOrderLineId');
  });

  it('says why nothing is sent: customer, lines, description, quantity, price, rate, dates', () => {
    expect(planNewInvoice(null, NO_DATES, [line()])).toEqual({ error: 'customer' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [])).toEqual({ error: 'noLines' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, Array.from({ length: 201 }, () => line()))).toEqual({ error: 'tooMany' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ description: ' ' })])).toEqual({ error: 'description' });
    expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ description: 'x'.repeat(301) })])).toEqual({ error: 'description' });
    for (const qty of ['', 'abc', '0', '-1', '0,0004']) expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ qty })])).toEqual({ error: 'qty' });
    for (const price of ['', '12,345', '-5', 'douze']) expect(planNewInvoice(CUSTOMER.id, NO_DATES, [line({ price })])).toEqual({ error: 'price' });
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

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[] } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders);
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

  it('nothing is sent while a field is not valid; the reason is said', async () => {
    const { user, calls } = renderAt('/a/ventes/factures');
    const dialog = await openAndFill(user, { price: 'douze' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/Un prix unitaire manque/)).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'TVA, ligne 1' }), '');
    const price = within(dialog).getByRole('textbox', { name: 'Prix unitaire, ligne 1' });
    await user.clear(price);
    await user.type(price, '10');
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText('Choisissez le taux de TVA de chaque ligne.')).toBeInTheDocument();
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

  it('invalid_event: the button is blocked (a draft may exist under this id), the person is told to check the list', async () => {
    const { user, calls } = renderAt('/a/ventes/factures', { first: [failure(invoicesCreate, 400, 'invalid_event')] });
    const dialog = await openAndFill(user);
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' }));
    expect(await within(dialog).findByText(/une facture a peut-être déjà été créée/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Créer la facture brouillon' })).toBeDisabled();
    expect(calls(invoicesCreate.name)).toHaveLength(1);
  });
});

describe('editing a draft invoice (invoices.update)', () => {
  const save = () => screen.getByRole('button', { name: 'Enregistrer manuellement' });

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
