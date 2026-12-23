// G3 (UI review 2026-11-30): Ordres de fabrication names its default filter when it hides every run.
import { mePermissions } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { createQueryClient } from '../../../api/query';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { FABRICATION } from '../app';
import { fabricationServer, type FabricationOptions } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const MANAGER = ['production.manage', 'production.confirm', 'production.draft', 'catalog.edit', 'stock.view_movements', 'stock.post'];
const apps = [...APPS.filter((a) => a.id !== FABRICATION.id), FABRICATION];

function renderAt(path: string, opts: { first?: FixtureEntry[]; server?: FabricationOptions } = {}) {
  const fab = fabricationServer(opts.server);
  const transport = fixtureTransport([...(opts.first ?? []), fixture(mePermissions, MANAGER), ...companyServer(), ...fab.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={apps} views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { fab, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}


describe('G3 Ordres de fabrication: the default filter "À faire" is named when it hides everything', () => {
  it('nothing exists yet: the default filter is not to blame, the next step is said at once', async () => {
    renderAt('/a/fabrication/ordres', { server: { empty: true } });
    expect(await screen.findByText(/Cliquez sur « Nouveau »/, {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByText(/Filtre actif/)).toBeNull();
  });

  it('a filter the person chose is still named, with "Tout afficher" (which clears it); never the bare generic line', async () => {
    const { user } = renderAt('/a/fabrication/ordres?f=open', { server: { empty: true } });
    expect(await screen.findByText('Filtre actif : À faire', {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByText('Essayez une recherche plus large ou retirez les filtres.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Tout afficher' }));
    // no filter left: the empty screen now gives its one next step (Nouveau), not the filter notice
    expect(await screen.findByText(/Cliquez sur « Nouveau »/, {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.queryByText(/Filtre actif/)).toBeNull();
  });
});
