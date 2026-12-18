// Audit S2: the magnifier of the navbar opens a search by number or name. Each source is one existing list op, asked
// only when the person may open its screen; a hit links to the record; a source that fails is left out.
import { customersList, driveDocumentsList, mePermissions, opportunitiesList, quotesList, stockItems } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { crmServer, oppId } from '../../apps/crm/fixtures';
import { DOCS, driveServer } from '../../apps/documents/fixtures';
import { DEMO_ITEMS, demoQuotes, quotesFixture, salesServer } from '../../apps/ventes/fixtures';
import { productsServer } from '../../apps/ventes/produits.fixtures';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../context';
import { mergeHits, searchText } from '../global-search';

function renderHome(perms: string[], more: FixtureEntry[] = []) {
  const transport = fixtureTransport([fixture(mePermissions, perms), ...more], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as { search: { field: string; text: string } | null }) };
}

/** Through the user menu (no magnifier in the bar: it would change every screenshot). */
async function openSearch(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Menu utilisateur/ }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rechercher une fiche (Ctrl+K)' }));
}

describe('global search helpers', () => {
  it('asks only from 2 characters, trimmed and cut to 100', () => {
    expect(searchText(' a ')).toBeNull();
    expect(searchText('')).toBeNull();
    expect(searchText('  DV  ')).toBe('DV');
    expect(searchText('x'.repeat(150))).toHaveLength(100);
  });

  it('merges several asks of one source: each record once, the first ask first', () => {
    const a = { id: '1', title: 'A', detail: null };
    const b = { id: '2', title: 'B', detail: null };
    expect(mergeHits([[a], [b, a]])).toEqual([a, b]);
  });
});

describe('global search dialog', () => {
  it('finds a quote by its number and links to it; a source the person may not open is never asked', async () => {
    const { user, calls, router } = renderHome(['sales.view'], [quotesFixture(demoQuotes())]);
    await openSearch(user);
    const dialog = await screen.findByRole('dialog', { name: 'Rechercher une fiche' });
    await user.type(within(dialog).getByRole('searchbox'), 'DV-2026-0101');
    const link = await within(dialog).findByRole('link', { name: /DV-2026-0101/ });
    expect(link.getAttribute('href')).toMatch(/^\/a\/ventes\/devis\//);
    expect(calls(quotesList.name).at(-1)?.search).toEqual({ field: 'number', text: 'DV-2026-0101' });
    // no partners.view: customers are not asked
    expect(calls(customersList.name)).toHaveLength(0);
    expect(calls(opportunitiesList.name)).toHaveLength(0);
    expect(calls(driveDocumentsList.name)).toHaveLength(0);
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\//));
    expect(screen.queryByRole('dialog', { name: 'Rechercher une fiche' })).toBeNull();
  });

  it('finds a visible opportunity and opens a document in its existing inspector', async () => {
    const permissions = ['crm.view', 'drive.view'];
    const { user } = renderHome(permissions, [
      ...crmServer({ codes: permissions }).entries, ...driveServer({ permissions }).entries,
    ]);
    await openSearch(user);
    const dialog = within(await screen.findByRole('dialog', { name: 'Rechercher une fiche' }));
    const box = dialog.getByRole('searchbox');
    await user.type(box, 'Cuisine');
    expect(await dialog.findByRole('link', { name: /Cuisine sur mesure/ })).toHaveAttribute('href', '/a/crm/pipeline/' + oppId(1));
    await user.clear(box);
    await user.type(box, 'fiscale');
    expect(await dialog.findByRole('link', { name: /Attestation fiscale 2026/ })).toHaveAttribute('href', '/a/documents/documents?doc=' + DOCS.attestation);
  });

  it('GA-11: products are asked ONCE per search (the server matches name, reference or barcode), customers by name, phone, ICE or city', async () => {
    const { user, calls } = renderHome(['sales.view', 'partners.view', 'catalog.edit'], [...productsServer().entries, ...salesServer().customers.entries]);
    await openSearch(user);
    const dialog = within(await screen.findByRole('dialog', { name: 'Rechercher une fiche' }));
    await user.type(dialog.getByRole('searchbox'), DEMO_ITEMS[0]!.code);
    expect(await dialog.findByRole('link', { name: new RegExp(DEMO_ITEMS[0]!.name) })).toBeInTheDocument();
    const asks = calls(stockItems.name).filter((c) => c.search?.text === DEMO_ITEMS[0]!.code);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.search).toEqual({ field: 'all', text: DEMO_ITEMS[0]!.code });
    expect(calls(customersList.name).at(-1)?.search).toEqual({ field: 'all', text: DEMO_ITEMS[0]!.code });
  });

  it('says so when nothing matches, and waits for 2 characters before asking', async () => {
    const { user, calls } = renderHome(['sales.view'], [quotesFixture(demoQuotes())]);
    await screen.findByRole('button', { name: /^Menu utilisateur/ });
    await user.keyboard('{Control>}k{/Control}');
    const box = within(await screen.findByRole('dialog', { name: 'Rechercher une fiche' })).getByRole('searchbox');
    await user.type(box, 'D');
    expect(calls(quotesList.name)).toHaveLength(0);
    await user.clear(box);
    await user.type(box, 'ZZZ-9999');
    await screen.findByText(/Aucune fiche trouvée/);
  });

  it('every source failing says the search did not go through, not "nothing found"', async () => {
    const { user } = renderHome(['sales.view'], [failure(quotesList, 500, 'internal')]);
    await screen.findByRole('button', { name: /^Menu utilisateur/ });
    await user.keyboard('{Control>}k{/Control}');
    const box = within(await screen.findByRole('dialog', { name: 'Rechercher une fiche' })).getByRole('searchbox');
    await user.type(box, 'DV-2026');
    await screen.findByText(/La recherche n'a pas abouti/);
    expect(screen.queryByText(/Aucune fiche trouvée/)).toBeNull();
  });

  it('BUG-050: uses a compact searchbox placeholder on narrow mobile viewports', async () => {
    const origMM = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('max-width: 47.99em'),
      media: q,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      const { user } = renderHome(['sales.view'], [quotesFixture(demoQuotes())]);
      await openSearch(user);
      const box = within(await screen.findByRole('dialog', { name: 'Rechercher une fiche' })).getByRole('searchbox');
      expect(box).toHaveAttribute('placeholder', 'Numéro ou nom…');
    } finally {
      window.matchMedia = origMM;
    }
  });
});
