// GW5 bons de retour: the pure helpers (lines typed -> op lines, buttons by state, the form's draft from the server's
// figures, the BL smart button, the overview card), then the screens on the invented server: Retourner on a posted
// BL -> the draft BR -> Valider (numbered by the server, the BL shows Retourné), refusals in plain French
// (over_returned, return_invoiced "Déjà facturé : faites un avoir", document_linked on the BL), the Retours list.
import { deliveryReturnsCreate, deliveryReturnsPost, mePermissions, type OpInput } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { createQueryClient } from '../../../api/query';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleMenu } from '../../registry';
import { INVENTAIRE } from '../app';
import { INV_DELIVERIES, INV_RETURNS, invDeliveryLineId, inventaireServer, type InventaireOptions } from '../fixtures';
import { deliveryActions, type Delivery } from '../livraisons';
import { overviewCards } from '../overview';
import { noteReturnsButton, returnActions, returnDraft, returnHeaderInput, returnLinesInput, validateReturn, type DeliveryReturn } from '../retours';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const OFFICE = ['stock.view_movements', 'sales.view', 'sales.manage', 'sales.post', 'partners.view'];
const apps = [...APPS.filter((a) => a.id !== INVENTAIRE.id), INVENTAIRE];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; server?: InventaireOptions } = {}) {
  const inv = inventaireServer(opts.server);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? OFFICE), ...companyServer(), ...inv.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, inv, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const line = (id: string, qty: string, returnTo: 'stock' | 'damaged' = 'stock') => ({ noteLineId: id, qty, returnTo });

describe('typed lines -> delivery_returns lines', () => {
  it('empty and 0 are not returned; a comma decimal is read; nothing typed = noLine; letters or a sign = badQty', () => {
    expect(returnLinesInput([line('a', ''), line('b', '0')])).toEqual({ error: 'noLine' });
    expect(returnLinesInput([line('a', '3'), line('b', ''), line('c', '1,5', 'damaged')])).toEqual({
      lines: [
        { deliveryNoteLineId: 'a', qty: 3, returnTo: 'stock' },
        { deliveryNoteLineId: 'c', qty: 1.5, returnTo: 'damaged' },
      ],
    });
    expect(returnLinesInput([line('a', 'trois')])).toEqual({ error: 'badQty' });
    expect(returnLinesInput([line('a', '-2')])).toEqual({ error: 'badQty' });
  });

  it('the header: an empty note is null; date and location left to the database when null', () => {
    expect(returnHeaderInput({ reason: 'abime', returnDate: null, locationId: null, note: '  ' })).toEqual({ reason: 'abime', returnDate: null, locationId: null, note: null });
    expect(returnHeaderInput({ reason: null, returnDate: '2026-11-18', locationId: 'x', note: ' carton ouvert ' }).note).toBe('carton ouvert');
  });
});

const BR_BASE = {
  id: INV_RETURNS.draft,
  number: null,
  year: null,
  displayNumber: null,
  status: 'draft' as const,
  reason: 'abime' as const,
  returnDate: '2026-11-17',
  deliveryNoteId: INV_DELIVERIES.posted,
  deliveryNoteNumber: 'BL-2026-0211',
  customerId: INV_DELIVERIES.posted,
  customerName: 'Riad Tamesna',
  createdAt: '2026-11-17T11:00:00Z',
  locationId: INV_DELIVERIES.posted,
  note: null,
  lines: [{ position: 1, deliveryNoteLineId: 'l1', itemId: 'i1', description: 'Carreau', unitId: 'u1', qty: '2.000', returnTo: 'damaged' as const, batchId: null, deliveredQty: '50.000', returnedQty: '5.000' }],
};
const NOTE_LINES = [
  { id: 'l1', position: 1, itemId: 'i1', description: 'Carreau', unitId: 'u1', qty: '50.000', salesOrderLineId: null, returnedQty: '5.000', draftReturnQty: '2.000' },
  { id: 'l2', position: 2, itemId: 'i2', description: 'Colle', unitId: 'u1', qty: '4.000', salesOrderLineId: null, returnedQty: '0.000', draftReturnQty: '0.000' },
];

describe('the BR form', () => {
  it('a draft shows every line of its note (the others empty); a posted BR its own lines; figures are the server’s', () => {
    const draft = returnDraft({ ...BR_BASE, noteLines: NOTE_LINES } as DeliveryReturn);
    expect(draft.lines.map((l) => [l.noteLineId, l.delivered, l.returned, l.qty, l.returnTo])).toEqual([
      ['l1', '50.000', '5.000', '2', 'damaged'],
      ['l2', '4.000', '0.000', '', 'stock'],
    ]);
    const posted = returnDraft({ ...BR_BASE, status: 'posted', displayNumber: 'BR-2026-0007', noteLines: null } as DeliveryReturn);
    expect(posted.lines).toHaveLength(1);
    expect(validateReturn({ ...draft, lines: draft.lines.map((l) => ({ ...l, qty: '' })) })).toEqual({ lines: 'noLines' });
    expect(validateReturn(draft)).toEqual({});
  });

  it('buttons by state: Brouillon = Valider (sales.post) · Annuler (sales.manage); Fait = Imprimer (BR PDF); Annulé = none', () => {
    const draft = returnActions({ ...BR_BASE, noteLines: null } as DeliveryReturn);
    expect(draft.map((a) => [a.id, a.needs])).toEqual([
      ['validate', ['sales.post']],
      ['cancel', ['sales.manage']],
    ]);
    expect(returnActions({ ...BR_BASE, status: 'posted', noteLines: null } as DeliveryReturn).map((a) => [a.id, a.pdf])).toEqual([['print', 'delivery_return']]);
    expect(returnActions({ ...BR_BASE, status: 'cancelled', noteLines: null } as DeliveryReturn)).toEqual([]);
  });
});

describe('on the delivery note', () => {
  const note = (returns: Delivery['returns']) => ({ id: 'n', customerName: 'Riad Tamesna', status: 'posted', returns, lines: [] }) as unknown as Delivery;
  it('Retourner on a posted note only, for sales.manage', () => {
    const posted = deliveryActions(note([])).find((a) => a.id === 'return');
    expect(posted?.needs).toEqual(['sales.manage']);
    expect(posted?.stub).toBeUndefined();
    expect(deliveryActions({ ...note([]), status: 'draft' }).some((a) => a.id === 'return')).toBe(false);
  });

  it('Retours smart button: none without a live return; one opens it; several open the list; cancelled ones do not count', () => {
    expect(noteReturnsButton(note([]))).toBeNull();
    expect(noteReturnsButton(note([{ id: 'r1', displayNumber: null, status: 'cancelled', returnDate: '2026-11-15' }]))).toBeNull();
    const one = noteReturnsButton(note([{ id: 'r1', displayNumber: 'BR-2026-0007', status: 'posted', returnDate: '2026-11-15' }]))!;
    expect([one.count, one.to]).toEqual([1, '/a/inventaire/retours/r1']);
    const two = noteReturnsButton(note([
      { id: 'r1', displayNumber: 'BR-2026-0007', status: 'posted', returnDate: '2026-11-15' },
      { id: 'r2', displayNumber: null, status: 'draft', returnDate: '2026-11-17' },
    ]))!;
    expect(two.count).toBe(2);
    expect(two.to).toBe('/a/inventaire/retours?q=customer%3ARiad%20Tamesna');
  });

  it('the overview: a Retours card after Livraisons, "N À traiter" = the drafts; none without the figure', () => {
    const cards = overviewCards({ receiptsDraft: null, receiptsCheck: null, deliveriesDraft: 1, internal: false, returnsDraft: 2 });
    expect(cards.map((c) => c.id)).toEqual(['deliveries', 'returns']);
    expect(cards[1]!.todo).toEqual({ count: 2, to: '/a/inventaire/retours?f=draft' });
    expect(overviewCards({ receiptsDraft: null, receiptsCheck: null, deliveriesDraft: 1, internal: false, returnsDraft: null }).map((c) => c.id)).toEqual(['deliveries']);
  });

  it('the menu: Retours beside Livraisons, sales.view', () => {
    expect(JSON.stringify(visibleMenu(INVENTAIRE, new Set(OFFICE)))).toContain('"retours"');
    expect(JSON.stringify(visibleMenu(INVENTAIRE, new Set(['stock.view_movements'])))).not.toContain('"retours"');
  });
});

describe('screens', () => {
  it('posted BL -> Retourner 3 of 10 -> the draft BR -> Valider: numbered BR-2026-0008, the BL shows Retourné 3', async () => {
    const { user, router, calls, inv } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.postedTen}`);
    await user.click(await screen.findByRole('button', { name: 'Retourner' }));
    const dialog = screen.getByRole('dialog', { name: 'Retourner des produits' });
    expect(within(dialog).getByRole('cell', { name: 'Carreau 60x60 gris' })).toBeTruthy();
    // nothing typed: said, nothing sent
    await user.click(within(dialog).getByRole('button', { name: 'Créer le retour' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Indiquez au moins une quantité à retourner.');
    expect(calls(deliveryReturnsCreate.name)).toHaveLength(0);
    await user.type(within(dialog).getByRole('textbox', { name: 'Qté à retourner 1' }), '3');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Motif' }), 'Erreur');
    await user.click(within(dialog).getByRole('button', { name: 'Créer le retour' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/inventaire\/retours\/[0-9a-f-]{36}$/));
    const sent = calls(deliveryReturnsCreate.name)[0]!.input as OpInput<typeof deliveryReturnsCreate>;
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent).toMatchObject({ deliveryNoteId: INV_DELIVERIES.postedTen, reason: 'erreur', lines: [{ deliveryNoteLineId: invDeliveryLineId(4, 1), qty: 3, returnTo: 'stock' }] });
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'BR-2026-0008' })).toBeTruthy();
    expect((calls(deliveryReturnsPost.name)[0]!.input as { clientEventId: string }).clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.getByRole('button', { name: 'Imprimer' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Valider' })).toBeNull();
    expect([...inv.returns.values()].find((r) => r.number === 8)?.status).toBe('posted');
    // the BL: Retourné 3 on the line, a Retours smart button
    await user.click(screen.getByRole('link', { name: /Bon de livraison/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/inventaire/livraisons/${INV_DELIVERIES.postedTen}`));
    const row = (await screen.findAllByRole('row')).find((r) => r.textContent?.includes('Carreau 60x60 gris'))!;
    expect(within(row).getByText('3')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Retours/ })).toBeTruthy();
  });

  it('over_returned is said in plain words; the draft stays a draft', async () => {
    const { user } = renderAt(`/a/inventaire/retours/${INV_RETURNS.draft}`, { first: [failure(deliveryReturnsPost, 400, 'over_returned')] });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Quantité supérieure au reste à retourner sur ce bon de livraison (livré moins déjà retourné ou déjà passé en avoir). Baissez la quantité.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Brouillon' })).toBeTruthy();
  });

  it('a note already invoiced: "Déjà facturé : faites un avoir"', async () => {
    const { user } = renderAt(`/a/inventaire/retours/${INV_RETURNS.draft}`, { server: { invoicedNotes: [INV_DELIVERIES.posted] } });
    await user.click(await screen.findByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/Cette livraison est reprise sur une facture.*faites un avoir/)).toBeTruthy();
  });

  it('a draft is edited in place: every note line, the quantity saved by delivery_returns.update', async () => {
    const { user, inv } = renderAt(`/a/inventaire/retours/${INV_RETURNS.draft}`);
    const qty = await screen.findByRole('textbox', { name: 'Qté retournée 1' });
    await user.clear(qty);
    await user.type(qty, '4');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(inv.returns.get(INV_RETURNS.draft)!.lines[0]!.qty).toBe(4));
    expect(screen.queryByRole('button', { name: /Ajouter/ })).toBeNull();
  });

  it('Annuler a draft BR (asks first)', async () => {
    const { user, inv } = renderAt(`/a/inventaire/retours/${INV_RETURNS.draft}`);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuler le retour' }));
    await waitFor(() => expect(inv.returns.get(INV_RETURNS.draft)!.status).toBe('cancelled'));
  });

  it('a BL with a posted BR cannot be cancelled: document_linked in plain words', async () => {
    const { user } = renderAt(`/a/inventaire/livraisons/${INV_DELIVERIES.posted}`);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Erreur de saisie');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler le transfert' }));
    expect(await within(dialog).findByText("Impossible : un document validé (facture ou bon de retour) est lié à celui-ci. Annulez d'abord ce document.")).toBeTruthy();
  });

  it('Retours list: the printed number or Brouillon, the BL, the reason in French; grouped by reason', async () => {
    renderAt('/a/inventaire/retours');
    const posted = await screen.findByRole('row', { name: /BR-2026-0007/ });
    expect(posted.textContent).toContain('BL-2026-0211');
    expect(posted.textContent).toContain('Refus');
    expect(screen.getByRole('row', { name: /Brouillon/ }).textContent).toContain('Abîmé');
    renderAt('/a/inventaire/retours?g=reason');
    expect(await screen.findByRole('button', { name: /Abîmé \(1\)/ })).toBeTruthy();
  });
});
