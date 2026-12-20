// F4: a Home tile carries the number of late or due-today activities of its app, from activities.my_summary.
import { activitiesMySummary, mePermissions } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { COMPTABILITE, VENTES } from '../../apps/registry';
import '../../i18n';
import { PermissionsProvider, ShellConfigProvider } from '../context';
import { dueByApp } from '../home-counts';
import { HomeGrid } from '../HomeGrid';

const ROWS = [
  { recordType: 'quote' as const, overdue: 2, today: 1, planned: 4 },
  { recordType: 'invoice' as const, overdue: 0, today: 0, planned: 5 },
];

afterEach(cleanup);

describe('Home tile counts', () => {
  it('counts late and today only, and only on an app the person may open', () => {
    expect([...dueByApp([VENTES, COMPTABILITE], new Set(['sales.view']), ROWS)]).toEqual([['ventes', 3]]);
    expect(dueByApp([VENTES], new Set<string>(), ROWS).size).toBe(0);
  });

  it('shows the count on the tile, none on a tile with nothing due', async () => {
    const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'partners.view', 'payments.view']), fixture(activitiesMySummary, ROWS)]);
    const element = (
      <PermissionsProvider>
        <ShellConfigProvider apps={[VENTES, COMPTABILITE]}>
          <HomeGrid />
        </ShellConfigProvider>
      </PermissionsProvider>
    );
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ApiProvider client={createClient(transport)}>
          <RouterProvider router={createMemoryRouter([{ path: '*', element }], { initialEntries: ['/apps'] })} />
        </ApiProvider>
      </QueryClientProvider>,
    );
    const badge = await screen.findByRole('img', { name: '3 activités à faire aujourd’hui ou en retard' });
    expect(badge).toHaveTextContent('3');
    expect(badge.closest('a')!.getAttribute('href')).toMatch(/^\/a\/ventes\//);
    expect(within(document.querySelector('.o-home')!).getAllByRole('img', { name: /activités/ })).toHaveLength(1);
  });
});
