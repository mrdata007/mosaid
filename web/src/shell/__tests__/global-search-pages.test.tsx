// Global search, "Pages" group: a page name opens the page. The rule is the menu's (visibleApps + visibleMenu).
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { i18n } from '../../i18n';
import { APPS, planLockedToken, type LabelKey } from '../../apps/registry';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../context';
import { findPages, fold, PAGE_LIMIT } from '../global-search-pages';

const label = (key: LabelKey) => i18n.t(key as unknown as 'app.name');
const none = () => new Set<string>();
const ids = (text: string, granted: string[]) => findPages(APPS, new Set(granted), text, label, none).map((p) => p.id);

describe('findPages', () => {
  it.each(['civilites', "secteurs d'activité", 'régions', 'groupes de pays', 'BIC', 'وسوم جهات الاتصال', 'الألقاب', 'مجموعات البلدان'])(
    'offers the Contacts directory for %s to partner editors only',
    (word) => {
      expect(ids(word, ['partners.view', 'partners.edit'])).toContain('contacts/classement');
      expect(ids(word, ['partners.view'])).not.toContain('contacts/classement');
      expect(ids(word, ['partners.edit'])).not.toContain('contacts/classement');
    },
  );

  it.each(['compter', 'compter une zone', 'عدّ المخزون', 'عد المخزون'])('finds stock counts by task with the same rights as the menu (%s)', (word) => {
    expect(ids(word, ['stock.view_movements'])).toContain('inventaire/ajustements');
    expect(ids(word, ['sales.view'])).not.toContain('inventaire/ajustements');
  });

  it('offers only visible menu shortcuts before typing and never for a partial query', () => {
    const granted = new Set(['users.manage']);
    const users = '/a/parametres/utilisateurs';
    expect(findPages(APPS, granted, null, label, none).map((p) => p.to)).toContain(users);
    expect(findPages(APPS, new Set(), null, label, none).map((p) => p.to)).not.toContain(users);
    const hidden = (id: string) => id === 'parametres' ? new Set(['utilisateurs']) : none();
    expect(findPages(APPS, granted, null, label, hidden).map((p) => p.to)).not.toContain(users);
    expect(findPages(APPS, granted, '', label, none)).toEqual([]);
  });

  it('folds accents and case', () => {
    expect(fold('Chèques ÉMIS')).toBe('cheques emis');
  });

  it.each(['chèques', 'chèque', 'cheque', 'CHQ', 'LCN', 'effet'])('"%s" finds Chèques et effets émis and Carnets', (word) => {
    const found = ids(word, ['supplier_payments.view']);
    expect(found).toContain('comptabilite/cheques-emis');
    expect(found).toContain('comptabilite/carnets');
  });

  it('matches the Arabic word and links to the screen', async () => {
    i18n.addResourceBundle('ar', 'compta', (await import('../../i18n/ar/compta.json')).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      const hits = findPages(APPS, new Set(['supplier_payments.view']), 'شيك', label, none);
      expect(hits.map((h) => h.id)).toEqual(expect.arrayContaining(['comptabilite/cheques-emis', 'comptabilite/carnets']));
      const ch = hits.find((h) => h.id === 'comptabilite/cheques-emis');
      expect(ch?.title).toBe('الشيكات والكمبيالات الصادرة');
      expect(ch?.to).toBe('/a/comptabilite/cheques-emis');
    } finally {
      await i18n.changeLanguage('fr');
    }
  });

  it('shows neither page to a person without supplier_payments.view', () => {
    const found = ids('chèque', ['sales.view']);
    expect(found).not.toContain('comptabilite/cheques-emis');
    expect(found).not.toContain('comptabilite/carnets');
  });

  it('follows the menu for the plan: cheques-emis (Pro) is hidden on Atelier, Carnets stays', () => {
    const found = ids('cheque', ['supplier_payments.view', planLockedToken('pro')]);
    expect(found).not.toContain('comptabilite/cheques-emis');
    expect(found).toContain('comptabilite/carnets');
    expect(ids('cheque', ['supplier_payments.view', planLockedToken('marches')])).toContain('comptabilite/cheques-emis');
  });

  it('shows at most 8 pages', () => {
    const everything = Array.from(new Set(APPS.flatMap((a) => Object.values(a.actions).flatMap((x) => x.needs))));
    expect(ids('e', everything)).toHaveLength(PAGE_LIMIT);
  });
});

describe('global search dialog, Pages group', () => {
  function renderHome(perms: string[]) {
    const transport = fixtureTransport([fixture(mePermissions, perms)], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } });
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    return { router, user: userEvent.setup() };
  }

  it('lists the pages first, and a click opens the page and closes the dialog', async () => {
    const { user, router } = renderHome(['supplier_payments.view']);
    await user.click(await screen.findByRole('button', { name: /^Menu utilisateur/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rechercher une fiche (Ctrl+K)' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Rechercher une fiche' }));
    await user.type(dialog.getByRole('searchbox'), 'chèque');
    expect(await dialog.findByRole('heading', { name: 'Pages' })).toBeInTheDocument();
    expect(await dialog.findByRole('link', { name: /Carnets/ })).toHaveAttribute('href', '/a/comptabilite/carnets');
    await user.click(await dialog.findByRole('link', { name: /Chèques et effets émis/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/comptabilite/cheques-emis'));
    expect(screen.queryByRole('dialog', { name: 'Rechercher une fiche' })).toBeNull();
  });
});
