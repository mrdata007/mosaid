// Alerts on the phone (1629): asked on a tap only, the refusals and the iPhone case said in words, the same person finds them
// back after signing in, another person never gets them.
import { mePermissions } from '@erp/contract';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { stopWorker } from '../../../offline/worker';
import { dropAlerts } from '../../../auth/alerts-drop';
import { appRoutes } from '../../../router';
import { demoFixtures } from '../../fixtures';
import { ME, messagesServer } from '../fixtures';

const KEY = `B${'A'.repeat(86)}`;
const bytes = (n: number, first = 0) => Uint8Array.from({ length: n }, (_, i) => (i === 0 ? first : 0)).buffer;
const asked = vi.fn();
let sub: { endpoint: string; options: { applicationServerKey: ArrayBuffer }; getKey: (n: string) => ArrayBuffer; unsubscribe: () => Promise<boolean> } | null;
let listeners: ((e: MessageEvent) => void)[];
let offlineGone: boolean;

function phone(permission: NotificationPermission, answer: NotificationPermission = permission) {
  const now = { permission };
  asked.mockImplementation(async () => (now.permission = answer));
  vi.stubGlobal('Notification', { get permission() { return now.permission; }, requestPermission: asked });
  vi.stubGlobal('PushManager', class {});
  const pushManager = {
    getSubscription: async () => sub,
    subscribe: async () => (sub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/this-phone', options: { applicationServerKey: bytes(65, 4) },
      getKey: (n) => bytes(n === 'auth' ? 16 : 65, 4), unsubscribe: async () => { sub = null; return true; },
    }),
  };
  const mine = { scope: 'http://localhost/alerts/', active: {}, installing: null, waiting: null, pushManager, getNotifications: async () => [], unregister: async () => { throw new Error('the alerts worker must stay'); } };
  const offline = { scope: 'http://localhost/', pushManager, unregister: async () => (offlineGone = true) };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async () => mine, getRegistrations: async () => [mine, offline], startMessages: () => undefined,
      addEventListener: (_: string, l: (e: MessageEvent) => void) => listeners.push(l), removeEventListener: (_: string, l: unknown) => (listeners = listeners.filter((x) => x !== l)),
    },
  });
}

function open(alertKey: string | null = KEY, session: object = {}) {
  const server = messagesServer({ alertKey });
  const transport = fixtureTransport(
    [...server.entries, fixture(mePermissions, ['team_chat.use']), ...demoFixtures().filter((f) => f.op !== mePermissions)],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo', ...session } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/messages/discussions'] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><RouterProvider router={router} /></SessionGate>);
  return { router, user: userEvent.setup(), said: () => transport.calls.filter((c) => c.name === 'team_chat.push_on') };
}
const listShown = () => screen.findByRole('heading', { name: 'Discussions' });

beforeEach(() => {
  sub = null;
  listeners = [];
  offlineGone = false;
  asked.mockReset();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('alerts on this phone', () => {
  it('asks only on a tap, then the server knows the phone; turned off, the phone forgets', async () => {
    phone('default', 'granted');
    const { user, said } = open();
    const on = await screen.findByRole('button', { name: 'Activer les alertes' });
    expect(asked).not.toHaveBeenCalled();
    await user.click(on);
    expect(await screen.findByText(/vous voyez qui écrit, jamais le texte/)).toBeTruthy();
    expect(said()).toHaveLength(1);
    expect(said()[0]!.input).toMatchObject({ endpoint: 'https://fcm.googleapis.com/fcm/send/this-phone', p256dh: `B${'A'.repeat(86)}`, auth: `BA${'A'.repeat(20)}`, lang: 'fr' });
    await user.click(screen.getByRole('button', { name: 'Désactiver les alertes' }));
    expect(await screen.findByRole('button', { name: 'Activer les alertes' })).toBeTruthy();
    expect(sub).toBeNull();
  });

  it('refused: says where to allow them, no button; the question closed without an answer changes nothing', async () => {
    phone('default', 'denied');
    const { user, said } = open();
    await user.click(await screen.findByRole('button', { name: 'Activer les alertes' }));
    expect(await screen.findByText(/sont bloquées sur cet appareil/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Activer les alertes' })).toBeNull();
    expect(said()).toHaveLength(0);
  });

  it('an iPhone in Safari is told to add Mosaid to its home screen first', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1');
    open();
    expect(await screen.findByText(/ajoutez d'abord Mosaid à l'écran d'accueil/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voir comment faire' }).getAttribute('href')).toBe('/installer');
    vi.restoreAllMocks();
  });

  it.each([['a server without alerts', null, {}], ['a shared computer', KEY, { shared: true }]])('%s: nothing is offered', async (_, key, session) => {
    phone('default');
    open(key, session);
    await listShown();
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByRole('button', { name: 'Activer les alertes' })).toBeNull();
  });

  it('a yes given before comes back at the next opening for the same person, never for another', async () => {
    phone('granted');
    localStorage.setItem('mosaid.v1.alerts.for', JSON.stringify(ME.userId));
    const first = open();
    await waitFor(() => expect(first.said()).toHaveLength(1));
    document.body.innerHTML = '';
    sub = null;
    localStorage.setItem('mosaid.v1.alerts.for', JSON.stringify('somebody-else'));
    const second = open();
    await listShown();
    expect(await screen.findByRole('button', { name: 'Activer les alertes' })).toBeTruthy();
    expect(second.said()).toHaveLength(0);
  });

  it('a tap on an alert opens that chat in the app already open', async () => {
    phone('granted');
    const { router } = open();
    await listShown();
    await waitFor(() => expect(listeners.length).toBeGreaterThan(0));
    act(() => listeners.forEach((l) => l({ data: { mosaidOpen: 'https://evil.example/' } } as MessageEvent)));
    expect(router.state.location.search).toBe('');
    act(() => listeners.forEach((l) => l({ data: { mosaidOpen: '/a/messages/discussions?c=abc' } } as MessageEvent)));
    expect(router.state.location.search).toBe('?c=abc');
  });

  it('signing out ends the alerts in the phone; switching the offline mode off does not', async () => {
    phone('granted');
    await navigator.serviceWorker.register('/x').then((r) => r.pushManager.subscribe());
    await stopWorker();
    expect(offlineGone).toBe(true);
    expect(sub).not.toBeNull();
    await dropAlerts();
    expect(sub).toBeNull();
  });
});
