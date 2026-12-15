import { moneySetWeeklyEmail, moneyFinanceWeekly, moneyWeeklyEmail, moneyFinanceWeeklyRows, type WeeklyMoneyRow, type WeeklyMoneyBrief as Brief } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { setLanguage } from '../../../i18n';
import '../../../i18n/ns/accueil';
import { WeeklyMoneyBrief } from '../WeeklyMoneyBrief';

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
        <WeeklyMoneyBrief owner />
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { transport, client, user: userEvent.setup() };
}

afterEach(async () => {
  cleanup();
  await setLanguage('fr');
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

  it.each([['learning', /Vos factures ouvertes/], ['quiet', /Aucune ligne à afficher/]] as const)('shows a short note without amounts for %s', async (state, note) => {
    const { transport } = show(fixture(moneyFinanceWeekly, { ...week, state, facts: [] }), fixture(moneyWeeklyEmail, { state: 'off' }));
    expect(await screen.findByText(note)).toBeVisible();
    expect(screen.getByRole('region')).not.toHaveTextContent('DH');
    expect(await screen.findByRole('checkbox', { name: /Recevoir le lien/ })).not.toBeChecked();
    expect(transport.calls.map(c => c.name)).toEqual([moneyFinanceWeekly.name, moneyWeeklyEmail.name]);
  });

  it('keeps the four server totals separate and opens only the selected proof', async () => {
    const { user, transport } = show(fixture(moneyFinanceWeekly, ready), page([other, invoice]));
    const card = await screen.findByRole('region');
    expect(card).toHaveTextContent('14/12/2026 – 20/12/2026');
    expect(card).toHaveTextContent('Mis à jour le 16/12/2026');
    const facts = within(card).getAllByRole('button', { expanded: false });
    expect(facts).toHaveLength(4);
    ['799,95 DH', '1 000,10 DH', '1 000,11 DH', '1 000,01 DH'].forEach((amount, i) => expect(facts[i]).toHaveTextContent(amount));
    expect(facts[0]).toHaveTextContent('Clients concernés · 1');
    await user.click(facts[0]!);
    const list = await screen.findByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list).toHaveTextContent('FA-1 Client A');
    expect(list).toHaveTextContent('29/10/2026 · Validée');
    expect(list).toHaveTextContent('599,96 DH');
    expect(transport.calls.filter(c => c.name !== moneyWeeklyEmail.name).map(c => c.input)).toEqual([{}, { key: 'late', revision: 'a', cursor: null }]);
    await user.click(facts[0]!);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('restarts at page one with the new revision after a change and drops prior rows', async () => {
    const { user, transport } = show(
      fixture(moneyFinanceWeekly, ready), page([other], 'cursor'),
      fixture(moneyFinanceWeeklyRows, { stale: true, nextCursor: null, rows: [] }),
      fixture(moneyFinanceWeekly, { ...ready, facts: [{ key: 'late', revision: 'new', count: 1, centimes: '59996' }] }),
      page([invoice]),
    );
    await user.click(await screen.findByRole('button', { name: /Retard/ }));
    expect(await screen.findByText('FA-2')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Page suivante' }));
    expect(await screen.findByText('FA-1')).toBeVisible();
    expect(screen.queryByText('FA-2')).toBeNull();
    expect(screen.getByRole('button', { expanded: true })).toHaveTextContent('599,96 DH');
    expect(transport.calls.filter(c => c.name !== moneyWeeklyEmail.name).map(c => c.input)).toEqual([{}, { key: 'late', revision: 'a', cursor: null },
      { key: 'late', revision: 'a', cursor: 'cursor' }, {}, { key: 'late', revision: 'new', cursor: null }]);
  });

  it('offers retry after a read failure, then hides all figures when access is revoked', async () => {
    const { user, client } = show(failure(moneyFinanceWeekly, 500, 'internal'), fixture(moneyFinanceWeekly, ready),
      failure(moneyFinanceWeeklyRows, 403, 'forbidden_role'), fixture(moneyFinanceWeekly, { ...week, state: 'off', facts: [] }));
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await user.click(await screen.findByRole('button', { name: /Retard/ }));
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText(/DH/)).toBeNull();
  });

  it('isolates exact amounts beyond safe JS integers in Arabic and keeps Western digits', async () => {
    await setLanguage('ar');
    const centimes = '9007199254740993';
    const { user } = show(fixture(moneyFinanceWeekly, { ...ready, facts: [{ key: 'late', revision: 'a', count: 1, centimes }] }), page([{ ...invoice, centimes }]));
    const card = await screen.findByRole('region', { name: 'أموالك هذا الأسبوع' });
    expect(document.documentElement.dir).toBe('rtl');
    await user.click(screen.getByRole('button', { name: /تأخر/ }));
    const list = await screen.findByRole('list');
    expect(list).toHaveTextContent('معتمدة');
    expect(card).not.toHaveTextContent(/[٠-٩۰-۹]/);
    const amounts = within(card).getAllByText('90 071 992 547 409,93 DH');
    expect(amounts).toHaveLength(2);
    amounts.forEach(el => expect(el).toHaveAttribute('dir', 'ltr'));
  });
});

describe('WeeklyMoneyBrief email consent', () => {
  it('waits for explicit consent, then reads back each change from the server', async () => {
    const { user, transport } = show(
      fixture(moneyFinanceWeekly, ready),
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
    await user.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(transport.calls.slice(2).map(({ name, input }) => [name, input])).toEqual([
      [moneySetWeeklyEmail.name, { enabled: true }], [moneyWeeklyEmail.name, {}],
      [moneySetWeeklyEmail.name, { enabled: false }], [moneyWeeklyEmail.name, {}],
    ]);
  });

  it('shows only a verification note for an unverified address', async () => {
    const { transport } = show(fixture(moneyFinanceWeekly, ready), fixture(moneyWeeklyEmail, { state: 'unverified' }));
    expect(await screen.findByText(/Confirmez votre adresse e-mail/)).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(transport.calls.some(c => c.name === moneySetWeeklyEmail.name)).toBe(false);
  });

  it.each([
    ['unavailable', fixture(moneyWeeklyEmail, { state: 'unavailable' })],
    ['read error', failure(moneyWeeklyEmail, 500, 'internal')],
  ] as const)('leaves the brief intact without an email control on %s', async (_, response) => {
    const { client, transport } = show(fixture(moneyFinanceWeekly, ready), response);
    expect(await screen.findByRole('region')).toHaveTextContent('799,95 DH');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(transport.calls.map(c => c.name)).toEqual([moneyFinanceWeekly.name, moneyWeeklyEmail.name]);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['on', 'off'] as const)('checks the server after a lost response and displays the actual %s state', async (state) => {
    const { user } = show(fixture(moneyFinanceWeekly, ready), fixture(moneyWeeklyEmail, { state: 'off' }),
      failure(moneySetWeeklyEmail, 500, 'internal'), fixture(moneyWeeklyEmail, { state }));
    const box = await screen.findByRole('checkbox');
    await user.click(box);
    expect(await screen.findByRole('alert')).toHaveTextContent('Enregistrement non confirmé');
    expect(box).toHaveProperty('checked', state === 'on');
    expect(box).toBeEnabled();
  });

  it('explains French link-only delivery in Arabic', async () => {
    await setLanguage('ar');
    show(fixture(moneyFinanceWeekly, ready), fixture(moneyWeeklyEmail, { state: 'on' }));
    expect(await screen.findByRole('checkbox', { name: /رابط الملخص.*الاثنين.*بالفرنسية دون مبالغ/ })).toBeChecked();
    expect(document.documentElement.dir).toBe('rtl');
  });
});
