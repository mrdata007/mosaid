// Block B web unit tests:
//   B2: Read-only users (*.view only) see no "Nouveau" button on Devis, Commandes, Clients, Contacts
//       and no "Enregistrer" / "Annuler" buttons on Comptabilité > Paramètres.
//   B3: "Comptable (lecture seule)" is pickable in Paramètres > Nouvelle personne.
//   B4: LoginPage "Ce n'est pas moi · Autre compte" opens PasswordLoginForm; non-owner sees staff hint instead of owner recovery.
import { QueryClient } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  customersList,
  mePermissions,
  ordersList,
  quotesList,
  rolesAssignable,
} from '@erp/contract';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type Answer, type Transport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { appRoutes } from '../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../shell/context';
import { FormView } from '../../views/form/FormView';
import { KanbanView } from '../../views/kanban/KanbanView';
import { ListView } from '../../views/list/ListView';
import { SettingsPage } from '../../views/settings/SettingsPage';
import { taxesServer } from '../comptabilite/fixtures';
import { companyServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
};

afterEach(cleanup);

beforeAll(async () => {
  await Promise.all([
    import('../ventes/screens'),
    import('../comptabilite/screens'),
    import('../contacts/screens'),
  ]);
});

const READ_ONLY_ACCOUNTANT = [
  'numbering.view',
  'partners.view',
  'sale_prices.view',
  'purchase_prices.view',
  'sales.view',
  'purchases.view',
  'payments.view',
  'supplier_payments.view',
  'cash.view',
  'bank.view',
  'expenses.view',
  'vat.view',
  'stock.view_movements',
  'stock_value.view',
  'drive.view',
];

const EMPTY_PAGE = { rows: [], total: 0, groups: [], totals: { count: 0, htCentimes: null, ttcCentimes: null } };

function renderApp(path: string, permissions: string[], isOwner = false) {
  const t = fixtureTransport(
    [
      fixture(mePermissions, () => permissions),
      ...companyServer({ isOwner }),
      fixture(quotesList, () => EMPTY_PAGE),
      fixture(ordersList, () => EMPTY_PAGE),
      fixture(customersList, () => EMPTY_PAGE),
      ...taxesServer().entries,
      fixture(rolesAssignable, () => [
        { id: '00000000-0000-4000-8000-000000000010', name: 'Ventes', templateKey: 'ventes', isOwner: false, draftOnly: false, permissions: ['sales.view'] },
        {
          id: '00000000-0000-4000-8000-000000000011',
          name: 'Comptable (lecture seule)',
          templateKey: 'comptable_lecture',
          isOwner: false,
          draftOnly: false,
          permissions: READ_ONLY_ACCOUNTANT,
        },
      ]),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Test' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={t} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user, router };
}

describe('Block B2: read-only users see no Nouveau and no Enregistrer/Ignorer', () => {
  it.each([
    ['/a/ventes/devis', 'Devis et commandes'],
    ['/a/ventes/commandes', 'Commandes clients'],
    ['/a/ventes/clients', 'Clients'],
    ['/a/contacts/contacts', 'Contacts'],
  ])('hides Nouveau on %s for a *.view-only user', async (path, crumb) => {
    renderApp(path, READ_ONLY_ACCOUNTANT, false);
    await screen.findByText(crumb, { selector: '[aria-current="page"]' });
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nouveau' })).toBeNull();
  });

  it('hides Enregistrer and Ignorer on Comptabilité > Paramètres for a read-only user, shows them for owner', async () => {
    renderApp('/a/comptabilite/parametres', READ_ONLY_ACCOUNTANT, false);
    expect(await screen.findByText(/20 %/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull();
    cleanup();

    renderApp('/a/comptabilite/parametres', [...READ_ONLY_ACCOUNTANT, 'company.edit'], true);
    expect(await screen.findByRole('button', { name: 'Enregistrer' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeInTheDocument();
  });
});

describe('Block B3: Comptable (lecture seule) is pickable in Paramètres > Nouvelle personne', () => {
  it('lists Comptable (lecture seule) in the role dropdown', async () => {
    renderApp('/a/parametres/nouvel-utilisateur', ['users.manage', ...READ_ONLY_ACCOUNTANT], true);
    const select = await screen.findByRole('combobox', { name: 'Rôle' });
    expect(await within(select).findByRole('option', { name: 'Comptable (lecture seule)' })).toBeInTheDocument();
  });
});

function renderAuth(sessionAnswer: Record<string, unknown>, extraGet?: (path: string) => Answer | undefined) {
  const posts: { path: string; body: unknown }[] = [];
  const transport: Transport = {
    async get(path): Promise<Answer> {
      const custom = extraGet?.(path);
      if (custom) return custom;
      if (path.startsWith('/v1/web/session')) return { status: 200, body: sessionAnswer };
      if (path === '/v1/web/password/mail-available') return { status: 200, body: { available: false } };
      return { status: 404, body: { code: 'not_found' } };
    },
    async post(path, body): Promise<Answer> {
      posts.push({ path, body });
      if (path === '/v1/web/password/login') return { status: 200, body: { next: 'pin' } };
      return { status: 200, body: { ok: true } };
    },
  };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={qc}>
      <div>{'signed-in-app'}</div>
    </SessionGate>,
  );
  return { user, posts };
}

describe('Block B4: PIN screen user switch and non-owner forgot-PIN text', () => {
  it('offers "Ce n\'est pas moi · Autre compte" to open PasswordLoginForm and lets you go back to PIN', async () => {
    const { user } = renderAuth({ state: 'signed_out', displayName: 'Karim', isOwner: false });
    expect(await screen.findByText('Bonjour Karim')).toBeInTheDocument();
    // Staff: plain hint instead of owner recovery link
    expect(screen.getByText('Code PIN oublié ? Demandez au propriétaire.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Propriétaire : code oublié/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: "Ce n'est pas moi · Autre compte" }));
    expect(await screen.findByLabelText('Identifiant')).toBeInTheDocument();
    expect(screen.getByLabelText('Mot de passe')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Revenir au code PIN' }));
    expect(await screen.findByText('Bonjour Karim')).toBeInTheDocument();
  });

  it('keeps the owner recovery link when the remembered person is an owner', async () => {
    renderAuth({ state: 'signed_out', displayName: 'Patron', isOwner: true });
    expect(await screen.findByText('Bonjour Patron')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Propriétaire : code oublié/ })).toBeInTheDocument();
    expect(screen.queryByText('Code PIN oublié ? Demandez au propriétaire.')).toBeNull();
  });
});

describe('#145: "Autre compte" never shows the previous name', () => {
  it('drops the name, reaches the password form, and shows the next person after a password login', async () => {
    let who = 'Karim';
    const { user } = renderAuth({ state: 'signed_out', displayName: who, isOwner: false }, (path) =>
      path.startsWith('/v1/web/session') ? { status: 200, body: { state: 'signed_out', displayName: who, isOwner: false } } : undefined,
    );
    expect(await screen.findByText('Bonjour Karim')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: "Ce n'est pas moi · Autre compte" }));
    expect(await screen.findByLabelText('Identifiant')).toBeInTheDocument();
    expect(screen.queryByText(/Karim/)).toBeNull();

    who = 'Nadia';
    await user.type(screen.getByLabelText('Identifiant'), '0612345678');
    await user.type(screen.getByLabelText('Mot de passe'), 'trois mots faciles');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Bonjour Nadia')).toBeInTheDocument();
    expect(screen.queryByLabelText('Identifiant')).toBeNull();
    expect(screen.queryByText(/Karim/)).toBeNull();
  });

  it('a late session answer after "Revenir au code PIN" does not bring the previous name back', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const late = new Promise<void>((r) => { release = r; });
    const posts: { path: string; body: unknown }[] = [];
    const transport: Transport = {
      async get(path): Promise<Answer> {
        if (path.startsWith('/v1/web/session')) {
          calls += 1;
          // 1st: first load; 2nd: the one "Revenir au code PIN" starts, answered late.
          if (calls === 2) await late;
          return { status: 200, body: { state: 'signed_out', displayName: 'Karim', isOwner: false } };
        }
        if (path === '/v1/web/password/mail-available') return { status: 200, body: { available: false } };
        return { status: 404, body: { code: 'not_found' } };
      },
      async post(path, body): Promise<Answer> {
        posts.push({ path, body });
        if (path === '/v1/web/password/login') return { status: 200, body: { next: 'prepare' } };
        return { status: 200, body: { ok: true } };
      },
    };
    const user = userEvent.setup();
    render(
      <SessionGate transport={transport} queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <div>{'signed-in-app'}</div>
      </SessionGate>,
    );
    expect(await screen.findByText('Bonjour Karim')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: "Ce n'est pas moi · Autre compte" }));
    await user.click(await screen.findByRole('button', { name: 'Revenir au code PIN' }));
    await user.click(await screen.findByRole('button', { name: "Ce n'est pas moi · Autre compte" }));
    await user.type(await screen.findByLabelText('Identifiant'), '0612345678');
    await user.type(screen.getByLabelText('Mot de passe'), 'K7QM-4HX2-0001');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Première connexion')).toBeInTheDocument();
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/Karim/)).toBeNull();
  });
});
