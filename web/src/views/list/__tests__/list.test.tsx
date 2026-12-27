import { mePermissions, planStatus, quotesList } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { demoPlan } from '../../../apps/fixtures';
import { answerQuotes, demoQuotes, quotesFixture } from '../../../apps/ventes/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../ListView';

const VIEWS: ViewRenderers = { list: (p) => <ListView {...p} /> };
const PERMS = ['sales.view', 'sales.manage'];

function renderList(path = '/a/ventes/devis', ops: FixtureEntry[] = [quotesFixture()], isOwner = true, permissions = PERMS, access: 'full' | 'read_only' = 'full') {
  const transport = fixtureTransport([fixture(mePermissions, permissions), fixture(planStatus, demoPlan({ isOwner, access })), ...ops], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  const view = render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const lastQuery = () => [...transport.calls].reverse().find((c) => c.name === 'quotes.list')?.input as Record<string, unknown>;
  return { router, user, transport, lastQuery, view };
}

const dataRows = () => screen.getAllByRole('row').filter((r) => r.classList.contains('o-list__row'));

beforeEach(() => localStorage.clear());

describe('list view: loading, rows, pager', () => {
  it('keeps dates and issued references tabular without treating them as amounts', async () => {
    renderList();
    await screen.findByText('1-80 / 95');
    const rows = dataRows();
    const issued = rows.find(row => /DV-\d/.test(row.querySelector('[data-col="number"]')?.textContent ?? ''))!;
    const number = issued.querySelector('[data-col="number"]')!;
    expect(number).toHaveAttribute('data-tabular');
    expect(number).not.toHaveAttribute('data-num');
    expect(number.querySelector('bdi')).toHaveAttribute('dir', 'ltr');
    expect(issued.querySelector('[data-col="createdAt"]')).toHaveAttribute('data-tabular');
    expect(issued.querySelector('[data-col="customer"]')).not.toHaveAttribute('data-tabular');
    expect(issued.querySelector('[data-col="total"]')).toHaveAttribute('data-num');
  });

  it('keeps the personal quote filter for a salesperson', async () => {
    const { lastQuery } = renderList('/a/ventes/devis', [quotesFixture()], false);
    await screen.findByText('1-80 / 95');
    expect(lastQuery().filters).toEqual(['mine']);
  });

  it('shows the skeleton, then 80 rows, the pager without an owner facet', async () => {
    const { lastQuery } = renderList();
    expect(await screen.findByRole('status', { name: 'Chargement…' })).toBeInTheDocument();
    expect(await screen.findByText('1-80 / 95')).toBeInTheDocument();
    expect(dataRows()).toHaveLength(80);
    expect(screen.queryByText('Mes devis')).toBeNull();
    expect(lastQuery()).toEqual({ filters: [], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null });
    // money from the server, French format, isolated LTR; badge with its shape
    const first = dataRows()[0]!;
    expect(first.querySelector('.mo-money')).toHaveAttribute('dir', 'ltr');
    expect(first.querySelector('.o-badge svg.mo-shape')).not.toBeNull();
    // reference pill tones (W-D4b): Devis info, Devis envoyé primary, Bon de commande success; confirmed totals text-info
    const tones = new Map(dataRows().map((r) => [r.querySelector('.o-badge')?.textContent, r.querySelector('.o-badge')?.getAttribute('data-tone')]));
    expect(tones.get('Devis')).toBe('info');
    expect(tones.get('Devis envoyé')).toBe('primary');
    expect(tones.get('Commande client')).toBe('success');
    // W10c ruling: Refusé is grey like Annulé (a lost quote, not an error)
    expect(tones.get('Refusé')).toBe('neutral');
    for (const r of dataRows()) {
      const accepted = r.querySelector('.o-badge')?.getAttribute('data-tone') === 'success';
      expect(r.querySelector('td[data-col="total"]')!.hasAttribute('data-info')).toBe(accepted);
    }
  });

  it('pager: previous disabled on page 1, next -> offset 80 ("81-95 / 95") with next disabled (no wrap)', async () => {
    const { user, lastQuery, router } = renderList();
    await screen.findByText('1-80 / 95');
    const prev = screen.getByRole('button', { name: 'Précédent' });
    const next = screen.getByRole('button', { name: 'Suivant' });
    expect(prev).toBeDisabled();
    expect(next).toBeEnabled();
    await user.click(next);
    expect(await screen.findByText('81-95 / 95')).toBeInTheDocument();
    expect(lastQuery().offset).toBe(80);
    expect(router.state.location.search).toBe('?page=2');
    expect(prev).toBeEnabled();
    expect(next).toBeDisabled();
    await user.click(prev);
    expect(await screen.findByText('1-80 / 95')).toBeInTheDocument();
    expect(prev).toBeDisabled();
  });

  it('column sort: click = ascending, again = descending, kept in the URL', async () => {
    const { user, lastQuery, router } = renderList();
    await screen.findByText('1-80 / 95');
    await user.click(screen.getByRole('button', { name: 'Total' }));
    await waitFor(() => expect(lastQuery().sort).toEqual({ field: 'total', dir: 'asc' }));
    expect(screen.getByRole('columnheader', { name: /Total/ })).toHaveAttribute('aria-sort', 'ascending');
    await user.click(screen.getByRole('button', { name: 'Total' }));
    await waitFor(() => expect(lastQuery().sort).toEqual({ field: 'total', dir: 'desc' }));
    expect(router.state.location.search).toBe('?sort=-total');
  });

  it('a row opens the record (breadcrumb back to the list)', async () => {
    const { user, router } = renderList('/a/ventes/devis?page=2');
    await screen.findByText('81-95 / 95');
    await user.click(dataRows()[0]!);
    expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\/0{8}-/);
    expect(await screen.findByRole('link', { name: 'Devis et commandes' })).toHaveAttribute('href', '/a/ventes/devis?page=2');
  });
});

describe('footer totals', () => {
  it('the sum row under Total comes from the server (ListPage.totals), for the whole filtered set', async () => {
    renderList();
    await screen.findByText('1-80 / 95');
    const foot = document.querySelector('tfoot')!;
    const all = demoQuotes().reduce((n, q) => n + q.ttcCentimes, 0);
    expect(foot.querySelector('[data-col="total"] .mo-money')?.textContent?.replace(/\s/g, ' ')).toBe(
      `${new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2 }).format(all / 100).replace(/\s/g, ' ')} DH`,
    );
  });
});

describe('selection', () => {
  it('select all on the page -> selection bar replaces the search; clear', async () => {
    const { user } = renderList();
    await screen.findByText('1-80 / 95');
    await user.click(screen.getByRole('checkbox', { name: 'Tout sélectionner sur la page' }));
    expect(screen.getByRole('region', { name: '80 sélectionnés' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Rechercher…' })).toBeNull();
    expect(dataRows().every((r) => r.getAttribute('aria-selected') === 'true')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Désélectionner' }));
    expect(screen.getByRole('combobox', { name: 'Rechercher…' })).toBeInTheDocument();
  });

  it('one row ticked -> header box stays unchecked (no partly state, as the reference); pill: bold count + label', async () => {
    const { user } = renderList();
    await screen.findByText('1-80 / 95');
    await user.click(within(dataRows()[3]!).getByRole('checkbox'));
    const head = screen.getByRole('checkbox', { name: 'Tout sélectionner sur la page' });
    expect(head).not.toBeChecked();
    expect(head).toHaveProperty('indeterminate', false);
    const region = screen.getByRole('region', { name: '1 sélectionné' });
    expect(region.querySelector('.o-selection__label')?.textContent).toBe('1 sélectionné');
    expect(region.querySelector('strong.o-selection__n')?.textContent).toBe('1');
    // every row ticked -> the header box is checked
    for (const r of dataRows()) {
      const box = within(r).getByRole('checkbox');
      if (!(box as HTMLInputElement).checked) await user.click(box);
    }
    expect(head).toBeChecked();
    // 80 clicks, each re-rendering the page: over the 20 s default under a full parallel run (timed out at b6c3c9d too)
  }, 60_000);
});

describe('search', () => {
  it('typing proposes "Rechercher Client pour : …"; Enter adds the facet and searches', async () => {
    const { user, lastQuery } = renderList();
    await screen.findByText('1-80 / 95');
    await user.type(screen.getByRole('combobox', { name: 'Rechercher…' }), 'Atlas');
    expect(screen.getByRole('option', { name: 'Rechercher « Atlas » dans Client' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(lastQuery().search).toEqual({ field: 'customer', text: 'Atlas' }));
    expect(await screen.findByText('Client : Atlas')).toBeInTheDocument();
    expect(await screen.findByText('1-19 / 19')).toBeInTheDocument();
  });

  it('removing the default facet is kept (f= in the URL); Backspace removes the last facet', async () => {
    const { user, router, lastQuery } = renderList('/a/ventes/devis?f=mine');
    await screen.findByText('1-80 / 95');
    await user.click(screen.getByRole('button', { name: 'Supprimer Mes devis' }));
    await waitFor(() => expect(lastQuery().filters).toEqual([]));
    expect(router.state.location.search).toBe('?f=');
    await user.type(screen.getByRole('combobox', { name: 'Rechercher…' }), 'Safi{Enter}');
    await screen.findByText('Client : Safi');
    await user.keyboard('{Backspace}');
    await waitFor(() => expect(screen.queryByText('Client : Safi')).toBeNull());
  });

  it('an empty search offers permitted sibling screens and a return to the unfiltered records', async () => {
    const { user, lastQuery } = renderList();
    await screen.findByText('1-80 / 95');
    await user.type(screen.getByRole('combobox', { name: 'Rechercher…' }), 'Personne{Enter}');
    expect(await screen.findByText('Aucun résultat pour cette recherche.')).toBeInTheDocument();
    expect(screen.getByText('Client : Personne')).toBeInTheDocument();
    const related = screen.getByRole('navigation', { name: 'Autres écrans · Ventes' });
    expect(within(related).getByRole('link', { name: 'Ouvrir Commandes clients' })).toHaveAttribute('href', '/a/ventes/commandes');
    const reset = screen.getByRole('button', { name: 'Effacer la recherche et les filtres' });
    expect(reset).toHaveClass('o-btn--primary');
    expect(screen.getByRole('button', { name: 'Nouveau' })).toHaveClass('o-btn--secondary');
    await user.click(reset);
    await waitFor(() => expect(lastQuery()).toMatchObject({ filters: [], search: null, offset: 0 }));
    expect(await screen.findByText('1-80 / 95')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Autres écrans · Ventes' })).toBeNull();
  });

  it('can create a quote from an empty search without clearing it first', async () => {
    const { user, router } = renderList();
    await user.type(await screen.findByRole('combobox', { name: 'Rechercher…' }), 'Personne{Enter}');
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/devis/new'));
  });

  it('greys Nouveau and says why for a read-only company', async () => {
    renderList('/a/ventes/devis', [quotesFixture()], true, PERMS, 'read_only');
    expect(await screen.findByRole('button', { name: 'Nouveau' })).toBeDisabled();
    expect(screen.getByText("Lecture seule : impossible d'ajouter ou de modifier.")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
  });

  it('keeps the reset action without offering creation to a read-only user', async () => {
    const { user } = renderList('/a/ventes/devis', [quotesFixture()], true, ['sales.view']);
    await user.type(await screen.findByRole('combobox', { name: 'Rechercher…' }), 'Personne{Enter}');
    expect(await screen.findByRole('button', { name: 'Effacer la recherche et les filtres' })).toHaveClass('o-btn--primary');
    expect(screen.queryByRole('button', { name: 'Nouveau' })).toBeNull();
  });

  it('panel: Enter opens, arrows move, Enter toggles a filter, Esc closes and returns focus', async () => {
    const { user, lastQuery } = renderList();
    await screen.findByText('1-80 / 95');
    const toggle = screen.getByRole('button', { name: 'Afficher les options de recherche' });
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menuitemcheckbox', { name: 'Mes devis' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemcheckbox', { name: 'Brouillons' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(lastQuery().filters).toEqual(['draft']));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Brouillons' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Brouillons', { selector: '.o-facet__values' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it('two status filters share one facet ("ou")', async () => {
    const { user, lastQuery } = renderList();
    await screen.findByText('1-80 / 95');
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Brouillons' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Devis envoyés' }));
    await waitFor(() => expect(lastQuery().filters).toEqual(['draft', 'sent']));
    expect(screen.getByText('Brouillons ou Devis envoyés')).toBeInTheDocument();
  });

  it('favourites: save the current search, it is listed and applies', async () => {
    const { user, router } = renderList('/a/ventes/devis?f=draft');
    await screen.findByText('1-19 / 19');
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitem', { name: 'Enregistrer la recherche actuelle' }));
    const name = screen.getByRole('textbox', { name: 'Nom de la recherche' });
    await user.clear(name);
    await user.type(name, 'Mes brouillons');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(screen.getByRole('menuitem', { name: 'Mes brouillons' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Brouillons' })); // untick
    await waitFor(() => expect(router.state.location.search).toBe('?f='));
    await user.click(screen.getByRole('menuitem', { name: 'Mes brouillons' }));
    await waitFor(() => expect(router.state.location.search).toBe('?f=draft'));
  });
});

describe('group by', () => {
  it('Regrouper par Client -> group rows with count and server sums; expand shows its rows', async () => {
    const { user, lastQuery } = renderList();
    await screen.findByText('1-80 / 95');
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Client' }));
    await waitFor(() => expect(lastQuery().groupBy).toBe('customer'));
    const groupButton = await screen.findByRole('button', { name: 'Atelier Atlas (19)' });
    expect(groupButton).toHaveAttribute('aria-expanded', 'false');
    expect(dataRows()).toHaveLength(0);
    const groupRow = groupButton.closest('tr')!;
    const expected = demoQuotes()
      .filter((q) => q.customerName === 'Atelier Atlas')
      .reduce((n, q) => n + q.ttcCentimes, 0);
    expect(groupRow.querySelector('.mo-money')?.textContent?.replace(/\s/g, ' ')).toBe(
      `${new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2 }).format(expected / 100).replace(/\s/g, ' ')} DH`,
    );
    await user.click(groupButton);
    expect(groupButton).toHaveAttribute('aria-expanded', 'true');
    // the open group asks the server for its own rows (groupKey), nothing is matched in the browser
    await waitFor(() => expect(lastQuery()).toMatchObject({ groupBy: 'customer', groupKey: { value: demoQuotes()[0]!.customerId }, offset: 0 }));
    await waitFor(() => expect(dataRows()).toHaveLength(19));
    expect(dataRows().every((r) => r.textContent?.includes('Atelier Atlas'))).toBe(true);
    expect(screen.getByText('Client', { selector: '.o-facet__values' })).toBeInTheDocument();
  });
});

describe('grouped list on a phone', () => {
  it('A-06: keeps the phone cards of the normal list', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(width < 48em)', addEventListener: () => {}, removeEventListener: () => {} }));
    try {
      const { user } = renderList('/a/ventes/devis?g=customer');
      await user.click(await screen.findByRole('button', { name: 'Atelier Atlas (19)' }));
      await waitFor(() => expect(dataRows()).toHaveLength(19));
      expect(document.querySelector('table.o-list')).toHaveAttribute('data-phone-cards');
      expect(dataRows()[0]!.querySelector('.o-list__partner, .o-list__under')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('optional columns', () => {
  it('ticking "Total HT" shows it, and it is kept for this browser', async () => {
    const { user, view } = renderList();
    await screen.findByText('1-80 / 95');
    expect(screen.queryByRole('columnheader', { name: 'Total HT' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Colonnes optionnelles' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Total HT' }));
    expect(screen.getByRole('columnheader', { name: 'Total HT' })).toBeInTheDocument();
    view.unmount();
    renderList();
    await screen.findByText('1-80 / 95');
    expect(screen.getByRole('columnheader', { name: 'Total HT' })).toBeInTheDocument();
  });

  it('Activités: one clock per row coloured from the server activityState (pilot build, no stub)', async () => {
    renderList();
    await screen.findByText('1-80 / 95');
    expect(screen.getByRole('columnheader', { name: 'Activités' })).toBeInTheDocument();
    const page = answerQuotes(demoQuotes(), { filters: ['mine'] }).rows;
    const states = dataRows().map((r) => r.querySelector('td[data-col="activity"] .o-activity-clock')?.getAttribute('data-state'));
    expect(states).toEqual(page.map((q) => q.activityState));
    // every state is on the first page, each with its own name for screen readers
    expect(new Set(states)).toEqual(new Set(['none', 'overdue', 'today', 'planned']));
    for (const name of ['Activité en retard', "Activité aujourd'hui", 'Activité planifiée', 'Aucune activité planifiée']) expect(screen.getAllByRole('img', { name }).length).toBeGreaterThan(0);
    // Nouveau is live now (the quote form exists, W11)
    expect(screen.getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/devis/new');
  });

  it('a ticked column with no room as a column is said under the record', async () => {
    const origDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 200 });
    try {
      const { user } = renderList();
      await screen.findByText('1-80 / 95');
      const before = dataRows()[0]!.textContent!.length;
      await user.click(screen.getByRole('button', { name: 'Colonnes optionnelles' }));
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'Total HT' }));
      expect(screen.queryByRole('columnheader', { name: 'Total HT' })).toBeNull();
      expect(dataRows()[0]!.textContent!.length).toBeGreaterThan(before);
    } finally {
      if (origDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origDesc);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });
});

describe('error', () => {
  it('a refused list -> error state with retry', async () => {
    const { user } = renderList('/a/ventes/devis', [failure(quotesList, 403, 'forbidden_role'), quotesFixture()]);
    expect(await screen.findByRole('alert')).toHaveTextContent("Vous n'avez pas l'autorisation");
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('1-80 / 95')).toBeInTheDocument();
  });

  it('BUG-048: marks table data-measuring while scroll container width is 0 under ResizeObserver and clears it once measured', async () => {
    let width = 0;
    let notify: (() => void) | null = null;
    const origDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const origRO = globalThis.ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) { notify = () => cb([], this as unknown as ResizeObserver); }
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    try {
      renderList();
      await screen.findByText('1-80 / 95');
      const table = document.querySelector('table.o-list')!;
      expect(table).toHaveAttribute('data-measuring', '');
      width = 390;
      notify!();
      await waitFor(() => expect(table).not.toHaveAttribute('data-measuring'));
    } finally {
      if (origDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origDesc);
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
      globalThis.ResizeObserver = origRO;
    }
  });
});
