// Owner 2026-12-15: "Retour" goes to the page he was on just before (like the browser's Back: same filters, same
// scroll), and only falls back to the "up" address when this tab has no in-app page behind (fresh tab, deep link).
import { mePermissions } from '@erp/contract';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { appRoutes } from '../../router';
import { useAction } from '../ActionPage';
import { ShellConfigProvider, type ViewRenderers } from '../context';
import { inAppBack, previousEntry, readTrail, stepTrail, writeTrail, type Trail } from '../in-app-history';
import { forgetScroll, leaveTo, recallScroll, rememberScroll, resetTrail } from '../trail-steps';

describe('the in-app trail (pure)', () => {
  const at = (trail: Trail) => trail.entries[trail.index]!.path;
  it('pushes, replaces and walks back and forward by key', () => {
    let t = stepTrail(null, { kind: 'POP', key: 'a', path: '/a/ventes/devis?f=draft' }, null);
    expect(previousEntry(t)).toBeNull();
    t = stepTrail(t, { kind: 'PUSH', key: 'b', path: '/a/ventes/devis/1' }, 'a');
    expect(previousEntry(t)?.path).toBe('/a/ventes/devis?f=draft');
    t = stepTrail(t, { kind: 'REPLACE', key: 'b2', path: '/a/ventes/devis/1?tab=lines' }, 'b');
    expect(t.entries).toHaveLength(2);
    t = stepTrail(t, { kind: 'POP', key: 'a', path: '/a/ventes/devis?f=draft' }, 'b2');
    expect(at(t)).toBe('/a/ventes/devis?f=draft');
    t = stepTrail(t, { kind: 'POP', key: 'b2', path: '/a/ventes/devis/1?tab=lines' }, 'a'); // Forward
    expect(t.index).toBe(1);
  });
  it('a push after going back drops the forward entries (no loop A -> B -> back -> A -> back = B)', () => {
    let t = stepTrail(null, { kind: 'POP', key: 'x', path: '/x' }, null);
    t = stepTrail(t, { kind: 'PUSH', key: 'a', path: '/a' }, 'x');
    t = stepTrail(t, { kind: 'PUSH', key: 'b', path: '/b' }, 'a');
    t = stepTrail(t, { kind: 'POP', key: 'a', path: '/a' }, 'b');
    expect(previousEntry(t)?.path).toBe('/x');
    t = stepTrail(t, { kind: 'PUSH', key: 'c', path: '/c' }, 'a');
    expect(t.entries.map((e) => e.path)).toEqual(['/x', '/a', '/c']);
  });
  it('starts afresh when the trail does not know where we come from (outside page, stale trail, unknown key)', () => {
    const t = stepTrail(stepTrail(null, { kind: 'POP', key: 'x', path: '/x' }, null), { kind: 'PUSH', key: 'a', path: '/a' }, 'x');
    expect(stepTrail(t, { kind: 'PUSH', key: 'z', path: '/z' }, 'elsewhere')).toEqual({ entries: [{ key: 'z', path: '/z' }], index: 0 });
    expect(stepTrail(t, { kind: 'POP', key: 'nope', path: '/n' }, 'a').index).toBe(0);
    expect(stepTrail(t, { kind: 'POP', key: 'x', path: '/not-x' }, 'a').entries).toHaveLength(1); // same key, other page
    expect(stepTrail({ entries: [], index: 3 }, { kind: 'PUSH', key: 'k', path: '/k' }, 'x').index).toBe(0);
  });
  it('keeps at most 200 entries', () => {
    let t = stepTrail(null, { kind: 'POP', key: 'k0', path: '/0' }, null);
    for (let i = 1; i < 260; i++) t = stepTrail(t, { kind: 'PUSH', key: `k${i}`, path: `/${i}` }, `k${i - 1}`);
    expect(t.entries).toHaveLength(200);
    expect(at(t)).toBe('/259');
    expect(previousEntry(t)?.path).toBe('/258');
  });
  it('keeps the trail of this page load and the scroll per entry, the oldest scrolls dropped first', () => {
    resetTrail();
    expect(readTrail()).toBeNull();
    writeTrail({ entries: [{ key: 'a', path: '/a' }, { key: 'b', path: '/b' }], index: 1 });
    expect(inAppBack()).toEqual({ key: 'a', path: '/a' });
    rememberScroll('a', 'o-content', 412.4);
    rememberScroll('a', 'o-list__scroll', 0);
    expect(recallScroll('a')).toEqual({ 'o-content': 412 });
    expect(recallScroll('nope')).toEqual({});
    for (let i = 0; i < 70; i++) rememberScroll(`k${i}`, 'o-content', 10);
    expect(recallScroll('a')).toEqual({});
    expect(recallScroll('k69')).toEqual({ 'o-content': 10 });
    forgetScroll('k69');
    expect(recallScroll('k69')).toEqual({});
    resetTrail();
  });
  it('leaving a discarded new record: straight back to the list behind it, else replace', () => {
    const calls: unknown[][] = [];
    const navigate = ((...args: unknown[]) => void calls.push(args)) as never;
    leaveTo(navigate, '/a/ventes/devis', { key: 'a', path: '/a/ventes/devis?f=draft' });
    leaveTo(navigate, '/a/ventes/devis', null);
    leaveTo(navigate, '/a/ventes/devis', { key: 'x', path: '/premiers-pas' });
    expect(calls).toEqual([[-1], ['/a/ventes/devis', { replace: true }], ['/a/ventes/devis', { replace: true }]]);
  });
});

function ListProbe() {
  const a = useAction();
  return (
    <div className="o-content" data-testid="list-scroll">
      <p data-testid="where">{`list ${JSON.stringify(a.state.filters ?? null)} page ${a.state.page}`}</p>
      <button type="button" onClick={() => a.openRecord('S00012')}>{'open record'}</button>
    </div>
  );
}

function RecordProbe() {
  const a = useAction();
  const navigate = useNavigate();
  return (
    <div className="o-content">
      <p data-testid="where">{`record ${a.recordId}`}</p>
      <button type="button" onClick={() => void navigate('/a/ventes/devis/S00099')}>{'open linked'}</button>
    </div>
  );
}

const VIEWS: ViewRenderers = { list: () => <ListProbe />, form: () => <RecordProbe /> };

function renderShell(path: string) {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'sales.manage'])], {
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
  return { router, user: userEvent.setup() };
}

const back = () => screen.getByRole('link', { name: 'Retour' });
const where = async (text: string) => waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(text));

describe('Retour = the previous page', () => {
  beforeEach(() => resetTrail());

  it('list with a filter -> record -> Retour = the same list, same filter and page, by history', async () => {
    const { router, user } = renderShell('/a/ventes/devis?f=draft&page=2');
    await user.click(await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 }));
    await where('record S00012');
    expect(back()).toHaveAttribute('href', '/a/ventes/devis?f=draft&page=2'); // the "up" address stays for a new tab
    await user.click(back());
    await waitFor(() => expect(router.state.location.search).toBe('?f=draft&page=2'));
    expect(router.state.location.pathname).toBe('/a/ventes/devis');
    expect(router.state.historyAction).toBe('POP');
    await where('page 2');
  });

  it('record -> linked record -> Retour -> Retour walks back the same way, without a loop', async () => {
    const { router, user } = renderShell('/a/ventes/devis');
    await user.click(await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 }));
    await where('record S00012');
    await user.click(screen.getByRole('button', { name: 'open linked' }));
    await where('record S00099');
    // the old rule sent a record without an origin "up" to its list; now it is the record he came from
    await user.click(back());
    await where('record S00012');
    await user.click(back());
    await where('list');
    expect(router.state.location.pathname).toBe('/a/ventes/devis');
    expect(inAppBack()).toBeNull();
  });

  it('a deep link (fresh tab, reload of the first page) falls back to the "up" address', async () => {
    const { router, user } = renderShell('/a/ventes/devis/S00012');
    await where('record S00012');
    expect(inAppBack()).toBeNull();
    await user.click(back());
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/devis'));
    expect(router.state.historyAction).toBe('PUSH');
  });

  it('a fresh page load never gets an earlier load\'s scroll (each load starts on the key "default")', async () => {
    rememberScroll('default', 'o-content', 700);
    renderShell('/a/ventes/devis');
    const list = await screen.findByTestId('list-scroll', {}, { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 200));
    expect(list.scrollTop).toBe(0);
    expect(recallScroll('default')).toEqual({});
  });

  it('a Ctrl / middle click keeps the plain link (new tab), nothing is popped here', async () => {
    const { router, user } = renderShell('/a/ventes/devis');
    await user.click(await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 }));
    await where('record S00012');
    fireEvent.click(back(), { ctrlKey: true });
    fireEvent.click(back(), { button: 1 });
    expect(router.state.location.pathname).toBe('/a/ventes/devis/S00012');
  });

  it('is keyboard reachable: focus and Enter go back', async () => {
    const { router, user } = renderShell('/a/ventes/devis?f=sent');
    await user.click(await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 }));
    await where('record S00012');
    back().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.search).toBe('?f=sent'));
  });

  it('Back puts the screen back where it was scrolled', async () => {
    const { router, user } = renderShell('/a/ventes/devis');
    const list = await screen.findByTestId('list-scroll', {}, { timeout: 15_000 });
    // the scroll keeper is a lazy chunk: it marks the page once it listens
    await waitFor(() => expect(document.documentElement.dataset.history).toBe('ready'));
    list.scrollTop = 480;
    fireEvent.scroll(list);
    await user.click(screen.getByRole('button', { name: 'open record' }));
    await where('record S00012');
    await user.click(back());
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/devis'));
    await waitFor(() => expect(screen.getByTestId('list-scroll').scrollTop).toBe(480));
  });

  it('the launcher keeps its own Retour to where he opened it from', async () => {
    const { router, user } = renderShell('/a/ventes/devis?f=draft');
    await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 });
    await user.click(screen.getByRole('link', { name: /^Menu d'accueil/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps'));
    await user.click(screen.getByRole('button', { name: 'Retour' }));
    await waitFor(() => expect(router.state.location.search).toBe('?f=draft'));
  });

  it('launcher Retour goes back in history: the page it returns to keeps its own Retour (no loop to the launcher)', async () => {
    const { router, user } = renderShell('/a/ventes/devis?f=draft');
    await user.click(await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 }));
    await where('record S00012');
    await user.click(screen.getByRole('link', { name: /^Menu d'accueil/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps'));
    await user.click(screen.getByRole('button', { name: 'Retour' }));
    await where('record S00012');
    expect(router.state.historyAction).toBe('POP');
    await user.click(back());
    await where('list');
    expect(router.state.location.search).toBe('?f=draft');
  });

  it('Premiers pas -> a step -> Retour = Premiers pas', async () => {
    const { router, user } = renderShell('/premiers-pas');
    await screen.findByRole('link', { name: 'Retour' });
    await act(() => router.navigate('/a/ventes/devis'));
    await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 });
    await user.click(back());
    await waitFor(() => expect(router.state.location.pathname).toBe('/premiers-pas'));
  });

  it('Arabic: same chevron, still mirrored by the shared class, same behaviour', async () => {
    try {
      await setLanguage('ar');
      const { router, user } = renderShell('/a/ventes/devis?f=draft');
      await user.click(await screen.findByRole('button', { name: 'open record' }, { timeout: 15_000 }));
      await where('record S00012');
      const chevron = document.querySelector('a.design-back') as HTMLAnchorElement;
      expect(document.documentElement).toHaveAttribute('dir', 'rtl');
      expect(chevron.querySelector('svg')).toHaveClass('mo-mirror');
      await user.click(chevron);
      await waitFor(() => expect(router.state.location.search).toBe('?f=draft'));
    } finally {
      await setLanguage('fr');
    }
  });
});
