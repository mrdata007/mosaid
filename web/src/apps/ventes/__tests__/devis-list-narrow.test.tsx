// Ali 2026-11-30, design review of the quotes list: on a smaller screen the client was said twice per row (under the
// number and in its own column) and the list scrolled sideways; "Bon de commande" was cut. Narrow (64em and under,
// above the phone cards): the client once, under the number; Date de création and Activités left out; the status
// column wide enough for the whole label. Wide screens keep every column.
import { mePermissions, planStatus } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../../views/list/ListView';
import { demoPlan } from '../../fixtures';
import { DEVIS_LIST } from '../devis.list';
import { quotesFixture } from '../fixtures';

const VIEWS: ViewRenderers = { list: (p) => <ListView {...p} /> };

/** The window: `narrow` = 64em and under (a small laptop, a tablet), never the phone (< 48em). */
function screenWidth(narrow: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: narrow && query.includes('64em'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderList() {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'sales.manage']), fixture(planStatus, demoPlan({ isOwner: true })), quotesFixture()], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/ventes/devis'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
}

const dataRows = () => screen.getAllByRole('row').filter((r) => r.classList.contains('o-list__row'));
const headers = () => screen.getAllByRole('columnheader').map((h) => h.textContent?.trim() ?? '').filter(Boolean);

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('quotes list on a narrow screen (design review)', () => {
  it('the client is said once per row, under the number; its own column is left out', async () => {
    screenWidth(true);
    renderList();
    await screen.findByText('1-80 / 95');
    expect(headers()).not.toContain('Client');
    const row = dataRows()[0]!;
    const partner = row.querySelector('.o-list__partner');
    expect(partner).not.toBeNull();
    const name = partner!.textContent!;
    expect(name).not.toBe('');
    // the name once in the row
    expect(within(row).getAllByText(name)).toHaveLength(1);
  });

  it('Date de création and Activités are left out; number, total and status stay', async () => {
    screenWidth(true);
    renderList();
    await screen.findByText('1-80 / 95');
    const h = headers();
    expect(h).not.toContain('Date de création');
    expect(h).not.toContain('Activités');
    expect(h).toEqual(expect.arrayContaining(['Numéro', 'Total', 'Statut']));
  });

  it('a wide screen keeps every column and says the client once (in its column)', async () => {
    screenWidth(false);
    renderList();
    await screen.findByText('1-80 / 95');
    expect(headers()).toEqual(expect.arrayContaining(['Numéro', 'Date de création', 'Client', 'Activités', 'Total', 'Statut']));
    const row = dataRows()[0]!;
    expect(row.querySelector('.o-list__partner')).toBeNull();
  });

  it('the status column is wide enough for "Bon de commande" (131 px cut it)', () => {
    const status = DEVIS_LIST.columns.find((c) => c.id === 'status')!;
    expect(status.width).toBeGreaterThanOrEqual(160);
  });
});
