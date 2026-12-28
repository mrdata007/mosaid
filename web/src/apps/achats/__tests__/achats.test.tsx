// W4 Achats: the app tile and menus by right, the RFQ list with its KPI header, the order form by state
// (Confirmer la commande / Annuler / Verrouiller, one event id per write by the money rule), "Recevoir les
// produits" (partial receipt: draft + post), the receipt form, the purchase history, and the aggregate's
// totals equal to the list's for the same filters. A3d: priced lines (unit price x qty, an older typed line read
// only), printed numbers, the activity clock, the waiting / late tiles, Créer une facture (bills.propose with the
// order), Référence fournisseur, the PDFs (purchase_order / rfq) and the receipts of one order.
import {
  billsPropose,
  itemsSave,
  suppliersCreate,
  unitsList,
  unitsSave,
  mePermissions,
  purchaseOrdersAggregate,
  purchaseOrdersCreate,
  purchaseOrdersKpis,
  purchaseOrdersList,
  purchaseOrdersRemaining,
  purchaseOrdersGet,
  purchaseOrdersSend,
  purchaseOrdersSetSupplierRef,
  purchaseOrdersUpdate,
  receiptsDraft,
  receiptsList,
  receiptsPost,
  receiptsUpdate,
  itemsList,
  locationsList,
  type OpInput,
} from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import arAchats from '../../../i18n/ar/achats.json';
import arViews from '../../../i18n/ar/views.json';
import frAchats from '../../../i18n/fr/achats.json';
import frViews from '../../../i18n/fr/views.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { comptaServer } from '../../comptabilite/fixtures';
import { companyServer } from '../../fixtures';
import { ACHATS, firstAction, visibleApps, visibleMenu } from '../../registry';
import { DEMO_ITEMS, DEMO_UNITS, salesServer } from '../../ventes/fixtures';
import { productsServer } from '../../ventes/produits.fixtures';
import { lineDescription, parsePoPrefill, PO_FORM, poActions, poDraft, poFromPrefill, poLinesInput, poSmartButtons, poStep, validatePo, type PoLineDraft, type PurchaseOrder } from '../commandes.form';
import { withEvent } from '../events';
import { billFromOrderInput } from '../facture';
import { achatsServer, FORM_POS } from '../fixtures';
import { TILE_FILTER } from '../kpis';
import { receiveInput, receiveLotProblem, receiveOverLines } from '../receptions';
import { overLineText } from '../../inventaire/receipt-lots';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const BUYER = ['partners.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view'];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; overrides?: FixtureEntry[]; routes?: RouteFixtures; state?: unknown } = {}) {
  const achats = achatsServer();
  const sales = salesServer();
  const transport = fixtureTransport(
    [...(opts.first ?? []), ...(opts.overrides ?? []), ...[fixture(mePermissions, opts.permissions ?? BUYER), ...companyServer(), ...achats.entries, ...comptaServer().entries, ...sales.entries.filter((e) => e.op.name !== 'stock.items'), ...productsServer().entries.filter((e) => e.op.name !== 'items.list'), ...chatterServer().entries].filter((entry) => !opts.overrides?.some((o) => o.op.name === entry.op.name))],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } }, ...opts.routes },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [opts.state === undefined ? path : { pathname: path, state: opts.state }] });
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

describe('supplier mail actions', () => {
  const url = 'POST /v1/purchases/send-document';
  const prepared = url + '/prepare';
  const success = { status: 200, body: { outboxId: '00000000-0000-4000-8000-000000000555', recorded: true } };
  it('a draft order changed since it was opened (1608): said in words, and the window does not send it a second time', async () => {
    const revision = 'a'.repeat(64);
    const r = po('draft');
    const { user, calls } = renderAt('/a/achats/demandes/' + r.id, {
      overrides: [fixture(purchaseOrdersGet, { ...r, revision })],
      routes: {
        [prepared]: { status: 200, body: { id: r.id, kind: 'rfq', displayNumber: null, supplierName: r.supplierName, supplierId: r.supplierId, supplierEmail: 'supplier@example.test', companyName: 'TEST', companyEmail: 'buyer@example.test', lastSentAt: null, canSave: true } },
        [url]: { status: 409, body: { code: 'draft_changed' } },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Envoyer par e-mail' }, { timeout: 10_000 }));
    await screen.findByLabelText('E-mail du fournisseur');
    await user.click(screen.getByRole('button', { name: 'Envoyer' }));
    expect(await screen.findByText("Ce brouillon a changé depuis que vous l'avez ouvert : vérifiez la dernière version avant de recommencer.")).toBeInTheDocument();
    expect(calls(url)[0]!.input).toMatchObject({ kind: 'rfq', id: r.id, expectedRevision: revision });
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeDisabled();
    expect(calls(url)).toHaveLength(1);
  });

  for (const state of ['draft', 'late'] as const) {
    const rfq = state === 'draft';
    const path = '/a/achats/' + (rfq ? 'demandes/' : 'bons/') + FORM_POS[state];
    const label = rfq ? 'Envoyer par e-mail' : 'Envoyer le bon de commande par e-mail';

    it(state + ' previews the supplier, Reply-To, editable message, language, PDF and sends once', async () => {
      const r = po(state);
      const kind = rfq ? 'rfq' : 'purchase_order';
      const facts = {
        id: r.id, kind, displayNumber: r.displayNumber, supplierName: r.supplierName, supplierId: r.supplierId,
        supplierEmail: rfq ? null : 'supplier@example.test', companyName: 'TEST', companyEmail: 'buyer@example.test',
        lastSentAt: null, canSave: true,
      };
      const { user, calls } = renderAt(path, { routes: { [prepared]: { status: 200, body: facts }, [url]: success } });
      await user.click(await screen.findByRole('button', { name: label }));
      const to = await screen.findByLabelText('E-mail du fournisseur');
      expect(to).toHaveValue(facts.supplierEmail ?? '');
      expect(calls(prepared)[0]!.input).toEqual({ id: r.id, kind });
      const preview = screen.getByTestId('send-preview');
      expect(preview).toHaveTextContent('TEST via Mosaid');
      expect(preview).toHaveTextContent('buyer@example.test');
      expect(preview).toHaveTextContent(rfq ? 'Demande-de-prix.pdf' : r.displayNumber + '.pdf');
      expect(calls(url)).toHaveLength(0);
      await user.clear(to);
      await user.click(screen.getByRole('button', { name: 'Envoyer' }));
      expect(screen.getByText("Cette adresse e-mail n'est pas valide. Corrigez-la.")).toBeVisible();
      expect(calls(url)).toHaveLength(0);
      await user.type(to, 'edited@example.test');
      if (rfq) await user.click(screen.getByLabelText('Enregistrer cette adresse sur la fiche fournisseur'));
      await user.click(screen.getByRole('button', { name: 'العربية' }));
      expect(preview).toHaveTextContent(rfq ? 'طلب عرض سعر' : 'أمر شراء');
      const message = screen.getByLabelText('Message');
      expect(message).toHaveAttribute('dir', 'rtl');
      expect(screen.getByTestId('send-preview-body')).toHaveTextContent(rfq ? 'آجال التسليم' : 'نرفق لكم أمر الشراء');
      await user.clear(message);
      await user.type(message, 'اختبار');
      expect(preview).toHaveTextContent('اختبار');
      await user.click(screen.getByRole('button', { name: 'Français' }));
      expect(screen.getByTestId('send-preview-body')).toHaveTextContent(rfq ? 'délais de livraison' : 'bon de commande');
      await user.click(screen.getByRole('button', { name: 'العربية' }));
      expect(message).toHaveValue('اختبار');
      await user.click(screen.getByRole('button', { name: 'Envoyer' }));
      await waitFor(() => expect(calls(url)).toHaveLength(1));
      expect(calls(url)[0]!.input).toEqual({
        id: r.id, kind, clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        language: 'ar', to: 'edited@example.test', message: 'اختبار', saveToSupplier: rfq,
      });
      expect(calls(purchaseOrdersSend.name)).toHaveLength(0);
    });

    it(state + ' hides the email action without purchases.manage', async () => {
      renderAt(path, { permissions: BUYER.filter((p) => p !== 'purchases.manage') });
      await screen.findByText(po(state).supplierName, {}, { timeout: 10_000 });
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    });
  }
});

describe('order rules', () => {
  it('statusbar step and buttons by state (Déverrouiller / Marquer comme brouillon do not exist)', () => {
    expect(poStep(po('draft'))).toBe('draft');
    expect(poStep({ ...po('draft'), rfqSentAt: '2026-12-16T12:00:00Z' })).toBe('sentRfq');
    expect(poActions(po('draft')).find((a) => a.id === 'email')).toMatchObject({ needs: ['purchases.manage'], primary: true, dialog: expect.anything() });
    expect(poActions(po('late')).find((a) => a.id === 'emailPo')).toMatchObject({ needs: ['purchases.manage'], dialog: expect.anything() });
    expect(poStep(po('late'))).toBe('purchase');
    expect(poStep(po('closed'))).toBe('done');
    expect(poStep(po('cancelled'))).toBe('cancel');
    const live = (r: PurchaseOrder | null) => poActions(r).filter((a) => !a.stub).map((a) => a.id);
    expect(live(po('draft'))).toEqual(['email', 'printRfq', 'confirm', 'preview', 'cancel']);
    expect(live(po('late'))).toEqual(['receive', 'emailPo', 'preview', 'cancel', 'lock']);
    // fully received, nothing billed: "Créer une facture" is the main button
    expect(live(po('toBill'))).toEqual(['emailPo', 'createBill', 'preview', 'cancel', 'lock']);
    expect(poActions(po('toBill')).find((a) => a.id === 'createBill')!.primary).toBe(true);
    // partly received and partly billable: Recevoir stays the main button
    expect(live(po('partial'))).toEqual(['receive', 'emailPo', 'createBill', 'preview', 'cancel', 'lock']);
    expect(poActions(po('partial')).find((a) => a.id === 'createBill')!.primary).toBe(false);
    expect(live(po('closed'))).toEqual(['preview']);
    expect(live(po('cancelled'))).toEqual(['preview']);
    expect(poActions(po('late')).find((a) => a.id === 'receive')!.primary).toBe(true);
    expect(poActions(po('draft')).find((a) => a.id === 'printRfq')!.pdf).toBe('rfq');
  });

  it('smart buttons: Reçu N opens the one receipt, or the receipts list of the order; Factures fournisseurs N', () => {
    expect(poSmartButtons(po('draft'))).toEqual([]);
    const partial = poSmartButtons(po('partial'));
    expect(partial.map((b) => [b.id, b.count])).toEqual([['receipts', 2]]);
    expect(partial[0]!.to).toBe(`/a/achats/receptions?po=${FORM_POS.partial}`);
    const billed = poSmartButtons(po('billed'));
    expect(billed.map((b) => b.id)).toEqual(['receipts', 'bills']);
    expect(billed[0]!.to).toMatch(/\/a\/achats\/receptions\/.*000000000003$/);
    expect(poSmartButtons(po('late'))[0]).toMatchObject({ count: 0, inert: true });
  });

  it('lines: unit price and VAT rate sent, never an amount; validation', () => {
    const d = poDraft(null, () => 'seed');
    expect(validatePo(d)).toEqual({ supplier: 'required', lines: 'noLines' });
    const line: PoLineDraft = { key: 'a', item: { value: 'i', label: 'Table' }, qty: '2,5', unitId: 'u', price: '1 200,00', vatRateBp: '2000', typed: null, savedHt: null, received: null, billed: null, over: null };
    const ok = { ...d, supplier: { value: 's', label: 'S' } };
    expect(validatePo({ ...ok, lines: [line] })).toEqual({});
    expect(poLinesInput([line])).toEqual([{ itemId: 'i', unitId: 'u', qty: 2.5, unitPriceCentimes: 120_000, vatRateBp: 2000 }]);
    expect(validatePo({ ...ok, lines: [{ ...line, price: 'cent' }] })).toEqual({ lines: 'invalidAmount' });
    expect(validatePo({ ...ok, lines: [{ ...line, price: '' }] })).toEqual({ lines: 'required' });
    // an empty line says what is missing
    expect(validatePo({ ...ok, lines: [{ ...line, item: null }] })).toEqual({ lines: 'chooseProduct' });
    expect(validatePo({ ...ok, lines: [{ ...line, vatRateBp: null }] })).toEqual({ lines: 'required' });
    expect(validatePo({ ...ok, lines: [{ ...line, qty: '0' }] })).toEqual({ lines: 'invalidNumber' });
  });

  it('a copy has its own event, no receipt or supplier reference, and no guessed legacy or converted price', () => {
    const r = po('draft');
    const ctx = { company: { lockConfirmedOrders: false, invoicingLive: false, pricesIncludeVat: r.pricesIncludeVat } };
    const copy = PO_FORM.duplicate!(r, poDraft(null, () => 'fresh'), ctx);
    expect(copy).toMatchObject({ seed: 'fresh', supplierRef: '', expectedDate: null, supplier: { value: r.supplierId } });
    expect(copy.lines[0]).toMatchObject({ price: '2000,00', received: null, billed: null, over: null, savedHt: null });
    expect(copy.lines[0]!.key).not.toBe(r.lines[0]!.poLineId);
    expect(copy.lines[1]).toMatchObject({ price: '', typed: null, vatRateBp: null });
    expect(validatePo(copy)).toEqual({ lines: 'required' });
    ctx.company.pricesIncludeVat = !r.pricesIncludeVat;
    expect(PO_FORM.duplicate!(r, poDraft(null), ctx).lines[0]!.price).toBe('');
  });

  it('only the draft gear can remove a purchase order', () => {
    expect(PO_FORM.gear!(po('draft')).find((a) => a.id === 'gear.delete')).toMatchObject({ destructive: true, needs: ['purchases.manage'] });
    const sent = PO_FORM.gear!({ ...po('draft'), status: 'sent' });
    expect(sent.some((a) => a.id === 'gear.delete')).toBe(false);
    expect(sent.find((a) => a.id === 'gear.duplicate')).toMatchObject({ needs: ['purchases.manage'], opens: 'duplicate' });
    expect(sent.find((a) => a.id === 'share')?.dialog).toBeDefined();
  });

  it('an older typed line: read only, a note, sent back as stored (TTC / VAT), its HT shown from the server', () => {
    const d = poDraft(po('draft'));
    const [priced, typed] = d.lines;
    expect(priced).toMatchObject({ price: '2000,00', vatRateBp: '2000', typed: null, savedHt: 800_000 });
    expect(typed).toMatchObject({ price: '', vatRateBp: null, typed: { lineTotalCentimes: 288_000, vatCentimes: 48_000 }, savedHt: 240_000 });
    expect(PO_FORM.lines!.lineReadOnly!(typed!)).toBe(true);
    expect(PO_FORM.lines!.lineReadOnly!(priced!)).toBe(false);
    expect(lineDescription(typed!)).toMatch(/ancienne ligne/i);
    expect(validatePo(d)).toEqual({});
    expect(poLinesInput(d.lines)[1]).toEqual({ itemId: typed!.item!.value, unitId: typed!.unitId, qty: 12, lineTotalCentimes: 288_000, vatCentimes: 48_000 });
  });

  it('Créer une facture input: the order and its supplier, no line and no amount (the database makes them)', () => {
    const r = po('toBill');
    expect(billFromOrderInput(r, 'e1')).toEqual({
      clientEventId: 'e1',
      purchaseOrderId: r.id,
      fileId: null,
      kind: 'invoice',
      header: { supplierId: r.supplierId, supplierRef: null, invoiceDate: null, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    });
    expect(billsPropose.input.safeParse(billFromOrderInput(r, '00000000-0000-4000-8000-0000000000e1')).success).toBe(true);
  });

  it('the KPI tiles filter with the KPI rules (waiting / late), the list op agrees with the counts', () => {
    expect(TILE_FILTER).toEqual({ toSend: 'to_send', waiting: 'waiting', late: 'late' });
    const s = achatsServer();
    const call = <T,>(name: string, input: unknown) => (s.entries.find((e) => e.op.name === name)!.answer(input).body as { data: T }).data;
    const kpis = call<{ toSend: number; waiting: number; late: number }>(purchaseOrdersKpis.name, {});
    const count = (f: string) => call<{ total: number }>(purchaseOrdersList.name, { filters: [f], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null }).total;
    expect(count('draft')).toBe(kpis.toSend);
    expect(count('to_send')).toBe(kpis.toSend);
    s.pos.get(FORM_POS.draft)!.rfqSentAt = '2026-12-16T12:00:00Z';
    expect(count('draft')).toBe(kpis.toSend);
    expect(count('to_send')).toBe(kpis.toSend - 1);
    expect(call<{ toSend: number }>(purchaseOrdersKpis.name, {}).toSend).toBe(kpis.toSend - 1);
    expect(count('waiting')).toBe(kpis.waiting);
    expect(count('late')).toBe(kpis.late);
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
    // W2-C: a lot-tracked line carries its lot and expiry (jj/mm/aaaa -> ISO)
    expect(receiveInput([{ poLineId: 'l1', itemId: 'i1', itemName: 'Lait', remaining: '6.000', qty: '6', lot: ' LOT-LAIT ', expiryText: '05/12/2026' }])).toEqual([
      { itemId: 'i1', unitId: null, qty: 6, poLineId: 'l1', description: null, batchNumber: 'LOT-LAIT', expiryDate: '2026-12-05' },
    ]);
  });

  it('W2-C receiveLotProblem: names the lot-tracked products received without a lot, then the bad expiries', () => {
    const lines = [
      { poLineId: 'l1', itemId: 'i1', itemName: 'Lait UHT 1L', remaining: '6.000', qty: '6' },
      { poLineId: 'l2', itemId: 'i2', itemName: 'Yaourt', remaining: '2.000', qty: '0' },
      { poLineId: 'l3', itemId: 'i3', itemName: 'Sucre', remaining: '2.000', qty: '2' },
    ];
    const tracked = new Set(['i1', 'i2']);
    expect(receiveLotProblem(lines, tracked)).toBe('Indiquez le lot de : Lait UHT 1L.');
    expect(receiveLotProblem([{ ...lines[0]!, lot: 'L1', expiryText: '31/02' }], tracked)).toBe("Une date de péremption n'est pas au format jj/mm/aaaa : Lait UHT 1L.");
    expect(receiveLotProblem([{ ...lines[0]!, lot: 'L1', expiryText: '05/12/2026' }, lines[1]!, lines[2]!], tracked)).toBeNull();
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
    expect(kpis.querySelector('[data-kpi="lead"]')!.textContent).toContain('1,5 jour');
    const late = await screen.findByRole('row', { name: /BCF-2026-0041/ });
    // the activity clock of the row (activityState)
    expect(late.querySelector('.o-activity-clock')).toHaveAttribute('data-state', 'overdue');
    await user.click(within(kpis).getByRole('button', { name: /Toutes les demandes de prix · À envoyer/ }));
    await waitFor(() => expect(router.state.location.search).toBe('?f=to_send'));
    await waitFor(() => expect(screen.queryByRole('row', { name: /BCF-2026-0041/ })).toBeNull());
  });

  it('En retard: the late filter, exactly the late orders (as the count)', async () => {
    const { user, router, calls } = renderAt('/a/achats/demandes');
    const kpis = await screen.findByRole('region', { name: 'Tableau de bord des achats' });
    await user.click(await within(kpis).findByRole('button', { name: /Toutes les demandes de prix · En retard : 1/ }));
    await waitFor(() => expect(router.state.location.search).toBe('?f=late'));
    await waitFor(() => expect(calls(purchaseOrdersList.name).some((c) => JSON.stringify((c.input as { filters: string[] }).filters) === '["late"]')).toBe(true));
    await waitFor(() => expect(screen.queryByRole('row', { name: /BCF-2026-0042/ })).toBeNull());
    expect(screen.getByRole('row', { name: /BCF-2026-0041/ })).toBeInTheDocument();
  });

  it('Bons de commande: confirmed orders only, no KPI header', async () => {
    renderAt('/a/achats/bons');
    expect(await screen.findByRole('row', { name: /BCF-2026-0039/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Bois du Moyen Atlas.*Demande de prix/ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Tableau de bord des achats' })).toBeNull();
  });

  it('Confirmer la commande: one send with an event id; the order shows "Commande fournisseur"', async () => {
    const { user, calls } = renderAt(`/a/achats/demandes/${FORM_POS.draft}`);
    await user.click(await screen.findByRole('button', { name: 'Confirmer la commande' }));
    await waitFor(() => expect(calls(purchaseOrdersSend.name)).toHaveLength(1));
    expect((calls(purchaseOrdersSend.name)[0]!.input as { clientEventId: string }).clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByRole('button', { name: 'Recevoir les produits' })).toBeInTheDocument();
  });

  it('a line without a product: its product box is marked and the sentence says to choose one; nothing is sent', async () => {
    const { user } = renderAt('/a/achats/demandes/new');
    await user.click(await screen.findByRole('button', { name: 'Ajouter un produit' }, { timeout: 10_000 }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Choisissez un produit')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Produit 1' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('phone: "Confirmer la commande" stays in the bar, not under "Actions"', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      renderAt(`/a/achats/demandes/${FORM_POS.draft}`);
      const confirm = await screen.findByRole('button', { name: 'Confirmer la commande' });
      expect(confirm.closest('.o-statusbar__buttons')).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a send refused as empty_document says it in plain words', async () => {
    const { user } = renderAt(`/a/achats/demandes/${FORM_POS.draft}`, { first: [failure(purchaseOrdersSend, 409, 'empty_document')] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer la commande' }));
    expect(await screen.findByText(/aucune ligne/)).toBeInTheDocument();
  });

  it.each(['0.000', '2.500'])('receives only available open quantities by default (%s), without calling a reserved draft received', async availableQtyBase => {
    const line = po('late').lines[0]!;
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, {
      overrides: [fixture(purchaseOrdersRemaining, [{
        poLineId: line.poLineId, itemId: line.itemId!, orderedQtyBase: '6.000',
        receivedQtyBase: '0.000', remainingQtyBase: '6.000', overQtyBase: '0.000', availableQtyBase,
      }])],
    });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    if (availableQtyBase === '0.000') {
      expect(await screen.findByText(/Les quantités restantes sont réservées/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Valider la réception' })).toBeNull();
    } else {
      expect(await screen.findByRole('textbox', { name: /Quantité reçue Lampe en cuivre/ })).toHaveValue('2,5');
    }
    expect(calls(receiptsDraft.name)).toHaveLength(0);
    expect(calls(receiptsPost.name)).toHaveLength(0);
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
    expect(await screen.findByText('Réception validée : le stock est mis à jour')).toBeInTheDocument();
  });

  it('a cancelled PIN on the post keeps the draft receipt and says so', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { first: [failure(receiptsPost, 403, 'forbidden')] });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    await user.click(await screen.findByRole('button', { name: 'Valider la réception' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/gardée en brouillon/);
    expect(calls(receiptsDraft.name)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Ouvrir la réception' })).toBeInTheDocument();
  });

  it('1240 (P1-1): a lot already known with another expiry -> the receipt is kept as a draft and the reason is said', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { first: [failure(receiptsPost, 409, 'batch_expiry_conflict')] });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    await user.click(await screen.findByRole('button', { name: 'Valider la réception' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce lot existe déjà avec une autre date de péremption : utilisez la même date ou un autre numéro de lot.');
    expect(calls(receiptsDraft.name)).toHaveLength(1);
  });

  it('W2-C (EPI-003, BTP UX-006): a lot-tracked item asks its lot and expiry, the store is chosen; nothing is sent without the lot', async () => {
    const po = achatsServer().pos.get(FORM_POS.late)!;
    const itemId = po.lines[0]!.itemId!;
    const STORE = '00000000-0000-4000-8000-0000000c0002';
    const overrides = [
      fixture(itemsList, [{ id: itemId, code: 'IT-LAMP', name: 'Lampe en cuivre', photoPath: 'placeholder:web', baseUnitId: DEMO_UNITS[0]!.id, minQtyBase: null, tracksBatches: true, active: true, qtyBase: '0.000', salePriceCentimes: null, saleVatRateBp: null, invoicePolicy: 'order' as const }]),
      fixture(locationsList, [
        { id: '00000000-0000-4000-8000-0000000c0001', kind: 'warehouse' as const, name: 'Entrepôt principal', photoPath: null, isDefault: true, active: true },
        { id: STORE, kind: 'warehouse' as const, name: 'Dépôt Agadir Sud', photoPath: null, isDefault: false, active: true },
        { id: '00000000-0000-4000-8000-0000000c0003', kind: 'damaged' as const, name: 'Rebut', photoPath: null, isDefault: false, active: true },
      ]),
    ];
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { overrides });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    const store = await screen.findByRole('combobox', { name: 'Emplacement de destination' });
    await waitFor(() => expect(within(store).getAllByRole('option').map((o) => o.textContent)).toEqual(['Entrepôt principal', 'Dépôt Agadir Sud']));
    expect(store).toHaveValue('00000000-0000-4000-8000-0000000c0001');
    await user.selectOptions(store, STORE);
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Indiquez le lot de : Lampe en cuivre.');
    expect(calls(receiptsDraft.name)).toHaveLength(0);
    await user.type(screen.getByRole('textbox', { name: /Lot Lampe en cuivre/ }), 'LOT-LAMP-1');
    await user.type(screen.getByRole('textbox', { name: /Péremption \(jj\/mm\/aaaa\) Lampe en cuivre/ }), '30/06/2027');
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    const draft = calls(receiptsDraft.name)[0]!.input as OpInput<typeof receiptsDraft>;
    expect(draft.lines[0]).toMatchObject({ batchNumber: 'LOT-LAMP-1', expiryDate: '2027-06-30' });
    expect(calls(receiptsUpdate.name)[0]!.input).toMatchObject({ header: { locationId: STORE }, lines: null });
  });

  it('review B2: the chosen store not set (receipts.update refused) -> nothing validated; the next Valider sets it, then posts', async () => {
    const STORE = '00000000-0000-4000-8000-0000000c0002';
    const overrides = [
      fixture(locationsList, [
        { id: '00000000-0000-4000-8000-0000000c0001', kind: 'warehouse' as const, name: 'Entrepôt principal', photoPath: null, isDefault: true, active: true },
        { id: STORE, kind: 'warehouse' as const, name: 'Dépôt Agadir Sud', photoPath: null, isDefault: false, active: true },
      ]),
    ];
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { overrides, first: [failure(receiptsUpdate, 403, 'forbidden')] });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    const store = await screen.findByRole('combobox', { name: 'Emplacement de destination' });
    await waitFor(() => expect(within(store).getAllByRole('option')).toHaveLength(2));
    await user.selectOptions(store, STORE);
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/emplacement n’est pas encore enregistré/);
    expect(calls(receiptsPost.name)).toHaveLength(0);
    expect(calls(receiptsDraft.name)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    expect(calls(receiptsDraft.name)).toHaveLength(1);
    expect(calls(receiptsUpdate.name)).toHaveLength(2);
    expect(calls(receiptsUpdate.name)[1]!.input).toMatchObject({ header: { locationId: STORE } });
  });

  it('review nit: a badly typed expiry is said even for a draft, nothing is sent', async () => {
    const po = achatsServer().pos.get(FORM_POS.late)!;
    const itemId = po.lines[0]!.itemId!;
    const overrides = [fixture(itemsList, [{ id: itemId, code: 'IT-LAMP', name: 'Lampe en cuivre', photoPath: 'placeholder:web', baseUnitId: DEMO_UNITS[0]!.id, minQtyBase: null, tracksBatches: true, active: true, qtyBase: '0.000', salePriceCentimes: null, saleVatRateBp: null, invoicePolicy: 'order' as const }])];
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { overrides });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    await user.type(await screen.findByRole('textbox', { name: /Péremption \(jj\/mm\/aaaa\) Lampe en cuivre/ }), '31/02/2027');
    await user.click(screen.getByRole('button', { name: 'Enregistrer en brouillon' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Une date de péremption n'est pas au format jj/mm/aaaa : Lampe en cuivre.");
    expect(calls(receiptsDraft.name)).toHaveLength(0);
  });

  it('a buyer without purchases.post can only save the receipt as a draft', async () => {
    const { user } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { permissions: BUYER.filter((c) => c !== 'purchases.post') });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    expect(await screen.findByRole('button', { name: 'Enregistrer en brouillon' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider la réception' })).toBeNull();
  });

  it('0732 GA-03: 999 on 6 ordered asks first (lines, excess); Corriger sends nothing; Recevoir quand même sends confirmOver; the order shows "Reçu en trop"', async () => {
    const { user, calls, achats } = renderAt(`/a/achats/bons/${FORM_POS.late}`);
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    const qty = await screen.findByRole('textbox', { name: /Quantité reçue Lampe en cuivre/ });
    await user.clear(qty);
    await user.type(qty, '999');
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    const ask = await screen.findByRole('dialog', { name: 'Quantité supérieure à la commande' });
    expect(within(ask).getByText('Lampe en cuivre : commandé 6, déjà reçu 0, vous recevez 999 (+993)')).toBeInTheDocument();
    // Corriger is the default (first, primary) and sends nothing
    const buttons = within(ask).getAllByRole('button').filter((x) => x.textContent);
    expect(buttons.map((x) => x.textContent)).toEqual(['Corriger', 'Recevoir quand même']);
    expect(buttons[0]).toHaveClass('o-btn--primary');
    await user.click(within(ask).getByRole('button', { name: 'Corriger' }));
    expect(screen.queryByRole('dialog', { name: 'Quantité supérieure à la commande' })).toBeNull();
    expect(screen.getByRole('textbox', { name: /Quantité reçue Lampe en cuivre/ })).toHaveValue('999');
    expect(calls(receiptsDraft.name)).toHaveLength(0);
    expect(calls(receiptsPost.name)).toHaveLength(0);
    // asked again; the second button receives with the yes
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    await user.click(await screen.findByRole('button', { name: 'Recevoir quand même' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    expect(calls(receiptsPost.name)[0]!.input).toMatchObject({ confirmOver: true });
    await waitFor(() => expect(achats.pos.get(FORM_POS.late)!.receiptStatus).toBe('full'));
    expect(achats.pos.get(FORM_POS.late)!.lines[0]).toMatchObject({ receivedQty: '999.000', remainingQtyBase: '0.000', overQtyBase: '993.000' });
    // the order line: never a negative remainder, the excess said
    expect(await screen.findByText('999 · Reçu en trop +993')).toBeInTheDocument();
  });

  it('0732: an exact receipt is not asked and sends confirmOver false', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`);
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    expect(await screen.findByRole('textbox', { name: /Quantité reçue Lampe en cuivre/ })).toHaveValue('6');
    await user.click(screen.getByRole('button', { name: 'Valider la réception' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    expect(calls(receiptsPost.name)[0]!.input).toMatchObject({ confirmOver: false });
    expect(screen.queryByRole('dialog', { name: 'Quantité supérieure à la commande' })).toBeNull();
  });

  it('0732: the server still refuses (a receipt posted meanwhile): asked again with fresh figures, the yes goes on the same event', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { first: [failure(receiptsPost, 409, 'over_receipt_unconfirmed')] });
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    await user.click(await screen.findByRole('button', { name: 'Valider la réception' }));
    const ask = await screen.findByRole('dialog', { name: 'Quantité supérieure à la commande' });
    expect(within(ask).getByText(/Une autre réception a été validée entre-temps/)).toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Recevoir quand même' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(2));
    const [first, second] = calls(receiptsPost.name).map((c) => c.input as OpInput<typeof receiptsPost>);
    expect(first).toMatchObject({ confirmOver: false });
    expect(second).toMatchObject({ confirmOver: true, clientEventId: first!.clientEventId, receiptId: first!.receiptId });
    expect(calls(receiptsDraft.name)).toHaveLength(1);
  });

  it('0732: the receipt sheet asks before Valider when a line goes beyond its order; Corriger posts nothing, the yes sends confirmOver', async () => {
    const { user, calls, achats } = renderAt('/a/achats/receptions/00000000-0000-4000-8032-000000000005');
    // receipt 5 (draft) of the order with 10 ordered, 4 already received: 20 now = 14 beyond the order
    const r = achats.receipts.get('00000000-0000-4000-8032-000000000005')!;
    r.lines[0] = { ...r.lines[0]!, qty: '20.000', orderLineQtyBase: '20.000', orderedQtyBase: '10.000', receivedQtyBase: '4.000', overQtyBase: '14.000', itemName: 'Lampe' };
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    const ask = await screen.findByRole('dialog', { name: 'Quantité supérieure à la commande' });
    expect(within(ask).getByText('ligne 1 · Lampe : commandé 10, déjà reçu 4, vous recevez 20 (+14)')).toBeInTheDocument();
    expect(within(ask).getAllByRole('button').filter((x) => x.textContent).map((x) => x.textContent)).toEqual(['Corriger', 'Recevoir quand même']);
    await user.click(within(ask).getByRole('button', { name: 'Corriger' }));
    expect(calls(receiptsPost.name)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await user.click(await screen.findByRole('button', { name: 'Recevoir quand même' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    expect(calls(receiptsPost.name)[0]!.input).toMatchObject({ confirmOver: true });
    await waitFor(() => expect(r.status).toBe('posted'));
  });

  it('0732 review S1: two lots on one order line (each fits, together they do not) ask one row "+2" before sending', async () => {
    const { user, calls, achats } = renderAt('/a/achats/receptions/00000000-0000-4000-8032-000000000005');
    // receipt 5 (draft): order line 1 has 10 ordered and 4 already received; two lots of 4 on it = 12 = +2
    const r = achats.receipts.get('00000000-0000-4000-8032-000000000005')!;
    const first = r.lines[0]!;
    r.lines = [
      { ...first, position: 1, qty: '4.000', batchNumber: null, itemName: 'Lampe' },
      { ...first, position: 2, qty: '4.000', batchNumber: null, itemName: 'Lampe' },
    ];
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    const ask = await screen.findByRole('dialog', { name: 'Quantité supérieure à la commande' });
    expect(within(ask).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['ligne 1 · Lampe : commandé 10, déjà reçu 4, vous recevez 8 (+2)']);
    expect(calls(receiptsPost.name)).toHaveLength(0);
    await user.click(within(ask).getByRole('button', { name: 'Recevoir quand même' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    expect(calls(receiptsPost.name)[0]!.input).toMatchObject({ confirmOver: true });
  });

  it('0732: the fixture refuses an over-receipt without the yes, as the database does', async () => {
    const { user, calls, achats } = renderAt(`/a/achats/bons/${FORM_POS.late}`);
    await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
    const qty = await screen.findByRole('textbox', { name: /Quantité reçue Lampe en cuivre/ });
    await user.clear(qty);
    await user.type(qty, '7');
    await user.click(screen.getByRole('button', { name: 'Enregistrer en brouillon' }));
    await waitFor(() => expect(calls(receiptsDraft.name)).toHaveLength(1));
    const id = [...achats.receipts.values()].find((x) => x.purchaseOrderId === FORM_POS.late && x.status === 'draft')!.id;
    const post = achats.entries.find((e) => e.op.name === receiptsPost.name)! as unknown as { answer: (raw: unknown) => { status: number } };
    expect(post.answer({ clientEventId: '00000000-0000-4000-8000-00000000a001', receiptId: id, confirmOver: false })).toMatchObject({ status: 409 });
    expect(post.answer({ clientEventId: '00000000-0000-4000-8000-00000000a001', receiptId: id, confirmOver: true })).toMatchObject({ status: 200 });
  });

  it('the receipt form: Valider posts the draft (PIN op), the order link', async () => {
    const { user, calls } = renderAt('/a/achats/receptions/00000000-0000-4000-8032-000000000005');
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    expect(screen.getByRole('link', { name: /Commande fournisseur/ })).toHaveAttribute('href', `/a/achats/bons/${FORM_POS.partial}`);
  });

  it('a validated receipt has no big button: Annuler waits in the Actions menu', async () => {
    const { user } = renderAt('/a/achats/receptions/00000000-0000-4000-8032-000000000001');
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Annuler' })).toBeInTheDocument();
    expect(document.querySelector('.o-statusbar__buttons .o-btn--primary')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull();
  });

  it('the request form: Odoo columns, the older typed line read only with its note, totals from the server', async () => {
    renderAt(`/a/achats/demandes/${FORM_POS.draft}`);
    await screen.findByRole('textbox', { name: 'Prix unitaire 1' });
    for (const h of ['Produit', 'Désignation', 'Quantité', 'Unité', 'Prix unitaire HT', 'TVA', 'Total HT']) expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('2000,00');
    expect(screen.queryByRole('textbox', { name: 'Prix unitaire 2' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Quantité 2' })).toBeNull();
    expect(screen.getByText(/ancienne ligne, montant saisi/i)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Référence fournisseur' })).toHaveValue('');
  });

  it('saving a request sends unit price + rate for priced lines, the typed line as stored, and the supplier reference', async () => {
    const { user, calls } = renderAt(`/a/achats/demandes/${FORM_POS.draft}`);
    const price = await screen.findByRole('textbox', { name: 'Prix unitaire 1' });
    await user.clear(price);
    await user.type(price, '1 900,50');
    await user.type(screen.getByRole('textbox', { name: 'Référence fournisseur' }), 'DEV-77');
    await user.click(screen.getAllByRole('button', { name: /^Enregistrer/ })[0]!);
    await waitFor(() => expect(calls(purchaseOrdersUpdate.name)).toHaveLength(1));
    const sent = calls(purchaseOrdersUpdate.name)[0]!.input as OpInput<typeof purchaseOrdersUpdate>;
    expect(sent.supplierRef).toBe('DEV-77');
    expect(sent.lines).toEqual([
      expect.objectContaining({ qty: 4, unitPriceCentimes: 190_050, vatRateBp: 2000 }),
      expect.objectContaining({ qty: 12, lineTotalCentimes: 288_000, vatCentimes: 48_000 }),
    ]);
    expect(sent.lines[0]).not.toHaveProperty('lineTotalCentimes');
  });

  it.each([
    ['fr', frAchats, frViews, /^Une ligne utilise une unité que son produit n'a pas : choisissez une autre unité, ou ajoutez-la sur la fiche du produit/],
    ['ar', arAchats, arViews, /^في أحد السطور وحدة غير مضافة إلى منتجه: اختر وحدة أخرى، أو أضفها في بطاقة المنتج/],
  ] as const)('a unit the product does not have (%s): the reason, what was chosen stays', async (lang, achats, views, reason) => {
    await setLanguage(lang);
    try {
      const { user, calls } = renderAt(`/a/achats/demandes/${FORM_POS.draft}`, { first: [failure(purchaseOrdersUpdate, 400, 'no_conversion')] });
      const unit = () => screen.findByRole('combobox', { name: `${achats.form.line.unit} 1` });
      await user.selectOptions(await unit(), DEMO_UNITS[1]!.id);
      await user.click(screen.getByRole('button', { name: views.form.save }));
      expect((await screen.findByRole('alert')).querySelector('.o-state__title')).toHaveTextContent(reason);
      expect(calls(purchaseOrdersUpdate.name)).toHaveLength(1);
      expect(await unit()).toHaveValue(DEMO_UNITS[1]!.id);
    } finally {
      await setLanguage('fr');
    }
  });

  it('explains the direct new-supplier route to a buyer with read-only contacts', async () => {
    const { calls } = renderAt('/a/achats/fournisseurs/new');
    expect(await screen.findByText(/Votre rôle vous permet seulement de consulter/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Enregistrer/ })).toBeNull();
    expect(calls(suppliersCreate.name)).toHaveLength(0);
  });

  it('creates the missing supplier, unit and item from a first PO with the granted rights', async () => {
    const supplierId = po('draft').supplierId;
    const itemId = DEMO_ITEMS[0]!.id;
    const unitId = DEMO_UNITS[0]!.id;
    const units: { id: string; code: string; icon: null }[] = [];
    const { user, calls } = renderAt('/a/achats/demandes/new', {
      permissions: [...BUYER, 'partners.edit', 'catalog.edit'],
      overrides: [
        fixture(suppliersCreate, { id: supplierId }), fixture(itemsSave, { id: itemId }),
        fixture(unitsList, () => units), fixture(unitsSave, () => { units.push({ id: unitId, code: 'kg', icon: null }); return { id: unitId }; }),
      ],
    });
    // G7: creating is the picker list's last choice (no button beside the field: it was the next Tab stop)
    await user.click(await screen.findByRole('combobox', { name: 'Fournisseur' }));
    await user.click(await screen.findByRole('option', { name: 'Créer un fournisseur' }));
    let dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Nom' }), 'Fournitures test');
    await user.click(dialog.getByRole('button', { name: /^Enregistrer/ }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.click(screen.getByRole('combobox', { name: 'Produit 1' }));
    await user.click(await screen.findByRole('option', { name: 'Créer un produit' }));
    dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByRole('textbox', { name: 'Nom' }), 'Cuivre');
    await user.type(await dialog.findByRole('textbox', { name: /Unité/ }), 'kg');
    await user.click(dialog.getByRole('button', { name: /^Enregistrer/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.selectOptions(screen.getByRole('combobox', { name: 'Unité 1' }), unitId);
    await user.type(screen.getByRole('textbox', { name: 'Prix unitaire 1' }), '10');
    await user.click(screen.getByRole('button', { name: /^Enregistrer/ }));
    await waitFor(() => expect(calls(purchaseOrdersCreate.name)[0]?.input).toMatchObject({
      supplierId, lines: [expect.objectContaining({ itemId, unitId, unitPriceCentimes: 1000 })],
    }));
  });

  it('G7: Tab after the chosen supplier goes to Référence fournisseur; the letters stay there and no "Créer un fournisseur" popup opens', async () => {
    const { user } = renderAt('/a/achats/demandes/new', { permissions: [...BUYER, 'partners.edit', 'catalog.edit'] });
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await waitFor(() => expect(supplier).toHaveFocus());
    await user.keyboard('Cuiv');
    await user.click(await screen.findByRole('option', { name: 'Cuivrerie Fès' }));
    await user.tab();
    const ref = screen.getByRole('textbox', { name: 'Référence fournisseur' });
    expect(ref).toHaveFocus();
    await user.keyboard('REF 12');
    expect(ref).toHaveValue('REF 12');
    expect(screen.queryByRole('dialog')).toBeNull();
    // nothing found: the create choice is the active one, Enter opens it with what was typed
    await user.clear(supplier);
    await user.type(supplier, 'Zzz nouveau');
    expect(await screen.findByRole('option', { name: 'Créer un fournisseur' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: 'Nom' })).toHaveValue('Zzz nouveau');
  });

  it('a new request: a priced line (no amount sent)', async () => {
    const { user, calls } = renderAt('/a/achats/demandes/new');
    await user.type(await screen.findByRole('combobox', { name: 'Fournisseur' }), 'Cuivre');
    await user.click(await screen.findByRole('option', { name: 'Cuivrerie Fès' }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 1' }), 'Lampe');
    await user.click(await screen.findByRole('option', { name: /Lampe/ }));
    await user.clear(screen.getByRole('textbox', { name: 'Quantité 1' }));
    await user.type(screen.getByRole('textbox', { name: 'Quantité 1' }), '3');
    expect(screen.getByRole('combobox', { name: 'Unité 1' })).toHaveValue(DEMO_UNITS[0]!.id);
    await user.type(screen.getByRole('textbox', { name: 'Prix unitaire 1' }), '600');
    await user.click(screen.getAllByRole('button', { name: /^Enregistrer/ })[0]!);
    await waitFor(() => expect(calls(purchaseOrdersCreate.name)).toHaveLength(1));
    const sent = calls(purchaseOrdersCreate.name)[0]!.input as OpInput<typeof purchaseOrdersCreate>;
    expect(sent.lines).toEqual([expect.objectContaining({ qty: 3, unitPriceCentimes: 60_000, vatRateBp: 2000 })]);
  });

  it('N5: a new request opened from the reorder list is filled in; the buyer types the prices; Enregistrer sends the items and quantities', async () => {
    const supplier = { id: '00000000-0000-4000-8000-0000000fc001', name: 'Cuivrerie Fès' };
    const lines = [{ itemId: DEMO_ITEMS[0]!.id, name: DEMO_ITEMS[0]!.name, unitId: DEMO_UNITS[0]!.id, qty: '12,5' }];
    const { user, calls } = renderAt('/a/achats/demandes/new', { state: { prefill: JSON.stringify({ supplier, lines }) } });
    expect(await screen.findByRole('textbox', { name: 'Quantité 1' })).toHaveValue('12,5');
    expect(screen.getByRole('textbox', { name: 'Prix unitaire 1' })).toHaveValue('');
    // a price is still missing: nothing is saved
    await user.click(screen.getAllByRole('button', { name: /^Enregistrer/ })[0]!);
    expect(calls(purchaseOrdersCreate.name)).toHaveLength(0);
    await user.type(screen.getByRole('textbox', { name: 'Prix unitaire 1' }), '450');
    await user.click(screen.getAllByRole('button', { name: /^Enregistrer/ })[0]!);
    await waitFor(() => expect(calls(purchaseOrdersCreate.name)).toHaveLength(1));
    const sent = calls(purchaseOrdersCreate.name)[0]!.input as OpInput<typeof purchaseOrdersCreate>;
    expect(sent.supplierId).toBe(supplier.id);
    expect(sent.lines).toEqual([expect.objectContaining({ itemId: lines[0]!.itemId, unitId: lines[0]!.unitId, qty: 12.5, unitPriceCentimes: 45_000, vatRateBp: 2000 })]);
  });

  it('N5: a link cannot fill the form (the URL is ignored); the state is checked: anything that is not what the reorder list writes starts an empty request', async () => {
    const id0 = '00000000-0000-4000-8000-0000000fc001';
    renderAt(`/a/achats/demandes/new?${new URLSearchParams({ prefill: JSON.stringify({ supplier: { id: id0, name: 'Pirate' }, lines: [{ itemId: id0, name: 'A', unitId: id0, qty: '2' }] }) }).toString()}`);
    await screen.findByRole('combobox', { name: 'Fournisseur' });
    expect(screen.queryByText('Pirate')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Quantité 1' })).toBeNull();
  });

  it('N5: the state is checked field by field', () => {
    const id = '00000000-0000-4000-8000-0000000fc001';
    const ok = { supplier: { id, name: 'F' }, lines: [{ itemId: id, name: 'A', unitId: id, qty: '2' }] };
    expect(parsePoPrefill({ prefill: JSON.stringify(ok) })).toEqual(ok);
    for (const bad of [null, '', 'not json', '{}', JSON.stringify({ ...ok, lines: [] }), JSON.stringify({ ...ok, supplier: { id: 'x', name: 'F' } }), JSON.stringify({ ...ok, lines: [{ ...ok.lines[0], qty: '-1' }] }), JSON.stringify({ ...ok, lines: [{ ...ok.lines[0], qty: 'abc' }] }), JSON.stringify({ ...ok, lines: [{ ...ok.lines[0], unitId: 5 }] })]) expect(parsePoPrefill({ prefill: bad })).toBeNull();
    expect(parsePoPrefill(null)).toBeNull();
    expect(parsePoPrefill('x')).toBeNull();
    const d = poFromPrefill(poDraft(null), ok);
    expect(d.supplier).toEqual({ value: id, label: 'F' });
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({ qty: '2', price: '', vatRateBp: '2000', typed: null });
  });

  it('Créer une facture: bills.propose with the order, then the bill opens in Comptabilité', async () => {
    const { user, calls, router } = renderAt(`/a/achats/bons/${FORM_POS.toBill}`);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une facture' });
    expect(dialog).toHaveTextContent('BCF-2026-0043');
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(1));
    const sent = calls(billsPropose.name)[0]!.input as OpInput<typeof billsPropose>;
    expect(sent).toMatchObject({ purchaseOrderId: FORM_POS.toBill, kind: 'invoice', lines: [], header: { totalCentimes: null, vatCentimes: null } });
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/comptabilite\/factures-fournisseurs\/[0-9a-f-]{36}$/));
  });

  it('Créer une facture refused as empty_document: plain words, the same event id on a second try', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.toBill}`, { first: [failure(billsPropose, 503, 'internal'), failure(billsPropose, 409, 'empty_document')] });
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une facture' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(1));
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture' }));
    expect(await within(dialog).findByText(/Rien à facturer/)).toBeInTheDocument();
    const ids = calls(billsPropose.name).map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('Créer une facture refused as invalid_event: reload-and-check text, the button locked (no retry)', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.toBill}`, { first: [failure(billsPropose, 400, 'invalid_event')] });
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer une facture' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/rechargez la page et vérifiez/);
    expect(within(dialog).getByRole('button', { name: 'Créer la facture' })).toBeDisabled();
    expect(calls(billsPropose.name)).toHaveLength(1);
  });

  it('Référence fournisseur on a sent order (gear): purchase_orders.set_supplier_ref', async () => {
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`);
    await screen.findByRole('button', { name: 'Recevoir les produits' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Référence fournisseur' }));
    const dialog = await screen.findByRole('dialog', { name: 'Référence fournisseur' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Référence fournisseur' }), 'CF-9910');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(purchaseOrdersSetSupplierRef.name)).toHaveLength(1));
    expect(calls(purchaseOrdersSetSupplierRef.name)[0]!.input).toEqual({ purchaseOrderId: FORM_POS.late, supplierRef: 'CF-9910' });
  });

  it('Imprimer › Demande de prix (gear) opens the rfq PDF; Bon de commande the purchase_order one', async () => {
    const fileId = '00000000-0000-4000-8000-00000000f13e';
    const rfq = `POST /v1/documents/rfq/${FORM_POS.late}/pdf`;
    const order = `POST /v1/documents/purchase_order/${FORM_POS.late}/pdf`;
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const ok = { status: 200, body: { fileId, bytes: 900 } };
    const { user, calls } = renderAt(`/a/achats/bons/${FORM_POS.late}`, { routes: { [rfq]: ok, [order]: ok } });
    await screen.findByRole('button', { name: 'Recevoir les produits' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Imprimer la demande de prix' }));
    await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${fileId}`));
    expect(calls(rfq)).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Imprimer le bon de commande' }));
    await waitFor(() => expect(calls(order)).toHaveLength(1));
    vi.restoreAllMocks();
  });

  it('Reçu 2 opens the receipts of that order only (receipts.list purchaseOrderId), with the way back to all', async () => {
    const { user, calls } = renderAt(`/a/achats/receptions?po=${FORM_POS.partial}`);
    expect(await screen.findByText(/Réceptions de la commande BCF-2026-0042/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('row').filter((r) => r.closest('tbody'))).toHaveLength(2));
    expect(calls(receiptsList.name).every((c) => (c.input as { purchaseOrderId?: string }).purchaseOrderId === FORM_POS.partial)).toBe(true);
    expect(screen.getByRole('row', { name: /BRF-2026-0018/ })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Toutes les réceptions' }));
    await waitFor(() => expect(screen.getByRole('row', { name: /BRF-2026-0019/ })).toBeInTheDocument());
  });

  it('a role without purchases.view (Ventes) never opens Achats', async () => {
    const { router } = renderAt('/a/achats/demandes', { permissions: ['sales.view', 'partners.view'] });
    expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument(); // B6: said, not sent home
    expect(router.state.location.pathname).not.toBe('/');
  });
});

describe('0732 GA-03: the over-receipt question', () => {
  it('receiveOverLines: lines typed above what is left, the excess in base units; exact / under / empty lines not asked', () => {
    const l = (qty: string, remaining: string, extra: object = {}) => ({ poLineId: 'p', itemId: 'i', itemName: 'Planche', remaining, ordered: '60.000', received: '0.000', qty, ...extra });
    expect(receiveOverLines([l('60', '60.000'), l('40', '60.000'), l('', '60.000')])).toEqual([]);
    expect(receiveOverLines([l('999', '60.000')])).toEqual([{ n: 0, name: 'Planche', ordered: '60.000', received: '0.000', qty: '999', over: '939' }]);
    expect(receiveOverLines([l('20,5', '20.000', { received: '40.000' })])[0]).toMatchObject({ qty: '20.5', over: '0.5' });
  });

  it('overLineText: the full sentence, or the excess alone when the figures are not known', () => {
    expect(overLineText({ n: 0, name: 'Planche', ordered: '60.000', received: '0.000', qty: '999', over: '939' })).toBe('Planche : commandé 60, déjà reçu 0, vous recevez 999 (+939)');
    expect(overLineText({ n: 2, name: 'Vis', ordered: '2.500', received: '1.000', qty: '2.000', over: '0.500' })).toBe('ligne 2 · Vis : commandé 2,5, déjà reçu 1, vous recevez 2 (+0,5)');
    expect(overLineText({ n: 1, name: 'Vis', ordered: null, received: null, qty: null, over: '3.000' })).toBe('ligne 1 · Vis : +3 au-delà de la commande');
  });
});

it('reconciles an edited PO receipt after the server commits five units and loses the response', async () => {
  let commit: FixtureEntry | undefined;
  const lost: FixtureEntry = {
    op: receiptsDraft, answer: raw => {
      expect(commit?.answer(raw).status).toBe(200);
      return failure(receiptsDraft, 503, 'internal').answer(raw);
    },
  };
  const { user, calls, achats } = renderAt('/a/achats/bons/' + FORM_POS.late, { first: [lost] });
  commit = achats.entries.find(e => e.op.name === receiptsDraft.name);
  await user.click(await screen.findByRole('button', { name: 'Recevoir les produits' }));
  const qty = await screen.findByRole('textbox', { name: /Quantité reçue Lampe en cuivre/ });
  const post = screen.getByRole('button', { name: 'Valider la réception' });
  const before = achats.receipts.size;
  await user.clear(qty);
  await user.type(qty, '5');
  await user.click(post);
  await waitFor(() => expect(achats.receipts.size).toBe(before + 1));
  expect(calls(receiptsPost.name)).toHaveLength(0);
  await user.clear(qty);
  await user.type(qty, '2');
  await user.click(post);
  await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
  const creates = calls(receiptsDraft.name).map(c => c.input as OpInput<typeof receiptsDraft>);
  expect(creates).toHaveLength(2);
  expect(creates[0]!.clientEventId).toBe(creates[1]!.clientEventId);
  expect(calls(receiptsUpdate.name)[0]!.input).toMatchObject({ lines: [{ qty: 2 }] });
  const { receiptId } = calls(receiptsPost.name)[0]!.input as OpInput<typeof receiptsPost>;
  expect(achats.receipts.size).toBe(before + 1);
  expect(achats.receipts.get(receiptId)).toMatchObject({ status: 'posted', lines: [{ qty: '2.000' }] });
});
