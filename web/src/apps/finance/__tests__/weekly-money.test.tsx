import { moneySetWeeklyEmail, moneyFinanceWeekly, moneyWeeklyEmail, moneyFinanceWeeklyRows, moneyReceivableCheck, type WeeklyMoneyRow, type WeeklyMoneyBrief as Brief } from '@erp/contract';
import { MemoryRouter } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/accueil';
import { WeeklyMoneyBrief } from '../WeeklyMoneyBrief';
import { ReminderDraft } from '../ReminderDraft';

const week = { today: '2026-12-16', monday: '2026-12-14' };
const ready: Brief = {
  ...week,
  state: 'ready',
  facts: [
    { key: 'late', count: 1, centimes: '79995', revision: 'a' },
    { key: 'bills', count: 2, centimes: '100010', revision: 'b' },
    { key: 'incoming', count: 2, centimes: '100011', revision: 'c' },
    { key: 'outgoing', count: 2, centimes: '100001', revision: 'd' },
  ],
};
const onlyLate: Brief = { ...ready, facts: ready.facts.slice(0, 1) };
const quiet: Brief = { ...week, state: 'quiet', facts: [] };
const invoice: WeeklyMoneyRow = {
  id: '10000000-0000-4000-8000-000000000001', source: 'invoice', reference: 'FA-1', party: 'Client A',
  dueDate: '2026-10-29', status: 'posted', centimes: '59996',
};
const other = { ...invoice, id: '10000000-0000-4000-8000-000000000002', reference: 'FA-2', dueDate: '2026-10-28', centimes: '19999' };
const page = (rows: WeeklyMoneyRow[], nextCursor: string | null = null) => fixture(moneyFinanceWeeklyRows, { rows, nextCursor, stale: false });

function show(...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries.some(e => e.op === moneyWeeklyEmail)
    ? entries
    : [...entries, fixture(moneyWeeklyEmail, { state: 'unavailable' })]);
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ApiProvider client={createClient(transport)}>
        <MemoryRouter><WeeklyMoneyBrief owner /></MemoryRouter>
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { transport, client, user: userEvent.setup() };
}

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await setLanguage('fr');
});

describe('Weekly reminder', () => {
  const revision = 'b'.repeat(64);
  const valid = fixture(moneyReceivableCheck, { valid: true });
  function draft(...entries: FixtureEntry[]) {
    const transport = fixtureTransport(entries);
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    render(<ApiProvider client={createClient(transport)}>
      <ReminderDraft row={invoice} revision={revision} />
    </ApiProvider>);
    const click = (name: string) => user.click(screen.getByRole('button', { name }));
    return { click, copy, transport };
  }

  it('checks the contact revision before opening and again before copying the edited text', async () => {
    const { click, copy, transport } = draft(valid, valid);
    await click('Préparer une relance pour FA-1');
    const text = await screen.findByRole('textbox');
    expect((text as HTMLTextAreaElement).value).toContain('599,96');
    fireEvent.change(text, { target: { value: 'Texte adapté' } });
    await click('Copier le texte');
    await waitFor(() => expect(copy).toHaveBeenCalledWith('Texte adapté'));
    expect(transport.calls.map(c => [c.name, c.input])).toEqual(
      Array.from({ length: 2 }, () => [moneyReceivableCheck.name, { invoiceId: invoice.id, revision }]));
  });

  it('removes the draft if a promise intervenes and never copies the stale text', async () => {
    const { click, copy } = draft(valid, fixture(moneyReceivableCheck, { valid: false }));
    await click('Préparer une relance pour FA-1');
    await screen.findByRole('textbox');
    await click('Copier le texte');
    expect(await screen.findByRole('alert')).toHaveTextContent('Relance indisponible');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(copy).not.toHaveBeenCalled();
  });

  it('withholds the draft when opening cannot be authorized', async () => {
    const { click, copy } = draft(failure(moneyReceivableCheck, 403, 'forbidden_role'));
    await click('Préparer une relance pour FA-1');
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(copy).not.toHaveBeenCalled();
  });
});

describe('WeeklyMoneyBrief', () => {
  it('explains a switch disabled after navigation without exposing any figures', async () => {
    const { client, transport } = show(fixture(moneyFinanceWeekly, { ...week, state: 'off', facts: [] }));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole('region')).toBeNull();
    expect(await screen.findByText(/indisponible pour votre compte/)).toBeVisible();
    expect(transport.calls.map(c => c.name)).toEqual([moneyFinanceWeekly.name]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['learning', /Décompte indisponible/], ['quiet', /Aucune échéance à signaler/]] as const)('shows a short note without invented counts or amounts for %s', async (state, note) => {
    const { transport } = show(fixture(moneyFinanceWeekly, { ...week, state, facts: [] }), fixture(moneyWeeklyEmail, { state: 'off' }));
    expect(await screen.findByText(note)).toBeVisible();
    expect(screen.getByRole('region')).not.toHaveTextContent('DH');
    expect(screen.getByRole('region')).not.toHaveTextContent(/sur [25]/);
    expect(await screen.findByRole('checkbox', { name: /Recevoir le lien/ })).not.toBeChecked();
    expect(transport.calls.map(c => c.name)).toEqual([moneyFinanceWeekly.name, moneyWeeklyEmail.name]);
  });

  it('shows a real zero for an eligible route and omits unavailable routes', async () => {
    show(fixture(moneyFinanceWeekly, { ...week, state: 'learning', facts: [], progress: { invoices: 0, instruments: null } }));
    const card = await screen.findByRole('region');
    expect(card).toHaveTextContent('0 sur 5');
    // 2026-12-18: how the count is made is behind the "i" next to it
    const panel = screen.getByText(/Soldes d’ouverture et factures datées après aujourd’hui exclus/);
    expect(panel).not.toBeVisible();
    await userEvent.setup().click(within(card).getByRole('button', { name: /^Information : / }));
    expect(panel).toBeVisible();
    expect(card).not.toHaveTextContent('LCN');
    expect(card).not.toHaveTextContent('deux seuils');
    expect(within(card).queryByRole('link')).toBeNull();
  });

  it.each(['fr', 'ar'] as const)('explains the posted invoice count independently of unpaid items in %s', async lang => {
    await setLanguage(lang);
    show(fixture(moneyFinanceWeekly, { ...week, state: 'learning', facts: [], progress: { invoices: 4, instruments: 0 } }));
    const card = await screen.findByRole('region');
    expect(card).toHaveTextContent(lang === 'fr' ? '4 sur 5' : '4 من 5');
    // 2026-12-18: the explanation opens from the "i" beside the invoice count
    const panel = screen.getByText(lang === 'fr' ? /^Ce nombre peut différer du nombre d’impayés/ : /^قد يختلف هذا العدد/);
    expect(panel).not.toBeVisible();
    await userEvent.setup().click(within(card).getByRole('button', { name: lang === 'fr' ? /^Information : / : /^معلومات: / }));
    expect(panel).toBeVisible();
    expect(panel).toHaveTextContent(lang === 'fr' ? 'même réglées' : 'حتى المسددة منها');
    expect(panel).toHaveTextContent(lang === 'fr' ? 'Soldes d’ouverture et factures datées après aujourd’hui exclus' : 'لا نحتسب الأرصدة الافتتاحية');
  });

  it('omits invoice history when only cheques or LCN are visible', async () => {
    await setLanguage('ar');
    show(fixture(moneyFinanceWeekly, { ...week, state: 'learning', facts: [], progress: { invoices: null, instruments: 1 } }));
    const card = await screen.findByRole('region');
    expect(card).toHaveTextContent('1 من 2');
    expect(card).not.toHaveTextContent('فواتير');
    expect(card).not.toHaveTextContent(/[٠-٩]/);
  });

  it('explains an access restriction without suggesting an inaccessible link', async () => {
    show(fixture(moneyFinanceWeekly, { ...week, state: 'learning', facts: [], progress: { invoices: null, instruments: null } }));
    const card = await screen.findByRole('region');
    expect(card).toHaveTextContent('Demandez au responsable');
    expect(card).not.toHaveTextContent(/sur [25]/);
    expect(within(card).queryByRole('link')).toBeNull();
  });

  it('keeps the four server totals separate and opens only the selected proof', async () => {
    const { user, transport } = show(fixture(moneyFinanceWeekly, ready),
      fixture(moneyFinanceWeeklyRows, ({ key }) => ({
        rows: key === 'late' ? [other, invoice] : [{ ...invoice, dueDate: '2026-12-20', source: key === 'bills' ? 'bill' : 'payment' } satisfies WeeklyMoneyRow],
        nextCursor: null, stale: false,
      })));
    const card = await screen.findByRole('region');
    expect(card).toHaveTextContent('14/12/2026 – 20/12/2026');
    expect(card).toHaveTextContent('Mis à jour le 16/12/2026');
    const facts = within(card).getAllByRole('button', { expanded: false });
    expect(facts).toHaveLength(4);
    ['799,95 DH', '1 000,10 DH', '1 000,11 DH', '1 000,01 DH'].forEach((amount, i) => expect(facts[i]).toHaveTextContent(amount));
    await waitFor(() => expect(facts[0]).toHaveTextContent('1 client · 2 factures · 28/10/2026'));
    expect(facts[1]).toHaveTextContent('20/12/2026');
    await user.click(screen.getByRole('button', { name: /FA-2/ }));
    const list = await screen.findByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list).toHaveTextContent('FA-1 Client A');
    expect(list).toHaveTextContent('29/10/2026 · Comptabilisée');
    expect(list).toHaveTextContent('599,96 DH');
    expect(list).toHaveTextContent('49 jours de retard');
    expect(within(list).queryByRole('link')).toBeNull();
    expect(within(list).queryByRole('button')).toBeNull();
    expect(transport.calls.filter(c => c.name !== moneyWeeklyEmail.name).map(c => c.input)).toEqual([{ includeProgress: true },
      ...ready.facts.map(({ key, revision }) => ({ key, revision, cursor: null }))]);
    await user.click(facts[0]!);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('restarts at page one with the new revision after a change and drops prior rows', async () => {
    const { user, transport } = show(
      fixture(moneyFinanceWeekly, onlyLate), page([other], 'cursor'),
      fixture(moneyFinanceWeeklyRows, { stale: true, nextCursor: null, rows: [] }),
      fixture(moneyFinanceWeekly, { ...ready, facts: [{ key: 'late', revision: 'new', count: 1, centimes: '59996' }] }),
      page([invoice]),
    );
    await user.click(await screen.findByRole('button', { name: /Retard/ }));
    expect(await screen.findByRole('list')).toHaveTextContent('FA-2');
    expect(screen.getByRole('button', { expanded: true })).not.toHaveTextContent('1 facture');
    await user.click(screen.getByRole('button', { name: 'Page suivante' }));
    await waitFor(() => expect(screen.getByRole('list')).toHaveTextContent('FA-1'));
    expect(screen.queryByText('FA-2')).toBeNull();
    expect(screen.getByRole('button', { expanded: true })).toHaveTextContent('599,96 DH');
    expect(transport.calls.filter(c => c.name !== moneyWeeklyEmail.name).map(c => c.input)).toEqual([{ includeProgress: true }, { key: 'late', revision: 'a', cursor: null },
      { key: 'late', revision: 'a', cursor: 'cursor' }, { includeProgress: true }, { key: 'late', revision: 'new', cursor: null }]);
  });

  it('offers retry after a read failure, then hides all figures when access is revoked', async () => {
    const { user, client } = show(failure(moneyFinanceWeekly, 500, 'internal'), fixture(moneyFinanceWeekly, onlyLate),
      failure(moneyFinanceWeeklyRows, 403, 'forbidden_role'), fixture(moneyFinanceWeekly, { ...week, state: 'off', facts: [] }));
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText(/indisponible pour votre compte/)).toBeVisible();
    expect(screen.queryByRole('region')).toBeNull();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText(/DH/)).toBeNull();
  });

  it('returns focus after a keyboard refresh and announces its completion', async () => {
    const { user } = show(fixture(moneyFinanceWeekly, quiet));
    const button = await screen.findByRole('button', { name: 'Actualiser' });
    button.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(/Résumé actualisé/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Actualiser' })).toHaveFocus();
  });

  it('isolates exact amounts beyond safe JS integers in Arabic and keeps Western digits', async () => {
    await setLanguage('ar');
    const centimes = '9007199254740993';
    const { user } = show(fixture(moneyFinanceWeekly, { ...ready, facts: [{ key: 'late', revision: 'a', count: 1, centimes }] }), page([{ ...invoice, centimes }]));
    const card = await screen.findByRole('region', { name: 'ملخص أسبوعي' });
    expect(document.documentElement.dir).toBe('rtl');
    await user.click(screen.getByRole('button', { name: /تأخر/ }));
    const list = await screen.findByRole('list');
    expect(list).toHaveTextContent('معتمدة');
    expect(card).not.toHaveTextContent(/[٠-٩۰-۹]/);
    const amounts = within(card).getAllByText('\u206690 071 992 547 409,93 DH\u2069');
    expect(amounts).toHaveLength(2);
    amounts.forEach(el => expect(el).toHaveAttribute('dir', 'ltr'));
  });
});

describe('WeeklyMoneyBrief email consent', () => {
  it('waits for explicit consent, then reads back each change from the server', async () => {
    const { user, transport } = show(
      fixture(moneyFinanceWeekly, quiet),
      fixture(moneyWeeklyEmail, { state: 'off' }),
      fixture(moneySetWeeklyEmail, { state: 'on' }),
      fixture(moneyWeeklyEmail, { state: 'on' }),
      fixture(moneySetWeeklyEmail, { state: 'off' }),
      fixture(moneyWeeklyEmail, { state: 'off' }),
    );
    const box = await screen.findByRole('checkbox', { name: /lundi.*en français, sans montant/ });
    expect(box).not.toBeChecked();
    expect(transport.calls.map(c => c.name)).toEqual([moneyFinanceWeekly.name, moneyWeeklyEmail.name]);
    await user.click(box);
    await waitFor(() => expect(box).toBeChecked());
    expect(await screen.findByText('Préférence enregistrée.')).toBeVisible();
    expect(box).toHaveFocus();
    await user.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(transport.calls.slice(2).map(({ name, input }) => [name, input])).toEqual([
      [moneySetWeeklyEmail.name, { enabled: true }], [moneyWeeklyEmail.name, {}],
      [moneySetWeeklyEmail.name, { enabled: false }], [moneyWeeklyEmail.name, {}],
    ]);
  });

  it('links to account verification for an unverified address', async () => {
    const { transport } = show(fixture(moneyFinanceWeekly, quiet), fixture(moneyWeeklyEmail, { state: 'unverified' }));
    expect(await screen.findByText(/Confirmez votre adresse e-mail/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Vérifier mon e-mail' })).toHaveAttribute('href', '/profil#email');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(transport.calls.some(c => c.name === moneySetWeeklyEmail.name)).toBe(false);
  });

  it.each([
    ['unavailable', fixture(moneyWeeklyEmail, { state: 'unavailable' })],
    ['read error', failure(moneyWeeklyEmail, 500, 'internal')],
  ] as const)('leaves the brief intact without an email control on %s', async (_, response) => {
    const { client, transport } = show(fixture(moneyFinanceWeekly, onlyLate), page([other, invoice]), response);
    expect(await screen.findByRole('region')).toHaveTextContent('799,95 DH');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(transport.calls.filter(c => c.name !== moneyFinanceWeeklyRows.name).map(c => c.name)).toEqual([moneyFinanceWeekly.name, moneyWeeklyEmail.name]);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['on', 'off'] as const)('checks the server after a lost response and displays the actual %s state', async (state) => {
    const { user } = show(fixture(moneyFinanceWeekly, quiet), fixture(moneyWeeklyEmail, { state: 'off' }),
      failure(moneySetWeeklyEmail, 500, 'internal'), fixture(moneyWeeklyEmail, { state }));
    const box = await screen.findByRole('checkbox');
    await user.click(box);
    expect(await screen.findByRole('alert')).toHaveTextContent('Enregistrement non confirmé');
    expect(box).toHaveProperty('checked', state === 'on');
    expect(box).toBeEnabled();
  });

  it('explains French link-only delivery in Arabic', async () => {
    await setLanguage('ar');
    show(fixture(moneyFinanceWeekly, quiet), fixture(moneyWeeklyEmail, { state: 'on' }));
    expect(await screen.findByRole('checkbox', { name: /رابط الملخص.*الاثنين.*بالفرنسية دون مبالغ/ })).toBeChecked();
    expect(document.documentElement.dir).toBe('rtl');
  });
});
