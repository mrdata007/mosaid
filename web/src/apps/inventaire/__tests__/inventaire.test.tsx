// W7a Inventaire: the tile and menus by right (stubs only in the replica build), the overview cards from the
// servers' totals, receipts / deliveries lists and forms (Valider / Annuler with the PIN ops, the event-id rule),
// internal transfers and scraps (stock.transfer / stock.scrap: one event per screen, renewed only after a refusal
// that wrote nothing), stock on hand (a site store only when the server sends it), the ledger, the product smart
// buttons and the location form's save input.
import { checkReorder, missingQty, reorderState } from '../reassort.dialog';
import { itemsList, receiptsList, receiptsSetAllocation, deliveriesSetAllocation, deliveriesCreate, receiptsGet, stockOnHand, deliveriesGet, deliveriesList, deliveriesPost, deliveriesSetLocation, deliveryReturnsList, receiptsUpdate, invoicesCreateFromDeliveries, mePermissions, stockByLocation, stockMoves, stockReorder, stockTransferBatch, receiptsDraft, receiptsPost, stockScrap, stockTransfer, transfersGet, type OpInput } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, firstAction, visibleApps, visibleMenu } from '../../registry';
import { INVENTAIRE } from '../app';
import { LOCATION_FORM, locationSaveInput, locationDraft } from '../configuration';
import { StockEvent, withStockEvent } from '../events';
import { demoReceipts, demoDeliveries, INV_DELIVERIES, INV_LOCATIONS, INV_RECEIPTS, invItemId, inventaireServer, locId, onlyMissing, type InventaireOptions } from '../fixtures';
import { overviewCards } from '../overview';
import { DEFAULT_LOCATION, newReceiptLines, receiptActions, receiptDraft, receiptCreateEvent, saveReceipt, validateReceipt } from '../receptions';
import { isStockSiteScoped } from '../site-scope';
import { movePath, stockSmartButtons, type StockProduct } from '../stock';
import { batchLabel, batchTransferDraft, moveDraft, newTransferLine, saveBatchTransfer, saveMove, validateBatchTransfer, validateMove } from '../transferts';
import { deliveryStoreAvailability, deliveryStoreOptions } from '../stock-by-store';
import { lotBadge } from '../lots';
import { notOrderedRefusal, receiptProblem, receiptRefusalText } from '../receipt-lots';
import { currentLanguage, i18n, setLanguage } from '../../../i18n';
import arInventaire from '../../../i18n/ar/inventaire.json';
import arViews from '../../../i18n/ar/views.json';
import frInventaire from '../../../i18n/fr/inventaire.json';
import frViews from '../../../i18n/fr/views.json';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const STOREKEEPER = ['stock.view_movements', 'stock.post', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'sales.view', 'sales.post', 'partners.view'];
const apps = [...APPS.filter((a) => a.id !== INVENTAIRE.id), INVENTAIRE];

function renderAt(
  path: string,
  opts: {
    permissions?: string[];
    first?: FixtureEntry[];
    overrides?: FixtureEntry[];
    server?: InventaireOptions;
    apps?: typeof apps;
    routes?: RouteFixtures;
    company?: Parameters<typeof companyServer>[0];
  } = {},
) {
  const inv = inventaireServer(opts.server);
  // overrides answer every call of their op (first answers once, then the server's own entry takes over)
  const kept = (e: FixtureEntry) => !opts.overrides?.some((o) => o.op === e.op);
  const transport = fixtureTransport([...(opts.first ?? []), ...(opts.overrides ?? []), ...[fixture(mePermissions, opts.permissions ?? STOREKEEPER), ...companyServer(opts.company), ...inv.entries, ...chatterServer().entries].filter(kept)], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    ...opts.routes,
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={opts.apps ?? apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, inv, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** A client on the fixture server alone (the pure write helpers). */
function clientOn(first: FixtureEntry[] = [], opts?: InventaireOptions) {
  const inv = inventaireServer(opts);
  const transport = fixtureTransport([...first, fixture(mePermissions, STOREKEEPER), ...inv.entries]);
  return { client: createClient(transport), inv, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const lotRow = (n: number, batchNumber: string, expiryDate: string | null, qtyBase: string, location = locId(1)) => ({ itemId: invItemId(1), itemCode: 'IT-0101', itemName: 'Carreau 60x60 gris', unitCode: 'pièce', locationId: location, locationName: 'Dépôt principal', locationKind: 'warehouse' as const, batchId: `00000000-0000-4000-8000-0000000b00${String(n).padStart(2, '0')}`, batchNumber, expiryDate, qtyBase });
const lotPage = (rows: ReturnType<typeof lotRow>[]) => ({ rows, total: rows.length, groups: [], totals: null });

describe('Inventaire app by right', () => {
  it('the tile needs stock.view_movements; Vue d’ensemble first; stubs only in the replica build', () => {
    expect(visibleApps([INVENTAIRE], new Set(['sales.view', 'purchases.view']))).toEqual([]);
    expect(visibleApps([INVENTAIRE], new Set(['stock.view_movements']))).toHaveLength(1);
    expect(firstAction(INVENTAIRE, new Set(['stock.view_movements']))).toBe('apercu');
    const pilot = JSON.stringify(visibleMenu(INVENTAIRE, new Set(STOREKEEPER)));
    for (const absent of ['"fabrications"', '"vieillissement"', '"parametres"', '"types-operations"', '"modes-expedition"']) expect(pilot).not.toContain(absent);
    for (const live of ['"receptions"', '"livraisons"', '"ajustements"', '"lots"', '"interne"', '"rebut"', '"reassort"', '"emplacements"', '"historique"', '"entrepots"', '"config-emplacements"']) expect(pilot).toContain(live);
    const replica = JSON.stringify(visibleMenu(INVENTAIRE, new Set(STOREKEEPER), true));
    expect(replica).toContain('"ajustements"');
    expect(replica).toContain('"modes-expedition"');
  });

  it('Réceptions needs purchases.view, Livraisons sales.view (a magasin role sees neither)', () => {
    const magasin = JSON.stringify(visibleMenu(INVENTAIRE, new Set(['stock.view_movements', 'purchases.draft'])));
    expect(magasin).not.toContain('"receptions"');
    expect(magasin).not.toContain('"livraisons"');
    expect(magasin).toContain('"interne"');
  });
});

describe('overview cards', () => {
  it('one card per kind the person may see, "N À traiter" links to the drafts; no card = not allowed (never 0)', () => {
    const cards = overviewCards({ receiptsDraft: 2, receiptsCheck: 1, deliveriesDraft: null, internal: true });
    expect(cards.map((c) => c.id)).toEqual(['receipts', 'internal']);
    expect(cards[0]!.todo).toEqual({ count: 2, to: '/a/inventaire/receptions?f=draft' });
    expect(cards[0]!.links).toEqual([{ id: 'check', text: '1 à vérifier', to: '/a/inventaire/receptions?f=needs_check' }]);
    // nothing ever waits: a transfer is done when it is saved
    expect(cards[1]!.todo).toEqual({ count: 0, to: '/a/inventaire/interne' });
    expect(overviewCards({ receiptsDraft: 0, receiptsCheck: 0, deliveriesDraft: 0, internal: false })[0]!.links).toEqual([]);
  });

  it('filters visible cards locally by operation or depot and recovers from a miss', async () => {
    const { user, calls } = renderAt('/a/inventaire/apercu');
    await screen.findByRole('article', { name: 'Réceptions' });
    const search = screen.getByRole('searchbox', { name: 'Rechercher une opération ou un entrepôt' });
    await user.type(search, 'reception');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByRole('article', { name: 'Réceptions' })).toBeInTheDocument();
    await user.type(search, 'zzz');
    expect(screen.getByText(/Aucune opération trouvée/)).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'depot');
    expect(screen.getAllByRole('article')).toHaveLength(4);
    await user.clear(search);
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(calls('receipts.list')).toHaveLength(1);
  });

  it.each(['production.manage', 'production.confirm'])('links to production orders for %s without requesting them', async right => {
    const { user, calls } = renderAt('/a/inventaire/apercu', { permissions: [...STOREKEEPER, right] });
    const card = within(await screen.findByRole('article', { name: 'Fabrication' }));
    expect(card.getByRole('link', { name: 'Ordres en cours' })).toHaveAttribute('href', '/a/fabrication/ordres?f=open');
    await user.click(card.getByRole('button', { name: 'Actions · Fabrication' }));
    expect(card.getByRole('menuitem', { name: 'Tout afficher' })).toHaveAttribute('href', '/a/fabrication/ordres?f=');
    expect(card.getByRole('menuitem', { name: 'Ordres clôturés' })).toHaveAttribute('href', '/a/fabrication/ordres?f=closed');
    const create = card.queryByRole('menuitem', { name: 'Nouvel ordre de fabrication' });
    if (right === 'production.manage') expect(create).toHaveAttribute('href', '/a/fabrication/ordres/new');
    else expect(create).toBeNull();
    expect(calls('runs.list')).toHaveLength(0);
  });

  it.each([true, false])('limits card destinations by rights (can create = %s)', async canCreate => {
    const permissions = ['stock.view_movements', 'purchases.view', 'production.draft', ...(canCreate ? ['stock.post', 'purchases.draft'] : [])];
    const { user, calls } = renderAt('/a/inventaire/apercu', { permissions });
    const receipts = within(await screen.findByRole('article', { name: 'Réceptions' }));
    expect(screen.queryByRole('article', { name: 'Fabrication' })).toBeNull();
    expect(screen.queryByRole('article', { name: 'Retours' })).toBeNull();
    await user.click(receipts.getByRole('button'));
    expect(receipts.getByRole('menuitem', { name: 'Brouillons' })).toHaveAttribute('href', '/a/inventaire/receptions?f=draft');
    expect(receipts.getByRole('menuitem', { name: 'Opérations validées' })).toHaveAttribute('href', '/a/inventaire/receptions?f=posted');
    const create = receipts.queryByRole('menuitem', { name: 'Nouvelle réception' });
    if (canCreate) expect(create).toHaveAttribute('href', '/a/inventaire/receptions/new');
    else expect(create).toBeNull();
    await user.keyboard('{Escape}');
    expect(receipts.getByRole('button')).toHaveFocus();
    const internal = within(screen.getByRole('article', { name: 'Transferts internes' }));
    await user.click(internal.getByRole('button'));
    const transfer = internal.queryByRole('menuitem', { name: 'Nouveau transfert' });
    if (canCreate) expect(transfer).toHaveAttribute('href', '/a/inventaire/interne/new');
    else expect(transfer).toBeNull();
    expect(calls('deliveries.list')).toHaveLength(0);
  });

  it('renders the server totals and the latest five posted movements', async () => {
    const { calls, inv } = renderAt('/a/inventaire/apercu');
    const receipts = await screen.findByRole('article', { name: 'Réceptions' });
    await waitFor(() => expect(within(receipts).getByRole('link', { name: '2 à traiter' })).toHaveAttribute('href', '/a/inventaire/receptions?f=draft'));
    expect(within(receipts).getByText('Dépôt principal')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'Livraisons' })).getByRole('link', { name: '1 à traiter' })).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Transferts internes' })).toBeInTheDocument();
    const history = screen.getByRole('region', { name: 'Derniers mouvements de stock' });
    const rows = await within(history).findAllByRole('listitem');
    const expected = [...inv.moves].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 5);
    expect(rows.map((row) => row.querySelector('time')?.dateTime)).toEqual(expected.map((row) => row.occurredAt));
    expect(calls(stockMoves.name)[0]!.input).toMatchObject({ limit: 5, sort: { field: 'date', dir: 'desc' } });
    expect(within(history).getByRole('link')).toHaveAttribute('href', '/a/inventaire/historique');
    // GA-15: no duplicate receipts.list call on overview load
    expect(calls('receipts.list')).toHaveLength(1);
  });

  it('GA-15: /a/inventaire/regles-reassort is hidden from pilot menus and shows a guide with links when opened directly', async () => {
    const pilot = JSON.stringify(visibleMenu(INVENTAIRE, new Set(STOREKEEPER)));
    expect(pilot).not.toContain('"regles-reassort"');
    renderAt('/a/inventaire/regles-reassort');
    expect(await screen.findByText('Réapprovisionnement par stock minimum')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Réassort' })).toHaveAttribute('href', '/a/inventaire/reassort');
    expect(screen.getByRole('link', { name: 'Produits' })).toHaveAttribute('href', '/a/inventaire/produits');
  });

  it('without sales.view: no Livraisons card', async () => {
    renderAt('/a/inventaire/apercu', { permissions: ['stock.view_movements', 'purchases.view'] });
    await screen.findByRole('article', { name: 'Réceptions' });
    expect(screen.queryByRole('article', { name: 'Livraisons' })).toBeNull();
  });

  it('zero backlog leaves operation cards secondary when FirstCountHeader holds the primary CTA, and uses >= 40px buttons (BUG-032)', async () => {
    renderAt('/a/inventaire/apercu', {
      overrides: [
        fixture(receiptsList, { rows: [], total: 0, groups: [], totals: null }),
        fixture(deliveriesList, { rows: [], total: 0, groups: [], totals: null }),
        fixture(deliveryReturnsList, { rows: [], total: 0, groups: [], totals: null }),
      ],
    });
    const receipts = await screen.findByRole('article', { name: 'Réceptions' });
    const cardBtn = within(receipts).getByRole('link', { name: 'Voir les réceptions' });
    expect(cardBtn).not.toHaveClass('o-btn--primary');
    expect(cardBtn).toHaveClass('o-btn--secondary');
    const firstBtn = screen.getByRole('link', { name: 'Compter une zone' });
    expect(firstBtn).toHaveClass('o-btn--primary');
    const css = readFileSync(join(process.cwd(), 'src/apps/inventaire/inventaire.css'), 'utf8');
    expect(css).toMatch(/\.o-opcard__btn\s*\{[^}]*min-block-size:\s*var\(--mo-s-9\)/);
  });
});

describe('event ids (rule of money.tsx)', () => {
  it('kept after network / PIN / invalid_event / already_decided, renewed after a refusal that wrote nothing', () => {
    let n = 0;
    const e = new StockEvent(() => `id-${++n}`);
    for (const r of ['network', 'pin', 'invalid_event', 'already_decided', 'other', 'bad_answer']) {
      e.afterFailure(r);
      expect(e.current).toBe('id-1');
    }
    for (const r of ['insufficient_stock', 'invalid_movement', 'not_found', 'forbidden', 'document_linked']) {
      const before = e.current;
      e.afterFailure(r);
      expect(e.current).not.toBe(before);
    }
  });

  it('withStockEvent: same id on a retry after a network failure, a new one after success', async () => {
    const seen: string[] = [];
    const run = (err?: ApiFailure) =>
      withStockEvent('k-test', async (id) => {
        seen.push(id);
        if (err) throw err;
        return 'ok';
      });
    await expect(run(new ApiFailure(0, 'network'))).rejects.toThrow();
    await expect(run(new ApiFailure(400, 'invalid_event'))).rejects.toThrow();
    await run();
    await expect(run(new ApiFailure(409, 'insufficient_stock'))).rejects.toThrow();
    await run();
    expect(seen[0]).toBe(seen[1]);
    expect(seen[1]).toBe(seen[2]);
    expect(seen[3]).not.toBe(seen[2]);
    expect(seen[4]).not.toBe(seen[3]);
  });
});

describe('receipts', () => {
  it('buttons by state: Brouillon = Valider · Annuler; Fait = Retourner au fournisseur · Annuler; Annulé = none live', () => {
    const inv = inventaireServer();
    const live = (id: string) => receiptActions(inv.receipts.get(id)!).filter((a) => !a.stub).map((a) => a.id);
    expect(live(INV_RECEIPTS.draft)).toEqual(['validate', 'cancel']);
    expect(live(INV_RECEIPTS.posted)).toEqual(['returnToSupplier', 'cancel']);
    expect(live(INV_RECEIPTS.cancelled)).toEqual([]);
  });

  it('new receipt: validation, one receipts.draft event per form even after an edited retry (no second receipt)', async () => {
    const d = receiptDraft(null, () => 'seed-1');
    expect(validateReceipt(d)).toEqual({ lines: 'noLines' });
    const line = { key: 'a', item: { value: invItemId(1), label: 'Carreau' }, qty: '12,5', unitId: null, description: null, batchNumber: null, expiryDate: null, poLineId: null, lineTotalCentimes: null, vatCentimes: null, expiryText: '' };
    expect(validateReceipt({ ...d, lines: [{ ...line, qty: '0' }] })).toEqual({ lines: 'invalidNumber' });
    const { client, calls, inv } = clientOn([failure(receiptsDraft, 503, 'internal')]);
    await expect(saveReceipt(client, { ...d, lines: [line] }, null)).rejects.toThrow();
    const id = await saveReceipt(client, { ...d, lines: [{ ...line, qty: '13' }] }, null);
    const sent = calls(receiptsDraft.name).map((c) => c.input as OpInput<typeof receiptsDraft>);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.clientEventId).toBe(sent[0]!.clientEventId);
    expect(sent[1]!.lines).toEqual([{ itemId: invItemId(1), unitId: null, qty: 13, description: null, batchNumber: null, expiryDate: null, poLineId: null }]);
    expect(inv.receipts.get(id)!.status).toBe('draft');
  });

  it('reconciles a committed receipt after a lost response, with a single stock movement', async () => {
    const inv = inventaireServer();
    const original = inv.entries.find(e => e.op.name === receiptsDraft.name)!;
    const transport = fixtureTransport([
      { op: receiptsDraft, answer: raw => {
        original.answer(raw);
        return failure(receiptsDraft, 503, 'internal').answer(raw);
      } },
      ...inv.entries,
    ]);
    const client = createClient(transport);
    const form = receiptDraft(null);
    const line = { key: 'a', item: { value: invItemId(1), label: 'Carreau' }, qty: '5', unitId: null, description: null, batchNumber: null, expiryDate: null, poLineId: null, lineTotalCentimes: null, vatCentimes: null, expiryText: '' };
    const count = inv.receipts.size;
    await expect(saveReceipt(client, { ...form, lines: [line] }, null)).rejects.toThrow();
    expect(inv.receipts.size).toBe(count + 1);
    const receiptId = await saveReceipt(client, { ...form, lines: [{ ...line, qty: '2' }] }, null);
    expect(inv.receipts.size).toBe(count + 1);
    expect(Number(inv.receipts.get(receiptId)!.lines[0]!.qty)).toBe(2);
    const post = { receiptId, clientEventId: crypto.randomUUID(), confirmOver: false };
    const before = inv.qtyAt(invItemId(1), locId(1));
    await client.callOp(receiptsPost, post);
    await client.callOp(receiptsPost, post);
    expect(inv.qtyAt(invItemId(1), locId(1))).toBe(before + 2);
  });

  it('the list: printed reference, contact, state pill', async () => {
    renderAt('/a/inventaire/receptions');
    // STK-08: the printed number (BRF-), as Achats and the supplier returns
    const row = await screen.findByRole('row', { name: /BRF-2026-0041/ });
    expect(row).toHaveTextContent('Matériaux Derb Omar');
    expect(row).toHaveTextContent('Validé');
    expect(screen.getAllByRole('row', { name: /Brouillon/ }).length).toBeGreaterThanOrEqual(2);
  });

  it('Valider: a network failure then a retry sends the same clientEventId; stock goes in once', async () => {
    const { user, calls, inv } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { first: [failure(receiptsPost, 503, 'internal')] });
    const before = inv.qtyAt(invItemId(1), locId(1));
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(receiptsPost.name)).toHaveLength(2));
    const ids = calls(receiptsPost.name).map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids[1]).toBe(ids[0]);
    await waitFor(() => expect(inv.receipts.get(INV_RECEIPTS.draft)!.status).toBe('posted'));
    expect(inv.qtyAt(invItemId(1), locId(1))).toBe(before + 120);
  });

  it('prints the posted receipt and its original lot labels without any amounts', async () => {
    const { user, inv } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`);
    Object.assign(inv.receipts.get(INV_RECEIPTS.posted)!.lines[0]!, {
      batchNumber: 'TEST-LOT', expiryDate: '2027-04-05', lineTotalCentimes: 123456, vatCentimes: 23456,
    });
    for (const name of ['Imprimer', 'Imprimer les étiquettes']) {
      await user.click(await screen.findByRole('button', { name: 'Actions' }));
      await user.click(await screen.findByRole('menuitem', { name }));
      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(dialog).toHaveTextContent('BRF-2026-0041'));
      expect(dialog).toHaveTextContent('500');
      expect(dialog).toHaveTextContent('TEST-LOT');
      expect(dialog).toHaveTextContent('05/04/2027');
      expect(dialog).not.toHaveTextContent(/DH|234,56|TVA/);
      if (name === 'Imprimer') {
        expect(dialog).toHaveTextContent('BL-7781');
        expect(dialog).toHaveTextContent('12/11/2026');
      }
      await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
    }
  });

  it('a receipt from an order links to it; the destination is the depot of the receipt', async () => {
    renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`);
    expect(await screen.findByRole('link', { name: /Commande fournisseur/ })).toHaveAttribute('href', expect.stringMatching(/^\/a\/achats\/bons\//));
    expect(screen.getByText('Dépôt principal')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider' })).toBeNull();
  });

  it.each([
    ['fr', frInventaire, frViews, /^Le produit n'est pas celui de la commande : ligne 1 · .?Robinet mitigeur.? \(commandé : .?Carreau 60x60 gris.?\)\. Remettez le produit commandé, ou supprimez la ligne et ajoutez le produit reçu sur une nouvelle ligne\.$/],
    ['ar', arInventaire, arViews, /^المنتج ليس هو المطلوب في الطلبية: السطر 1 · .?Robinet mitigeur.? \(المطلوب: .?Carreau 60x60 gris.?\)\. أعد المنتج المطلوب، أو احذف السطر وأضف المنتج المستلم في سطر جديد\.$/],
  ] as const)('another product on a line of the order (%s): the line and the product ordered are named; the received product on its own line is saved', async (lang, words, views, reason) => {
    await setLanguage(lang);
    try {
      const { user, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`);
      const pick = async (row: number) => {
        const product = screen.getByRole('combobox', { name: `${words.picking.lines.product} ${row}` });
        await user.clear(product);
        await user.type(product, 'Robinet');
        await user.click(await screen.findByRole('option', { name: /Robinet mitigeur/ }));
      };
      const save = () => user.click(screen.getByRole('button', { name: views.form.save }));
      await screen.findByRole('combobox', { name: `${words.picking.lines.product} 1` });
      await pick(1);
      await save();
      const alert = await screen.findByRole('alert');
      expect(alert.querySelector('.o-state__title')).toHaveTextContent(reason);
      expect(alert).not.toHaveTextContent(words.errors.invalid_event);
      expect(calls(receiptsUpdate.name)).toHaveLength(1);
      // the way out the sentence gives: the line goes, the received product comes as its own line, outside the order
      await user.click(screen.getByRole('button', { name: `${views.form.deleteLine} 1` }));
      await user.click(screen.getByRole('button', { name: views.form.addLine }));
      await pick(2);
      await user.type(screen.getByRole('textbox', { name: `${words.picking.lines.qty} 2` }), '5');
      await save();
      await waitFor(() => expect(calls(receiptsUpdate.name)).toHaveLength(2));
      const [refused, sent] = calls(receiptsUpdate.name).map((c) => c.input as OpInput<typeof receiptsUpdate>);
      expect(sent!.clientEventId).not.toBe(refused!.clientEventId);
      expect(sent!.lines).toEqual([
        expect.objectContaining({ itemId: invItemId(4), poLineId: refused!.lines![1]!.poLineId }),
        expect.objectContaining({ itemId: invItemId(3), qty: 5, poLineId: null }),
      ]);
      expect(await screen.findByText(views.form.saved)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      await setLanguage('fr');
    }
  });

  it('notOrderedRefusal: null when no line explains the refusal (the write may already be there); a line the order names by its text, or not at all', () => {
    const rec = demoReceipts()[0]!;
    const draft = receiptDraft(rec).lines;
    expect(notOrderedRefusal(rec, draft)).toBeNull();
    expect(notOrderedRefusal(rec, [...draft, { poLineId: null, item: { value: invItemId(3), label: 'Robinet mitigeur' } }])).toBeNull();
    const robinet = { value: invItemId(3), label: 'Robinet mitigeur' };
    const both = notOrderedRefusal(rec, draft.map((l) => ({ ...l, item: robinet })));
    expect(both).toMatchObject({ status: 400, code: 'invalid_event' });
    expect(both!.text.replace(/[\u2068\u2069]/g, '')).toContain('ligne 1 · Robinet mitigeur (commandé : Carreau 60x60 gris), ligne 2 · Robinet mitigeur (commandé : Plinthe chêne)');
    const unnamed = { lines: rec.lines.map((l) => ({ ...l, description: null, itemId: null })) };
    expect(notOrderedRefusal(unnamed, [{ ...draft[0]!, item: robinet }])!.text.replace(/[\u2068\u2069]/g, '')).toContain(' : ligne 1 · Robinet mitigeur. Remettez');
  });

  it('a person without purchases.view is sent home from Réceptions', async () => {
    const { router } = renderAt('/a/inventaire/receptions', { permissions: ['stock.view_movements'] });
    expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument(); // B6: said, not sent home
    expect(router.state.location.pathname).not.toBe('/');
  });
});

describe('deliveries', () => {
  it('Valider (PIN op): insufficient stock is said in plain words; nothing moved', async () => {
    const { user, inv } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, { first: [failure(deliveriesPost, 409, 'insufficient_stock')] });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/Stock insuffisant/)).toBeInTheDocument();
    expect(inv.deliveries.get(INV_DELIVERIES.draft)!.status).toBe('draft');
  });

  it('Valider: the note is posted, numbered by the server, stock out', async () => {
    const { user, inv, calls } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`);
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(calls(deliveriesPost.name)).toHaveLength(1));
    await waitFor(() => expect(inv.deliveries.get(INV_DELIVERIES.draft)!.displayNumber).toBe('BL-2026-0212'));
    expect(inv.qtyAt(invItemId(3), locId(1))).toBe(4);
  });

  it('N2: a posted note not yet invoiced offers Créer une facture (sales.manage); the draft is asked for this note with one event id', async () => {
    const made = fixture(invoicesCreateFromDeliveries, { id: '00000000-0000-4000-8000-00000000fa02' });
    const { user, calls } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`, { permissions: [...STOREKEEPER, 'sales.manage'], first: [made] });
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    await user.click(within(dialog).getByRole('button', { name: 'Créer une facture en brouillon' }));
    await waitFor(() => expect(calls(invoicesCreateFromDeliveries.name)).toHaveLength(1));
    expect(calls(invoicesCreateFromDeliveries.name)[0]!.input).toMatchObject({ deliveryNoteIds: [INV_DELIVERIES.posted], clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it('N2: no Créer une facture without sales.manage, on a draft, or once the note is on an invoice', async () => {
    const { inv } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`);
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('button', { name: 'Créer une facture' })).toBeNull();
    expect(inv.deliveries.get(INV_DELIVERIES.draft)!.toInvoice).toBe(false);
  });

  it('N2: a posted note already on an invoice (toInvoice false) has no Créer une facture, even for sales.manage', async () => {
    const note = inventaireServer().deliveries.get(INV_DELIVERIES.posted)!;
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`, { permissions: [...STOREKEEPER, 'sales.manage'], first: [fixture(deliveriesGet, { ...note, toInvoice: false })] });
    await screen.findByRole('button', { name: 'Actions' });
    expect(screen.queryByRole('button', { name: 'Créer une facture' })).toBeNull();
  });

  it('N2: a draft note has no Créer une facture even for sales.manage', async () => {
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, { permissions: [...STOREKEEPER, 'sales.manage'] });
    await screen.findByRole('button', { name: 'Valider' });
    expect(screen.queryByRole('button', { name: 'Créer une facture' })).toBeNull();
  });

  it('labels refer to the posted delivery and retain its document quantity', async () => {
    const { user } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Imprimer les étiquettes' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog).toHaveTextContent('BL-2026-0211'));
    expect(dialog).toHaveTextContent('50');
    expect(dialog).not.toHaveTextContent('DH');
  });

  it('list shows the printed BL number; a posted note offers Imprimer', async () => {
    renderAt('/a/inventaire/livraisons');
    expect(await screen.findByRole('row', { name: /BL-2026-0211/ })).toBeInTheDocument();
  });

  // audit L5 (0220): the note names its order and its live invoice, each a link to its own screen.
  const INVOICE_ID = '00000000-0000-4000-8000-00000000fa12';
  const invoicedNote = () => ({ ...inventaireServer().deliveries.get(INV_DELIVERIES.posted)!, toInvoice: false, invoices: [{ id: INVOICE_ID, displayNumber: 'FA-2026-0012', status: 'posted' as const }] });

  it("L5 form: Document d'origine opens the order, Facture opens the invoice", async () => {
    const note = invoicedNote();
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`, { first: [fixture(deliveriesGet, note)] });
    expect(await screen.findByRole('link', { name: 'FA-2026-0012' })).toHaveAttribute('href', `/a/comptabilite/factures/${INVOICE_ID}`);
    expect(screen.getByRole('link', { name: 'BC-2026-0002' })).toHaveAttribute('href', `/a/ventes/commandes/${note.salesOrderId!}`);
  });

  it("L5 form: a note on no invoice shows no Facture field; a note without order no Document d'origine", async () => {
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.postedTen}`);
    await screen.findByRole('button', { name: 'Actions' });
    expect(screen.queryByText('Facture')).toBeNull();
    expect(screen.queryByText("Document d'origine")).toBeNull();
  });

  it('L5 list: the invoice cell is a link to the invoice (a draft says "Facture brouillon"); a click opens the invoice, not the note', async () => {
    const { locationId: _l, lines: _x, returns: _r, ...row } = { ...invoicedNote(), invoices: [{ id: INVOICE_ID, displayNumber: null, status: 'draft' as const }] };
    const page = { rows: [row], total: 1, groups: [], totals: null };
    const { router, user } = renderAt('/a/inventaire/livraisons', { first: [fixture(deliveriesList, page)] });
    const tr = await screen.findByRole('row', { name: /BL-2026-0211/ });
    expect(within(tr).getByRole('link', { name: 'BC-2026-0002' })).toHaveAttribute('href', `/a/ventes/commandes/${row.salesOrderId!}`);
    await user.click(within(tr).getByRole('link', { name: 'Facture en brouillon' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/comptabilite/factures/${INVOICE_ID}`));
  });

  it('L5: no screen for the invoice in this build -> the number as plain text, no link', async () => {
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`, { first: [fixture(deliveriesGet, invoicedNote())], apps: apps.filter((a) => a.id !== 'comptabilite') });
    expect(await screen.findByText('FA-2026-0012')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'FA-2026-0012' })).toBeNull();
  });
});

describe('transfers and scraps', () => {
  it('validation: item, both places, quantity above 0; a scrap needs a reason', () => {
    const d = moveDraft(() => 's');
    expect(validateMove(d, false)).toEqual({ item: 'required', from: 'required', to: 'required', qty: 'required' });
    expect(validateMove({ ...d, qty: '-1' }, true)).toEqual({ item: 'required', from: 'required', qty: 'invalidNumber', reason: 'required' });
  });

  it('stock.transfer: insufficient stock renews the id (an edited retry is not invalid_event); a network failure keeps it', async () => {
    const { client, calls, inv } = clientOn([failure(stockTransfer, 409, 'insufficient_stock'), failure(stockTransfer, 503, 'internal')]);
    const d = { ...moveDraft(() => 'seed-t'), item: { value: invItemId(1), label: 'Carreau' }, from: locId(1), to: locId(2), qty: '999' };
    await expect(saveMove(client, d, false)).rejects.toThrow();
    await expect(saveMove(client, { ...d, qty: '10' }, false)).rejects.toThrow();
    const tid = await saveMove(client, { ...d, qty: '10' }, false);
    const ids = calls(stockTransfer.name).map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids[2]).toBe(ids[1]);
    expect(inv.transfers.find((t) => t.id === tid)).toMatchObject({ fromLocationId: locId(1), toLocationId: locId(2), qtyBase: '10.000', toDamaged: false });
    expect(inv.qtyAt(invItemId(1), locId(2))).toBe(210);
  });

  it('stock.scrap sends the reason, never a destination (the server picks its scrap location)', async () => {
    const { client, calls, inv } = clientOn();
    const d = { ...moveDraft(() => 'seed-s'), item: { value: invItemId(2), label: 'Ciment' }, from: locId(1), qty: '3', reason: 'Sac percé' };
    await saveMove(client, d, true);
    const sent = calls(stockScrap.name)[0]!.input as Record<string, unknown>;
    expect(sent).not.toHaveProperty('toLocationId');
    expect(sent).toMatchObject({ reason: 'Sac percé', qtyBase: 3, fromLocationId: locId(1) });
    expect(inv.qtyAt(invItemId(2), locId(4))).toBe(3);
  });

  it('destruction requires a PV, retries the same scan and links to it on the saved withdrawal', async () => {
    let uploads = 0;
    const { calls, user, inv, router } = renderAt('/a/inventaire/rebut/new', {
      routes: {
        'POST /v1/files': (body) => {
          if (++uploads === 1) return { status: 503, body: { code: 'internal' } };
          const { query, bytes } = body as { query: string; bytes: number };
          return { status: 200, body: { id: new URLSearchParams(query).get('id'), mime: 'application/pdf', bytes } };
        },
      },
    });
    const kind = await screen.findByRole('combobox', { name: 'Type de rebut' });
    expect(screen.queryByLabelText('Scan du PV')).toBeNull();
    await user.selectOptions(kind, 'destruction');
    await user.type(screen.getByRole('combobox', { name: 'Produit' }), 'Carreau');
    await user.click(await screen.findByRole('option', { name: /Carreau/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: "Emplacement d'origine" }), locId(1));
    await user.type(screen.getByRole('textbox', { name: 'Quantité' }), '1');
    await user.type(screen.getByRole('textbox', { name: 'Motif' }), 'Destruction du lot');
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    await user.click(save);
    expect(screen.getByLabelText('Scan du PV')).toHaveAttribute('aria-invalid', 'true');
    expect(calls(stockScrap.name)).toHaveLength(0);

    await user.type(screen.getByRole('textbox', { name: 'Numéro du PV d’huissier ou de l’autorité' }), 'PV-85');
    await user.type(screen.getByRole('textbox', { name: 'Date du PV' }), '03/01/2026');
    await user.upload(screen.getByLabelText('Scan du PV'), new File(['%PDF-1.7'], 'pv.pdf', { type: 'application/pdf' }));
    const before = inv.qtyAt(invItemId(1), locId(1));
    const damaged = inv.qtyAt(invItemId(1), locId(4));
    await user.click(save);
    expect(calls('POST /v1/files')).toHaveLength(1);
    expect(calls(stockScrap.name)).toHaveLength(0);
    await user.click(save);

    const scanLink = await screen.findByRole('link', { name: 'Scan du PV' });
    expect(calls('POST /v1/files')).toHaveLength(2);
    expect(calls('POST /v1/files')[0]).toEqual(calls('POST /v1/files')[1]);
    const stock = calls(stockScrap.name)[0]!.input as OpInput<typeof stockScrap>;
    expect(stock).toMatchObject({ kind: 'destruction', pv: { number: 'PV-85', date: '2026-01-03' } });
    expect(scanLink).toHaveAttribute('href', `/v1/files/${stock.pv?.scanFileId}`);
    expect(router.state.location.pathname).toBe(`/a/inventaire/rebut/${inv.transfers.at(-1)!.id}`);
    expect(inv.qtyAt(invItemId(1), locId(1))).toBe(before - 1);
    expect(inv.qtyAt(invItemId(1), locId(4))).toBe(damaged);
  });

  it('Interne lists only internal transfers, Rebut only scraps', async () => {
    renderAt('/a/inventaire/interne');
    expect(await screen.findByRole('row', { name: /Camion 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /cassés/ })).toBeNull();
  });
});

describe('stock on hand, ledger, products', () => {
  it('Emplacements shows the site store when the server sends it, never otherwise', async () => {
    renderAt('/a/inventaire/emplacements?f=');
    expect(await screen.findByRole('row', { name: /Chantier Villa Anfa/ })).toBeInTheDocument();
  });

  it('a person the site rule keeps out gets no site rows (the server leaves them out)', async () => {
    renderAt('/a/inventaire/emplacements?f=', { server: { hideSites: true } });
    expect(await screen.findAllByRole('row', { name: /Dépôt principal/ })).not.toHaveLength(0);
    expect(screen.queryByRole('row', { name: /Chantier/ })).toBeNull();
  });

  it.each([
    ['receptions', 'receipt', INV_RECEIPTS.posted],
    ['livraisons', 'delivery', INV_DELIVERIES.posted],
  ])('opens only the movements for the selected %s document and keeps the filter on sorting', async (path, kind, id) => {
    const { user, router, calls } = renderAt(`/a/inventaire/${path}/${id}`);
    await user.click(await screen.findByRole('link', { name: 'Opérations détaillées' }));
    const all = await screen.findByRole('link', { name: 'Tous les mouvements' });
    const header = await screen.findByRole('columnheader', { name: /Quantité/ });
    await user.click(within(header).getByRole('button', { name: /Quantité/ }));
    await waitFor(() => expect(calls(stockMoves.name).length).toBeGreaterThan(1));
    for (const c of calls(stockMoves.name)) expect(c.input).toMatchObject({ picking: { kind, id } });
    expect(router.state.location.search).toContain(kind + '=' + id);
    await user.click(all);
    await waitFor(() => expect(calls(stockMoves.name).at(-1)!.input).not.toHaveProperty('picking'));
  });

  it.each([
    ['receptions', INV_RECEIPTS.draft],
    ['livraisons', INV_DELIVERIES.draft],
  ])('has no ledger link on a draft in %s', async (path, id) => {
    renderAt(`/a/inventaire/${path}/${id}`);
    await screen.findByRole('button', { name: 'Valider' });
    expect(screen.queryByRole('link', { name: 'Opérations détaillées' })).toBeNull();
  });

  it('Historique: outgoing quantities in red', async () => {
    renderAt('/a/inventaire/historique?f=outgoing');
    const row = await screen.findByRole('row', { name: /Ciment CPJ 45/ });
    expect(row.querySelector('td[data-col="qty"]')).toHaveAttribute('data-danger');
  });

  it('L10 movePath: a ledger row opens its transfer (Rebut for a scrap), else its receipt, else nothing', () => {
    const row = { type: 'transfer_in' as const, transferId: 't1', receiptId: null, reason: null };
    expect(movePath(row)).toBe('/a/inventaire/interne/t1');
    expect(movePath({ ...row, type: 'to_damaged' })).toBe('/a/inventaire/rebut/t1');
    expect(movePath({ ...row, type: 'transfer_out', reason: 'Sac percé' })).toBe('/a/inventaire/rebut/t1');
    expect(movePath({ ...row, type: 'receipt', transferId: null, receiptId: 'r1' })).toBe('/a/inventaire/receptions/r1');
    expect(movePath({ ...row, type: 'delivery', transferId: null, deliveryNoteId: 'd1' })).toBe('/a/inventaire/livraisons/d1');
    expect(movePath({ ...row, type: 'adjustment', transferId: null })).toBeNull();
  });

  it('L10 Historique: a transfer row opens the transfer (transfers.get), a receipt row its receipt', async () => {
    const { router, user, calls } = renderAt('/a/inventaire/historique?f=transfers');
    await user.click(await screen.findByRole('row', { name: /Camion 1/ }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/inventaire\/interne\/00000000-0000-4000-8066-/));
    await waitFor(() => expect(calls(transfersGet.name)).toHaveLength(1));
    cleanup();
    const second = renderAt('/a/inventaire/historique?f=receipts');
    const rows = await screen.findAllByRole('row', { name: /Réception|Ciment|Fer|Sable/ });
    await second.user.click(rows[0]!);
    await waitFor(() => expect(second.router.state.location.pathname).toMatch(/^\/a\/inventaire\/receptions\/.+/));
  });

  it('L10 Historique: without purchases.view a receipt row opens nothing (the link would send home)', async () => {
    const { router, user } = renderAt('/a/inventaire/historique?f=receipts', { permissions: ['stock.view_movements'] });
    const rows = await screen.findAllByRole('row', { name: /Réception|Ciment|Fer|Sable/ });
    await user.click(rows[0]!);
    await new Promise((r) => setTimeout(r, 50));
    expect(router.state.location.pathname).toBe('/a/inventaire/historique');
  });

  it('L10 Interne: a row opens its transfer, read with transfers.get', async () => {
    const { router, user, calls } = renderAt('/a/inventaire/interne');
    await user.click(await screen.findByRole('row', { name: /Camion 1/ }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/inventaire\/interne\/.+/));
    await waitFor(() => expect(calls(transfersGet.name)).toHaveLength(1));
  });

  it('product smart buttons: Disponible and Entrée / Sortie open the lists on this item; no counts = no buttons', () => {
    const p = { code: 'IT-0101', qtyBase: '514.000', movesIn: 3, movesOut: 2 } as StockProduct;
    const live = stockSmartButtons(p).filter((b) => !b.stub);
    expect(live.map((b) => [b.id, b.count, b.to])).toEqual([
      ['onHand', 514, '/a/inventaire/emplacements?q=item%3AIT-0101'],
      ['in', 3, '/a/inventaire/historique?q=item%3AIT-0101&f=incoming'],
      ['out', 2, '/a/inventaire/historique?q=item%3AIT-0101&f=outgoing'],
    ]);
    expect(stockSmartButtons({ ...p, movesIn: null, movesOut: null }).filter((b) => !b.stub).map((b) => b.id)).toEqual(['onHand']);
  });
});

describe('configuration', () => {
  it('locations.save: create sends every field; edit sends only what changed', () => {
    const depot = INV_LOCATIONS[1]!;
    expect(locationSaveInput({ name: ' Dépôt Nord ', kind: 'warehouse', isDefault: false, active: true }, null)).toEqual({ kind: 'warehouse', name: 'Dépôt Nord', isDefault: false, active: true });
    expect(locationSaveInput(locationDraft(depot), depot)).toEqual({ id: depot.id });
    expect(locationSaveInput({ ...locationDraft(depot), isDefault: true }, depot)).toEqual({ id: depot.id, isDefault: true });
  });

  it('a standard name shown in Arabic is never saved over the stored one', async () => {
    const scrap = { ...INV_LOCATIONS[1]!, name: 'Rebut', isDefault: false };
    const initial = currentLanguage();
    try {
      await setLanguage('ar');
      const shown = String(LOCATION_FORM.titleField!.get(locationDraft(scrap), scrap));
      expect(shown).toBe('التالف');
      expect(locationSaveInput(locationDraft(scrap), scrap)).toEqual({ id: scrap.id });
      expect(locationSaveInput({ ...locationDraft(scrap), name: shown }, scrap)).toEqual({ id: scrap.id });
      expect(locationSaveInput({ ...locationDraft(scrap), name: 'Casse' }, scrap)).toEqual({ id: scrap.id, name: 'Casse' });
    } finally {
      await setLanguage(initial);
    }
  });

  it('only warehouses can be selected as a default location', () => {
    const draft = { ...locationDraft(null), name: 'Dépôt Nord', isDefault: true };
    expect(LOCATION_FORM.validate(draft, null)).toEqual({});
    for (const kind of ['vehicle', 'damaged'] as const) {
      expect(LOCATION_FORM.validate({ ...draft, kind }, null)).toHaveProperty('isDefault');
      expect(LOCATION_FORM.validate({ ...draft, kind, isDefault: false }, null)).toEqual({});
    }
  });

  it('Entrepôts lists the depots only', async () => {
    renderAt('/a/inventaire/entrepots');
    expect(await screen.findByRole('row', { name: /Dépôt Ain Sebaâ/ })).toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /Camion 1/ })).toBeNull();
  });
});

describe('fixtures', () => {
  it('onlyMissing keeps a shared list’s own answers', () => {
    const inv = inventaireServer();
    const kept = onlyMissing(inv.entries, [fixture(mePermissions, [])]);
    expect(kept).toHaveLength(inv.entries.length);
    expect(onlyMissing(inv.entries, inv.entries)).toEqual([]);
  });
});

describe('0170 site-scope label on Réassort / Stock (Ali 2026-11-19)', () => {
  it('a site code without sites.view_all -> scoped; sites.view_all, owner-like or office codes -> not', () => {
    expect(isStockSiteScoped(new Set(['sites.view', 'stock.view_movements']))).toBe(true);
    expect(isStockSiteScoped(new Set(['site_requests.draft']))).toBe(true);
    expect(isStockSiteScoped(new Set(['attendance.draft']))).toBe(true);
    expect(isStockSiteScoped(new Set(['sites.view', 'sites.view_all']))).toBe(false);
    expect(isStockSiteScoped(new Set(STOREKEEPER))).toBe(false);
  });

  it('the site chief sees the label above the Réassort rows; the storekeeper does not', async () => {
    renderAt('/a/inventaire/reassort', { permissions: ['stock.view_movements', 'sites.view'] });
    expect(await screen.findByText(/Totaux de vos chantiers et de l'entrepôt seulement/)).toBeInTheDocument();
  });

  it('no label for the storekeeper', async () => {
    renderAt('/a/inventaire/reassort', { permissions: ['stock.view_movements'] });
    expect(await screen.findByText('Aucun produit à réapprovisionner')).toBeInTheDocument();
    expect(screen.queryByText(/Totaux de vos chantiers/)).toBeNull();
  });
});

/** One item under its minimum (the default fixtures have none). */
const LOW = fixture(stockReorder, [{ itemId: invItemId(1), code: 'IT-0101', name: 'Carreau 60x60 gris', unitCode: 'm²', qtyBase: '4.000', minQtyBase: '50.000' }]);
// a fixture entry answers once, in order: the list, the dialog and their refetches each take one
const SUPPLIER_NAMES = ['Céramique du Souss'];
const LOWS = [LOW, LOW, LOW, LOW, LOW, LOW];

describe('Réassort › Commander une fois (N5)', () => {
  it('pure: what is missing, the typed quantities in the item base unit, blank or 0 skipped, the URL carries the supplier and lines', () => {
    expect(missingQty({ qtyBase: '4.000', minQtyBase: '10.000' })).toBe(6);
    expect(missingQty({ qtyBase: '12.000', minQtyBase: '10.000' })).toBe(0);
    const rows = [
      { itemId: 'i1', code: 'A', name: 'Un', unitCode: 'u', qtyBase: '4.000', minQtyBase: '10.000' },
      { itemId: 'i2', code: 'B', name: 'Deux', unitCode: 'u', qtyBase: '0.000', minQtyBase: '5.000' },
    ];
    const units = new Map([['i1', 'u1'], ['i2', 'u2']]);
    expect(checkReorder(rows, units, { i1: '6', i2: '' })).toEqual({ lines: [{ itemId: 'i1', name: 'Un', unitId: 'u1', qty: '6' }] });
    expect(checkReorder(rows, units, { i1: '0', i2: '0' })).toEqual({ error: 'nothing' });
    expect(checkReorder(rows, units, { i1: 'x' })).toEqual({ error: 'invalid' });
    expect(checkReorder(rows, new Map(), { i1: '1' })).toEqual({ error: 'invalid' });
    const state = reorderState({ supplier: { id: 's1', name: 'F' }, lines: [{ itemId: 'i1', name: 'Un', unitId: 'u1', qty: '6' }] });
    expect(JSON.parse(state.prefill)).toEqual({ supplier: { id: 's1', name: 'F' }, lines: [{ itemId: 'i1', name: 'Un', unitId: 'u1', qty: '6' }] });
  });

  it('an empty reorder list explains the threshold and opens stock; an unmatched search offers to clear it', async () => {
    const { user, router } = renderAt('/a/inventaire/reassort', { first: [fixture(stockReorder, [])] });
    expect(await screen.findByText('Aucun produit à réapprovisionner')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Voir les niveaux de stock' }));
    expect(router.state.location).toMatchObject({ pathname: '/a/inventaire/stock', state: { from: '/a/inventaire/reassort' } });
    cleanup();
    renderAt('/a/inventaire/reassort?q=name:Inconnu', { first: LOWS });
    expect(await screen.findByRole('button', { name: 'Effacer la recherche et les filtres' })).toBeInTheDocument();
    expect(screen.queryByText('Aucun produit à réapprovisionner')).toBeNull();
  });

  it('a selection opens the dialog: the missing quantity is proposed, a supplier is needed, then the filled-in request opens (nothing is written)', async () => {
    const { user, router, calls } = renderAt('/a/inventaire/reassort', { first: LOWS });
    const rows = await screen.findAllByRole('row');
    const row = rows.find((r) => r.classList.contains('o-list__row'))!;
    await user.click(within(row).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Commande ponctuelle' }));
    const dialog = await screen.findByRole('dialog', { name: 'Commande ponctuelle' });
    const qty = await within(dialog).findByRole('textbox', { name: /Quantité à acheter/ });
    expect(qty).not.toHaveValue('');
    await user.click(within(dialog).getByRole('button', { name: 'Ouvrir la demande de prix' }));
    await within(dialog).findByText("Choisissez d'abord le fournisseur.");
    await user.type(within(dialog).getByRole('searchbox'), SUPPLIER_NAMES[0]!.slice(0, 3));
    await user.click(await within(dialog).findByRole('button', { name: SUPPLIER_NAMES[0]! }));
    await user.click(within(dialog).getByRole('button', { name: 'Ouvrir la demande de prix' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/achats/demandes/new'));
    expect(router.state.location.search).toBe('');
    expect(JSON.parse((router.state.location.state as { prefill: string }).prefill).lines).toHaveLength(1);
    expect(calls('purchase_orders.create')).toHaveLength(0);
  });

  it('no Commander une fois without purchases.manage', async () => {
    renderAt('/a/inventaire/reassort', { permissions: STOREKEEPER.filter((c) => c !== 'purchases.manage'), first: LOWS });
    const rows = await screen.findAllByRole('row');
    const row = rows.find((r) => r.classList.contains('o-list__row'))!;
    await userEvent.setup().click(within(row).getByRole('checkbox'));
    expect(screen.queryByRole('button', { name: 'Commande ponctuelle' })).toBeNull();
  });
});

describe('Réception: store, batch and expiry (N6)', () => {
  it('a draft receipt sends its new store (header) and each line batch and expiry as typed; the default depot is null', async () => {
    const { client, calls, inv } = clientOn();
    const rec = inv.receipts.get(INV_RECEIPTS.draftNoPo)!;
    const d = { ...receiptDraft(rec as never), location: locId(5) };
    const line = d.lines[0]!;
    await saveReceipt(client, { ...d, lines: [{ ...line, batchNumber: ' LOT-7 ', expiryText: '31/12/2027' }] }, rec as never);
    const sent = calls(receiptsUpdate.name)[0]!.input as OpInput<typeof receiptsUpdate>;
    expect(sent.header).toMatchObject({ locationId: locId(5) });
    expect(sent.lines![0]).toMatchObject({ batchNumber: 'LOT-7', expiryDate: '2027-12-31' });
    expect(inv.receipts.get(INV_RECEIPTS.draftNoPo)!.locationId).toBe(locId(5));
    // back to the default depot: null, as the database reads it
    const rec2 = inv.receipts.get(INV_RECEIPTS.draftNoPo)!;
    await saveReceipt(client, { ...receiptDraft(rec2 as never), location: DEFAULT_LOCATION }, rec2 as never);
    expect((calls(receiptsUpdate.name)[1]!.input as OpInput<typeof receiptsUpdate>).header).toMatchObject({ locationId: null });
    // nothing changed: no store in the header
    const rec3 = inv.receipts.get(INV_RECEIPTS.draftNoPo)!;
    await saveReceipt(client, receiptDraft(rec3 as never), rec3 as never);
    expect((calls(receiptsUpdate.name)[2]!.input as OpInput<typeof receiptsUpdate>).header).not.toHaveProperty('locationId');
  });

  it('a new receipt carries the typed batch and expiry; a wrong expiry date is refused before anything is sent', () => {
    const base = receiptDraft(null, () => 's');
    const line = { key: 'a', item: { value: invItemId(1), label: 'Carreau' }, qty: '2', unitId: null, description: null, batchNumber: ' B1 ', expiryDate: null, poLineId: null, lineTotalCentimes: null, vatCentimes: null, expiryText: '1/2/2028' };
    expect(newReceiptLines([line])[0]).toMatchObject({ batchNumber: 'B1', expiryDate: '2028-02-01' });
    expect(newReceiptLines([{ ...line, batchNumber: '', expiryText: '' }])[0]).toMatchObject({ batchNumber: null, expiryDate: null });
    expect(validateReceipt({ ...base, lines: [{ ...line, expiryText: '31/02/2028' }] })).toEqual({ lines: 'invalidDate' });
    expect(validateReceipt({ ...base, lines: [line] })).toEqual({});
  });

  it('the store field is editable on a draft receipt, not on a posted one', async () => {
    renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draftNoPo}`);
    expect(await screen.findByRole('combobox', { name: /Emplacement/ })).toBeEnabled();
    cleanup();
    renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`);
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('combobox', { name: /Emplacement/ })).toBeNull();
  });
});

describe('Transfert: the batch taken (N6)', () => {
  const lot = { batchId: '00000000-0000-4000-8000-0000000fd001', batchNumber: 'LOT-7', expiryDate: '2027-12-31', qtyBase: '40.000' };

  it('batchLabel: number, expiry and what the batch holds', () => {
    expect(batchLabel(lot)).toBe('LOT-7 · exp. 31/12/2027 · 40');
    expect(batchLabel({ ...lot, expiryDate: null })).toBe('LOT-7 · 40');
  });

  it('the move sends the chosen batch id (null when none is chosen)', async () => {
    const { client, calls } = clientOn();
    const d = { ...moveDraft(() => 'seed-b1'), item: { value: invItemId(1), label: 'Carreau' }, from: locId(1), to: locId(2), qty: '5', batch: lot.batchId };
    await saveMove(client, d, false);
    expect(calls(stockTransfer.name)[0]!.input).toMatchObject({ batchId: lot.batchId });
    await saveMove(client, { ...d, seed: 'seed-b2', batch: null }, false);
    expect(calls(stockTransfer.name)[1]!.input).toMatchObject({ batchId: null });
  });

  it('STK-06 / review B1: the Lot field appears once item and place are chosen; an expired lot is offered, said expired', async () => {
    const { user, calls } = renderAt('/a/inventaire/interne/new', { overrides: [fixture(stockOnHand, lotPage([lotRow(77, 'LOT-OLD', '2020-01-01', '3.000'), lotRow(7, 'LOT-7', '2027-12-31', '40.000')]))] });
    await user.type(await screen.findByRole('combobox', { name: 'Produit 1' }), 'Carreau');
    await user.click(await screen.findByRole('option', { name: /Carreau/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: "Emplacement d'origine" }), locId(1));
    const select = await screen.findByRole('combobox', { name: 'Lot 1' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'LOT-OLD · exp. 01/01/2020 (expiré) · 3', 'LOT-7 · exp. 31/12/2027 · 40']);
    // two lots here: nothing is said as "the only lot"
    expect(screen.queryByText(/Un seul lot disponible ici/)).toBeNull();
    expect(calls(stockOnHand.name).at(-1)!.input).toMatchObject({ locationId: locId(1), groupBy: 'item', groupKey: { value: invItemId(1) }, filters: ['in_stock'] });
    await user.selectOptions(select, 'LOT-7 · exp. 31/12/2027 · 40');
    // a new quantity forgets the batch picked
    await user.type(screen.getByRole('textbox', { name: 'Quantité 1' }), '6');
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Lot 1' }) as HTMLSelectElement).value).toBe(''));
  });

  it('review B1: two lots A / B here, B chosen -> the transfer sends B', async () => {
    const { user, calls } = renderAt('/a/inventaire/interne/new', { overrides: [fixture(stockOnHand, lotPage([lotRow(1, 'LOT-A', '2027-01-31', '5.000'), lotRow(2, 'LOT-B', '2027-06-30', '8.000')]))] });
    await user.type(await screen.findByRole('combobox', { name: 'Produit 1' }), 'Carreau');
    await user.click(await screen.findByRole('option', { name: /Carreau/ }));
    await user.selectOptions(screen.getByRole('combobox', { name: "Emplacement d'origine" }), locId(1));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Emplacement de destination' }), locId(2));
    await user.type(screen.getByRole('textbox', { name: 'Quantité 1' }), '4');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Lot 1' }), 'LOT-B · exp. 30/06/2027 · 8');
    await user.click(screen.getByRole('button', { name: 'Transférer le stock' }));
    await waitFor(() => expect(calls(stockTransfer.name)).toHaveLength(1));
    expect(calls(stockTransfer.name)[0]!.input).toMatchObject({ batchId: lotRow(2, '', null, '0').batchId, qtyBase: 4 });
  });

  it('review B1: an expired lot can be scrapped (chosen on Rebut, sent as is)', async () => {
    const { user, calls } = renderAt('/a/inventaire/rebut/new', { overrides: [fixture(stockOnHand, lotPage([lotRow(77, 'LOT-OLD', '2020-01-01', '3.000'), lotRow(7, 'LOT-7', '2027-12-31', '40.000')]))] });
    await user.type(await screen.findByRole('combobox', { name: 'Produit' }), 'Carreau');
    await user.click(await screen.findByRole('option', { name: /Carreau/ }));
    await user.type(screen.getByRole('textbox', { name: 'Quantité' }), '3');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Lot' }), 'LOT-OLD · exp. 01/01/2020 (expiré) · 3');
    await user.type(screen.getByRole('textbox', { name: 'Motif' }), 'Périmé');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(stockScrap.name)).toHaveLength(1));
    expect(calls(stockScrap.name)[0]!.input).toMatchObject({ batchId: lotRow(77, '', null, '0').batchId, qtyBase: 3 });
  });
});

describe('Group B: default locations, standalone receipt prices, honest errors (BUG-010, BUG-011, BUG-013, BUG-036)', () => {
  it('standalone receipt: typing Montant TTC saves prices via receipts.update so Valider does not fail with price_required (BUG-010)', async () => {
    const { client, calls, inv } = clientOn();
    const d = receiptDraft(null, () => 'seed-standalone-price');
    const line = {
      key: 's1',
      item: { value: invItemId(1), label: 'Carreau' },
      qty: '3',
      unitId: null,
      description: null,
      batchNumber: null,
      expiryDate: null,
      poLineId: null,
      lineTotalCentimes: null,
      vatCentimes: null,
      expiryText: '',
      lineTotalText: '1200,00',
      vatText: '',
    };
    expect(validateReceipt({ ...d, lines: [{ ...line, lineTotalText: 'abc' }] })).toEqual({ lines: 'invalidAmount' });
    expect(validateReceipt({ ...d, lines: [line] })).toEqual({});
    const id = await saveReceipt(client, { ...d, lines: [line] }, null);
    expect(calls(receiptsDraft.name)).toHaveLength(1);
    expect(calls(receiptsUpdate.name)).toHaveLength(1);
    expect(calls(receiptsUpdate.name)[0]!.input).toMatchObject({
      receiptId: id,
      lines: [expect.objectContaining({ itemId: invItemId(1), qty: 3, lineTotalCentimes: 120_000, vatCentimes: 0 })],
    });
    expect(inv.receipts.get(id)!.lines[0]!.lineTotalCentimes).toBe(120_000);
  });

  it('keeps the new receipt draft and reports a refused price and destination update', async () => {
    const { client, calls } = clientOn([failure(receiptsUpdate, 403, 'forbidden_role')]);
    const d = receiptDraft(null);
    d.location = '00000000-0000-4000-8000-000000000002';
    d.lines = [{ ...d.lines[0]!, key: 'price', item: { value: invItemId(1), label: 'Carreau' }, qty: '1', unitId: null,
      description: null, batchNumber: null, expiryDate: null, expiryText: '', poLineId: null, lineTotalCentimes: null, vatCentimes: null, lineTotalText: '120', vatText: '20' }];
    await expect(saveReceipt(client, d, null)).rejects.toMatchObject({ status: 403 });
    const drafter = clientOn([fixture(mePermissions, ['purchases.draft'])]);
    await expect(saveReceipt(drafter.client, d, null)).rejects.toMatchObject({ status: 403 });
    expect(drafter.calls(receiptsDraft.name)).toHaveLength(0);
    expect(d.lines[0]!.lineTotalText).toBe('120');
    expect(calls('receipts.update')[0]!.input).toMatchObject({ header: { locationId: d.location }, lines: [{ lineTotalCentimes: 12000 }] });
  });

  it('finishes partial receipt initialization after a lost price update without creating a second draft', async () => {
    const { client, calls } = clientOn([failure(receiptsUpdate, 503, 'internal')]);
    const d = receiptDraft(null);
    const first = receiptCreateEvent(d.seed);
    d.lines = [{ key: 'price', item: { value: invItemId(1), label: 'Carreau' }, qty: '5', unitId: null,
      description: null, batchNumber: null, expiryDate: null, expiryText: '', poLineId: null, lineTotalCentimes: null,
      vatCentimes: null, lineTotalText: '120', vatText: '20' }];
    await expect(saveReceipt(client, d, null)).rejects.toMatchObject({ status: 503 });
    expect(receiptCreateEvent(d.seed)).toBe(first);
    const id = await saveReceipt(client, d, null);
    expect(calls(receiptsDraft.name)).toHaveLength(1);
    const updates = calls(receiptsUpdate.name);
    expect(updates).toHaveLength(2);
    expect(updates[0]!.input).toEqual(updates[1]!.input);
    expect(updates[1]!.input).toMatchObject({ receiptId: id });
    expect(receiptCreateEvent(d.seed)).not.toBe(first);
  });

  it('shows the refusal and keeps a drafter’s depot and price in the open form', async () => {
    const { user, calls, router } = renderAt('/a/inventaire/receptions/new', {
      // review S4: the amounts are typed with costs.view only
      permissions: [...STOREKEEPER.filter((p) => p !== 'purchases.manage'), 'costs.view'],
    });
    const depot = await screen.findByRole('combobox', { name: /Emplacement/ });
    await user.selectOptions(depot, await within(depot).findByRole('option', { name: /Ain Sebaâ/ }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByRole('combobox', { name: 'Produit 1' }), 'Carreau');
    await user.click(await screen.findByRole('option', { name: /Carreau/ }));
    await user.type(screen.getByRole('textbox', { name: 'Quantité 1' }), '1');
    const price = screen.getByRole('textbox', { name: 'Montant TTC 1' });
    await user.type(price, '120');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(/La modification de l'emplacement ou du prix/)).toBeInTheDocument();
    expect(depot).toHaveValue(locId(2));
    expect(price).toHaveValue('120');
    expect(router.state.location.pathname).toBe('/a/inventaire/receptions/new');
    expect(calls(receiptsDraft.name)).toHaveLength(0);
  });

  it('new standalone receipt renders editable destination store and Montant TTC column before saving (BUG-010, BUG-036)', async () => {
    renderAt('/a/inventaire/receptions/new', { permissions: [...STOREKEEPER, 'costs.view'] });
    const loc = await screen.findByRole('combobox', { name: /Emplacement/ });
    expect(loc).toBeEnabled();
    expect(screen.getByRole('columnheader', { name: 'Montant TTC' })).toBeInTheDocument();
  });

  it('Valider shows honest messages for no_default_location and price_required (BUG-010, BUG-036); W2-C: no supplier is said before sending', async () => {
    const { user, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { first: [failure(receiptsPost, 409, 'no_default_location')] });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/Aucun entrepôt par défaut actif/)).toBeInTheDocument();
    cleanup();
    const s2 = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { first: [failure(receiptsPost, 400, 'price_required')] });
    await s2.user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/Indiquez le montant TTC/)).toBeInTheDocument();
    cleanup();
    // BTP-004: a receipt without its supplier was refused as "already recorded" (invalid_event): now said, nothing sent
    const s3 = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draftNoPo}`);
    await s3.user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Choisissez le fournisseur de la réception avant de la valider.')).toBeInTheDocument();
    expect(s3.calls('receipts.post')).toHaveLength(0);
    expect(calls('receipts.post')).toHaveLength(1);
  });

  it('new transfer and scrap forms default Emplacement d\'origine to the active default warehouse (BUG-011, BUG-013)', async () => {
    renderAt('/a/inventaire/interne/new');
    await waitFor(() => expect((screen.getByRole('combobox', { name: "Emplacement d'origine" }) as HTMLSelectElement).value).toBe(locId(1)));
    cleanup();
    renderAt('/a/inventaire/rebut/new');
    await waitFor(() => expect((screen.getByRole('combobox', { name: "Emplacement d'origine" }) as HTMLSelectElement).value).toBe(locId(1)));
    expect(await screen.findByText('Rebut')).toBeInTheDocument();
  });
});

describe('W2-C lots on receipts, transfers and the Lots list (EPI-003, EPI-005, EPI-014, BTP-004)', () => {
  const tracked = (ids: string[]) =>
    fixture(itemsList, [1, 2, 3, 4].map((n) => ({ id: invItemId(n), code: `IT-010${n}`, name: `Article ${n}`, photoPath: 'placeholder:web', baseUnitId: '00000000-0000-4000-8000-000000000001', minQtyBase: null, tracksBatches: ids.includes(invItemId(n)), active: true, qtyBase: '0.000', salePriceCentimes: null, saleVatRateBp: null, invoicePolicy: 'order' as const })));

  it('EPI-005 lotBadge: expired red, 0..7 days red, 8..30 orange, later green, no expiry none', () => {
    expect(lotBadge({ expired: null, daysLeft: null })).toBeNull();
    expect(lotBadge({ expired: true, daysLeft: -2 })).toMatchObject({ tone: 'danger', labelKey: 'inventaire:lots.expired' });
    expect(lotBadge({ expired: false, daysLeft: 0 })).toMatchObject({ tone: 'danger', text: 'Expire aujourd’hui' });
    expect(lotBadge({ expired: false, daysLeft: 3 })).toMatchObject({ tone: 'danger', text: 'Expire dans 3 j' });
    expect(lotBadge({ expired: false, daysLeft: 7 })).toMatchObject({ tone: 'danger' });
    expect(lotBadge({ expired: false, daysLeft: 9 })).toMatchObject({ tone: 'warning', s: 'warn', text: 'Expire dans 9 j' });
    expect(lotBadge({ expired: false, daysLeft: 30 })).toMatchObject({ tone: 'warning' });
    expect(lotBadge({ expired: false, daysLeft: 31 })).toMatchObject({ tone: 'success', labelKey: 'inventaire:lots.valid' });
    // an older answer without daysLeft keeps the old two states
    expect(lotBadge({ expired: false })).toMatchObject({ tone: 'success' });
  });

  it('receiptProblem: no supplier, the lot-tracked lines without a lot (named), a lot on an item without lots', () => {
    const line = (n: number, over: object) => ({ position: n, itemId: invItemId(n), itemName: `Article ${n}`, description: null, unitId: null, qty: '1.000', batchNumber: null, expiryDate: null, lineTotalCentimes: null, vatCentimes: null, poLineId: 'p', overQtyBase: null, openDrafts: [], tracksBatches: false, ...over });
    expect(receiptProblem({ supplierId: null, lines: [] })?.text).toBe('Choisissez le fournisseur de la réception avant de la valider.');
    const missing = receiptProblem({ supplierId: 's', lines: [line(1, { tracksBatches: true }), line(2, {}), line(3, { tracksBatches: true })] });
    expect(missing).toMatchObject({ code: 'batch_required', text: 'Indiquez le lot (colonne Lot) de : ligne 1 · Article 1, ligne 3 · Article 3.' });
    expect(receiptProblem({ supplierId: 's', lines: [line(1, { batchNumber: 'X' })] })).toMatchObject({ code: 'invalid_event', text: 'Ces produits ne sont pas suivis par lots : videz leur colonne Lot (ligne 1 · Article 1).' });
    expect(receiptProblem({ supplierId: 's', lines: [line(1, { tracksBatches: true, batchNumber: 'L1' })] })).toBeNull();
    expect(receiptRefusalText(new ApiFailure(400, 'batch_required'))).toBe('Un produit de cette réception est suivi par lots : indiquez son lot dans la colonne Lot.');
    expect(receiptRefusalText(new ApiFailure(409, 'already_decided'))).toBeNull();
  });

  it('a receipt with a lot-tracked line shows Lot and Péremption by default; Valider names the line without its lot, nothing is sent', async () => {
    const draft = demoReceipts().find((r) => r.id === INV_RECEIPTS.draft)!;
    // receipts.get says which lines follow lots (W2-C)
    const withLots = { ...draft, lines: draft.lines.map((l) => ({ ...l, itemName: l.itemId === invItemId(1) ? 'Carreau 60x60 gris' : 'Plinthe chêne', tracksBatches: l.itemId === invItemId(1) })) };
    const { user, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { overrides: [tracked([invItemId(1)]), fixture(receiptsGet, withLots)] });
    await waitFor(() => expect(screen.getByRole('columnheader', { name: 'Lot' })).toBeInTheDocument());
    expect(screen.getByRole('columnheader', { name: /^Péremption/ })).toBeInTheDocument();
    // the line of an item without lots keeps its lot cell read-only
    expect(screen.getByRole('textbox', { name: 'Lot 1' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Lot 2' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Indiquez le lot (colonne Lot) de : ligne 1 · Carreau 60x60 gris.')).toBeInTheDocument();
    expect(calls('receipts.post')).toHaveLength(0);
  });

  it('0732 GA-03: Valider on a receipt beyond its order asks first; Corriger posts nothing; Recevoir quand même posts with confirmOver', async () => {
    const draft = demoReceipts().find((r) => r.id === INV_RECEIPTS.draft)!;
    const over = { ...draft, lines: draft.lines.map((l, i) => (i === 0 ? { ...l, itemName: 'Carreau 60x60 gris', poLineId: '00000000-0000-4000-8000-00000000c0a1', orderLineQtyBase: '80.000', orderedQtyBase: '60.000', receivedQtyBase: '0.000', overQtyBase: '20.000' } : l)) };
    const { user, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { overrides: [fixture(receiptsGet, over)] });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    const ask = await screen.findByRole('dialog', { name: 'Quantité supérieure à la commande' });
    expect(within(ask).getByText('ligne 1 · Carreau 60x60 gris : commandé 60, déjà reçu 0, vous recevez 80 (+20)')).toBeInTheDocument();
    expect(within(ask).getAllByRole('button').filter((x) => x.textContent).map((x) => x.textContent)).toEqual(['Corriger', 'Recevoir quand même']);
    await user.click(within(ask).getByRole('button', { name: 'Corriger' }));
    expect(screen.queryByRole('dialog', { name: 'Quantité supérieure à la commande' })).toBeNull();
    expect(calls('receipts.post')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await user.click(await screen.findByRole('button', { name: 'Recevoir quand même' }));
    await waitFor(() => expect(calls('receipts.post')).toHaveLength(1));
    expect(calls('receipts.post')[0]!.input).toMatchObject({ receiptId: INV_RECEIPTS.draft, confirmOver: true });
  });

  it('1240 (P1-1): a lot already known with another expiry -> Valider says so in plain words (FR + AR), the receipt stays a draft', async () => {
    expect(receiptRefusalText(new ApiFailure(409, 'batch_expiry_conflict'))).toBe('Ce lot existe déjà avec une autre date de péremption : utilisez la même date ou un autre numéro de lot.');
    expect((await import('../../../i18n/ar/inventaire.json')).default.errors.batch_expiry_conflict).toBe('هذه الدفعة موجودة مسبقاً بتاريخ صلاحية آخر: استعمل نفس التاريخ أو رقم دفعة آخر.');
    const { user, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { first: [failure(receiptsPost, 409, 'batch_expiry_conflict')] });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Ce lot existe déjà avec une autre date de péremption : utilisez la même date ou un autre numéro de lot.')).toBeInTheDocument();
    expect(calls('receipts.post')).toHaveLength(1);
  });

  it('0732: a receipt within its order posts with confirmOver false; a server refusal (posted meanwhile) asks with the fresh figures', async () => {
    const { user, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { first: [failure(receiptsPost, 409, 'over_receipt_unconfirmed')] });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    const ask = await screen.findByRole('dialog', { name: 'Quantité supérieure à la commande' });
    expect(within(ask).getByText(/Une autre réception a été validée entre-temps/)).toBeInTheDocument();
    expect(calls('receipts.post')[0]!.input).toMatchObject({ confirmOver: false });
    await user.click(within(ask).getByRole('button', { name: 'Recevoir quand même' }));
    await waitFor(() => expect(calls('receipts.post')).toHaveLength(2));
    expect(calls('receipts.post')[1]!.input).toMatchObject({ confirmOver: true });
  });

  it('0732: the fixture mirrors the database (over without the yes -> 409, nothing posted)', async () => {
    const { client, inv } = clientOn();
    const r = [...inv.receipts.values()].find((x) => x.id === INV_RECEIPTS.draft)!;
    r.lines[0] = { ...r.lines[0]!, overQtyBase: '5.000' };
    await expect(client.callOp(receiptsPost, { clientEventId: '00000000-0000-4000-8000-00000000b001', receiptId: r.id, confirmOver: false })).rejects.toMatchObject({ code: 'over_receipt_unconfirmed' });
    expect(r.status).toBe('draft');
    await client.callOp(receiptsPost, { clientEventId: '00000000-0000-4000-8000-00000000b001', receiptId: r.id, confirmOver: true });
    expect(r.status).toBe('posted');
  });

  it('review S4: Montant TTC / TVA only with costs.view (the server sends no amounts otherwise)', async () => {
    renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draftNoPo}`);
    await screen.findByRole('columnheader', { name: 'Quantité' });
    expect(screen.queryByRole('columnheader', { name: 'Montant TTC' })).toBeNull();
    cleanup();
    renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draftNoPo}`, { permissions: [...STOREKEEPER, 'costs.view'] });
    expect(await screen.findByRole('columnheader', { name: 'Montant TTC' })).toBeInTheDocument();
  });

  it('hands an unpriced standalone receipt to the named valuator, keeping costs and validation out of the buyer form', async () => {
    const r = inventaireServer().receipts.get(INV_RECEIPTS.draftNoPo)!;
    const assigned = (mine: boolean) => fixture(receiptsGet, { ...r, valuation: { mine, assigneeName: 'TEST Amina' } });
    renderAt(`/a/inventaire/receptions/${r.id}`, { overrides: [assigned(false)] });
    expect(await screen.findByText('En attente de valorisation')).toBeInTheDocument();
    expect(screen.getByText(/TEST Amina/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Valider' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Montant TTC' })).toBeNull();
    cleanup();
    renderAt(`/a/inventaire/receptions/${r.id}`, { permissions: [...STOREKEEPER, 'costs.view'], overrides: [assigned(true)] });
    expect(await screen.findByText(/Saisissez le montant TTC de chaque ligne/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Valider' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Montant TTC' })).toBeInTheDocument();
    const cards = overviewCards({ receiptsDraft: 3, receiptsCheck: 1, myValuations: 2, deliveriesDraft: null, internal: false });
    expect(cards[0]!.links).toContainEqual({ id: 'valuations', text: '2 à valoriser', to: '/a/inventaire/receptions?f=my_valuations' });
  });

  it('without a lot-tracked line the Lot columns stay in the columns menu', async () => {
    renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.draft}`, { overrides: [tracked([])] });
    await screen.findByRole('columnheader', { name: 'Quantité' });
    expect(screen.queryByRole('columnheader', { name: 'Lot' })).toBeNull();
  });

  it('EPI-014: the scrap place (Rebut) is not a transfer destination; the lot refusal names the Lot field', async () => {
    renderAt('/a/inventaire/interne/new');
    const to = await screen.findByRole('combobox', { name: 'Emplacement de destination' });
    await waitFor(() => expect(within(to).getAllByRole('option').length).toBeGreaterThan(1));
    expect(within(to).queryByRole('option', { name: 'Rebut' })).toBeNull();
    expect(i18n.t('transfers.batchRequired', { ns: 'inventaire' })).not.toMatch(/colonne/);
    expect(i18n.t('errors.batch_required', { ns: 'inventaire' })).not.toMatch(/colonne/);
  });

  it('review B1 / #102: no lot chosen -> the one VALID lot when it covers the quantity; an expired lot is never taken', async () => {
    const run = async (rows: ReturnType<typeof lotRow>[], qty: string) => {
      const t = fixtureTransport([fixture(stockOnHand, lotPage(rows)), fixture(stockTransfer, { transferId: '00000000-0000-4000-8000-0000000b0099' })]);
      await saveMove(createClient(t), { ...moveDraft(), item: { value: invItemId(1), label: 'x' }, from: locId(1), to: locId(2), qty }, false);
      return (t.calls.find((c) => c.name === 'stock.transfer')!.input as OpInput<typeof stockTransfer>).batchId;
    };
    const valid = lotRow(1, 'OK', '2099-01-01', '8.000');
    expect(await run([valid], '5')).toBe(valid.batchId);
    // one expired + one valid: the expired one is not taken; the valid one is
    expect(await run([lotRow(77, 'OLD', '2020-01-01', '9.000'), valid], '5')).toBe(valid.batchId);
    // two valid lots: none (the database asks / takes FEFO)
    expect(await run([lotRow(2, 'B', '2099-06-01', '8.000'), valid], '5')).toBeNull();
    expect(await run([lotRow(1, 'OK', '2099-01-01', '3.000')], '5')).toBeNull();
    expect(await run([], '5')).toBeNull();
    // only lot is expired: no silent pick, nothing sent, the person is told (expired_only)
    const t = fixtureTransport([fixture(stockOnHand, lotPage([lotRow(77, 'OLD', '2020-01-01', '9.000')])), fixture(stockTransfer, { transferId: '00000000-0000-4000-8000-0000000b0099' })]);
    await expect(saveMove(createClient(t), { ...moveDraft(), item: { value: invItemId(1), label: 'x' }, from: locId(1), to: locId(2), qty: '5' }, false)).rejects.toMatchObject({ code: 'expired_only' });
    expect(t.calls.some((c) => c.name === 'stock.transfer')).toBe(false);
  });

  it('#102: a retry of the same event sends the identical lines even if another lot arrived meanwhile', async () => {
    const l1 = lotRow(1, 'L1', '2099-01-01', '8.000');
    const l2 = lotRow(2, 'L2', '2099-02-01', '8.000');
    let rows = [l1];
    const t = fixtureTransport([
      fixture(stockOnHand, () => lotPage(rows)),
      failure(stockTransfer, 503, 'internal'),
      fixture(stockTransfer, { transferId: '00000000-0000-4000-8000-0000000b0099' }),
    ]);
    const client = createClient(t);
    const d = { ...moveDraft(() => 'seed-102'), item: { value: invItemId(1), label: 'x' }, from: locId(1), to: locId(2), qty: '5' };
    await expect(saveMove(client, d, false)).rejects.toThrow();
    rows = [l1, l2];
    await saveMove(client, d, false);
    const sent = t.calls.filter((c) => c.name === 'stock.transfer').map((c) => c.input);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect((sent[0] as { batchId: string }).batchId).toBe(l1.batchId);
  });

  it('0728 N7: stock valuation screen warns owner when TTC with VAT on sales and links to Comptabilité > Paramètres; hidden otherwise', async () => {
    renderAt('/a/inventaire/stock', {
      permissions: [...STOREKEEPER, 'stock_value.view', 'company.edit'],
      company: { isOwner: true, costBasis: 'ttc', costBasisStatus: { locked: true, vatOnSales: true } },
    });
    expect(await screen.findByText('Vos coûts de stock incluent la TVA alors que vous facturez la TVA.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Passer en hors taxes' })).toHaveAttribute('href', '/a/comptabilite/parametres');
    cleanup();

    // Non-owner does not see it
    renderAt('/a/inventaire/stock', {
      permissions: [...STOREKEEPER, 'stock_value.view'],
      company: { isOwner: false, costBasis: 'ttc', costBasisStatus: { locked: true, vatOnSales: true } },
    });
    await screen.findByRole('columnheader', { name: 'Produit' });
    expect(screen.queryByText(/Vos coûts de stock incluent la TVA/)).toBeNull();
    cleanup();

    // HT company does not see it
    renderAt('/a/inventaire/stock', {
      permissions: [...STOREKEEPER, 'stock_value.view'],
      company: { isOwner: true, costBasis: 'ht', costBasisStatus: { locked: true, vatOnSales: false } },
    });
    await screen.findByRole('columnheader', { name: 'Produit' });
    expect(screen.queryByText(/Vos coûts de stock incluent la TVA/)).toBeNull();
  });
});

describe('W3-D: multi-store BL, multi-line transfers, per-store stock, reorder open POs', () => {
  it('1. deliveryStoreOptions & deliveryStoreAvailability: filters to stores holding items (+ default store, never damaged/inactive)', () => {
    const locs = [
      { id: locId(1), name: 'Dépôt principal', kind: 'warehouse' as const, isDefault: true, active: true },
      { id: locId(2), name: 'Dépôt Ain Sebaâ', kind: 'warehouse' as const, isDefault: false, active: true },
      { id: locId(3), name: 'Camion 1', kind: 'vehicle' as const, isDefault: false, active: true },
      { id: locId(4), name: 'Rebut', kind: 'damaged' as const, isDefault: false, active: true },
      { id: locId(5), name: 'Ancien dépôt', kind: 'warehouse' as const, isDefault: false, active: false },
    ];
    const rows = [
      { itemId: invItemId(1), locationId: locId(2), qtyBase: '12.000' },
      { itemId: invItemId(1), locationId: locId(4), qtyBase: '5.000' },
    ];
    const plan = deliveryStoreOptions(locs, rows, [invItemId(1)], null);
    expect(plan.defaultId).toBe(locId(1));
    expect(plan.options.map((o) => o.value)).toEqual([locId(1), locId(2)]);
    expect(deliveryStoreAvailability(undefined, locId(2), [{ itemId: invItemId(1), qtyBase: 1 }])).toBeNull();
    expect(deliveryStoreAvailability([], locId(2), [{ itemId: invItemId(1), qtyBase: 1 }])).toEqual({ covered: false, shortCount: 1 });
    expect(deliveryStoreAvailability(rows, locId(2), [{ itemId: invItemId(1), qtyBase: 10 }])).toEqual({ covered: true, shortCount: 0 });
    expect(deliveryStoreAvailability(rows, locId(1), [{ itemId: invItemId(1), qtyBase: 10 }])).toEqual({ covered: false, shortCount: 1 });
  });

  it('1b. draft BL lets user switch source store via deliveries.set_location; posted BL is read-only', async () => {
    const { user, calls } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`);
    const store = await screen.findByRole('combobox', { name: "Emplacement d'origine" });
    expect(store).toBeEnabled();
    await user.selectOptions(store, locId(2));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(deliveriesSetLocation.name)).toHaveLength(1));
    expect(calls(deliveriesSetLocation.name)[0]!.input).toEqual({ deliveryNoteId: INV_DELIVERIES.draft, locationId: locId(2) });
    cleanup();
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`);
    await screen.findByRole('heading', { level: 1, name: 'BL-2026-0211' });
    expect(screen.queryByRole('combobox', { name: "Emplacement d'origine" })).toBeNull();
  });

  it('F18 (1604): a service on a draft BL is not said missing from the store; the goods still are', async () => {
    const draft = demoDeliveries().find((n) => n.id === INV_DELIVERIES.draft)!;
    const [goods, service] = draft.lines;
    const stock = (qtyBase: string) => fixture(stockByLocation, [{ itemId: goods!.itemId, locationId: locId(1), locationName: 'Dépôt principal', locationKind: 'warehouse' as const, isDefault: true, active: true, qtyBase, valueCentimes: null, unitCostCentimes: null }]);
    const note = { ...draft, lines: [goods!, { ...service!, isService: true }] };
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, { overrides: [fixture(deliveriesGet, note), stock(goods!.qty)] });
    expect(await screen.findByText('Stock disponible dans cet emplacement.')).toBeInTheDocument();
    cleanup();
    renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, { overrides: [fixture(deliveriesGet, note), stock('1.000')] });
    expect(await screen.findByText('Stock insuffisant dans cet emplacement pour 1 produit.')).toBeInTheDocument();
  });

  it('F19: a draft BL never offers to add or remove a line (its save only sends the store); saving the store works', async () => {
    const { user, calls } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`);
    const store = await screen.findByRole('combobox', { name: "Emplacement d'origine" });
    expect(store).toBeEnabled();
    const lines = await screen.findByRole('region', { name: 'Lignes du document' });
    expect(within(lines).getAllByRole('row').length).toBeGreaterThan(1);
    const lineButtons = () => screen.queryAllByRole('button', { name: /^(Supprimer la ligne|Ajouter un produit)/ }).map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(lineButtons()).toEqual([]);
    await user.selectOptions(store, locId(2));
    expect(lineButtons()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(deliveriesSetLocation.name)).toHaveLength(1));
  });

  it('F19: no inventory form offers to add or remove lines when none of their cells can be typed in', async () => {
    // Such a form cannot save its lines: the trash and the add link would say "Enregistré" and change nothing.
    const forms = new Map<string, unknown>();
    const typed: string[] = [];
    for (const { form } of Object.values((await INVENTAIRE.loadScreens?.()) ?? {})) {
      if (!form?.lines) continue;
      if (form.lines.columns.some((c: { set?: unknown }) => c.set)) typed.push(form.key);
      else forms.set(form.key, form.lines.fixed ?? false);
    }
    expect([...forms].filter(([, fixed]) => fixed !== true)).toEqual([]);
    expect([...forms.keys()]).toContain('inventaire.delivery.form');
    // the inventory forms that do save typed lines keep their add link
    expect(typed).toEqual(expect.arrayContaining(['inventaire.receipt.form', 'inventaire.transfer.form']));
  });

  it('2. multi-line transfers: validateBatchTransfer & saveBatchTransfer (1 line -> stock.transfer, 20 lines -> stock.transfer_batch, replay-safe)', async () => {
    const empty = batchTransferDraft(null, () => 'seed-batch-v');
    expect(validateBatchTransfer(empty)).toEqual({ from: 'required', to: 'required', lines: 'noLines' });
    expect(validateBatchTransfer({ ...empty, from: locId(1), to: locId(2), lines: [{ ...newTransferLine(locId(1)), item: { value: invItemId(1), label: 'A' }, qty: '0' }] })).toEqual({ lines: 'invalidNumber' });

    // 1 line without note -> legacy stock.transfer
    const s1 = clientOn();
    await saveBatchTransfer(s1.client, {
      seed: 'seed-1line',
      from: locId(1),
      to: locId(2),
      note: '',
      lines: [{ ...newTransferLine(locId(1)), item: { value: invItemId(1), label: 'Carreau' }, qty: '3' }],
    });
    expect(s1.calls(stockTransfer.name)).toHaveLength(1);
    expect(s1.calls(stockTransferBatch.name)).toHaveLength(0);

    // 20 lines -> single atomic stock.transfer_batch call with 20 lines + replay-safe on network failure
    const s20 = clientOn([failure(stockTransferBatch, 503, 'internal')]);
    const lines20 = Array.from({ length: 20 }, (_, idx) => ({
      ...newTransferLine(locId(1)),
      item: { value: invItemId((idx % 3) + 1), label: `Produit ${idx + 1}` },
      qty: '1',
    }));
    const draft20 = { seed: 'seed-20lines', from: locId(1), to: locId(2), note: 'Chargement 20 lignes', lines: lines20 };
    await expect(saveBatchTransfer(s20.client, draft20)).rejects.toMatchObject({ status: 503 });
    const tid = await saveBatchTransfer(s20.client, draft20);
    expect(tid).toMatch(/^[0-9a-f-]{36}$/);
    const batchCalls = s20.calls(stockTransferBatch.name);
    expect(batchCalls).toHaveLength(2);
    const [firstCall, secondCall] = batchCalls.map((c) => c.input as OpInput<typeof stockTransferBatch>);
    expect(secondCall!.clientEventId).toBe(firstCall!.clientEventId);
    expect(secondCall!.lines).toHaveLength(20);
    expect(secondCall!.note).toBe('Chargement 20 lignes');
  });

  it('2b. transfers list shows "N produits" (AR: "N منتجات") with no total qty/unit for multi-line, and keeps single-line as today', async () => {
    const { user } = renderAt('/a/inventaire/interne/new');
    const from = await screen.findByRole('combobox', { name: "Emplacement d'origine" });
    await within(from).findByRole('option', { name: 'Dépôt principal' });
    await user.selectOptions(from, locId(1));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Emplacement de destination' }), locId(2));
    // Add 3 lines with mixed units (Unité, kg, Unité).
    const picks = [
      ['carreau', 'Carreau 60x60 gris', '2'],
      ['ciment', 'Ciment CPJ 45', '5'],
      ['robinet', 'Robinet mitigeur', '1'],
    ] as const;
    for (let i = 0; i < picks.length; i++) {
      if (i > 0) await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
      await user.type(screen.getByRole('combobox', { name: `Produit ${i + 1}` }), picks[i]![0]);
      await user.click(await screen.findByRole('option', { name: picks[i]![1] }));
      await user.type(screen.getByRole('textbox', { name: `Quantité ${i + 1}` }), picks[i]![2]);
    }
    await user.click(screen.getByRole('button', { name: 'Transférer le stock' }));
    await screen.findByRole('heading', { level: 1, name: /3 lignes/ });

    // Navigate back to Interne list: multi-line row shows "3 produits" and blank qty/unit; legacy single-line row keeps item + qty + unit.
    await user.click(screen.getByRole('link', { name: 'Transferts internes' }));
    const multiRow = await screen.findByRole('row', { name: /3 produits/ });
    expect(within(multiRow).getByText('3 produits')).toBeInTheDocument();
    expect(multiRow.querySelector('td[data-col="qty"]')?.textContent?.trim()).toBe('');
    expect(multiRow.querySelector('td[data-col="unit"]')?.textContent?.trim()).toBe('');
    const singleRow = screen.getByRole('row', { name: /Carreau 60x60 gris/ });
    expect(singleRow.querySelector('td[data-col="qty"]')?.textContent?.trim()).not.toBe('');
    expect(singleRow.querySelector('td[data-col="unit"]')?.textContent?.trim()).toBe('Unité');
    expect(arInventaire.transfers.multiItems_two).toBe('منتجان');
    expect(arInventaire.transfers.multiItems_few).toBe('{{count}} منتجات');
  });

  it('3. per-store stock breakdown: product sheet tab & Stock list expandable row respect costs.view and stock_value.view', async () => {
    // Full permissions: shows store, qty, unit cost, and total value
    const sFull = renderAt('/a/inventaire/stock', {
      permissions: [...STOREKEEPER, 'stock_value.view', 'costs.view'],
      server: { valueView: true, costView: true },
    });
    const row = await screen.findByRole('row', { name: /IT-0101/ });
    await sFull.user.click(within(row).getByRole('button', { name: 'Afficher le stock par emplacement' }));
    const table = await screen.findByRole('table', { name: 'Stock par emplacement' });
    expect(within(table).getByText('Dépôt principal')).toBeInTheDocument();
    expect(within(table).getByText('Dépôt Ain Sebaâ')).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Coût unitaire' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Valeur totale' })).toBeInTheDocument();
    cleanup();

    // Without costs.view and without stock_value.view: neither cost nor value column appears on Product sheet tab
    const sMag = renderAt(`/a/inventaire/produits/${invItemId(1)}`, {
      permissions: STOREKEEPER,
      server: { valueView: false, costView: false },
    });
    const tab = await screen.findByRole('tab', { name: 'Stock par emplacement' });
    await sMag.user.click(tab);
    const pTable = await screen.findByRole('table', { name: 'Stock par emplacement' });
    expect(within(pTable).getByText('Dépôt principal')).toBeInTheDocument();
    expect(within(pTable).queryByRole('columnheader', { name: 'Coût unitaire' })).toBeNull();
    expect(within(pTable).queryByRole('columnheader', { name: 'Valeur totale' })).toBeNull();
    cleanup();

    // With stock_value.view ONLY (no costs.view): shows Valeur totale, hides Coût unitaire
    const sVal = renderAt(`/a/inventaire/produits/${invItemId(1)}`, {
      permissions: [...STOREKEEPER, 'stock_value.view'],
      server: { valueView: true, costView: false },
    });
    await sVal.user.click(await screen.findByRole('tab', { name: 'Stock par emplacement' }));
    const vTable = await screen.findByRole('table', { name: 'Stock par emplacement' });
    expect(within(vTable).getByRole('columnheader', { name: 'Valeur totale' })).toBeInTheDocument();
    expect(within(vTable).queryByRole('columnheader', { name: 'Coût unitaire' })).toBeNull();
    expect(sVal.calls(stockByLocation.name).length).toBeGreaterThanOrEqual(1);
  });

  it('4. Réassort counts open confirmed POs: missingQty, En commande & À commander columns, covered item shows 0', async () => {
    expect(missingQty({ minQtyBase: '100.000', qtyBase: '51.000', onOrderQtyBase: '60.000', suggestedQtyBase: '0.000' })).toBe(0);
    expect(missingQty({ minQtyBase: '100.000', qtyBase: '51.000', onOrderQtyBase: '30.000', suggestedQtyBase: '19.000' })).toBe(19);
    // Fallback when only onOrderQtyBase is supplied
    expect(missingQty({ minQtyBase: '50.000', qtyBase: '10.000', onOrderQtyBase: '25.000' })).toBe(15);

    renderAt('/a/inventaire/reassort', {
      overrides: [
        fixture(stockReorder, [
          { itemId: invItemId(1), code: 'IT-0101', name: 'Carreau 60x60 gris', unitCode: 'Unité', qtyBase: '51.000', minQtyBase: '100.000', onOrderQtyBase: '60.000', suggestedQtyBase: '0.000' },
          { itemId: invItemId(3), code: 'IT-0103', name: 'Robinet mitigeur', unitCode: 'Unité', qtyBase: '2.000', minQtyBase: '10.000', onOrderQtyBase: '5.000', suggestedQtyBase: '3.000' },
        ]),
      ],
    });
    await screen.findByRole('columnheader', { name: 'En commande' });
    expect(screen.getByRole('columnheader', { name: 'À commander' })).toBeInTheDocument();
    const rowCovered = screen.getByRole('row', { name: /IT-0101/ });
    expect(within(rowCovered).getByText('60,00')).toBeInTheDocument();
    expect(within(rowCovered).getByText('0,00')).toBeInTheDocument();
    const rowPartial = screen.getByRole('row', { name: /IT-0103/ });
    expect(within(rowPartial).getByText('5,00')).toBeInTheDocument();
    expect(within(rowPartial).getByText('3,00')).toBeInTheDocument();
  });
});

describe('Inventaire · interventions sur un bon', () => {
  async function gear(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name }));
    return within(await screen.findByRole('dialog', { name }));
  }

  it('releases the linked receipt version once on retry, with no cancellation or posting', async () => {
    const rec = { ...demoReceipts()[0]!, allocationVersion: 7, allocationReleased: false };
    const { user, calls } = renderAt(`/a/inventaire/receptions/${rec.id}`, {
      first: [failure(receiptsSetAllocation, 503, 'internal')],
      overrides: [fixture(receiptsGet, rec), fixture(receiptsSetAllocation, { id: rec.id })],
    });
    const modal = await gear(user, 'Annuler la réservation');
    expect(modal.getByText(/Le stock physique ne change pas/)).toBeInTheDocument();
    expect(calls(receiptsSetAllocation.name)).toHaveLength(0);
    const submit = modal.getByRole('button', { name: 'Libérer les quantités réservées' });
    await user.click(submit);
    expect(await modal.findByRole('alert')).toHaveTextContent(/réessayez/);
    await user.click(submit);
    await waitFor(() => expect(calls(receiptsSetAllocation.name)).toHaveLength(2));
    const sent = calls(receiptsSetAllocation.name);
    expect(sent[0]!.input).toEqual({ clientEventId: expect.any(String), drafts: [{ id: rec.id, version: 7 }], allocate: false });
    expect(sent[1]!.input).toEqual(sent[0]!.input);
    expect(calls('receipts.cancel')).toHaveLength(0);
    expect(calls(receiptsPost.name)).toHaveLength(0);
  });

  it('offers reallocation instead of posting on a released delivery and handles a stale version', async () => {
    const rec = { ...demoDeliveries()[0]!, allocationVersion: 2, allocationReleased: true };
    const { user, calls } = renderAt(`/a/inventaire/livraisons/${rec.id}`, {
      permissions: [...STOREKEEPER, 'sales.manage'],
      overrides: [fixture(deliveriesGet, rec), failure(deliveriesSetAllocation, 409, 'value_changed')],
    });
    const reserve = await screen.findByRole('button', { name: 'Réserver à nouveau' });
    expect(screen.queryByRole('button', { name: 'Valider' })).toBeNull();
    await user.click(reserve);
    const modal = within(await screen.findByRole('dialog', { name: 'Réserver à nouveau' }));
    await user.click(modal.getByRole('button', { name: 'Réserver à nouveau' }));
    expect(await modal.findByRole('alert')).toHaveTextContent(/Vérifiez les quantités/);
    expect(calls(deliveriesSetAllocation.name)[0]!.input).toMatchObject({ drafts: [{ id: rec.id, version: 2 }], allocate: true });
    expect(calls(deliveriesPost.name)).toHaveLength(0);
  });

  it('shows planned operations on an unnumbered note and preserves the query when closing', async () => {
    const rec = demoDeliveries()[0]!;
    rec.lines[0]!.allocatedQtyBase = '21.000';
    const { user, router, calls } = renderAt(`/a/inventaire/livraisons/${rec.id}?f=draft`, {
      overrides: [fixture(deliveriesGet, rec)],
    });
    await user.click(await screen.findByRole('button', { name: 'Opérations détaillées' }));
    const modal = within(await screen.findByRole('dialog', { name: 'Opérations détaillées' }));
    expect(calls(stockMoves.name)).toHaveLength(0);
    expect(modal.getByText(/Ces quantités sont prévues/)).toBeInTheDocument();
    expect(modal.getByText(/Réservé sur la commande/)).toHaveTextContent('21');
    await user.click(modal.getByText('Fermer', { selector: 'button' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.search).toBe('?f=draft');
  });

  it('a receipt copy retains the quantities, no order, old lot, scan, or financial amounts', async () => {
    const { user, inv, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`);
    const source = inv.receipts.get(INV_RECEIPTS.posted)!;
    Object.assign(source.lines[0]!, { batchNumber: 'TEST-L1', expiryDate: '2028-01-01', lineTotalCentimes: 56565 });
    const modal = await gear(user, 'Dupliquer');
    expect(calls(receiptsDraft.name)).toHaveLength(0);
    await user.click(modal.getByRole('button', { name: 'Créer le brouillon' }));
    await waitFor(() => expect(calls(receiptsDraft.name)).toHaveLength(1));
    const sent = calls(receiptsDraft.name)[0]!.input as OpInput<typeof receiptsDraft>;
    expect(sent).toMatchObject({ supplierId: source.supplierId, purchaseOrderId: null, photoPath: null,
      lines: [{ itemId: invItemId(2), qty: 500, batchNumber: null, expiryDate: null, poLineId: null }] });
    expect(sent.lines![0]).not.toHaveProperty('lineTotalCentimes');
    expect(calls(receiptsPost.name)).toHaveLength(0);
    expect(source.status).toBe('posted');
  });

  it('delivery duplication keeps the store and client but does not transfer goods or reopen the order', async () => {
    const { user, calls, inv } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`, {
      permissions: [...STOREKEEPER, 'sales.manage'],
    });
    const source = inv.deliveries.get(INV_DELIVERIES.posted)!;
    const modal = await gear(user, 'Dupliquer');
    await user.click(modal.getByRole('button', { name: 'Créer le brouillon' }));
    await waitFor(() => expect(calls(deliveriesCreate.name)).toHaveLength(1));
    expect(calls(deliveriesCreate.name)[0]!.input).toMatchObject({ customerId: source.customerId,
      salesOrderId: null, locationId: source.locationId, lines: [{ itemId: invItemId(2), qty: 50 }] });
    expect(calls(deliveriesPost.name)).toHaveLength(0);
    expect(source.status).toBe('posted');
  });

  it('list release uses the selected receipt revision and rejects mixed valid and posted rows as a whole', async () => {
    const { user, inv, calls } = renderAt('/a/inventaire/receptions', {
      overrides: [fixture(receiptsSetAllocation, { id: INV_RECEIPTS.draft })],
    });
    Object.assign(inv.receipts.get(INV_RECEIPTS.draft)!, { allocationVersion: 5, allocationReleased: false });
    const draft = await screen.findByRole('row', { name: /17\/11\/2026/ });
    const posted = screen.getByRole('row', { name: /BRF-2026-0041/ });
    await user.click(within(draft).getByRole('checkbox'));
    await user.click(within(posted).getByRole('checkbox'));
    const button = () => screen.getByRole('button', { name: 'Annuler la réservation' });
    await user.click(button());
    const modal = within(await screen.findByRole('dialog', { name: 'Annuler la réservation' }));
    expect(modal.getByRole('alert')).toHaveTextContent(/Sélectionnez uniquement/);
    expect(modal.queryByRole('button', { name: 'Libérer les quantités réservées' })).toBeNull();
    await user.click(modal.getByRole('button', { name: 'Annuler' }));
    await user.click(within(posted).getByRole('checkbox'));
    await user.click(button());
    await user.click(await screen.findByRole('button', { name: 'Libérer les quantités réservées' }));
    await waitFor(() => expect(calls(receiptsSetAllocation.name)).toHaveLength(1));
    expect(calls(receiptsSetAllocation.name)[0]!.input).toMatchObject({
      allocate: false, drafts: [{ id: INV_RECEIPTS.draft, version: 5 }],
    });
  });

  it('quarantines only after a reason, explicit lot, available quantity and confirmation, with safe retry', async () => {
    const lot = lotRow(77, 'TEST-OLD', '2020-01-01', '3.000');
    const { user, inv, calls } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.draft}`, {
      first: [failure(stockScrap, 503, 'internal')],
      overrides: [fixture(stockOnHand, lotPage([lot, lotRow(2, 'TEST-OTHER', null, '25.000', locId(2))]))],
    });
    const modal = await gear(user, 'Mettre au rebut');
    const select = await modal.findByRole('combobox', { name: 'Lot' });
    expect(modal.queryByText(/TEST-OTHER/)).toBeNull();
    await user.selectOptions(select, lot.batchId);
    expect(modal.getByText('01/01/2020')).toBeInTheDocument();
    const qty = modal.getByRole('textbox', { name: /Quantité/ });
    await user.type(qty, '4');
    await user.type(modal.getByRole('textbox', { name: /Motif/ }), 'Périmé');
    const check = modal.getByRole('button', { name: 'Vérifier le mouvement' });
    await user.click(check);
    expect(modal.getByRole('alert')).toHaveTextContent(/quantité disponible/);
    await user.clear(qty);
    await user.type(qty, '2,5');
    await user.click(check);
    expect(qty).toBeDisabled();
    expect(calls(stockScrap.name)).toHaveLength(0);
    const confirm = modal.getByRole('button', { name: 'Confirmer la mise au rebut' });
    await user.click(confirm);
    expect(await modal.findByRole('alert')).toHaveTextContent(/réessayez/);
    expect(select).toBeDisabled();
    await user.click(confirm);
    await waitFor(() => expect(calls(stockScrap.name)).toHaveLength(2));
    const sent = calls(stockScrap.name);
    expect(sent[0]!.input).toMatchObject({ itemId: invItemId(1), fromLocationId: locId(1),
      batchId: lot.batchId, qtyBase: 2.5, reason: 'Périmé' });
    expect(sent[1]!.input).toEqual(sent[0]!.input);
    expect(inv.deliveries.get(INV_DELIVERIES.draft)!.status).toBe('draft');
  });

  it('a posted receipt constrains quarantine to its own lot and store', async () => {
    const here = lotRow(1, 'TEST-HERE', null, '8.000');
    const other = lotRow(2, 'TEST-ELSE', null, '25.000');
    const { user, inv, calls } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`, {
      overrides: [fixture(stockOnHand, lotPage([other, here]))],
    });
    Object.assign(inv.receipts.get(INV_RECEIPTS.posted)!.lines[0]!, { itemId: invItemId(1), batchNumber: here.batchNumber });
    const modal = await gear(user, 'Mettre au rebut');
    expect(await modal.findByText('TEST-HERE')).toBeInTheDocument();
    expect(modal.queryByText(/TEST-ELSE/)).toBeNull();
    expect(calls(stockScrap.name)).toHaveLength(0);
  });

  it('an observer can print a receipt without seeing stock writes', async () => {
    const { user } = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`, {
      permissions: ['stock.view_movements', 'purchases.view'],
    });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Imprimer' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Dupliquer|Mettre au rebut|Annuler la réservation/ })).toBeNull();
  });
});
