import { projectLotsSeedFromCalc, projectsBudgetFromCalc, projectsCalcCompare, projectsList } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { PlanContext, type PlanStatus } from '../../../plan/context';
import { WonJob } from '../connections';

const id = '11111111-1111-4111-8111-111111111111';
const projectId = '22222222-2222-4222-8222-222222222222';
const plan: PlanStatus = { tier: 'marches', state: 'active', access: 'full', isOwner: true, daysLeft: null, trialEndsOn: null };
const grants = ['calc.price', 'costs.view', 'projects.manage', 'sites.manage', 'sites.view'];
let permissions: Set<string>;
vi.mock('../../../shell/context', async (original) => ({
  ...await original<typeof import('../../../shell/context')>(), usePermissions: () => permissions,
}));

afterEach(cleanup);

function mount(status: PlanStatus | null, rights = grants) {
  permissions = new Set(rights);
  const created: string[] = [];
  const compare = vi.fn(() => created.length === 0 ? null : ({
    projectId, byKind: [], byItem: [], plannedCentimes: 12345, actualCentimes: 0,
    estimatedMarginCentimes: 500, quotedMarginCentimes: 500, actualMarginCentimes: 12845, invoicedHtCentimes: null,
    byLot: created[0] === 'site' ? { lots: [], unassignedCentimes: 0, totalCentimes: 0 } : null,
  }));
  const client = createClient(fixtureTransport([
    fixture(projectsCalcCompare, compare),
    fixture(projectsList, { rows: [], total: 0, totals: null, groups: [] }),
    fixture(projectsBudgetFromCalc, () => { created.push('project'); return { projectId }; }),
    fixture(projectLotsSeedFromCalc, () => { created.push('site'); return { projectId }; }),
  ]));
  render(<QueryClientProvider client={createQueryClient()}>
    <MemoryRouter><PlanContext.Provider value={status}>
      <ApiProvider client={client}><WonJob id={id} /></ApiProvider>
    </PlanContext.Provider></MemoryRouter>
  </QueryClientProvider>);
  return { created, compare };
}

it.each(['project', 'site'])('uses the current membership to convert a win to a %s once and link the result', async kind => {
  const { created } = mount(plan);
  const user = userEvent.setup();
  const name = kind === 'site' ? 'Créer les lots du chantier' : 'Affecter le budget au projet';
  await user.click(await screen.findByRole('button', { name }));
  expect(await screen.findByText('Prévu et réalisé')).toBeVisible();
  expect(created).toEqual([kind]);
  expect(screen.queryByRole('button', { name })).toBeNull();
  expect(screen.getByRole('link', { name: 'Ouvrir le projet' })).toHaveAttribute('href', '/a/projet/projets/' + projectId);
  const site = screen.queryByRole('link', { name: 'Ouvrir les lots du chantier' });
  if (kind === 'site') expect(site).toHaveAttribute('href', '/a/chantiers/chantiers/' + projectId);
  else expect(site).toBeNull();
});

it.each([
  { status: null, rights: grants },
  { status: { ...plan, isOwner: false }, rights: grants },
  { status: plan, rights: grants.filter(p => p !== 'calc.price') },
  { status: plan, rights: grants.filter(p => p !== 'costs.view') },
  { status: { ...plan, tier: 'atelier' as const }, rights: grants },
])('does not load a comparison or allow conversion with insufficient rights ($status)', async ({ status, rights }) => {
  const { compare } = mount(status, rights);
  expect(screen.queryByRole('button')).toBeNull();
  expect(compare).not.toHaveBeenCalled();
});

it('offers a project without the site action when the owner lacks sites.manage', async () => {
  mount(plan, grants.filter(p => p !== 'sites.manage'));
  expect(await screen.findByRole('button', { name: 'Affecter le budget au projet' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Créer les lots du chantier' })).toBeNull();
});
