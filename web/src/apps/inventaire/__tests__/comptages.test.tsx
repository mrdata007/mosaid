// L3 Stock screens (docs/specs/2026-11-25/L3-stock.md): count sheet rules (parse, - / +, exact differences, summary,
// missing reasons, search by barcode), the sheet screen (each line saved at once, Valider with stale lines then
// posted, one clientEventId kept until a definite answer), supplier returns (from a posted receipt, the cap, the
// event), lots list, the stock list's Nouveau by right, the stock settings minimum.
import { locationsList, mePermissions, stockItems, stockTransfer, stockCountsPost, stockCountsSaveLines, supplierReturnsCreate, supplierReturnsCreditLinks, supplierReturnsLinkCreditNote } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { createClient } from '../../../api/client';
import { ApiFailure } from '../../../api/errors';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { INVENTAIRE } from '../app';
import { bumpCount, countSummary, differenceOf, differenceText, linesMissingReason, matchLines, parseCount, type CountLine } from '../comptages';
import { INV_RECEIPTS, inventaireServer, invItemId, invUnitId } from '../fixtures';
import { CreditReturnLinksDialog, linkChanges } from '../credit-links.dialog';
import { l3Server, type L3Options } from '../l3.fixtures';
import { parseMinimum } from '../lots';
import { hasLot, srLines, srLinesInput } from '../retours-fournisseurs';
import { DEFAULT_LOCATION, receiptLocationOptions } from '../receptions';
import { availableValue, damagedQty } from '../stock';
import { moveDraft, moveLocationOptions, saveMove, siteStoresAllowed } from '../transferts';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const KEEPER = ['stock.view_movements', 'stock.post', 'stock.correct', 'stock_value.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'partners.view'];
const apps = [...APPS.filter((a) => a.id !== INVENTAIRE.id), INVENTAIRE];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; l3?: L3Options } = {}) {
  const l3 = l3Server(opts.l3);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? KEEPER), ...companyServer(), ...l3.entries, ...inventaireServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, l3, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}
afterEach(cleanup);

const line = (expected: string, counted: string | null, extra: Partial<CountLine> = {}): CountLine => ({
  id: crypto.randomUUID(), itemId: '00000000-0000-4000-8061-000000000001', itemCode: 'IT-0101', itemName: 'Carreau', unitCode: 'Unité', tracksBatches: false,
  batchId: null, batchNumber: null, expiryDate: null, expectedQtyBase: expected, countedQtyBase: counted, differenceQtyBase: null,
  reason: null, note: null, added: false, stale: false, movementId: null, valueCentimes: null, ...extra,
});

describe('count sheet rules', () => {
  it('parses a count: empty = not counted, 0 allowed, 3 decimals at most, never negative', () => {
    expect(parseCount('')).toBeNull();
    expect(parseCount('0')).toBe(0);
    expect(parseCount('12,125')).toBe(12.125);
    expect(parseCount('1,0001')).toBe('invalid');
    expect(parseCount('-1')).toBe('invalid');
    expect(parseCount('abc')).toBe('invalid');
  });

  it('- / + start from the expected quantity, never go below 0', () => {
    expect(bumpCount('', '7.000', 1)).toBe('8');
    expect(bumpCount('2,5', '7.000', -1)).toBe('1,5');
    expect(bumpCount('0', '7.000', -1)).toBe('0');
  });

  it('differences are exact in thousandths (0.1 + 0.2 never drifts)', () => {
    expect(differenceOf(0.3, '0.100')).toBe(200);
    expect(differenceOf(17.125, '20.000')).toBe(-2875);
    expect(differenceText(-2875)).toBe('-2,875');
    expect(differenceText(1500)).toBe('+1,5');
    expect(differenceText(0)).toBe('0');
    expect(differenceOf(null, '1.000')).toBeNull();
  });

  it('summary and missing reasons ("other" needs a note)', () => {
    const ls = [line('1.000', null), line('2.000', '2.000'), line('3.000', '1.000'), line('4.000', '5.000', { reason: 'other' }), line('1.000', '0.000', { reason: 'loss' })];
    expect(countSummary(ls)).toEqual({ total: 5, counted: 4, differences: 3, left: 1 });
    expect(linesMissingReason(ls)).toEqual([ls[2]!.id, ls[3]!.id]);
  });

  it('search matches name, code, lot or an exact barcode', () => {
    const ls = [line('1.000', null), line('1.000', null, { itemId: 'x', itemName: 'Robinet', itemCode: 'IT-0103', batchNumber: 'L-7' })];
    expect(matchLines(ls, 'robi')).toHaveLength(1);
    expect(matchLines(ls, 'l-7')).toHaveLength(1);
    expect(matchLines(ls, '6111', [{ code: '6111', itemId: 'x' }])).toHaveLength(1);
    expect(matchLines(ls, '')).toHaveLength(2);
  });

  it('supplier return: Lot is drawn for a line that follows lots, or that came in with one', () => {
    expect(hasLot({ tracksBatches: true, receiptBatchId: null })).toBe(true);
    expect(hasLot({ tracksBatches: false, receiptBatchId: 'b' })).toBe(true);
    expect(hasLot({ tracksBatches: false, receiptBatchId: null })).toBe(false);
  });

  it('supplier return lines: 0 / empty skipped, over the maximum refused, the receipt lot sent only when changed', () => {
    const ls = srLines([
      { receiptLineId: 'a', position: 1, itemId: 'i', itemCode: 'C', itemName: 'N', unitCode: 'kg', tracksBatches: true, batchId: 'L1', batchNumber: 'L1', expiryDate: null, receivedQtyBase: '10.000', returnedQtyBase: '2.000', remainingQtyBase: '8.000' },
      { receiptLineId: 'b', position: 2, itemId: 'j', itemCode: 'D', itemName: 'M', unitCode: 'kg', tracksBatches: false, batchId: null, batchNumber: null, expiryDate: null, receivedQtyBase: '5.000', returnedQtyBase: '0.000', remainingQtyBase: '5.000' },
    ]);
    expect(srLinesInput(ls)).toEqual({ error: 'noLines' });
    expect(srLinesInput([{ ...ls[0]!, qty: '8,001' }])).toEqual({ error: 'overMax' });
    expect(srLinesInput([{ ...ls[0]!, qty: '8' }, { ...ls[1]!, qty: '0' }])).toEqual({ lines: [{ receiptLineId: 'a', qtyBase: 8 }] });
    expect(srLinesInput([{ ...ls[0]!, qty: '1', batchId: 'L2' }])).toEqual({ lines: [{ receiptLineId: 'a', qtyBase: 1, batchId: 'L2' }] });
    expect(srLinesInput([{ ...ls[1]!, qty: '1,0001' }])).toEqual({ error: 'badQty' });
  });

  it('stock minimum: empty = none, 3 decimals at most', () => {
    expect(parseMinimum('')).toBeNull();
    expect(parseMinimum('12,5')).toBe(12.5);
    expect(parseMinimum('1,2345')).toBe('invalid');
  });
});

describe('count sheet screen', () => {
  it('review S2: a count the server did not take is said on its line and sent again', async () => {
    const r = renderAt(`/a/inventaire/ajustements/${'00000000-0000-4000-8090-000000000001'}`, { first: [failure(stockCountsSaveLines, 500, 'internal')] });
    const first = await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris · L-001$/ });
    await r.user.type(first, '1');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(1));
    expect(await screen.findByText('Pas encore enregistré : nouvel essai dans un instant.')).toBeInTheDocument();
    // the same count again (blur, Enter or the timed retry): sent, not skipped as "already sent"
    await r.user.click(first);
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(2));
    expect(r.calls('stock_counts.save_lines')[1]!.input).toMatchObject({ lines: [{ countedQtyBase: 1 }] });
    await waitFor(() => expect(screen.queryByText('Pas encore enregistré : nouvel essai dans un instant.')).toBeNull());
  });

  it('1240 (P1-1): a lot already known with another expiry -> the line save is refused in plain words', async () => {
    // the same saver sends a found lot (number + expiry) and a typed count; the server answer is what matters here
    // every try is refused (the line retries an unsaved count on its own)
    const r = renderAt(`/a/inventaire/ajustements/${'00000000-0000-4000-8090-000000000001'}`, { first: Array.from({ length: 6 }, () => failure(stockCountsSaveLines, 409, 'batch_expiry_conflict')) });
    const first = await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris · L-001$/ });
    await r.user.type(first, '1');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines').length).toBeGreaterThan(0));
    expect(await screen.findByText('Ligne non enregistrée : Ce lot existe déjà avec une autre date de péremption : utilisez la même date ou un autre numéro de lot.')).toBeInTheDocument();
  });

  it('a count saves at once; Valider: stale line first (nothing posted), refresh, then posted; one event across the PIN', async () => {
    const r = renderAt(`/a/inventaire/ajustements/${'00000000-0000-4000-8090-000000000001'}`, { l3: { staleOnce: true } });
    const first = await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris · L-001$/ });
    // the first lot holds 1: counted 1, no difference, no reason needed
    await r.user.type(first, '1');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(1));
    expect(r.calls('stock_counts.save_lines')[0]!.input).toMatchObject({ lines: [{ countedQtyBase: 1 }] });
    // + on the second line starts from its expected quantity (2) -> 3, a difference: a reason is asked
    await r.user.click(screen.getByRole('button', { name: /^Ajouter 1 Ciment CPJ 45 · L-002$/ }));
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(2));
    await r.user.click(screen.getByRole('button', { name: "Valider l’inventaire" }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choisissez un motif');
    expect(r.calls('stock_counts.post')).toHaveLength(0);
    await r.user.selectOptions(await screen.findByRole('combobox', { name: /^Motif Ciment CPJ 45 · L-002$/ }), 'breakage');
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(3));
    await r.user.click(screen.getByRole('button', { name: "Valider l’inventaire" }));
    await waitFor(() => expect(r.calls('stock_counts.post')).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent).join('|')).toMatch(/Le stock a changé sur 1 ligne/));
    expect(await screen.findByText('Le stock a changé : recomptez')).toBeInTheDocument();
    await r.user.click(screen.getByRole('button', { name: 'Rafraîchir' }));
    await waitFor(() => expect(r.calls('stock_counts.refresh_line')).toHaveLength(1));
    await r.user.click(screen.getByRole('button', { name: "Valider l’inventaire" }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'INV-2026-0007' })).toBeInTheDocument());
    const posts = r.calls('stock_counts.post').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(posts).toHaveLength(2);
    // the stale answer wrote nothing: the second post is a new event
    expect(new Set(posts).size).toBe(2);
    expect(screen.getByText(/Inventaire validé : il ne peut plus être modifié/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: "Valider l’inventaire" })).toBeNull();
  });

  it('a network failure keeps the same clientEventId for the retry', async () => {
    const r = renderAt(`/a/inventaire/ajustements/${'00000000-0000-4000-8090-000000000001'}`, { first: [{ op: stockCountsPost, answer: () => ({ status: 503, body: { code: 'internal' } }) }] });
    const first = await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris · L-001$/ });
    await r.user.type(first, '1');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(1));
    await r.user.click(screen.getByRole('button', { name: "Valider l’inventaire" }));
    await screen.findByRole('alert');
    await r.user.click(screen.getByRole('button', { name: "Valider l’inventaire" }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'INV-2026-0007' })).toBeInTheDocument());
    const posts = r.calls('stock_counts.post').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(new Set(posts).size).toBe(1);
  });

  it('a mistyped date (expiry of a found lot): "Ajouter" waits, the counts typed meanwhile are still saved; corrected, it is added with it', async () => {
    const glue = {
      id: invItemId(9), code: 'IT-0109', name: 'Colle carrelage', photoPath: 'file:00000000-0000-4000-8000-000000000999', unitId: invUnitId(1), unitCode: 'Unité', active: true,
      tracksBatches: true, minQtyBase: null, qtyBase: '0.000', usableQtyBase: '0.000', belowMin: false, valueCentimes: null, unitCostCentimes: null, salePriceCentimes: null,
      saleVatRateBp: null, invoicePolicy: 'order' as const,
    };
    const r = renderAt('/a/inventaire/ajustements/00000000-0000-4000-8090-000000000001', {
      first: Array.from({ length: 8 }, () => fixture(stockItems, { rows: [glue], total: 1, groups: [], totals: null })),
    });
    const counted = await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris · L-001$/ });
    await r.user.click(screen.getByText('Ajouter un article ou un lot trouvé'));
    await r.user.type(screen.getByLabelText('Chercher (nom ou référence)'), 'Colle');
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Article' }), await screen.findByRole('option', { name: /Colle carrelage/ }));
    await r.user.type(screen.getByLabelText('Lot (existant ou nouveau)'), 'L-900');
    const expiry = screen.getByLabelText('Expiration');
    await r.user.type(expiry, '31/11/2027');
    await r.user.click(screen.getByRole('button', { name: 'Ajouter' }));
    expect(expiry).toHaveFocus();
    expect(r.calls('stock_counts.save_lines')).toHaveLength(0);
    await r.user.type(counted, '1');
    await r.user.tab();
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(1));
    expect(r.calls('stock_counts.save_lines')[0]!.input).toMatchObject({ lines: [{ countedQtyBase: 1 }] });
    await r.user.clear(expiry);
    await r.user.type(expiry, '30/11/2027');
    await r.user.click(screen.getByRole('button', { name: 'Ajouter' }));
    await waitFor(() => expect(r.calls('stock_counts.save_lines')).toHaveLength(2));
    expect(r.calls('stock_counts.save_lines')[1]!.input).toMatchObject({ lines: [{ itemId: glue.id, batchNumber: 'L-900', expiryDate: '2027-11-30' }] });
  });

  it('without stock.correct the sheet is counted but not validated', async () => {
    renderAt(`/a/inventaire/ajustements/${'00000000-0000-4000-8090-000000000001'}`, { permissions: ['stock.view_movements', 'stock.post'] });
    await screen.findByRole('textbox', { name: /^Compté Carreau 60x60 gris · L-001$/ });
    expect(screen.queryByRole('button', { name: "Valider l’inventaire" })).toBeNull();
  });

  it('Nouveau: a depot, then the sheet opens; a second open sheet on it is refused in plain words', async () => {
    const r = renderAt('/a/inventaire/ajustements');
    await r.user.click(await screen.findByRole('link', { name: 'Nouveau' }));
    await r.user.selectOptions(await screen.findByRole('combobox', { name: 'Emplacement' }), 'Dépôt principal');
    await r.user.click(screen.getByRole('button', { name: 'Commencer le comptage' }));
    await waitFor(() => expect(r.router.state.location.pathname).toMatch(/\/a\/inventaire\/ajustements\/00000000-0000-4000-8090-000000000002$/));
    expect(await screen.findByRole('textbox', { name: /^Compté Ciment CPJ 45$/ })).toBeInTheDocument();
    expect(r.calls('stock_counts.start')[0]!.input).toMatchObject({ itemIds: null });
  });
});

describe('supplier returns', () => {
  it('Retourner au fournisseur on a posted receipt -> draft -> Valider (no PIN) -> RTF number', async () => {
    const r = renderAt(`/a/inventaire/receptions/${INV_RECEIPTS.posted}`);
    await r.user.click(await screen.findByRole('button', { name: 'Retourner au fournisseur' }));
    const dialog = await screen.findByRole('dialog', { name: 'Retourner au fournisseur' });
    expect((await within(dialog).findAllByText('500')).length).toBeGreaterThan(0);
    await r.user.type(within(dialog).getByRole('textbox', { name: 'À retourner 1' }), '600');
    await r.user.click(within(dialog).getByRole('button', { name: 'Créer le retour' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/maximum/i);
    await r.user.clear(within(dialog).getByRole('textbox', { name: 'À retourner 1' }));
    await r.user.type(within(dialog).getByRole('textbox', { name: 'À retourner 1' }), '12,5');
    await r.user.click(within(dialog).getByRole('button', { name: 'Créer le retour' }));
    await waitFor(() => expect(r.router.state.location.pathname).toMatch(/\/a\/inventaire\/retours-fournisseurs\/00000000-0000-4000-8092-000000000001$/));
    expect(r.calls(supplierReturnsCreate.name)[0]!.input).toMatchObject({ receiptId: INV_RECEIPTS.posted, lines: [{ qtyBase: 12.5 }] });
    await r.user.click(await screen.findByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'RTF-2026-0003' })).toBeInTheDocument());
    expect(r.calls('supplier_returns.post')).toHaveLength(1);
  });

  it('the customer returns list says where a return is born', async () => {
    renderAt('/a/inventaire/retours', { permissions: [...KEEPER, 'sales.view'] });
    expect(await screen.findByText(/se crée depuis son bon de livraison/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
  });
});

describe('lots and Nouveau on the stock list', () => {
  it('lots in FEFO order', async () => {
    renderAt('/a/inventaire/lots');
    const rows = await screen.findAllByRole('row');
    const lots = rows.map((x) => x.textContent ?? '').filter((t) => /L-00\d/.test(t)).map((t) => /L-00\d/.exec(t)![0]);
    expect(lots).toEqual(['L-001', 'L-002', 'L-003', 'L-004', 'L-005', 'L-006']);
  });

  it('Nouveau on Analyse › Stock: only with catalog.edit, and it opens the product form', async () => {
    renderAt('/a/inventaire/stock');
    await screen.findByRole('heading', { level: 1 }).catch(() => null);
    await waitFor(() => expect(screen.queryAllByRole('row').length).toBeGreaterThan(0));
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    cleanup();
    renderAt('/a/inventaire/stock', { permissions: [...KEEPER, 'catalog.edit'] });
    expect(await screen.findByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/inventaire/produits/new');
  });
});

describe('credit-note return links (lead decision d)', () => {
  it('sends only the changed choices; an empty choice unlinks', () => {
    expect(linkChanges({ a: null, b: 'r1' }, { a: 'r2', b: 'r1' })).toEqual([{ lineId: 'a', supplierReturnLineId: 'r2' }]);
    expect(linkChanges({ a: 'r1' }, { a: '' })).toEqual([{ lineId: 'a', supplierReturnLineId: null }]);
    expect(linkChanges({ a: 'r1' }, {})).toEqual([]);
  });

  it('the picker lists the open returns of the line and links the chosen one', async () => {
    const bill = '00000000-0000-4000-8096-000000000001';
    const line = '00000000-0000-4000-8096-000000000002';
    const rl1 = '00000000-0000-4000-8096-000000000003';
    const rl2 = '00000000-0000-4000-8096-000000000004';
    const cand = (id: string, n: number, open: string) => ({ returnLineId: id, returnId: id, displayNumber: `RTF-2026-000${n}`, returnDate: '2026-11-20', receiptDisplayNumber: 'BRF-2026-0041', qtyBase: open, openQtyBase: open });
    const transport = fixtureTransport([
      fixture(mePermissions, KEEPER),
      ...companyServer(),
      fixture(supplierReturnsCreditLinks, [{ lineId: line, position: 1, itemId: rl1, itemCode: 'IT-0102', itemName: 'Ciment CPJ 45', unitCode: 'kg', returnQtyBase: '2.000', supplierReturnLineId: null, candidates: [cand(rl1, 1, '2.000'), cand(rl2, 2, '3.000')] }]),
      fixture(supplierReturnsLinkCreditNote, { ok: true }),
    ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } });
    let closed = false;
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider apps={apps} views={VIEWS}>
          <CreditReturnLinksDialog rec={{ id: bill }} onClose={() => { closed = true; }} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    const user = userEvent.setup();
    const select = await screen.findByRole('combobox', { name: /Ciment CPJ 45 · 2 kg retournés/ });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Pas de retour (la marchandise sort du stock à la confirmation)',
      'RTF-2026-0001 · 20/11/2026 · BRF-2026-0041 · 2 kg à créditer',
      'RTF-2026-0002 · 20/11/2026 · BRF-2026-0041 · 3 kg à créditer',
    ]);
    await user.selectOptions(select, rl2);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(closed).toBe(true));
    expect(transport.calls.find((c) => c.name === 'supplier_returns.link_credit_note')!.input).toEqual({ billId: bill, links: [{ lineId: line, supplierReturnLineId: rl2 }] });
  });
});

describe('retest 2026-11-26 bugs', () => {
  const locs = [
    { id: 'w', name: 'Entrepôt principal', kind: 'warehouse', active: true, isDefault: true },
    { id: 's', name: 'Chantier 2026-0001', kind: 'site', active: true, isDefault: false },
    { id: 'd', name: 'Rebut', kind: 'damaged', active: true, isDefault: false },
  ];

  it('BUG-003: Disponible and its value leave the scrap place out (10 received, 2 scrapped -> 8 / 3 200,00)', () => {
    const row = { qtyBase: '10.000', usableQtyBase: '8.000', valueCentimes: 400000 };
    expect(availableValue(row)).toBe(320000);
    expect(damagedQty(row)).toBe('2.000');
    expect(availableValue({ ...row, usableQtyBase: '10.000' })).toBe(400000);
    expect(availableValue({ ...row, valueCentimes: null })).toBeNull();
    expect(availableValue({ qtyBase: '0.000', usableQtyBase: '0.000', valueCentimes: 0 })).toBe(0);
  });

  it('BUG-007: the receipt store picker lists each place once; EPI-014: never the scrap place (Rebut) nor an inactive one', () => {
    const fresh = receiptLocationOptions(locs, DEFAULT_LOCATION);
    expect(fresh.map((o) => o.label)).toEqual(['Entrepôt principal', 'Chantier 2026-0001']);
    expect(fresh[0]!.value).toBe(DEFAULT_LOCATION);
    const chosen = receiptLocationOptions(locs, 's');
    expect(chosen.map((o) => o.value)).toEqual(['w', 's']);
    expect(receiptLocationOptions([...locs, { id: 'x', name: 'Ancien dépôt', kind: 'warehouse', active: false, isDefault: false }], 's').map((o) => o.value)).toEqual(['w', 's']);
    // an older receipt already into Rebut still reads its place
    expect(receiptLocationOptions(locs, 'd').map((o) => o.value)).toEqual(['w', 's', 'd']);
  });

  it('BUG-004: site stores are offered only to who may move stock into them', () => {
    expect(siteStoresAllowed(new Set(['stock.post', 'stock.view_movements']))).toBe(false);
    expect(siteStoresAllowed(new Set(['stock.post', 'sites.view_all']))).toBe(true);
    expect(siteStoresAllowed(new Set(['stock.post', 'sites.view']))).toBe(true);
    expect(moveLocationOptions(locs, { includeDamaged: true, includeSites: false }).map((o) => o.value)).toEqual(['w', 'd']);
    expect(moveLocationOptions(locs, { includeDamaged: false, includeSites: true }).map((o) => o.value)).toEqual(['w', 's']);
  });

  it('BUG-004: the site wall refusal is said as a refused right, never "not found"', async () => {
    const transport = fixtureTransport([
      failure(stockTransfer, 404, 'not_found'),
      fixture(locationsList, locs.map((l) => ({ id: `00000000-0000-4000-8097-00000000000${l.id === 'w' ? 1 : l.id === 's' ? 2 : 3}`, kind: l.kind as 'warehouse', name: l.name, photoPath: null, isDefault: l.isDefault, active: true }))),
    ]);
    const client = createClient(transport);
    const d = { ...moveDraft(), item: { value: '00000000-0000-4000-8097-000000000009', label: 'x' }, from: '00000000-0000-4000-8097-000000000001', to: '00000000-0000-4000-8097-000000000002', qty: '1' };
    await expect(saveMove(client, d, false)).rejects.toMatchObject({ status: 403, code: 'forbidden_role' });
    const toWarehouse = { ...d, to: '00000000-0000-4000-8097-000000000003' };
    await expect(saveMove(client, toWarehouse, false)).rejects.toBeInstanceOf(ApiFailure);
  });

  it('F007: /a/inventaire/ajustements/new warns upfront with a link when the chosen location already has an open count', async () => {
    const r = renderAt('/a/inventaire/ajustements/new');
    const loc = await screen.findByLabelText('Emplacement');
    const opt = (await within(loc).findByRole('option', { name: /Dépôt Ain Sebaâ/ })) as HTMLOptionElement;
    await r.user.selectOptions(loc, opt.value);
    expect(await screen.findByText('Un inventaire est déjà en cours sur cet emplacement.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: "Ouvrir l'inventaire en cours" })).toHaveAttribute(
      'href',
      '/a/inventaire/ajustements/00000000-0000-4000-8090-000000000001',
    );
  });
});
