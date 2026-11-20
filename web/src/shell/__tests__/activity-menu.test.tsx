// Audit L13: the systray clock lists the records behind the person's activities; each opens its screen when the
// person may open it (no link otherwise).
import { activitiesMine, activitiesMySummary, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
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
const TYPE = '00000000-0000-4000-8000-000000000600';
const row = (n: number, recordType: 'quote' | 'tender', recordId: string, recordLabel: string, dueState: 'overdue' | 'planned') => ({
  id: `00000000-0000-4000-8000-00000000070${n}`, recordType, recordId, recordLabel, activityTypeId: TYPE, typeKey: 'call', typeName: 'Appel', typeIcon: null,
  summary: 'Relancer', dueDate: '2026-11-10', dueState,
});
const ROWS = [row(1, 'quote', QUOTE, 'DV-2026-0007', 'overdue'), row(2, 'quote', QUOTE, 'DV-2026-0007', 'planned'), row(3, 'tender', TENDER, 'AO 31/2026', 'planned')];

function renderShell(perms: string[]) {
  const transport = fixtureTransport(
    [
      fixture(mePermissions, perms),
      ...companyServer({ isOwner: false }),
      fixture(activitiesMySummary, [
        { recordType: 'quote', overdue: 1, today: 0, planned: 1 },
        { recordType: 'tender', overdue: 0, today: 0, planned: 1 },
      ]),
      fixture(activitiesMine, { rows: ROWS, total: ROWS.length, groups: [], totals: null } as never),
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
});
