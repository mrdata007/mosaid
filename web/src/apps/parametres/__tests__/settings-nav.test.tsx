// Paramètres généraux navigation (2026-11-30, owner test: "in settings the names on the left are all crammed"):
// every section in a sidebar with its own icon, the open one marked, a deep link per section; on a phone a list,
// then one section with its back link. Who sees which section is the page's old rule (sections.ts).
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { companyServer } from '../../fixtures';
import { adminServer } from '../fixtures';
import { SECTION_ICONS } from '../general';
import { pickSection, sectionHref, SETTINGS_SECTION_IDS, visibleSections } from '../sections';

const OWNER_CODES = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage'];
const NAV = 'Sections des paramètres';
const ALL_LABELS = [
  'Société',
  'Utilisateurs',
  'Appareils',
  'Rôles',
  'Métiers et paie',
  "Types d'activités",
  'E-mails automatiques',
  'Voix',
  'Assistants IA',
  'Ma langue',
  'Récupération du compte',
  'Formule et limites',
];

function renderAt(path: string, opts: { permissions?: string[]; owner?: boolean } = {}) {
  const admin = adminServer({ owner: opts.owner ?? true });
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? OWNER_CODES), ...companyServer({ isOwner: opts.owner ?? true }), ...admin.entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } }, ...admin.routes },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** A phone screen for the layout's breakpoint (jsdom has no matchMedia: every query is false, a computer). */
function asPhone() {
  window.matchMedia = ((query: string) => ({
    matches: query === '(width < 48em)' || query === '(width < 64em)',
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const original = window.matchMedia;
afterEach(() => {
  window.matchMedia = original;
});

describe('sections.ts', () => {
  const owner = { manage: true, companyEdit: true, owner: true };

  it('the owner sees every section, in the sidebar order', () => {
    expect(visibleSections(owner)).toEqual([...SETTINGS_SECTION_IDS]);
  });

  it('keeps the old checks: users.manage for people / devices / roles, company.edit for activity types, owner for recovery', () => {
    expect(visibleSections({ manage: false, companyEdit: true, owner: false })).toEqual(['societe', 'metiers', 'activites', 'emails', 'voix', 'ia', 'langue', 'formule']);
    expect(visibleSections({ manage: true, companyEdit: false, owner: false })).toEqual(['societe', 'utilisateurs', 'appareils', 'roles', 'metiers', 'emails', 'voix', 'ia', 'langue', 'formule']);
    // me.company not answered yet: the owner-only section is not offered
    expect(visibleSections({ manage: true, companyEdit: true, owner: undefined })).not.toContain('recuperation');
  });

  it('picks the asked section, else the first on a computer and the list on a phone', () => {
    expect(pickSection('voix', owner, false)).toEqual({ open: 'voix', picked: true, waiting: false });
    expect(pickSection('voix', owner, true)).toEqual({ open: 'voix', picked: true, waiting: false });
    expect(pickSection(null, owner, false)).toEqual({ open: 'societe', picked: false, waiting: false });
    expect(pickSection(null, owner, true)).toEqual({ open: null, picked: false, waiting: false });
    expect(pickSection('nope', owner, false)).toEqual({ open: 'societe', picked: false, waiting: false });
  });

  it('a section the person may not see is never opened by its link', () => {
    const office = { manage: false, companyEdit: true, owner: false };
    expect(pickSection('utilisateurs', office, false)).toEqual({ open: 'societe', picked: false, waiting: false });
    expect(pickSection('recuperation', office, false).open).toBe('societe');
  });

  it('the owner-only section waits for me.company instead of jumping to another one', () => {
    expect(pickSection('recuperation', { manage: true, companyEdit: true, owner: undefined }, false)).toEqual({ open: null, picked: false, waiting: true });
  });

  it('deep links', () => {
    expect(sectionHref('roles')).toBe('/a/parametres/general?section=roles');
    expect(sectionHref()).toBe('/a/parametres/general');
  });

  it('every section has its own icon (no two alike)', () => {
    const icons = SETTINGS_SECTION_IDS.map((id) => SECTION_ICONS[id]);
    expect(new Set(icons).size).toBe(SETTINGS_SECTION_IDS.length);
  });
});

describe('Paramètres généraux sidebar (computer)', () => {
  it('a nav landmark lists every section with an icon; the first is open and marked as the current page', async () => {
    renderAt('/a/parametres/general');
    const nav = await screen.findByRole('navigation', { name: NAV });
    await waitFor(() => expect(within(nav).getByRole('link', { name: 'Récupération du compte' })).toBeInTheDocument());
    const lists = within(nav).getAllByRole('list');
    const sections = within(lists[0]!).getAllByRole('link');
    expect(sections.map((l) => l.textContent)).toEqual(ALL_LABELS);
    for (const link of sections) expect(link.querySelector('svg')).not.toBeNull();
    expect(within(nav).getByRole('link', { name: 'Société' })).toHaveAttribute('aria-current', 'page');
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    // the other apps' settings, a group of their own
    expect(within(lists[1]!).getAllByRole('link').map((l) => l.textContent)).toEqual(['Ventes', 'Comptabilité']);
    expect(lists[1]).toHaveAccessibleName('Autres applications');
    // the open section only: the company card, not the people or the voice
    expect(await within(screen.getByRole('main')).findByText('Atelier Démo')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Voix' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Tous les paramètres' })).toBeNull();
  });

  it('a click opens the section, its deep link in the address, and moves the mark', async () => {
    const { router, user } = renderAt('/a/parametres/general');
    const nav = await screen.findByRole('navigation', { name: NAV });
    await user.click(within(nav).getByRole('link', { name: 'Rôles' }));
    await waitFor(() => expect(router.state.location.search).toBe('?section=roles'));
    expect(within(nav).getByRole('link', { name: 'Rôles' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Société' })).not.toHaveAttribute('aria-current');
    expect(await screen.findByRole('link', { name: 'Gérer les rôles' })).toHaveAttribute('href', '/a/parametres/roles');
  });

  it('finds an allowed section without accents, clears the filter and offers the existing add-person route', async () => {
    const { user } = renderAt('/a/parametres/general');
    const nav = await screen.findByRole('navigation', { name: NAV });
    const search = within(nav).getByRole('searchbox', { name: 'Chercher un réglage' });
    await user.type(search, 'roles');
    expect(within(nav).getByRole('link', { name: 'Rôles' })).toHaveAttribute('href', sectionHref('roles'));
    expect(within(nav).queryByRole('link', { name: 'Utilisateurs' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(within(nav).getByRole('link', { name: 'Utilisateurs' })).toBeInTheDocument();
    await user.type(search, 'personne');
    expect(within(nav).getByRole('link', { name: 'Ajouter une personne' })).toHaveAttribute('href', '/a/parametres/nouvel-utilisateur');
  });

  it('offers no shortcut to a person without users.manage', async () => {
    const { user } = renderAt('/a/parametres/general', { permissions: ['company.edit'], owner: false });
    const nav = await screen.findByRole('navigation', { name: NAV });
    await user.type(within(nav).getByRole('searchbox'), 'personne');
    expect(within(nav).queryByRole('link')).toBeNull();
    expect(within(nav).getByRole('status')).toHaveTextContent('Aucun réglage trouvé');
    await user.click(within(nav).getByRole('button', { name: 'Effacer' }));
    expect(within(nav).getByRole('searchbox')).toHaveFocus();
  });

  it('a deep link opens its section directly', async () => {
    renderAt('/a/parametres/general?section=voix');
    expect(await screen.findByRole('region', { name: 'Voix' })).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: NAV })).getByRole('link', { name: 'Voix' })).toHaveAttribute('aria-current', 'page');
  });

  it('the devices section links the sign-up codes; the AI section links the connections', async () => {
    renderAt('/a/parametres/general?section=appareils');
    expect(await screen.findByRole('link', { name: "Voir les codes d'inscription" })).toHaveAttribute('href', '/a/parametres/inscriptions');
  });

  it('Assistants IA: my connections for everyone, the company log only with ai_log.view', async () => {
    renderAt('/a/parametres/general?section=ia', { permissions: [...OWNER_CODES, 'ai_log.view'] });
    expect(await screen.findByRole('link', { name: 'Mes connexions IA' })).toHaveAttribute('href', '/a/parametres/mes-connexions-ia');
    expect(screen.getByRole('link', { name: 'Journal IA' })).toHaveAttribute('href', '/a/parametres/journal-ia');
  });

  it('without users.manage: no people sections, and their deep link opens Société instead (people.list never read)', async () => {
    const { calls } = renderAt('/a/parametres/general?section=utilisateurs', { permissions: ['company.edit'], owner: false });
    const nav = await screen.findByRole('navigation', { name: NAV });
    expect(within(nav).queryByRole('link', { name: 'Utilisateurs' })).toBeNull();
    expect(within(nav).queryByRole('link', { name: 'Rôles' })).toBeNull();
    expect(within(nav).getByRole('link', { name: 'Métiers' })).toBeInTheDocument();
    expect(await within(screen.getByRole('main')).findByText('Atelier Démo')).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Société' })).toHaveAttribute('aria-current', 'page');
    expect(calls('people.list')).toHaveLength(0);
  });

  it('the top back button closes the section (back to the settings page, not the home grid)', async () => {
    renderAt('/a/parametres/general?section=voix');
    await screen.findByRole('region', { name: 'Voix' });
    expect(screen.getByRole('link', { name: 'Retour' })).toHaveAttribute('href', '/a/parametres/general');
  });

  it('Arabic: the section names and the landmark are translated', async () => {
    try {
      await setLanguage('ar');
      renderAt('/a/parametres/general');
      const nav = await screen.findByRole('navigation', { name: 'أقسام الإعدادات' });
      expect(within(nav).getByRole('link', { name: 'الشركة' })).toHaveAttribute('aria-current', 'page');
      expect(await within(nav).findByRole('link', { name: 'المهن والأجور' })).toBeInTheDocument();
    } finally {
      await setLanguage('fr');
    }
  });
});

describe('Paramètres généraux on a phone', () => {
  it('the list first (every section, nothing hidden behind Menu), no section drawn', async () => {
    asPhone();
    renderAt('/a/parametres/general');
    const nav = await screen.findByRole('navigation', { name: NAV });
    await waitFor(() => expect(within(nav).getByRole('link', { name: 'Récupération du compte' })).toBeInTheDocument());
    expect(within(within(nav).getAllByRole('list')[0]!).getAllByRole('link').map((l) => l.textContent)).toEqual(ALL_LABELS);
    expect(nav.querySelector('[aria-current]')).toBeNull();
    expect(screen.queryByText('Atelier Démo', { selector: '.o-settings__title' })).toBeNull();
  });

  it('a section opens alone, with a back link to the list and the focus on it', async () => {
    asPhone();
    const { router, user } = renderAt('/a/parametres/general');
    const nav = await screen.findByRole('navigation', { name: NAV });
    await user.click(within(nav).getByRole('link', { name: 'Utilisateurs' }));
    expect(await screen.findByText('6 utilisateurs actifs')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: NAV })).toBeNull();
    const back = screen.getByRole('link', { name: 'Tous les paramètres' });
    expect(back).toHaveAttribute('href', '/a/parametres/general');
    expect(document.activeElement).toHaveClass('mo-setnav__main');
    await user.click(back);
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(await screen.findByRole('navigation', { name: NAV })).toBeInTheDocument();
  });
});
