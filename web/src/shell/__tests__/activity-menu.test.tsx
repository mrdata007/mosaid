// Audit L13: the systray clock lists the records behind the person's activities; each opens its screen when the
// person may open it (no link otherwise).
import { activitiesMine, activitiesMySummary, mePermissions, type OpOutput } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { companyServer } from '../../apps/fixtures';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../context';
import { recordsOf } from '../ActivityRecords';

const QUOTE = '00000000-0000-4000-8000-000000000501';
const TENDER = '00000000-0000-4000-8000-000000000502';
const CONTRACT = '00000000-0000-4000-8000-000000000503';
const CARD = '00000000-0000-4000-8000-000000000504';
const TYPE = '00000000-0000-4000-8000-000000000600';
const row = (n: number, recordType: 'quote' | 'tender' | 'public_contract' | 'opportunity', recordId: string, recordLabel: string | null, dueState: 'overdue' | 'planned') => ({
  id: `00000000-0000-4000-8000-00000000070${n}`, recordType, recordId, recordLabel, activityTypeId: TYPE, typeKey: 'call', typeName: 'Appel', typeIcon: null,
  summary: 'Relancer', dueDate: '2026-11-10', dueState,
});
const ROWS = [row(1, 'quote', QUOTE, 'DV-2026-0007', 'overdue'), row(2, 'quote', QUOTE, 'DV-2026-0007', 'planned'), row(3, 'tender', TENDER, 'AO 31/2026', 'planned')];

const SUMMARY: OpOutput<typeof activitiesMySummary> = [
  { recordType: 'quote', overdue: 1, today: 0, planned: 1 },
  { recordType: 'tender', overdue: 0, today: 0, planned: 1 },
];

function renderShell(perms: string[], rows: ReturnType<typeof row>[] = ROWS, summary = SUMMARY) {
  const transport = fixtureTransport(
    [
      fixture(mePermissions, perms),
      ...companyServer({ isOwner: false }),
      fixture(activitiesMySummary, summary),
      fixture(activitiesMine, { rows, total: rows.length, groups: [], totals: null } as never),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup() };
}

describe('activity systray (L13)', () => {
  it('one entry per record (two activities on one quote = one row), soonest first', () => {
    expect(recordsOf(ROWS, 'quote')).toEqual([{ id: QUOTE, label: 'DV-2026-0007', overdue: true }]);
    expect(recordsOf(ROWS, 'tender')).toEqual([{ id: TENDER, label: 'AO 31/2026', overdue: false }]);
  });

  it('an empty panel keeps the focus on its button, and Escape or Tab still closes it', async () => {
    const { user } = renderShell(['sales.view'], [], []);
    const clock = await screen.findByRole('button', { name: 'Activités' });
    await user.click(clock);
    await screen.findByRole('menu');
    expect(clock).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    await user.click(clock);
    await screen.findByRole('menu');
    await user.tab();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a record opens its screen; a record whose app is not granted is plain text', async () => {
    const { router, user } = renderShell(['sales.view']);
    await user.click(await screen.findByRole('button', { name: 'Activités' }));
    const menu = await screen.findByRole('menu');
    const quote = await within(menu).findByRole('menuitem', { name: 'DV-2026-0007' });
    expect(quote).toHaveAttribute('href', `/a/ventes/devis/${QUOTE}`);
    // Marchés needs tenders.view: the tender is named, not linked
    expect(within(menu).getByText('AO 31/2026').closest('a')).toBeNull();
    await user.click(quote);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/ventes/devis/${QUOTE}`));
  });

  it('with tenders.view the tender links to Marchés', async () => {
    const { user } = renderShell(['sales.view', 'tenders.view']);
    await user.click(await screen.findByRole('button', { name: 'Activités' }));
    expect(await screen.findByRole('menuitem', { name: 'AO 31/2026' })).toHaveAttribute('href', `/a/marches/appels-offres/${TENDER}`);
  });

  // the to-do the server plans on a contract after its final reception (0131)
  it('a contract has its own heading and opens Contrats with contracts.view; without it, its number is plain text', async () => {
    const rows = [row(1, 'public_contract', CONTRACT, 'M-044/2026', 'planned')];
    const summary = [{ recordType: 'public_contract' as const, overdue: 0, today: 0, planned: 1 }];
    const { user } = renderShell(['tenders.view', 'contracts.view'], rows, summary);
    await user.click(await screen.findByRole('button', { name: 'Activités' }));
    const menu = await screen.findByRole('menu');
    expect(await within(menu).findByRole('menuitem', { name: 'M-044/2026' })).toHaveAttribute('href', `/a/marches/contrats/${CONTRACT}`);
    expect(within(menu).getByText('Marché')).toBeInTheDocument();
    cleanup();

    const other = renderShell(['tenders.view'], rows, summary);
    await other.user.click(await screen.findByRole('button', { name: 'Activités' }));
    expect((await within(await screen.findByRole('menu')).findByText('M-044/2026')).closest('a')).toBeNull();
  });

  it('a name keeps its own direction; a record the server does not name says its type', async () => {
    const rows = [row(1, 'opportunity', CARD, 'بوابة منزلقة 3 م', 'planned'), row(2, 'quote', QUOTE, null, 'planned')];
    const { user } = renderShell(['sales.view'], rows, [
      { recordType: 'opportunity', overdue: 0, today: 0, planned: 1 },
      { recordType: 'quote', overdue: 0, today: 0, planned: 1 },
    ]);
    await user.click(await screen.findByRole('button', { name: 'Activités' }));
    const menu = await screen.findByRole('menu');
    expect((await within(menu).findByText('بوابة منزلقة 3 م')).tagName).toBe('BDI');
    expect(within(menu).getByRole('menuitem', { name: 'Devis' })).toHaveAttribute('href', `/a/ventes/devis/${QUOTE}`);
  });
});
