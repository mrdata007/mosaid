// W4 Achats: the app tile and menus by right, the RFQ list with its KPI header, the order form by state
// (Confirmer la commande / Annuler / Verrouiller, one event id per write by the money rule), "Recevoir les
// produits" (partial receipt: draft + post), the receipt form, the purchase history, and the aggregate's
// totals equal to the list's for the same filters.
import { purchaseOrdersAggregate, purchaseOrdersList, purchaseOrdersSend, receiptsDraft, receiptsPost, mePermissions, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { comptaServer } from '../../comptabilite/fixtures';
import { companyServer } from '../../fixtures';
import { ACHATS, firstAction, visibleApps, visibleMenu } from '../../registry';
import { salesServer } from '../../ventes/fixtures';
import { productsServer } from '../../ventes/produits.fixtures';
import { poActions, poDraft, poLinesInput, poSmartButtons, poStep, validatePo, type PurchaseOrder } from '../commandes.form';
import { withEvent } from '../events';
import { achatsServer, FORM_POS } from '../fixtures';
import { receiveInput } from '../receptions';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const BUYER = ['partners.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view'];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[] } = {}) {
  const achats = achatsServer();
  const sales = salesServer();
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? BUYER), ...companyServer(), ...achats.entries, ...comptaServer().entries, ...sales.entries.filter((e) => e.op.name !== 'stock.items'), ...productsServer().entries.filter((e) => e.op.name !== 'items.list'), ...chatterServer().entries],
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
  return { router, achats, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const po = (n: keyof typeof FORM_POS): PurchaseOrder => achatsServer().pos.get(FORM_POS[n])!;

describe('Achats app by right', () => {
  it('the tile needs purchases.view; Demandes de prix is the first screen; stubs only in the replica build', () => {
    expect(visibleApps([ACHATS], new Set(['sales.view', 'partners.view']))).toEqual([]);
    expect(visibleApps([ACHATS], new Set(['purchases.view']))).toHaveLength(1);
    expect(firstAction(ACHATS, new Set(['purchases.view']))).toBe('demandes');
    const pilot = JSON.stringify(visibleMenu(ACHATS, new Set(BUYER)));
    expect(pilot).not.toContain('parametres');
    expect(pilot).not.toContain('listes-prix');
    expect(pilot).toContain('categories-udm');
    expect(JSON.stringify(visibleMenu(ACHATS, new Set(BUYER), true))).toContain('listes-prix');
    // Fournisseurs needs partners.view too
    expect(JSON.stringify(visibleMenu(ACHATS, new Set(['purchases.view'])))).not.toContain('"fournisseurs"');
  });
});

describe('order rules', () => {
  it('statusbar step and buttons by state (Déverrouiller / Marquer comme brouillon do not exist)', () => {
    expect(poStep(po('draft'))).toBe('draft');
    expect(poStep(po('late'))).toBe('purchase');
    expect(poStep(po('closed'))).toBe('done');
    expect(poStep(po('cancelled'))).toBe('cancel');
    const live = (r: PurchaseOrder | null) => poActions(r).filter((a) => !a.stub).map((a) => a.id);
    expect(live(po('draft'))).toEqual(['confirm', 'cancel']);
    expect(live(po('late'))).toEqual(['receive', 'cancel', 'lock']);
    expect(live(po('toBill'))).toEqual(['cancel', 'lock']);
    expect(live(po('closed'))).toEqual([]);
    expect(live(po('cancelled'))).toEqual([]);
    expect(poActions(po('late')).find((a) => a.id === 'receive')!.primary).toBe(true);
  });

  it('smart buttons: Reçu N (draft receipt first), Factures fournisseurs N; none on a request without receipts', () => {
    expect(poSmartButtons(po('draft'))).toEqual([]);
    const partial = poSmartButtons(po('partial'));
    expect(partial.map((b) => [b.id, b.count])).toEqual([['receipts', 2]]);
    expect(partial[0]!.to).toMatch(/\/a\/achats\/receptions\/.*000000000005$/);
    expect(poSmartButtons(po('billed')).map((b) => b.id)).toEqual(['receipts', 'bills']);
    expect(poSmartButtons(po('late'))[0]).toMatchObject({ count: 0, inert: true });
  });

  it('lines: typed total and VAT, never computed; validation', () => {
    const d = poDraft(null, () => 'seed');
    expect(validatePo(d)).toEqual({ supplier: 'required', lines: 'noLines' });
    const line = { key: 'a', item: { value: 'i', label: 'Table' }, qty: '2,5', unitId: 'u', total: '1 200,00', vat: '200', received: null, billed: null };
    expect(validatePo({ ...d, supplier: { value: 's', label: 'S' }, lines: [line] })).toEqual({});
    expect(poLinesInput([line])).toEqual([{ itemId: 'i', unitId: 'u', qty: 2.5, lineTotalCentimes: 120_000, vatCentimes: 20_000 }]);
    expect(validatePo({ ...d, supplier: { value: 's', label: 'S' }, lines: [{ ...line, vat: '2 000' }] })).toEqual({ lines: 'invalidAmount' });
    expect(validatePo({ ...d, supplier: { value: 's', label: 'S' }, lines: [{ ...line, qty: '0' }] })).toEqual({ lines: 'invalidNumber' });
  });

  it('event ids: kept after a network failure or invalid_event, renewed after a refusal that wrote nothing, dropped after success', async () => {
    const seen: string[] = [];
    const run = (err?: ApiFailure) => withEvent('k1', async (id) => {
      seen.push(id);
      if (err) throw err;
      return 'ok';
    });
    await expect(run(new ApiFailure(0, 'network'))).rejects.toThrow();
    await expect(run(new ApiFailure(400, 'invalid_event'))).rejects.toThrow();
    await expect(run(new ApiFailure(409, 'invalid_transition'))).rejects.toThrow();
    await run();
    await run();
    expect(seen[0]).toBe(seen[1]);
    expect(seen[1]).toBe(seen[2]);
    expect(seen[3]).not.toBe(seen[2]);
    expect(seen[4]).not.toBe(seen[3]);
  });

  it('receive input: only quantities above 0, on their order line, base unit', () => {
    expect(receiveInput([{ poLineId: 'l1', itemId: 'i1', itemName: 'A', remaining: '6.000', qty: '2,5' }, { poLineId: 'l2', itemId: 'i2', itemName: 'B', remaining: '1.000', qty: '0' }])).toEqual([
      { itemId: 'i1', unitId: null, qty: 2.5, poLineId: 'l1', description: null, batchNumber: null, expiryDate: null },
    ]);
    expect(receiveInput([{ poLineId: 'l1', itemId: 'i1', itemName: 'A', remaining: '6.000', qty: 'deux' }])).toBeNull();
  });
});

describe('fixture server = one rule for list and aggregate', () => {
  it('aggregate totals equal the list totals for the same filters (no status = cancelled left out)', () => {
    const s = achatsServer({ extra: 30 });
    const call = <T,>(name: string, input: unknown) => (s.entries.find((e) => e.op.name === name)!.answer(input).body as { data: T }).data;
    const q = (filters: string[]): OpInput<typeof purchaseOrdersList> => ({ filters: filters as never, groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 500, groupKey: null });
    const list = call<{ totals: { count: number; ttcCentimes: number } }>(purchaseOrdersList.name, q(['sent', 'closed']));
    const agg = call<{ totals: { count: number; ttcCentimes: number } }>(purchaseOrdersAggregate.name, { rows: 'supplier', cols: null, filters: ['sent', 'closed'], search: null, dateFrom: null, dateTo: null });
    expect(agg.totals.count).toBe(list.totals.count);
    expect(agg.totals.ttcCentimes).toBe(list.totals.ttcCentimes);
    const all = call<{ totals: { count: number } }>(purchaseOrdersList.name, q([]));
    const aggAll = call<{ totals: { count: number } }>(purchaseOrdersAggregate.name, { rows: 'status', cols: null, filters: [], search: null, dateFrom: null, dateTo: null });
    expect(aggAll.totals.count).toBe(all.totals.count - 1);
  });
});

describe('screens', () => {
  it('Demandes de prix: KPI header from the server, a tile filters the list', async () => {
    const { user, router } = renderAt('/a/achats/demandes');
    const kpis = await screen.findByRole('region', { name: 'Tableau de bord des achats' });
    await waitFor(() => expect(within(kpis).getByRole('button', { name: /Toutes les demandes de prix · À envoyer : 1/ })).toBeInTheDocument());
    expect(within(kpis).getByRole('button', { name: /Toutes les demandes de prix · En retard : 1/ })).toBeInTheDocument();
    expect(kpis.querySelector('[data-kpi="lead"]')!.textContent).toContain('1,5 Jours');
    expect(await screen.findByRole('row', { name: /2026\/0041/ })).toBeInTheDocument();
    await user.click(within(kpis).getByRole('button', { name: /Toutes les demandes de prix · À envoyer/ }));
    await waitFor(() => expect(router.state.location.search).toBe('?f=draft'));
    await waitFor(() => expect(screen.queryByRole('row', { name: /2026\/0041/ })).toBeNull());
  });

  it('Bons de commande: confirmed orders only, no KPI header', async () => {
    renderAt('/a/achats/bons');
    expect(await screen.findByRole('row', { name: /2026\/0039/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Bois du Moyen Atlas.*Demande de prix/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Tableau de bord des achats' })).toBeNull();
  });

  it('Confirmer la commande: one send with an event id; the order shows "Bon de commande"', async () => {
    const { user, calls } = renderAt(`/a/achats/demandes/${FORM_POS.draft}`);
    await user.click(await screen.findByRole('button', { name: 'Confirmer la commande' }));
    await waitFor(() => expect(calls(purchaseOrdersSend.name)).toHaveLength(1));
    expect((calls(purchaseOrdersSend.name)[0]!.input as { clientEventId: string }).clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByRole('button', { name: 'Recevoir les produits' })).toBeInTheDocument();
  });

  it('a send refused as empty_document says it in plain words', async () => {
    const { user } = renderAt(`/a/achats/demandes/${FORM_POS.draft}`, { first: [failure(purchaseOrdersSend, 409, 'empty_document')] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer la commande' }));
    expect(await screen.findByText(/aucune ligne/)).toBeInTheDocument();
  });

  it('Recevoir les produits, partial: a draft then a posted receipt; the order becomes partly received', async () => {
    const { user, calls, achats } = renderAt(`/a/achats/bons/${FORM_POS.late}`);
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    const qty = await screen.findByRole('textbox', { name: /Quantité reçue Lampe en cuivre/ });
    expect(qty).toHaveValue('6');
    await user.clear(qty);
    await user.type(qty, '4');
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    const draft = calls(receiptsDraft.name)[0]!.input as OpInput<typeof receiptsDraft>;
    expect(draft.purchaseOrderId).toBe(FORM_POS.late);
    expect(draft.lines).toEqual([expect.objectContaining({ qty: 4, poLineId: achats.pos.get(FORM_POS.late)!.lines[0]!.poLineId })]);
    await waitFor(() => expect(achats.pos.get(FORM_POS.late)!.receiptStatus).toBe('partial'));
    expect(await screen.findByText('Réception validée : le stock est entré')).toBeInTheDocument();
  });

  it('a cancelled PIN on the post keeps the draft receipt and says so', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { first: [failure(receiptsPost, 403, 'forbidden')] });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    await user.click(await screen.findByRole('button', { name: 'Valider la réception' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/gardée en brouillon/);
    expect(calls(receiptsDraft.name)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Ouvrir la réception' })).toBeInTheDocument();
  });

  it('a buyer without purchases.post can only save the receipt as a draft', async () => {
    const { user } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { permissions: BUYER.filter((c) => c !== 'purchases.post') });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    expect(await screen.findByRole('button', { name: 'Enregistrer en brouillon' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider la réception' })).toBeNull();
  });

  it('the receipt form: Valider posts the draft (PIN op), the order link', async () => {
    const { user, calls } = renderAt('/a/achats/receptions/00000000-0000-4000-8032-000000000005');
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    expect(screen.getByRole('link', { name: /Bon de commande/ })).toHaveAttribute('href', `/a/achats/bons/${FORM_POS.partial}`);
  });

  it('a role without purchases.view (Ventes) never opens Achats', async () => {
    const { router } = renderAt('/a/achats/demandes', { permissions: ['sales.view', 'partners.view'] });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});
