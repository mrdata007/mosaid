import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mePermissions, quotesList } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { planFixtures } from '../../../apps/fixtures';
import { answerQuotes, demoQuotes, quotesFixture } from '../../../apps/ventes/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ListView } from '../../list/ListView';
import { KanbanView } from '../KanbanView';

const VIEWS: ViewRenderers = { list: (p) => <ListView {...p} />, kanban: (p) => <KanbanView {...p} /> };

function renderKanban(path = '/a/ventes/devis?view=kanban', ops: FixtureEntry[] = [quotesFixture()]) {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'sales.manage']), ...planFixtures(), ...ops], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const queries = () => transport.calls.filter((c) => c.name === 'quotes.list').map((c) => c.input as Record<string, unknown>);
  return { router, user, queries };
}

const cards = () => Array.from(document.querySelectorAll('.o-kanban__card'));

beforeEach(() => localStorage.clear());

describe('kanban view (W13)', () => {
  it('cards from quotes.list: client, server total, number + date, status pill; the list pager and the default facet', async () => {
    const { queries } = renderKanban();
    expect(await screen.findByText('1-80 / 95')).toBeInTheDocument();
    expect(cards()).toHaveLength(80);
    const first = cards()[0]!;
    expect(first.querySelector('.o-kanban__title')).toHaveTextContent(/\S/);
    expect(first.querySelector('.o-kanban__amount .mo-money')).toHaveTextContent(/DH$/);
    expect(first.querySelector('.o-kanban__sub')).toHaveTextContent(/^(DV-\d{4}-\d{4}|Brouillon) \d{2}\/\d{2}\/\d{4}/);
    expect(first.querySelector('.o-badge')).not.toBeNull();
    expect(screen.queryByText('Mes devis')).toBeNull();
    expect(queries()[0]).toMatchObject({ filters: [], groupBy: null, offset: 0, limit: 80 });
    // the activity clock of each card = the row's activityState from the server (pilot build, no stub)
    const page = answerQuotes(demoQuotes(), { filters: [] }).rows;
    expect(cards().map((c) => c.querySelector('.o-kanban__activity')?.getAttribute('data-state'))).toEqual(page.map((q) => q.activityState));
    expect(first.querySelector('.o-kanban__activity')).toHaveAttribute('role', 'img');
  });

  it('a card title shows its full text as a tooltip when the card cuts it (FW4)', async () => {
    renderKanban();
    await screen.findByText('1-80 / 95');
    const titles = Array.from(document.querySelectorAll<HTMLElement>('.o-kanban__title'));
    expect(titles.length).toBeGreaterThan(0);
    for (const el of titles) expect(el).toHaveAttribute('title', el.textContent ?? '');
  });

  it('the view switcher keeps the search: list -> kanban -> list with the same facets', async () => {
    const { user, router } = renderKanban('/a/ventes/devis?f=mine,draft');
    await screen.findByText(/\/ 19$/);
    await user.click(screen.getByRole('button', { name: 'Kanban' }));
    await waitFor(() => expect(cards()).toHaveLength(19));
    expect(router.state.location.search).toContain('view=kanban');
    expect(router.state.location.search).toMatch(/f=mine%2Cdraft|f=mine,draft/);
    await user.click(screen.getByRole('button', { name: 'Liste' }));
    expect(await screen.findByText('1-19 / 19')).toBeInTheDocument();
  });

  it('a card opens its record (with the pager over the cards)', async () => {
    const { user, router } = renderKanban();
    await screen.findByText('1-80 / 95');
    await user.click(cards()[2]!);
    expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\/0{8}-/);
    expect((router.state.location.state as { ids: string[] }).ids).toHaveLength(80);
  });

  it('grouped by Statut: one column per server group with its badge label and count, cards loaded per group', async () => {
    const { queries } = renderKanban('/a/ventes/devis?view=kanban&g=status&f=');
    const col = await screen.findByRole('region', { name: 'Commande client' });
    expect(within(col).getByText('19')).toBeInTheDocument();
    await waitFor(() => expect(col.querySelectorAll('.o-kanban__card')).toHaveLength(19));
    expect(screen.getByRole('region', { name: 'Devis envoyé' })).toBeInTheDocument();
    expect(queries().some((q) => (q.groupKey as { value: string } | null)?.value === 'accepted')).toBe(true);
    // no pager while grouped (as the list)
    expect(screen.queryByText(/1-80/)).toBeNull();
    // "+" opens a new quote
    expect(within(col).getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/devis/new');
  });

  it('a grouped column past one page: "Charger plus" asks for the next page of that column only (its offset)', async () => {
    const base = demoQuotes();
    const many = Array.from({ length: 100 }, (_, i) => ({ ...base[i % base.length]!, id: `00000000-0000-4000-8000-${String(900000 + i).padStart(12, '0')}`, status: 'draft' as const }));
    const { user, queries } = renderKanban('/a/ventes/devis?view=kanban&g=status&f=', [quotesFixture(many)]);
    const col = await screen.findByRole('region', { name: 'Devis' });
    await waitFor(() => expect(col.querySelectorAll('.o-kanban__card')).toHaveLength(80));
    await user.click(within(col).getByRole('button', { name: 'Charger plus' }));
    await waitFor(() => expect(col.querySelectorAll('.o-kanban__card')).toHaveLength(100));
    expect(queries().some((q) => q.offset === 80 && (q.groupKey as { value: string } | null)?.value === 'draft')).toBe(true);
    expect(within(col).queryByRole('button', { name: 'Charger plus' })).toBeNull();
  });

  it('the arrow of a folded column has a size of its own (without one it filled the column and hid the city, 2026-12-22)', () => {
    const rule = /\.o-kanban__column-caret \{([^}]*)\}/.exec(readFileSync(resolve(import.meta.dirname, '../kanban.css'), 'utf8'))?.[1];
    expect(rule).toMatch(/\binline-size: 1em;/);
    expect(rule).toMatch(/\bblock-size: 1em;/);
  });

  it('cards are buttons: Enter and Space open the record', async () => {
    const { user, router } = renderKanban();
    await screen.findByText('1-80 / 95');
    const card = cards()[1]! as HTMLElement;
    expect(card).toHaveAttribute('role', 'button');
    card.focus();
    await user.keyboard(' ');
    expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\/0{8}-/);
  });

  it('empty state', async () => {
    renderKanban('/a/ventes/devis?view=kanban&q=customer:introuvable');
    expect(await screen.findByText('Aucun résultat pour cette recherche.')).toBeInTheDocument();
  });

  it('empty and not filtered: says what to do next (the list\'s words), not a bare title (UI sweep round 2)', async () => {
    const { user, router } = renderKanban('/a/ventes/devis?view=kanban', [fixture(quotesList, { rows: [], total: 0, groups: [], totals: { count: 0, htCentimes: 0, ttcCentimes: 0 } })]);
    expect(await screen.findByText('Aucun devis pour le moment')).toBeInTheDocument();
    expect(screen.getByText('Le premier devis apparaîtra ici dès son enregistrement. Vous pourrez ensuite suivre son envoi et son acceptation.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nouveau' }));
    expect(router.state.location.pathname).toBe('/a/ventes/devis/new');
  });

  it('error: retry', async () => {
    renderKanban('/a/ventes/devis?view=kanban', [failure(quotesList, 500, 'internal', 'req-9')]);
    expect(await screen.findByText(/req-9/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});
