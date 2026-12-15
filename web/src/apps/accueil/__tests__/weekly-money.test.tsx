import { moneyWeekly, moneyWeeklyRows, type WeeklyMoneyRow, type WeeklyMoneyBrief as Brief } from '@erp/contract';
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
const page = (rows: WeeklyMoneyRow[], nextCursor: string | null = null) => fixture(moneyWeeklyRows, { rows, nextCursor, stale: false });

function show(...entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  const client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <ApiProvider client={createClient(transport)}>
        <WeeklyMoneyBrief />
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
  it('stays silent when disabled', async () => {
    const { client } = show(fixture(moneyWeekly, { ...week, state: 'off', facts: [] }));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['learning', /Vos factures ouvertes/], ['quiet', /Aucune ligne à afficher/]] as const)('shows a short note without amounts for %s', async (state, note) => {
    const { transport } = show(fixture(moneyWeekly, { ...week, state, facts: [] }));
    expect(await screen.findByText(note)).toBeVisible();
    expect(screen.getByRole('region')).not.toHaveTextContent('DH');
    expect(transport.calls).toHaveLength(1);
  });

  it('keeps the four server totals separate and opens only the selected proof', async () => {
    const { user, transport } = show(fixture(moneyWeekly, ready), page([other, invoice]));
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
    expect(transport.calls.map(c => c.input)).toEqual([{}, { key: 'late', revision: 'a', cursor: null }]);
    await user.click(facts[0]!);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('restarts at page one with the new revision after a change and drops prior rows', async () => {
    const { user, transport } = show(
      fixture(moneyWeekly, ready), page([other], 'cursor'),
      fixture(moneyWeeklyRows, { stale: true, nextCursor: null, rows: [] }),
      fixture(moneyWeekly, { ...ready, facts: [{ key: 'late', revision: 'new', count: 1, centimes: '59996' }] }),
      page([invoice]),
    );
    await user.click(await screen.findByRole('button', { name: /Retard/ }));
    expect(await screen.findByText('FA-2')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Page suivante' }));
    expect(await screen.findByText('FA-1')).toBeVisible();
    expect(screen.queryByText('FA-2')).toBeNull();
    expect(screen.getByRole('button', { expanded: true })).toHaveTextContent('599,96 DH');
    expect(transport.calls.map(c => c.input)).toEqual([{}, { key: 'late', revision: 'a', cursor: null },
      { key: 'late', revision: 'a', cursor: 'cursor' }, {}, { key: 'late', revision: 'new', cursor: null }]);
  });

  it('offers retry after a read failure, then hides all figures when access is revoked', async () => {
    const { user, client } = show(failure(moneyWeekly, 500, 'internal'), fixture(moneyWeekly, ready),
      failure(moneyWeeklyRows, 403, 'forbidden_role'), fixture(moneyWeekly, { ...week, state: 'off', facts: [] }));
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await user.click(await screen.findByRole('button', { name: /Retard/ }));
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText(/DH/)).toBeNull();
  });

  it('isolates exact amounts beyond safe JS integers in Arabic and keeps Western digits', async () => {
    await setLanguage('ar');
    const centimes = '9007199254740993';
    const { user } = show(fixture(moneyWeekly, { ...ready, facts: [{ key: 'late', revision: 'a', count: 1, centimes }] }), page([{ ...invoice, centimes }]));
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
