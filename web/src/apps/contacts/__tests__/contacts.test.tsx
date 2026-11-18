// W12 Contacts: one Odoo-look app over the two partner kinds (customers.* and suppliers.*), the same screens as
// Ventes / Comptabilité (no copy), Fournisseurs only with purchases.view, the Configuration lists replica-only.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { comptaServer } from '../../comptabilite/fixtures';
import { companyServer } from '../../fixtures';
import { APPS, visibleApps, visibleMenu } from '../../registry';
import { salesServer } from '../../ventes/fixtures';
import { CONTACTS } from '../app';
import { SCREENS } from '../screens';
import { SCREENS as VENTES_SCREENS } from '../../ventes/screens';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string, permissions: string[]) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...salesServer().entries, ...comptaServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: [path] })} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('Contacts app', () => {
  it('partners.view opens it; Fournisseurs needs purchases.view; Configuration is replica-only', () => {
    expect(visibleApps(APPS, new Set(['partners.view'])).map((a) => a.id)).toContain('contacts');
    expect(visibleMenu(CONTACTS, new Set(['partners.view'])).map((n) => n.id)).toEqual(['contacts']);
    expect(visibleMenu(CONTACTS, new Set(['partners.view', 'purchases.view'])).map((n) => n.id)).toEqual(['contacts', 'fournisseurs']);
    expect(visibleMenu(CONTACTS, new Set(['partners.view', 'purchases.view']), true).map((n) => n.id)).toEqual(['contacts', 'fournisseurs', 'configuration']);
  });

  it('the same customer screens as Ventes (one definition, no copy)', () => {
    expect(SCREENS.contacts!.list).toBe(VENTES_SCREENS.clients!.list);
    expect(SCREENS.contacts!.form).toBe(VENTES_SCREENS.clients!.form);
    expect(SCREENS.etiquettes!.list!.source).toEqual({ kind: 'none' });
  });

  it('Contacts opens the customers kanban on customers.list', async () => {
    const { calls } = renderAt('/a/contacts/contacts', ['partners.view', 'sales.view']);
    await waitFor(() => expect(calls('customers.list').length).toBeGreaterThan(0));
    expect(calls('suppliers.list')).toHaveLength(0);
  });

  it('Fournisseurs opens the suppliers on suppliers.list', async () => {
    const { calls } = renderAt('/a/contacts/fournisseurs?view=list', ['partners.view', 'purchases.view', 'purchase_prices.view']);
    expect(await screen.findByText('Bois du Moyen Atlas')).toBeInTheDocument();
    expect(calls('suppliers.list').length).toBeGreaterThan(0);
  });

  it('a stub list is "not built" in the pilot build (no request)', async () => {
    const { calls } = renderAt('/a/contacts/pays', ['partners.view']);
    expect(await screen.findByText('Cet écran arrive bientôt.')).toBeInTheDocument();
    expect(calls('web.no_data')).toHaveLength(0);
  });
});
