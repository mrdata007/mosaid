// 1608 on the screen: two people on the same draft. The save says which version the person had read, a refused one keeps what was
// typed and offers the latest version, and Enregistrer then Confirmer in one click is never taken for someone else's change.
import { mePermissions } from '@erp/contract';
import { focusManager } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { DraftChanged } from '../DraftChanged';
import { FormView } from '../FormView';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const RIGHTS = ['partners.view', 'sales.view', 'sales.manage', 'sales.post', 'payments.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'stock.view_movements', 'stock.post'];
const CHANGED = "Ce brouillon a changé depuis que vous l'avez ouvert : vérifiez la dernière version avant de recommencer.";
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

/**
 * The server's rule on top of the demo servers: the revision given with the draft, compared with the one a write sends; a repeated
 * event gets the revision its first request left. `loses`: the next requests of the save get no answer, written or not.
 */
function guarded(d: Draft, entries: FixtureEntry[], commit?: string) {
  let at = 1;
  const events = new Map<string, string>();
  const losing: { written: boolean }[] = [];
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
      const { expectedRevision: sent, clientEventId } = raw as { expectedRevision?: string; clientEventId?: string };
      const lose = e.op.name === d.save ? losing.shift() : undefined;
      if (lose && !lose.written) throw new Error('dropped before the server');
      const first = events.get(clientEventId ?? '');
      if (first) {
        if (lose) throw new Error('dropped');
        return { status: 200, body: { data: { ok: true, revision: first } } };
      }
      if (sent !== undefined && sent !== hex(at)) return { status: 409, body: { code: 'draft_changed' } };
      const a = e.answer(raw);
      if (a.status !== 200 || e.op.name !== d.save) return a;
      at += 1;
      if (clientEventId) events.set(clientEventId, hex(at));
      if (lose) throw new Error('dropped after the server');
      return sent === undefined ? a : { ...a, body: { data: { ok: true, revision: hex(at) } } };
    } };
  });
  return { entries: wrapped, colleagueSaves: () => { at += 1; }, loses: (...how: boolean[]) => { losing.push(...how.map((written) => ({ written }))); }, now: () => hex(at) };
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
async function type(d: Draft, user: ReturnType<typeof userEvent.setup>, text = d.typed) {
  const box = await field(d);
  await user.clear(box);
  await user.type(box, text);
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
    expect(box).toHaveTextContent('تغيّرت هذه المسودة منذ أن فتحتها: تحقّق من آخر نسخة قبل إعادة المحاولة.');
    expect(within(box).getByRole('link')).toHaveTextContent('عرض آخر نسخة');
    expect(within(box).getByRole('button')).toHaveTextContent('التخلي عما كتبته وإعادة التحميل');
  }, 60_000);
});

describe('one person on a weak connection', () => {
  const quote = DRAFTS[0]!;
  const save = () => screen.getByRole('button', { name: 'Enregistrer' });

  it.each(DRAFTS.map((d) => [d.kind, d] as const))('%s: the save is written, its answer is lost, the quiet retry is answered: the next save goes through', async (_kind, d) => {
    const { user, inputs, loses } = open(d);
    await type(d, user);
    loses(true);
    await user.click(save());
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(inputs(d.save)).toHaveLength(2);
    expect(inputs(d.save)[1]).toEqual(inputs(d.save)[0]);
    await type(d, user, d.kind === 'bill' ? '03/11/2026' : '8');
    await user.click(save());
    await waitFor(() => expect(inputs(d.save)).toHaveLength(3));
    expect(inputs(d.save)[2]).toMatchObject({ expectedRevision: hex(2) });
    expect(screen.queryByText(CHANGED)).toBeNull();
  }, 60_000);

  it('the same, with Confirmer in one click: the quote is confirmed, not refused', async () => {
    const { user, inputs, loses } = open(quote, 'quotes.confirm');
    await type(quote, user);
    loses(true);
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(inputs('quotes.confirm')).toHaveLength(1), { timeout: 5000 });
    expect(inputs('quotes.confirm')[0]).toEqual({ quoteId: quote.id, expectedRevision: hex(2) });
    expect(screen.queryByText(CHANGED)).toBeNull();
  }, 60_000);

  it.each([['written the first time', [true, true]], ['written the second time', [false, true]], ['never written', [false, false]]])('both tries fail (%s), the person types more: the first save goes again as it was, then the new one', async (_how, tries) => {
    const { user, inputs, loses, now } = open(quote);
    await type(quote, user);
    loses(...tries);
    await user.click(save());
    await waitFor(() => expect(inputs('quotes.update')).toHaveLength(2), { timeout: 5000 });
    await screen.findByRole('alert');
    await type(quote, user, '8');
    await user.click(save());
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    const sent = inputs('quotes.update');
    expect(sent).toHaveLength(4);
    expect(sent[2]).toEqual(sent[0]);
    expect(sent[3]).toMatchObject({ expectedRevision: hex(2) });
    expect((sent[3]!.lines as Body[])[0]).toMatchObject({ qty: 8 });
    expect(sent[3]!.clientEventId).not.toBe(sent[0]!.clientEventId);
    expect(now()).toBe(hex(3));
    expect(screen.queryByText(CHANGED)).toBeNull();
  }, 60_000);

  it('both tries fail and the save is asked again with nothing more typed: that same save, once', async () => {
    const { user, inputs, loses, now } = open(quote);
    await type(quote, user);
    loses(true, true);
    await user.click(save());
    await waitFor(() => expect(inputs('quotes.update')).toHaveLength(2), { timeout: 5000 });
    await screen.findByRole('alert');
    await user.click(save());
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(inputs('quotes.update')).toHaveLength(3);
    expect(inputs('quotes.update')[2]).toEqual(inputs('quotes.update')[0]);
    expect(now()).toBe(hex(2));
  }, 60_000);

  // another tab of the same login is another copy to the server: nothing in the request tells the two apart, nor should it
  it.each([['written', true], ['never written', false]])('someone else, or the other tab of the same login, saved after the lost save (%s): refused, the typed text stays', async (_how, written) => {
    const { user, inputs, loses, colleagueSaves, now } = open(quote);
    await type(quote, user);
    loses(written, written);
    await user.click(save());
    await waitFor(() => expect(inputs('quotes.update')).toHaveLength(2), { timeout: 5000 });
    await screen.findByRole('alert');
    colleagueSaves();
    const theirs = now();
    await type(quote, user, '8');
    await user.click(save());
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(await field(quote)).toHaveValue('8');
    expect(now()).toBe(theirs);
    // again: still refused, nothing of theirs is touched
    await user.click(save());
    await waitFor(() => expect(screen.getByText(CHANGED)).toBeInTheDocument());
    expect(now()).toBe(theirs);
  }, 60_000);

  it('a save given up after both tries failed: the draft is read again, as it may have been written', async () => {
    const { user, inputs, loses } = open(quote, 'quotes.confirm');
    await type(quote, user);
    loses(true, true);
    await user.click(save());
    await waitFor(() => expect(inputs('quotes.update')).toHaveLength(2), { timeout: 5000 });
    await screen.findByRole('alert');
    const reads = inputs('quotes.get').length;
    await user.click(screen.getByRole('button', { name: 'Annuler les modifications' }));
    await waitFor(() => expect(inputs('quotes.get').length).toBeGreaterThan(reads));
  }, 60_000);
});

it('the message goes away without an error where scrollIntoView answers a Promise (Chrome)', () => {
  const scroll = vi.fn(() => Promise.resolve());
  const before = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  try {
    const { unmount } = render(<MemoryRouter><DraftChanged to="/" typed onReload={() => undefined} /></MemoryRouter>);
    expect(scroll).toHaveBeenCalled();
    expect(() => unmount()).not.toThrow();
  } finally {
    if (before) Object.defineProperty(Element.prototype, 'scrollIntoView', before);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }
});

describe('the revision helper', () => {
  type Sent = { clientEventId: string; expectedRevision?: string };
  const network = () => Promise.reject(new ApiFailure(0, 'network'));

  it('an unanswered save goes again as it was before the next one; a refusal that wrote nothing does not hold the next one up', async () => {
    const rec = { id: 'a', revision: hex(1) };
    const sent: [string, Sent][] = [];
    const writer = (name: string, ...answers: (() => Promise<{ revision?: string }>)[]) => (s: Sent) => { sent.push([name, s]); return answers.shift()!(); };
    await expect(saveDraft(rec, { qty: 1 }, writer('one', network, () => Promise.reject(new ApiFailure(503, 'unknown_code')), () => Promise.resolve({ revision: hex(2) })))).rejects.toThrow('network');
    // the server is still in trouble: the second content is not sent
    await expect(saveDraft(rec, { qty: 2 }, writer('two'))).rejects.toThrow('unknown_code');
    await saveDraft(rec, { qty: 2 }, writer('two', () => Promise.resolve({ revision: hex(3) })));
    expect(sent.map(([name]) => name)).toEqual(['one', 'one', 'one', 'two']);
    expect(sent[2]).toEqual(sent[0]);
    expect(sent[3]![1]).toEqual({ clientEventId: expect.any(String), expectedRevision: hex(2) });
    expect(expectedOf(rec)).toEqual({ expectedRevision: hex(3) });

    await expect(saveDraft(rec, { qty: 4 }, writer('four', network, () => Promise.reject(new ApiFailure(409, 'over_invoiced'))))).rejects.toThrow('network');
    await saveDraft(rec, { qty: 5 }, writer('five', () => Promise.resolve({ revision: hex(4) })));
    expect(sent.at(-1)![1]).toMatchObject({ expectedRevision: hex(3) });
    expect(expectedOf(rec)).toEqual({ expectedRevision: hex(4) });
  });

  it('another copy of the same record is its own reading', async () => {
    const rec = { id: 'a', revision: hex(1) };
    await saveDraft(rec, { qty: 1 }, () => Promise.resolve({ revision: hex(2) }));
    expect(expectedOf(rec)).toEqual({ expectedRevision: hex(2) });
    expect(expectedOf({ ...rec })).toEqual({ expectedRevision: hex(1) });
    expect(expectedOf({})).toEqual({});
  });
});
