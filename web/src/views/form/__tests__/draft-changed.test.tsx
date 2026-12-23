// 1608 on the screen: two people on the same draft. The save says which version the person had read, a refused one keeps what was
// typed and offers the latest version, and Enregistrer then Confirmer in one click is never taken for someone else's change.
import { mePermissions } from '@erp/contract';
import { focusManager } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { expectedOf, saveDraft } from '../../../api/draft-revision';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { achatsServer, FORM_POS } from '../../../apps/achats/fixtures';
import { chatterServer } from '../../../apps/chatter-fixtures';
import { comptaServer, FORM_BILLS } from '../../../apps/comptabilite/fixtures';
import { companyServer } from '../../../apps/fixtures';
import { INV_RECEIPTS, inventaireServer } from '../../../apps/inventaire/fixtures';
import { ordersServer, ordersState } from '../../../apps/ventes/commandes.fixtures';
import { FORM_INVOICES, invoicingServer } from '../../../apps/ventes/factures.fixtures';
import { demoQuote, salesServer } from '../../../apps/ventes/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../list/ListView';
import { FormView } from '../FormView';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const RIGHTS = ['partners.view', 'sales.view', 'sales.manage', 'sales.post', 'payments.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'stock.view_movements', 'stock.post'];
const CHANGED = "Quelqu'un a modifié ce brouillon depuis que vous l'avez ouvert : vérifiez la dernière version avant de recommencer.";
const KEPT = "Votre saisie est toujours à l'écran ; elle n'est pas enregistrée.";
const hex = (n: number) => n.toString(16).padStart(64, '0');

type Body = Record<string, unknown>;
interface Draft { kind: string; path: string; id: string; get: string; save: string; key: string; entries: () => FixtureEntry[]; field: string | RegExp; typed: string }
const sales = () => salesServer([demoQuote('draft')]).entries;
const DRAFTS: Draft[] = [
  { kind: 'quote', path: '/a/ventes/devis/', id: demoQuote('draft').id, get: 'quotes.get', save: 'quotes.update', key: 'quoteId', entries: sales, field: 'Quantité 1', typed: '7' },
  { kind: 'invoice', path: '/a/ventes/factures/', id: FORM_INVOICES.draft, get: 'invoices.get', save: 'invoices.update', key: 'invoiceId', field: 'Quantité 1', typed: '7',
    entries: () => { const orders = ordersState(); return [...ordersServer(undefined, orders), ...invoicingServer(orders, { live: true }).entries, ...sales()]; } },
  { kind: 'bill', path: '/a/comptabilite/factures-fournisseurs/', id: FORM_BILLS.sansPiece, get: 'bills.get', save: 'bills.update', key: 'billId', entries: () => [...comptaServer().entries, ...sales()], field: 'Date de facturation', typed: '02/11/2026' },
  { kind: 'purchase order', path: '/a/achats/demandes/', id: FORM_POS.draft, get: 'purchase_orders.get', save: 'purchase_orders.update', key: 'purchaseOrderId', entries: () => [...achatsServer().entries, ...comptaServer().entries, ...sales()], field: 'Quantité 1', typed: '7' },
  { kind: 'receipt', path: '/a/inventaire/receptions/', id: INV_RECEIPTS.draftNoPo, get: 'receipts.get', save: 'receipts.update', key: 'receiptId', entries: () => inventaireServer().entries, field: 'Quantité 1', typed: '7' },
];

/** The server's rule on top of the demo servers: the revision given with the draft, compared with the one a write sends. */
function guarded(d: Draft, entries: FixtureEntry[], commit?: string) {
  let at = 1;
  const wrapped = entries.map((e): FixtureEntry => {
    if (e.op.name === d.get) {
      return { op: e.op, answer: (raw) => {
        const a = e.answer(raw);
        const data = (a.body as { data?: Body | null }).data;
        return (raw as Body).withRevision && data ? { ...a, body: { data: { ...data, revision: hex(at) } } } : a;
      } };
    }
    if (e.op.name !== d.save && e.op.name !== commit) return e;
    return { op: e.op, answer: (raw) => {
      const sent = (raw as Body).expectedRevision;
      if (sent !== undefined && sent !== hex(at)) return { status: 409, body: { code: 'draft_changed' } };
      const a = e.answer(raw);
      if (a.status !== 200 || e.op.name !== d.save) return a;
      at += 1;
      return sent === undefined ? a : { ...a, body: { data: { ok: true, revision: hex(at) } } };
    } };
  });
  return { entries: wrapped, colleagueSaves: () => { at += 1; }, now: () => hex(at) };
}

function open(d: Draft, commit?: string) {
  const g = guarded(d, d.entries(), commit);
  const transport = fixtureTransport([fixture(mePermissions, RIGHTS), ...companyServer({ invoicingLive: true }), ...g.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [d.path + d.id] });
  const queryClient = createQueryClient();
  render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const inputs = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Body);
  return { ...g, router, queryClient, inputs, user: userEvent.setup() };
}
const field = (d: Draft) => screen.findByRole('textbox', { name: d.field }, { timeout: 15_000 });
async function type(d: Draft, user: ReturnType<typeof userEvent.setup>) {
  const box = await field(d);
  await user.clear(box);
  await user.type(box, d.typed);
  // a date is taken when its box is left
  await user.tab();
}

afterEach(async () => {
  focusManager.setFocused(undefined);
  await setLanguage('fr', document, '');
});

describe.each(DRAFTS.map((d) => [d.kind, d] as const))('%s', (_kind, d) => {
  it('a colleague saved first, and the page has read the colleague\'s version meanwhile: refused, the typed text stays, nothing is sent twice', async () => {
    const { user, inputs, colleagueSaves, queryClient, now } = open(d);
    const read = now();
    await type(d, user);
    colleagueSaves();
    // the page reads again by itself (the window regains the focus): the draft on the screen is still built on the old version
    await act(() => queryClient.invalidateQueries());
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    const box = (await screen.findByText(CHANGED)).closest('[role="alert"]') as HTMLElement;
    expect(inputs(d.save)).toHaveLength(1);
    expect(inputs(d.save)[0]).toMatchObject({ [d.key]: d.id, expectedRevision: read, clientEventId: expect.any(String) });
    expect(within(box).getByText(KEPT)).toBeInTheDocument();
    expect(await field(d)).toHaveValue(d.typed);
    const link = within(box).getByRole('link', { name: 'Voir la dernière version' });
    expect(link).toHaveAttribute('href', d.path + d.id);
    expect(link).toHaveAttribute('target', '_blank');

    // pressing Enregistrer again does not get past it
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(inputs(d.save)).toHaveLength(2));
    expect(inputs(d.save)[1]).toMatchObject({ expectedRevision: read });
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();

    // only the person's own choice gives the typed text up; then the draft can be saved on the latest version
    await user.click(screen.getByRole('button', { name: 'Abandonner ma saisie et recharger' }));
    await waitFor(() => expect(screen.queryByText(CHANGED)).toBeNull());
    expect(await field(d)).not.toHaveValue(d.typed);
    await type(d, user);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(screen.queryByText(CHANGED)).toBeNull();
  }, 60_000);

  it('leaving the page with a save that is refused: the page and the typed text stay', async () => {
    const { user, router, colleagueSaves } = open(d);
    await type(d, user);
    colleagueSaves();
    await act(() => router.navigate('/'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.pathname).toBe(d.path + d.id);
    expect(await field(d)).toHaveValue(d.typed);
    // and the question is asked again, with its other answer, the next time
    await act(() => router.navigate('/'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Ne pas enregistrer' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  }, 60_000);
});

describe('confirming', () => {
  const quote = DRAFTS[0]!;
  it('what was typed, saved and confirmed in one click carries the revision its own save left', async () => {
    const { user, inputs } = open(quote, 'quotes.confirm');
    await type(quote, user);
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(inputs('quotes.confirm')).toHaveLength(1));
    expect(inputs('quotes.update')[0]).toMatchObject({ expectedRevision: hex(1) });
    expect(inputs('quotes.confirm')[0]).toEqual({ quoteId: quote.id, expectedRevision: hex(2) });
    expect(screen.queryByText(CHANGED)).toBeNull();
  }, 60_000);

  it('a quote changed since it was opened is not confirmed; one click shows the latest version', async () => {
    const { user, inputs, colleagueSaves } = open(quote, 'quotes.confirm');
    await field(quote);
    colleagueSaves();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(screen.queryByText(KEPT)).toBeNull();
    const reads = inputs('quotes.get').length;
    await user.click(screen.getByRole('button', { name: 'Voir la dernière version' }));
    await waitFor(() => expect(inputs('quotes.get').length).toBeGreaterThan(reads));
    await waitFor(() => expect(screen.queryByText(CHANGED)).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(inputs('quotes.confirm')).toHaveLength(2));
    expect(inputs('quotes.confirm')[1]).toMatchObject({ expectedRevision: hex(2) });
  }, 60_000);

  it('a bill changed since it was opened is not confirmed: the window says so and its button stays closed', async () => {
    const bill = DRAFTS[2]!;
    // an item line: the stock comes in with the bill, so its own window asks where
    const withItem = (e: FixtureEntry): FixtureEntry => (e.op.name !== 'bills.get' ? e : { op: e.op, answer: (raw) => {
      const a = e.answer(raw);
      const data = (a.body as { data: { lines: Body[] } }).data;
      return { ...a, body: { data: { ...data, lines: data.lines.map((l, i) => (i === 0 ? { ...l, itemId: '00000000-0000-4000-8000-0000000fe002' } : l)) } } };
    } });
    const { user, inputs, colleagueSaves } = open({ ...bill, id: FORM_BILLS.selfApproved, entries: () => bill.entries().map(withItem) }, 'bills.confirm');
    await field(bill);
    colleagueSaves();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    expect(await within(dialog).findByText(CHANGED)).toBeInTheDocument();
    expect(inputs('bills.confirm')).toHaveLength(1);
    expect(inputs('bills.confirm')[0]).toMatchObject({ expectedRevision: hex(1) });
    expect(within(dialog).getByRole('button', { name: 'Confirmer' })).toBeDisabled();
  }, 60_000);

  it('the same words in Arabic', async () => {
    const { user, colleagueSaves } = open(quote, 'quotes.confirm');
    await type(quote, user);
    colleagueSaves();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText(CHANGED);
    await act(() => setLanguage('ar', document, ''));
    const box = await screen.findByRole('alert');
    expect(box).toHaveTextContent('غيّر شخص آخر هذه المسودة منذ أن فتحتها: تحقّق من آخر نسخة قبل إعادة المحاولة.');
    expect(within(box).getByRole('link')).toHaveTextContent('عرض آخر نسخة');
    expect(within(box).getByRole('button')).toHaveTextContent('التخلي عما كتبته وإعادة التحميل');
  }, 60_000);
});

describe('the revision helper', () => {
  it('the same save after a lost answer goes again under the same event; another content is another event', async () => {
    const rec = { id: 'a', revision: hex(1) };
    const sent: { clientEventId: string; expectedRevision?: string }[] = [];
    const lost = (s: (typeof sent)[number]) => { sent.push(s); return Promise.reject(new ApiFailure(0, 'network')); };
    await expect(saveDraft(rec, { qty: 1 }, lost)).rejects.toThrow('network');
    await expect(saveDraft(rec, { qty: 2 }, lost)).rejects.toThrow('network');
    // a repeat is answered without a revision: the copy keeps the one it was read with
    await saveDraft(rec, { qty: 1 }, (s) => { sent.push(s); return Promise.resolve({}); });
    expect(sent[2]).toEqual(sent[0]);
    expect(sent[1]!.clientEventId).not.toBe(sent[0]!.clientEventId);
    expect(expectedOf(rec)).toEqual({ expectedRevision: hex(1) });
    await saveDraft(rec, { qty: 3 }, () => Promise.resolve({ revision: hex(2) }));
    expect(expectedOf(rec)).toEqual({ expectedRevision: hex(2) });
    // another copy of the same record is its own reading
    expect(expectedOf({ ...rec })).toEqual({ expectedRevision: hex(1) });
    expect(expectedOf({})).toEqual({});
  });
});
