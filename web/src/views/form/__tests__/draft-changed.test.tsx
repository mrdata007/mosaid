// 1608 on the screen: two people on the same draft. The save says which version the person had read, a refused one keeps what was
// typed and offers the latest version, and Enregistrer then Confirmer in one click is never taken for someone else's change.
import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { expectedOf, forgetSave, latestOf, saveDraft } from '../../../api/draft-revision';
import type { FixtureEntry } from '../../../api/transport';
import { FORM_BILLS } from '../../../apps/comptabilite/fixtures';
import { ordersServer, ordersState } from '../../../apps/ventes/commandes.fixtures';
import { invoicingServer } from '../../../apps/ventes/factures.fixtures';
import { setLanguage } from '../../../i18n';
import { DraftChanged } from '../DraftChanged';
import { box, CHANGED, DRAFTS, fill, hex, KEPT, open, REP_DRAFT, type Body, type Draft, type User } from './draft-server';

const field = (d: Draft) => box(d.field);
const type = (d: Draft, user: User, text = d.typed) => fill(user, d.field, text);

afterEach(async () => {
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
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

/** A bill whose line brings an item: its stock comes in with it, so Confirmer opens its own window. */
const withItem = (e: FixtureEntry): FixtureEntry => (e.op.name !== 'bills.get' ? e : { op: e.op, answer: (raw) => {
  const a = e.answer(raw);
  const data = (a.body as { data: { lines: Body[] } }).data;
  return { ...a, body: { data: { ...data, lines: data.lines.map((l, i) => (i === 0 ? { ...l, itemId: '00000000-0000-4000-8000-0000000fe002' } : l)) } } };
} });

describe('confirming', () => {
  const quote = DRAFTS[0]!;
  it('Enregistrer, then « Annuler les modifications » before the screen is drawn again: the save is refused and the typed text stays', async () => {
    const { user, inputs, colleagueSaves } = open(quote);
    await type(quote, user);
    colleagueSaves();
    const [save, discard] = ['Enregistrer', 'Annuler les modifications'].map((name) => screen.getByRole('button', { name }));
    await act(async () => { save!.click(); discard!.click(); });
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(inputs('quotes.update')).toHaveLength(1);
    expect(await field(quote)).toHaveValue('7');
  }, 60_000);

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

  it('offline right after « Enregistré »: the screen still shows the old quantity, so Confirmer is refused; then the latest version, and it confirms', async () => {
    const { user, inputs, committed } = open(quote, 'quotes.confirm');
    await type(quote, user);
    act(() => onlineManager.setOnline(false));
    await user.click(save());
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(await field(quote)).toHaveValue('2');
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(committed()).toBeNull();
    act(() => onlineManager.setOnline(true));
    await user.click(screen.getByRole('button', { name: 'Voir la dernière version' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: quote.field })).toHaveValue('7'));
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(inputs('quotes.confirm')).toHaveLength(2));
    expect((committed()!.lines as Body[])[0]).toMatchObject({ qty: '7.000' });
  }, 60_000);

  it('offline right after « Enregistré », then typing again: my own save is not taken for someone else\'s', async () => {
    const { user, doc } = open(quote);
    await type(quote, user);
    act(() => onlineManager.setOnline(false));
    await user.click(save());
    await screen.findByText('Enregistré');
    expect(await field(quote)).toHaveValue('2');
    await fill(user, 'Quantité 2', '9');
    await user.click(save());
    await waitFor(() => expect((doc().lines as Body[]).map((l) => l.qty)).toEqual(['2.000', '9.000']));
    expect(screen.queryByText(CHANGED)).toBeNull();
  }, 60_000);
});

describe('a window works on the saved record', () => {
  const cases: [string, Draft, string][] = [
    ['quote, « Envoyer par e-mail »', DRAFTS[0]!, 'Envoyer par e-mail'],
    ['price request, « Envoyer par e-mail »', DRAFTS[3]!, 'Envoyer par e-mail'],
    ['bill that brings an item, Confirmer', { ...DRAFTS[2]!, id: FORM_BILLS.selfApproved, entries: () => DRAFTS[2]!.entries().map(withItem) }, 'Confirmer'],
  ];
  it.each(cases)('%s: what was typed is saved, then the window opens', async (_name, d, button) => {
    const { user, inputs, now } = open(d);
    await type(d, user);
    const reads = inputs(d.get).length;
    await user.click(screen.getByRole('button', { name: button }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(inputs(d.save)).toHaveLength(1);
    expect(now()).toBe(hex(2));
    expect(inputs(d.get).length).toBeGreaterThan(reads);
    expect(screen.getByRole('textbox', { name: d.field, hidden: true })).toHaveValue(d.typed);
  }, 60_000);

  it.each(cases)('%s: a save that is refused opens nothing, the typed text stays', async (_name, d, button) => {
    const { user, colleagueSaves } = open(d);
    await type(d, user);
    colleagueSaves();
    await user.click(screen.getByRole('button', { name: button }));
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await field(d)).toHaveValue(d.typed);
  }, 60_000);

  it('a value that is not valid opens nothing and sends nothing', async () => {
    const { user, inputs } = open(DRAFTS[0]!);
    await type(DRAFTS[0]!, user, '0');
    await user.click(screen.getByRole('button', { name: 'Envoyer par e-mail' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(inputs('quotes.update')).toHaveLength(0);
  }, 60_000);

  it('saved but not read again: no window on the old amounts', async () => {
    const d = DRAFTS[0]!;
    const { user, inputs, readsFail } = open(d);
    await type(d, user);
    readsFail(true);
    await user.click(screen.getByRole('button', { name: 'Envoyer par e-mail' }));
    await waitFor(() => expect(inputs(d.save)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: d.field })).toBeNull(), { timeout: 15_000 });
    expect(screen.queryByRole('dialog')).toBeNull();
  }, 60_000);
});

it.each([['written', [true, true]], ['never written', [false, false]]])('the 0 % VAT window after an unanswered save (%s): the treatment chosen last is the one kept, no false refusal', async (_how, tries) => {
  const orders = ordersState();
  const d = { ...DRAFTS[1]!, entries: () => [...ordersServer(undefined, orders), ...invoicingServer(orders, { live: true, draftZeroVat: true }).entries, ...DRAFTS[0]!.entries()] };
  const { user, inputs, loses, doc } = open(d);
  await field(d);
  await user.click(screen.getByRole('button', { name: 'Actions' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Renseigner les justificatifs' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Justifier la TVA à 0 %' }));
  const treatment = dialog.getByRole('combobox', { name: 'Traitement fiscal' });
  await user.selectOptions(treatment, '92');
  await user.type(dialog.getByRole('textbox', { name: 'Motif ou référence du justificatif' }), 'REF 1');
  loses(...tries);
  const keep = dialog.getByRole('button', { name: 'Enregistrer les justificatifs' });
  await user.click(keep);
  await waitFor(() => expect(inputs(d.save)).toHaveLength(2), { timeout: 5000 });
  await waitFor(() => expect(keep).toBeEnabled());
  await user.selectOptions(treatment, '94');
  await user.click(keep);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((doc().lines as Body[])[0]).toMatchObject({ vatExemptionArticle: '94', vatExemptionReference: 'REF 1' });
}, 60_000);

describe('a re-read in the background that fails', () => {
  const reread = async (queryClient: ReturnType<typeof open>['queryClient']) => { await act(() => queryClient.invalidateQueries()); };

  it.each([...DRAFTS, REP_DRAFT].map((d) => [d.kind, d] as const))('%s: what is typed stays on the screen, and it can be saved', async (_kind, d) => {
    const { user, queryClient, readsFail, now } = open(d);
    await type(d, user);
    readsFail(true);
    await reread(queryClient);
    expect(await field(d)).toHaveValue(d.typed);
    readsFail(false);
    const button = screen.getByRole('button', { name: /^Enregistrer/ });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await waitFor(() => expect(now()).toBe(hex(2)));
    expect(await field(d)).toHaveValue(d.typed);
  }, 60_000);

  it.each([DRAFTS[1]!, REP_DRAFT].map((d) => [d.kind, d] as const))('%s: with nothing typed, the old amounts are not shown as current', async (_kind, d) => {
    const { queryClient, readsFail } = open(d);
    await field(d);
    readsFail(true);
    await reread(queryClient);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: d.field })).toBeNull(), { timeout: 15_000 });
  }, 60_000);

  it('an open window stays open', async () => {
    const { user, queryClient, readsFail } = open(DRAFTS[1]!);
    await field(DRAFTS[1]!);
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await screen.findByRole('dialog');
    readsFail(true);
    await reread(queryClient);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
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
  type Rec = { qty: number; revision?: string };
  const network = () => Promise.reject(new ApiFailure(0, 'network'));
  const refused = (code: 'over_invoiced' | 'draft_changed') => () => Promise.reject(new ApiFailure(409, code));
  const left = (n: number) => () => Promise.resolve({ revision: hex(n) });
  /** Saves `qty` from `rec`: the answers of the server in turn, the draft it holds, and what `content` was given. */
  async function save(rec: Rec, qty: number, now: Rec | null, ...answers: (() => Promise<{ revision?: string }>)[]) {
    const bases: Rec[] = [];
    const sent: object[] = [];
    const read = vi.fn(async () => now!);
    let error: unknown = null;
    await saveDraft(rec, read, (base) => { bases.push(base); return { qty, at: Math.random() }; }, (input) => { sent.push(input); return answers.shift()!(); }).catch((e: unknown) => { error = e; });
    return { bases, sent, reads: read.mock.calls.length, code: error instanceof ApiFailure ? error.code : null };
  }

  it('the first save goes from the copy; the next one reads the draft again and works out what to send against it', async () => {
    const rec: Rec = { qty: 1, revision: hex(1) };
    const one = await save(rec, 2, null, left(2));
    expect(one).toMatchObject({ bases: [rec], reads: 0, sent: [{ qty: 2, expectedRevision: hex(1) }] });
    const now: Rec = { qty: 2, revision: hex(2) };
    expect(await save(rec, 3, now, left(3))).toMatchObject({ bases: [now], reads: 1, sent: [{ qty: 3, expectedRevision: hex(2) }] });
    // a colleague since: refused before anything is worked out or sent
    expect(await save(rec, 4, { qty: 9, revision: hex(4) })).toMatchObject({ bases: [], sent: [], code: 'draft_changed' });
  });

  it('a lost save: never written, the draft as it was; written, the same request again says so; someone else, refused', async () => {
    const rec = (): Rec => ({ qty: 1, revision: hex(1) });
    const never = rec();
    await save(never, 2, null, network);
    expect(await save(never, 3, { qty: 1, revision: hex(1) }, left(2))).toMatchObject({ bases: [{ qty: 1 }], sent: [{ qty: 3, expectedRevision: hex(1) }], code: null });

    const written = rec();
    const again = vi.fn(network);
    const mine: object[] = [];
    await saveDraft(written, () => Promise.reject(new Error('not read')), () => ({ qty: 2, at: Math.random() }), (input) => { mine.push(input); return again(); }).catch(() => undefined);
    again.mockImplementation(left(2) as never);
    expect(await save(written, 3, { qty: 2, revision: hex(2) }, left(3))).toMatchObject({ bases: [{ qty: 2 }], sent: [{ qty: 3, expectedRevision: hex(2) }], code: null });
    expect(mine).toHaveLength(2);
    expect(mine[1]).toBe(mine[0]);

    const other = rec();
    await saveDraft(other, () => Promise.reject(new Error('not read')), () => ({}), vi.fn(network).mockImplementationOnce(network).mockImplementation(refused('draft_changed') as never)).catch(() => undefined);
    expect(await save(other, 3, { qty: 9, revision: hex(2) })).toMatchObject({ sent: [], code: 'draft_changed' });
    // and still: nothing was learnt that would let the next try through
    expect(await save(other, 3, { qty: 9, revision: hex(2) })).toMatchObject({ sent: [], code: 'draft_changed' });
  });

  it('a plain refusal leaves the last save as it was', async () => {
    const rec: Rec = { qty: 1, revision: hex(1) };
    expect(await save(rec, 2, null, refused('over_invoiced'))).toMatchObject({ code: 'over_invoiced', reads: 0 });
    expect(await save(rec, 3, null, left(2))).toMatchObject({ reads: 0, sent: [{ expectedRevision: hex(1) }] });
    expect(await save(rec, 4, { qty: 3, revision: hex(2) }, refused('over_invoiced'))).toMatchObject({ code: 'over_invoiced' });
    expect(await save(rec, 5, { qty: 3, revision: hex(2) }, left(3))).toMatchObject({ code: null, sent: [{ expectedRevision: hex(2) }] });
  });

  it('what a save left serves the write of the same click only; another copy is its own reading; a copy without a revision is written as before', async () => {
    const rec: Rec = { qty: 1, revision: hex(1) };
    await save(rec, 2, null, left(2));
    expect(expectedOf(rec)).toEqual({ expectedRevision: hex(2) });
    expect(expectedOf({ ...rec })).toEqual({ expectedRevision: hex(1) });
    forgetSave(rec);
    expect(expectedOf(rec)).toEqual({ expectedRevision: hex(1) });
    // forgotten for the buttons, not for the next save
    expect((await latestOf(rec, async () => ({ qty: 2, revision: hex(2) }))).qty).toBe(2);

    const old: Rec = { qty: 1 };
    await save(old, 2, null, network);
    const next = await save(old, 3, null, left(2));
    expect(next).toMatchObject({ bases: [old], reads: 0 });
    expect(next.sent[0]).not.toHaveProperty('expectedRevision');
    expect(expectedOf(old)).toEqual({});
  });
});
