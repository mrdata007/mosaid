// F10: the apps last opened from Home come first in a "Récents" row (never one the person may not open), and the
// tiles are one tab stop walked with the arrow keys, mirrored in Arabic.
import { mePermissions } from '@erp/contract';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { VENTES, type AppDef } from '../../apps/registry';
import { PermissionsProvider, ShellConfigProvider } from '../context';
import { HomeGrid } from '../HomeGrid';

const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
const IDS = ['ventes', 'crm', 'contacts', 'marches', 'achats', 'inventaire', 'projet'];
const APPS: AppDef[] = IDS.map((id) => ({ ...VENTES, id }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.dir = 'ltr';
});

async function renderHome(apps: AppDef[] = APPS) {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view'])], SESSION);
  const element = (
    <PermissionsProvider>
      <ShellConfigProvider apps={apps}>
        <HomeGrid />
      </ShellConfigProvider>
    </PermissionsProvider>
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={createMemoryRouter([{ path: '*', element }], { initialEntries: ['/apps'] })} />
    </SessionGate>,
  );
  await screen.findByRole('region', { name: 'Applications' });
}

const tiles = () => Array.from(document.querySelectorAll<HTMLAnchorElement>('a.o-app'));
const recentLinks = () => Array.from(document.querySelectorAll('[aria-labelledby="o-home-recent"] a')).map((a) => a.getAttribute('href')!.split('/')[2]);

describe('Home recents (F10)', () => {
  it('shows the last apps opened, newest first, only those still allowed', async () => {
    localStorage.setItem('mosaid.v1.home.recent.favorites', JSON.stringify(['paie', 'crm']));
    await renderHome();
    expect(screen.getByRole('heading', { name: 'Récents' })).toBeInTheDocument();
    expect(recentLinks()).toEqual(['crm']);
    fireEvent.click(tiles().find((a) => a.getAttribute('href')!.startsWith('/a/achats/'))!);
    expect(JSON.parse(localStorage.getItem('mosaid.v1.home.recent.favorites')!)).toEqual(['achats', 'paie', 'crm']);
  });

  it('adds no row on a short grid', async () => {
    localStorage.setItem('mosaid.v1.home.recent.favorites', JSON.stringify(['ventes']));
    await renderHome(APPS.slice(0, 3));
    expect(document.querySelector('[aria-labelledby="o-home-recent"]')).toBeNull();
  });
});

describe('Home arrow keys (F10)', () => {
  it('keeps one tile in the tab order and moves with the arrows', async () => {
    await renderHome();
    const all = tiles();
    expect(all.map((a) => a.tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1]);
    all[0]!.focus();
    fireEvent.keyDown(all[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(all[1]);
    expect(all.map((a) => a.tabIndex).slice(0, 2)).toEqual([-1, 0]);
    fireEvent.keyDown(all[1]!, { key: 'End' });
    expect(document.activeElement).toBe(all[6]);
    // three columns, as on a phone
    all.forEach((a, i) => {
      a.getBoundingClientRect = () => ({ top: Math.floor(i / 3) * 100, left: (i % 3) * 100 }) as DOMRect;
    });
    all[1]!.focus();
    fireEvent.keyDown(all[1]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(all[4]);
    fireEvent.keyDown(all[4]!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(all[1]);
  });

  it('mirrors left and right in right-to-left', async () => {
    document.documentElement.dir = 'rtl';
    await renderHome();
    const all = tiles();
    all[0]!.focus();
    fireEvent.keyDown(all[0]!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(all[1]);
  });
});
