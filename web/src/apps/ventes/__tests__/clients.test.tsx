// V4b: Ventes › Commandes › Clients — kanban / list (customers.list) and the customer form (customers.update;
// legal changes go to the Checker, opened by the database).
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
import { changedFields, touchesLegal } from '../clients.form';
import { demoCustomers } from '../clients.fixtures';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL = ['sales.view', 'partners.view', 'partners.edit'];

function renderAt(path: string, permissions = ALL) {
  const server = salesServer();
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...server.entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), server, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const active = demoCustomers().filter((c) => c.active);
const FIRST = demoCustomers()[0]!;
const PERSON = demoCustomers().find((c) => !c.isCompany && c.active)!;

describe('Clients kanban / list (V-07)', () => {
  it('kanban by default: archived left out without a facet, drawn pictures (never a photo), Archivé shows only them', async () => {
    const { user, calls } = renderAt('/a/ventes/clients');
    expect(await screen.findByText(`1-${active.length} / ${active.length}`)).toBeInTheDocument();
    expect(calls('customers.list')[0]!.input).toMatchObject({ filters: ['active'], sort: { field: 'name', dir: 'asc' } });
    expect(document.querySelectorAll('.o-facet')).toHaveLength(0);
    const card = screen.getByText(FIRST.name).closest('article')!;
    expect(within(card).getByText('Marrakech')).toBeInTheDocument();
    expect(card.querySelector('.o-kanban__picture svg')).not.toBeNull();
    expect(document.querySelector('.o-kanban img')).toBeNull();
    // pilot build: no Nouveau (customers.create needs a picture field the web does not have yet)
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Archivé' }));
    const archived = demoCustomers().length - active.length;
    await waitFor(() => expect(screen.getByText(`1-${archived} / ${archived}`)).toBeInTheDocument());
    expect(calls('customers.list').at(-1)!.input).toMatchObject({ filters: ['archived'] });
  });

  it('list view: Nom, Téléphone, Ville; Sociétés filter', async () => {
    const { user, calls } = renderAt('/a/ventes/clients?view=list');
    expect(await screen.findByRole('columnheader', { name: /Nom/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Téléphone' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Ville/ })).toBeInTheDocument();
    // not in the database: drawn only in the replica build
    expect(screen.queryByRole('columnheader', { name: 'Vendeur' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Sociétés' }));
    await waitFor(() => expect(calls('customers.list').at(-1)!.input).toMatchObject({ filters: ['companies', 'active'] }));
  });
});

describe('Customer form (contacts.md K-10 / K-11)', () => {
  it('company: Société checked, building picture, name in the title input; an ICE change goes to the Checker', async () => {
    const { user, server } = renderAt(`/a/ventes/clients/${FIRST.id}`);
    const name = await screen.findByRole('textbox', { name: 'Nom' });
    expect(name).toHaveValue(FIRST.name);
    expect(screen.getByRole('radio', { name: 'Société' })).toBeChecked();
    expect(document.querySelector('.o-sheet__picture svg')).not.toBeNull();
    expect(document.querySelector('.o-statusbar')).toBeNull();
    const ice = screen.getByRole('textbox', { name: 'ICE' });
    await user.clear(ice);
    await user.type(ice, '009988776000011');
    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    expect(await screen.findByText(/envoyées au Contrôleur/)).toBeInTheDocument();
    // only the changed key is sent (an absent key = unchanged)
    expect(server.customers.updates).toEqual([{ customerId: FIRST.id, fields: { ice: '009988776000011' } }]);
  });

  it('a phone change is saved without a check; an empty name is refused before any call', async () => {
    const { user, server } = renderAt(`/a/ventes/clients/${FIRST.id}`);
    const phone = await screen.findByRole('textbox', { name: 'Téléphone' });
    await user.clear(phone);
    await user.type(phone, '0522 00 11 22');
    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    await waitFor(() => expect(server.customers.updates).toHaveLength(1));
    expect(screen.queryByText(/Contrôleur/)).toBeNull();
    await user.clear(screen.getByRole('textbox', { name: 'Nom' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    expect(await screen.findByText('Ce champ est obligatoire')).toBeInTheDocument();
    expect(server.customers.updates).toHaveLength(1);
  });

  it('person: Particulier checked, silhouette; without partners.edit everything is read-only', async () => {
    renderAt(`/a/ventes/clients/${PERSON.id}`, ['sales.view', 'partners.view']);
    expect(await screen.findByRole('heading', { level: 1, name: PERSON.name })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Particulier' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Particulier' })).toBeDisabled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('/new shows nothing to fill (no create without a picture field)', async () => {
    renderAt('/a/ventes/clients/new');
    expect(await screen.findByRole('link', { name: 'Clients' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Nom' })).toBeNull();
  });
});

describe('changedFields', () => {
  it('sends only changed keys, blanks as null; legal keys are the database list', () => {
    const base = { kind: 'company' as const, name: FIRST.name, legalName: 'Atelier Atlas SARL', ice: '001122334000055', taxId: '', address: FIRST.address!, city: 'Marrakech', phone: FIRST.phone ?? '', paymentTermsDays: '30' };
    expect(changedFields(base, FIRST)).toEqual({});
    expect(changedFields({ ...base, legalName: '  ' }, FIRST)).toEqual({ legalName: null });
    expect(changedFields({ ...base, kind: 'individual', paymentTermsDays: '60' }, FIRST)).toEqual({ isCompany: false, paymentTermsDays: 60 });
    expect(touchesLegal({ phone: '1' })).toBe(false);
    expect(touchesLegal({ isCompany: false })).toBe(true);
    expect(touchesLegal({ city: 'Fès' })).toBe(true);
  });
});
