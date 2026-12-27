import { mePermissions } from '@erp/contract';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport } from '../../api/transport';
import { companyServer } from '../../apps/fixtures';
import { PERMISSION_CODES } from '../../apps/permissions';
import { allLabelKeys, APPS, COMPTABILITE, findAction, VENTES, visibleMenu } from '../../apps/registry';
import { SessionGate } from '../../auth/SessionGate';
import { i18n } from '../../i18n';
import { appRoutes } from '../../router';
import { ErrorState, Loading, Empty, ToastProvider, useToast, TOAST_MS } from '../../views/states/states';
import { ApiFailure } from '../../api/errors';
import { useAction } from '../ActionPage';
import { ShellConfigProvider, type ViewRenderers } from '../context';

function Probe() {
  const a = useAction();
  return (
    <div>
      <p data-testid="state">{JSON.stringify({ ...a.state, view: a.view })}</p>
      <button type="button" onClick={() => a.setState({ ...a.state, page: a.state.page + 1 })}>
        {'next page'}
      </button>
      <button type="button" onClick={() => a.openRecord('S00012')}>
        {'open record'}
      </button>
    </div>
  );
}

const PROBE_VIEWS: ViewRenderers = { list: () => <Probe /> };

function renderShell(path: string, perms: string[], views: ViewRenderers = PROBE_VIEWS, ops = [fixture(mePermissions, perms)]) {
  const transport = fixtureTransport(ops, { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={views}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user };
}

const state = () => JSON.parse(screen.getByTestId('state').textContent ?? '{}') as Record<string, unknown>;

describe('registry', () => {
  it('every label of the registry exists in the French catalogue', () => {
    const missing = allLabelKeys(APPS).filter((k) => !i18n.exists(k));
    expect(missing).toEqual([]);
  });

  it('permission codes are the database catalogue (db/src/permissions.ts)', () => {
    const src = readFileSync(join(process.cwd(), '../db/src/permissions.ts'), 'utf8');
    const db = [...src.matchAll(/code: '([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]);
    expect([...PERMISSION_CODES].sort()).toEqual([...new Set(db)].sort());
  });
});

describe('home grid and menus', () => {
  it('the launcher offers the same permitted shortcuts as an empty search', async () => {
    renderShell('/apps', ['users.manage']);
    const links = await screen.findByRole('navigation', { name: 'Accès rapide' });
    expect(within(links).getByRole('link', { name: 'Accès rapide à Utilisateurs' })).toHaveAttribute('href', '/a/parametres/utilisateurs');
    expect(links.querySelector('a[href="/a/ventes/devis"]')).toBeNull();
  });

  it('a tile is hidden without its permission', async () => {
    renderShell('/', ['partners.view']);
    await screen.findByRole('navigation', { name: 'Applications' });
    expect(screen.queryByRole('link', { name: 'Ventes' })).toBeNull();
    // W8: Projet is every member's (§4: every office member reads projects), so it is the only tile left
    expect(screen.getAllByRole('link', { name: 'Projet' })).toHaveLength(1);
  });

  it('replica build: the 33 catalogued tiles in order, Ventes live at 8, Comptabilité at 11, the others inert stubs', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      renderShell('/', ['sales.view']);
      const grid = await screen.findByRole('region', { name: 'Applications' });
      const tiles = grid.querySelectorAll('.o-apps > li');
      expect(tiles).toHaveLength(33);
      // F8: a stub says it is coming, in words; it carries no app hue and a live tile has no such label
      expect(tiles[0]!.textContent).toBe('DiscussionBientôt');
      expect(tiles[5]!.textContent).toBe('ContactsBientôt');
      expect(tiles[6]!.textContent).toBe('CRMBientôt');
      expect(grid.querySelectorAll('.o-app[data-stub][data-hue]')).toHaveLength(0);
      expect(grid.querySelectorAll('a.o-app .o-app__soon')).toHaveLength(0);
      expect(tiles[32]!.textContent).toBe('Paramètres');
      expect(within(tiles[7] as HTMLElement).getByRole('link', { name: 'Ventes' })).toBeInTheDocument();
      // W3: Comptabilité is live for sales.view (Factures clients)
      expect(within(tiles[10] as HTMLElement).getByRole('link', { name: 'Comptabilité' })).toBeInTheDocument();
      // W8: Projet (tile 13) is live for every member
      expect(within(tiles[12] as HTMLElement).getByRole('link', { name: 'Projet' })).toBeInTheDocument();
      // audit S4: Paramètres (tile 33) is live for every member (Mes connexions IA)
      expect(within(tiles[32] as HTMLElement).getByRole('link', { name: 'Paramètres' })).toBeInTheDocument();
      expect(grid.querySelectorAll('.o-app[aria-disabled="true"]')).toHaveLength(29);
      expect(grid.querySelectorAll('a.o-app')).toHaveLength(4);
      // W10c-5: the live Ventes tile shows our drawn icon; stub tiles keep the one neutral placeholder
      expect(tiles[7]!.querySelector('img.o-app__img')).not.toBeNull();
      // + the live Paramètres tile's own icon (audit S4)
      expect(grid.querySelectorAll('img.o-app__img')).toHaveLength(3);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('F2: many apps are grouped under domain headings, and the search bar opens the search', async () => {
    renderShell('/', ['sales.view', 'sales.manage', 'partners.view', 'purchases.view', 'stock.view_movements', 'drive.view', 'inbox.view']);
    const grid = await screen.findByRole('region', { name: 'Applications' });
    const sales = within(grid).getByRole('region', { name: 'Ventes et clients' });
    expect(within(sales).getByRole('link', { name: 'Ventes' })).toHaveAttribute('data-hue', 'indigo');
    expect(within(sales).queryByRole('link', { name: 'Paramètres' })).toBeNull();
    await userEvent.click(within(grid).getByRole('button', { name: 'Rechercher une fiche' }));
    expect(await screen.findByRole('searchbox')).toBeInTheDocument();
  });

  it('pilot build: only the apps the person may open (no stub tile)', async () => {
    renderShell('/', ['sales.view']);
    const grid = await screen.findByRole('region', { name: 'Applications' });
    // Accueil (every member, first), Ventes and Comptabilité (Factures clients needs sales.view only), Projet (every member, W8),
    // Paramètres (every member: Mes connexions IA, audit S4)
    expect(grid.querySelectorAll('.o-apps > li')).toHaveLength(5);
  });

  it('Block B1: Production sees no Comptabilité tile and gets NoAccess on finance-agent screens; Ventes gets NoAccess on lettres/reglages; Comptable sees Comptabilité', async () => {
    const production = ['production.draft', 'production.manage', 'production.confirm', 'stock.post', 'stock.view_movements', 'chatter.post', 'drive.view', 'drive.upload', 'tasks.manage', 'timesheets.log', 'timesheets.approve', 'inbox.submit'];
    renderShell('/', production);
    await screen.findByRole('region', { name: 'Applications' });
    expect(screen.queryByRole('link', { name: 'Comptabilité' })).toBeNull();
    cleanup();
    for (const path of ['/a/comptabilite/alertes-finance', '/a/comptabilite/lettres-finance', '/a/comptabilite/reglages-finance']) {
      renderShell(path, production);
      expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument();
      cleanup();
    }

    const ventes = ['sales.view', 'sales.manage', 'sales.post', 'sale_prices.view', 'partners.view', 'partners.edit', 'stock.post', 'stock.view_movements', 'payments.view', 'payments.record', 'chatter.post', 'drive.view', 'drive.upload', 'inbox.submit', 'inbox.view'];
    renderShell('/', ventes);
    expect(await screen.findByRole('link', { name: 'Comptabilité' })).toBeInTheDocument();
    cleanup();
    for (const path of ['/a/comptabilite/lettres-finance', '/a/comptabilite/reglages-finance']) {
      renderShell(path, ventes);
      expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument();
      cleanup();
    }

    // Comptable (lecture seule) DOES see Comptabilité
    renderShell('/', ['numbering.view', 'partners.view', 'sale_prices.view', 'purchase_prices.view', 'sales.view', 'purchases.view', 'payments.view', 'supplier_payments.view', 'cash.view', 'bank.view', 'expenses.view', 'vat.view', 'stock.view_movements', 'stock_value.view', 'drive.view']);
    expect(await screen.findByRole('link', { name: 'Comptabilité' })).toBeInTheDocument();
  });

  it('with sales.view the Ventes tile opens its first action', async () => {
    const { user, router } = renderShell('/', ['sales.view']);
    await user.click(await screen.findByRole('link', { name: 'Ventes' }));
    expect(router.state.location.pathname).toBe('/a/ventes/devis');
  });

  it('a menu entry renders only if its permission is granted', async () => {
    const { user } = renderShell('/a/ventes/devis', ['sales.view']);
    await screen.findByRole('button', { name: 'Commandes' });
    expect(screen.queryByRole('button', { name: 'Configuration' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Commandes' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Devis et commandes' })).toBeInTheDocument();
    // Clients needs partners.view
    expect(within(menu).queryByRole('menuitem', { name: 'Clients' })).toBeNull();
  });

  it('with sales.manage the Configuration menu shows its sections and indented items', async () => {
    const { user } = renderShell('/a/ventes/devis', ['sales.view', 'sales.manage']);
    await user.click(await screen.findByRole('button', { name: 'Configuration' }));
    const menu = screen.getByRole('menu');
    // V8: the pilot build keeps only what the database backs (Paramètres, units); stub lists are replica-only
    expect(within(menu).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Unités de mesure']);
    expect(within(menu).getByRole('menuitem', { name: "Unités de mesure" })).toHaveClass('o-menu__item--indent');
    expect(within(menu).queryByRole('menuitem', { name: "Modes d'expédition" })).toBeNull();
  });

  it('"Paiements en ligne" (drop, W10c-7): not in the pilot build; inert in the replica build', async () => {
    const { user } = renderShell('/a/ventes/devis', ['sales.view', 'sales.manage']);
    await user.click(await screen.findByRole('button', { name: 'Configuration' }));
    expect(within(screen.getByRole('menu')).queryByRole('group', { name: 'Paiements en ligne' })).toBeNull();
  });

  it('replica build: "Paiements en ligne" between Produits and Unités de mesure, items inert; never alone', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      const { user, router } = renderShell('/a/ventes/devis', ['sales.view', 'sales.manage']);
      await user.click(await screen.findByRole('button', { name: 'Configuration' }));
      const menu = screen.getByRole('menu');
      expect(within(menu).getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Commandes clients', 'Produits', 'Paiements en ligne', 'Unités de mesure']);
      const item = within(menu).getByRole('menuitem', { name: 'Fournisseurs de paiement' });
      expect(item).toHaveAttribute('aria-disabled', 'true');
      expect(item.tagName).toBe('SPAN');
      const before = router.state.location.pathname;
      await user.click(item);
      expect(router.state.location.pathname).toBe(before);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('replica build without sales.manage: a drop entry does not bring the Configuration menu back', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      renderShell('/a/ventes/devis', ['sales.view']);
      await screen.findByRole('button', { name: 'Commandes' });
      expect(screen.queryByRole('button', { name: 'Configuration' })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keyboard: ArrowDown opens and focuses the first item, arrows move, Esc closes back on the button', async () => {
    const { user } = renderShell('/a/ventes/devis', ['sales.view', 'partners.view']);
    const button = await screen.findByRole('button', { name: 'Commandes' });
    button.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Devis et commandes' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Commandes clients' })).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Clients' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();
  });

  it('user menu: Se déconnecter is in it', async () => {
    const { user } = renderShell('/', ['sales.view']);
    await user.click(await screen.findByRole('button', { name: /^Menu utilisateur/ }));
    expect(screen.getByRole('menuitem', { name: 'Se déconnecter' })).toBeInTheDocument();
  });

  it('A8: top header shows the active company name with full title and aria-label', async () => {
    renderShell('/', ['sales.view'], PROBE_VIEWS, [
      fixture(mePermissions, ['sales.view']),
      ...companyServer(),
    ]);
    const company = await screen.findByText('Atelier Démo');
    const holder = company.closest('.design-company')!;
    expect(holder).toHaveAttribute('title', 'Atelier Démo');
    expect(holder).toHaveAttribute('aria-label', 'Atelier Démo');
  });
});

describe('routes and view state', () => {
  it('a deep link restores view, filters, group-by, search, sort and page', async () => {
    renderShell('/a/ventes/devis?view=list&f=draft,sent&g=customer&q=customer:Atlas&sort=-date&page=3', ['sales.view']);
    await screen.findByTestId('state');
    expect(state()).toEqual({
      view: 'list',
      filters: ['draft', 'sent'],
      groupBy: ['customer'],
      search: [{ field: 'customer', text: 'Atlas' }],
      sort: { field: 'date', dir: 'desc' },
      page: 3,
    });
  });

  it('back walks the breadcrumb: list page 2 -> record -> back = list page 2', async () => {
    const { user, router } = renderShell('/a/ventes/devis?page=2', ['sales.view']);
    await user.click(await screen.findByRole('button', { name: 'open record' }));
    expect(router.state.location.pathname).toBe('/a/ventes/devis/S00012');
    const crumb = screen.getByRole('link', { name: 'Devis et commandes' });
    expect(crumb).toHaveAttribute('href', '/a/ventes/devis?page=2');
    expect(screen.getByText('S00012')).toHaveAttribute('aria-current', 'page');
    await act(() => router.navigate(-1));
    expect(state().page).toBe(2);
    // and forward again, then the breadcrumb itself
    await act(() => router.navigate(1));
    await user.click(screen.getByRole('link', { name: 'Devis et commandes' }));
    expect(router.state.location.search).toBe('?page=2');
    expect(state().page).toBe(2);
  });

  it('changing the view state pushes history (back restores it)', async () => {
    const { user, router } = renderShell('/a/ventes/devis', ['sales.view']);
    await user.click(await screen.findByRole('button', { name: 'next page' }));
    expect(state().page).toBe(2);
    await act(() => router.navigate(-1));
    expect(state().page).toBe(1);
  });

  // G12: only an address outside /a/ still goes home; under /a/ a wrong address says "Page introuvable" (below)
  it.each(['/nope'])('%s -> home', async (path) => {
    const { router } = renderShell(path, ['sales.view']);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it.each([
    ['/a/ventes/nope', 'Ventes'],
    ['/a/ventes', 'Ventes'],
    ['/a/ventes/devis/S00012/extra', 'Ventes'],
    ['/a/nope/devis', null],
    ['/a', null],
  ])('G12: %s says "Page introuvable" (no silent trip home), with the way home and to its app', async (path, app) => {
    const { router, user } = renderShell(path, ['sales.view']);
    expect(await screen.findByText('Page introuvable')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
    if (app) expect(screen.getByRole('link', { name: `Aller à ${app}` })).toHaveAttribute('href', '/a/ventes/devis');
    else expect(screen.queryByRole('link', { name: /^Aller à / })).toBeNull();
    await user.click(screen.getByRole('link', { name: "Retour à l'accueil" }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('G12: the app link is left out when the person may not open that app', async () => {
    renderShell('/a/achats/nope', ['sales.view']);
    expect(await screen.findByText('Page introuvable')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Aller à / })).toBeNull();
    expect(screen.getByRole('link', { name: "Retour à l'accueil" })).toBeInTheDocument();
  });

  it('G12: a real deep link still opens its screen', async () => {
    renderShell('/a/ventes/devis?view=list', ['sales.view']);
    expect(await screen.findByTestId('state')).toBeInTheDocument();
    expect(screen.queryByText('Page introuvable')).toBeNull();
  });

  it.each(['/a/ventes/parametres', '/a/inventaire/livraisons', '/a/achats/bons'])('B6: %s without its right says so, with the way home (no silent redirect)', async (path) => {
    const { router, user } = renderShell(path, ['sales.view']);
    expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
    await user.click(screen.getByRole('link', { name: "Retour à l'accueil" }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('an action whose view is not built yet shows the empty state with its breadcrumb', async () => {
    renderShell('/a/ventes/equipes', ['sales.view']);
    expect(await screen.findByText('Cet écran arrive bientôt.')).toBeInTheDocument();
    expect(screen.getByText('Équipes commerciales', { selector: '[aria-current="page"]' })).toBeInTheDocument();
  });

  it('Équipes commerciales: absent from the pilot menu, a stub entry in the replica menu (verdict V4 §7)', () => {
    const ids = (stubs: boolean) => JSON.stringify(visibleMenu(VENTES, new Set(['sales.view', 'sales.manage']), stubs));
    expect(ids(false)).not.toContain('"equipes"');
    expect(ids(false)).not.toContain('"config-equipes"');
    expect(ids(true)).toContain('"equipes"');
    expect(ids(true)).toContain('"config-equipes"');
  });

  it('Comptabilité visibleMenu has no duplicate action entries such as comptes-bancaires (BUG-030)', () => {
    const collect = (nodes: ReturnType<typeof visibleMenu>): string[] =>
      nodes.flatMap((n) => (n.action ? [n.action] : collect(n.children ?? [])));
    const actions = collect(visibleMenu(COMPTABILITE, new Set(PERMISSION_CODES), false));
    expect(actions.filter((id) => id === 'comptes-bancaires')).toHaveLength(1);
    expect(new Set(actions).size).toBe(actions.length);
  });

  // Codex re-review finding 6: the accountant's ledger screens open only after the accountant's review.
  const LEDGER_SCREENS = ['plan-comptable', 'journaux', 'pieces', 'ecritures', 'verrouillage', 'bilan', 'compte-resultat', 'grand-livre', 'balance-generale', 'rapport-journal', 'livre-tiers'];

  it('pilot build: the ledger screens are neither in the Comptabilité menu nor reachable by URL, whatever the rights', async () => {
    const all = new Set<string>(PERMISSION_CODES);
    const menu = JSON.stringify(visibleMenu(COMPTABILITE, all, false));
    for (const id of LEDGER_SCREENS) {
      expect([id, menu.includes(`"${id}"`)]).toEqual([id, false]);
      expect([id, findAction(APPS, 'comptabilite', id, false)]).toEqual([id, null]);
    }
    const { router } = renderShell('/a/comptabilite/grand-livre', [...PERMISSION_CODES]);
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(screen.queryByText('Cet écran arrive bientôt.')).not.toBeInTheDocument();
  });

  it('replica build: the ledger screens stay "not built" stubs, reachable from the menu and by URL', async () => {
    const all = new Set<string>(PERMISSION_CODES);
    const menu = JSON.stringify(visibleMenu(COMPTABILITE, all, true));
    for (const id of LEDGER_SCREENS) {
      expect([id, menu.includes(`"${id}"`)]).toEqual([id, true]);
      expect(findAction(APPS, 'comptabilite', id, true)).not.toBeNull();
    }
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      renderShell('/a/comptabilite/grand-livre', [...PERMISSION_CODES]);
      expect(await screen.findByText('Cet écran arrive bientôt.')).toBeInTheDocument();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a crashing view shows the error state; the navbar stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Crash = () => {
      throw new Error('boom');
    };
    renderShell('/a/ventes/devis', ['sales.view'], { list: () => <Crash /> });
    expect(await screen.findByRole('alert')).toHaveTextContent('Une erreur est survenue');
    expect(screen.getByRole('link', { name: /^Menu d'accueil/ })).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('me.permissions failing -> error state with retry', async () => {
    renderShell('/', [], PROBE_VIEWS, [failure(mePermissions, 403, 'not_member'), fixture(mePermissions, ['sales.view'])]);
    expect(await screen.findByRole('alert')).toHaveTextContent("Vous n'avez pas l'autorisation");
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('link', { name: 'Ventes' })).toBeInTheDocument();
  });
});

describe('states', () => {
  it('loading is announced as busy', () => {
    render(<Loading />);
    expect(screen.getByRole('status', { name: 'Chargement…' })).toHaveAttribute('aria-busy', 'true');
  });

  it('empty has a default text when no message is passed, and promotes domain help without repeating it', () => {
    const { rerender } = render(<Empty />);
    expect(screen.getByText('Aucun enregistrement trouvé')).toBeInTheDocument();
    rerender(<Empty help="Aucun compte bancaire enregistré." />);
    expect(screen.getByText('Aucun compte bancaire enregistré.')).toHaveClass('o-state__title');
    expect(screen.queryByText('Aucun enregistrement trouvé')).toBeNull();
  });

  it.each([
    [new ApiFailure(0, 'network'), 'Pas de connexion'],
    [new ApiFailure(403, 'forbidden_role'), "Vous n'avez pas l'autorisation"],
    [new ApiFailure(404, 'not_found'), "n'existe pas"],
    [new ApiFailure(429, 'rate_limited'), 'Le serveur est très sollicité'],
    [new Error('x'), 'Une erreur est survenue'],
    [new ApiFailure(500, 'internal', 'req-9'), 'Référence : req-9'],
  ])('error %#', (error, text) => {
    const onRetry = vi.fn();
    render(<ErrorState error={error} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it('success toast shows then goes away', () => {
    vi.useFakeTimers();
    function Fire() {
      const toast = useToast();
      return (
        <button type="button" onClick={() => toast.success('Enregistré')}>
          {'go'}
        </button>
      );
    }
    render(
      <ToastProvider>
        <Fire />
      </ToastProvider>,
    );
    act(() => screen.getByRole('button', { name: 'go' }).click());
    expect(screen.getByText('Enregistré')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(TOAST_MS + 10));
    expect(screen.queryByText('Enregistré')).toBeNull();
    vi.useRealTimers();
  });
});
