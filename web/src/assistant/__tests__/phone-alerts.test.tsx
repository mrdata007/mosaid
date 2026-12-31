// The assistant's alerts on this phone (1634): asked on a tap only, each switch on its own, the choice comes back for the same
// person and company, the list of the morning, what a tap opens, and its life apart from the alerts of Messages.
import { accountGet, assistantAlertsGet, assistantAlertsSet, assistantAlertsToday, mePermissions, type OpOutput } from '@erp/contract';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { TARGETS } from '../../apps/accueil/logic';
import { demoFixtures } from '../../apps/fixtures';
import { ALERTS_SCOPE, ASSISTANT_SCOPE, dropAlerts } from '../../auth/alerts-drop';
import { SessionGate } from '../../auth/SessionGate';
import { stopWorker } from '../../offline/worker';
import { appRoutes } from '../../router';
import { TODAY } from '../Today';

const ME = '00000000-0000-4000-8000-0000000000aa';
const CO = '00000000-0000-4000-8000-0000000000bb';
const KEY = `B${'A'.repeat(86)}`;
const asked = vi.fn();
let live: Set<string>;
let gone: string[];
let listeners: ((e: MessageEvent) => void)[];

function phone(permission: NotificationPermission, answer: NotificationPermission = permission) {
  const now = { permission };
  asked.mockImplementation(async () => (now.permission = answer));
  vi.stubGlobal('Notification', { get permission() { return now.permission; }, requestPermission: asked });
  vi.stubGlobal('PushManager', class {});
  const reg = (scope: string) => {
    const sub = {
      endpoint: `https://fcm.googleapis.com/fcm/send${scope}`, options: { applicationServerKey: Uint8Array.from({ length: 65 }, (_, i) => (i === 0 ? 4 : 0)).buffer },
      getKey: (n: string) => Uint8Array.from({ length: n === 'auth' ? 16 : 65 }, (_, i) => (i === 0 ? 4 : 0)).buffer, unsubscribe: async () => live.delete(scope),
    };
    return {
      scope: `http://localhost${scope}`, active: {}, installing: null, waiting: null, getNotifications: async () => [], unregister: async () => { gone.push(scope); return true; },
      pushManager: { getSubscription: async () => (live.has(scope) ? sub : null), subscribe: async () => { live.add(scope); return sub; } },
    };
  };
  const all = [ALERTS_SCOPE, ASSISTANT_SCOPE, '/'].map(reg);
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: async (_: string, o: { scope: string }) => all.find((r) => r.scope.endsWith(o.scope)), getRegistrations: async () => all, startMessages: () => undefined,
      addEventListener: (_: string, l: (e: MessageEvent) => void) => listeners.push(l), removeEventListener: (_: string, l: unknown) => (listeners = listeners.filter((x) => x !== l)),
    },
  });
}

function open(path: string, over: Partial<OpOutput<typeof assistantAlertsGet>> = {}, today: Partial<OpOutput<typeof assistantAlertsToday>> = {}, session: object = {}) {
  const transport = fixtureTransport(
    [
      fixture(assistantAlertsGet, { me: ME, company: CO, key: KEY, canMarches: true, canBusiness: true, marches: false, business: false, ...over }),
      fixture(assistantAlertsSet, { ok: true as const }),
      fixture(assistantAlertsToday, { late: null, stock: null, papers: null, deadlines: null, ...today }),
      fixture(accountGet, { email: null, emailVerified: false, emailClaim: null, hasPassword: false }),
      fixture(mePermissions, ['inbox.submit', 'sales.view']),
      ...demoFixtures().filter((f) => ![accountGet.name, mePermissions.name, assistantAlertsGet.name, assistantAlertsSet.name, assistantAlertsToday.name].includes(f.op.name)),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo', ...session } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(<SessionGate transport={transport} queryClient={createQueryClient()}><RouterProvider router={router} /></SessionGate>);
  return { router, user: userEvent.setup(), said: () => transport.calls.filter((c) => c.name === assistantAlertsSet.name).map((c) => c.input), looked: () => transport.calls.filter((c) => c.name === assistantAlertsGet.name).length };
}
const SETTINGS = '/profil';
const business = () => screen.findByRole('checkbox', { name: /Chaque matin à 8 h/ }, { timeout: 5000 });
const marches = () => screen.findByRole('checkbox', { name: /Marchés publics : nouveaux/ }, { timeout: 5000 });

beforeEach(() => {
  live = new Set();
  gone = [];
  listeners = [];
  asked.mockReset();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('the switches', () => {
  it('asks only on a tap; the first yes says hello, the second does not; both off tells the server', async () => {
    phone('default', 'granted');
    const { user, said } = open(SETTINGS);
    const box = await business();
    expect(asked).not.toHaveBeenCalled();
    await user.click(box);
    expect(await screen.findByText(/Une alerte d'essai arrive/)).toBeTruthy();
    expect(said()[0]).toMatchObject({ endpoint: `https://fcm.googleapis.com/fcm/send${ASSISTANT_SCOPE}`, lang: 'fr', marches: false, business: true, hello: true });
    await user.click(await marches());
    await waitFor(() => expect(said()[1]).toMatchObject({ marches: true, business: true, hello: false }));
    await waitFor(async () => expect(await marches()).toBeChecked());
    await user.click(await business());
    await waitFor(async () => expect(await business()).not.toBeChecked());
    await user.click(await marches());
    await waitFor(() => expect(said()[3]).toMatchObject({ marches: false, business: false, hello: false }));
    await waitFor(() => expect(localStorage.getItem('mosaid.v1.assistant.alerts')).toBe('{}'));
  });

  it('refused by the person: says where to allow them, nothing is sent', async () => {
    phone('default', 'denied');
    const { user, said } = open(SETTINGS);
    await user.click(await business());
    expect(await screen.findByText(/sont bloquées sur cet appareil/)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Chaque matin/ })).toBeNull();
    expect(said()).toHaveLength(0);
  });

  it('only the switches the person has the right to; no box at all without a right, a key, or a person of its own', async () => {
    phone('granted');
    open(SETTINGS, { canMarches: false });
    expect(await business()).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Marchés publics : nouveaux/ })).toBeNull();
    for (const [over, session] of [[{ canMarches: false, canBusiness: false }, {}], [{ key: null }, {}], [{}, { shared: true }]] as const) {
      document.body.innerHTML = '';
      open(SETTINGS, over, {}, session);
      await act(() => new Promise((r) => setTimeout(r, 300)));
      expect(screen.queryByText('Alertes sur cet appareil')).toBeNull();
    }
  });
});

describe('at each opening of the app', () => {
  it('nobody said yes here: the server is not even asked', async () => {
    phone('granted');
    const { looked } = open('/apps');
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(looked()).toBe(0);
  });

  it('the choice comes back for the same person and company, without a right lost since; not for another', async () => {
    phone('granted');
    localStorage.setItem('mosaid.v1.assistant.alerts', JSON.stringify({ [`${ME}.${CO}`]: { marches: true, business: true } }));
    const same = open('/apps', { canMarches: false });
    await waitFor(() => expect(same.said()).toEqual([expect.objectContaining({ marches: false, business: true, hello: false })]));
    document.body.innerHTML = '';
    const other = open('/apps', { me: '00000000-0000-4000-8000-0000000000cc' });
    await waitFor(() => expect(other.looked()).toBe(1));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(other.said()).toHaveLength(0);
  });

  it('signing out ends both kinds; Messages off, or the offline mode off, leaves these', async () => {
    phone('granted');
    live = new Set([ALERTS_SCOPE, ASSISTANT_SCOPE]);
    await dropAlerts(ALERTS_SCOPE);
    expect([...live]).toEqual([ASSISTANT_SCOPE]);
    await stopWorker();
    expect(gone).toEqual(['/']);
    await dropAlerts();
    expect(live.size).toBe(0);
  });
});

describe('a tap on an alert', () => {
  it('opens the assistant over the page, with the list and its links; parts at zero or without the right are not there', async () => {
    phone('granted');
    const { router } = open('/apps', {}, { warnings: 3, late: 2, stock: 0, papers: null, deadlines: 1 });
    await waitFor(() => expect(listeners.length).toBeGreaterThan(0));
    act(() => listeners.forEach((l) => l({ data: { mosaidOpen: '/?assistant=1' } } as MessageEvent)));
    const list = await screen.findByRole('region', { name: "À voir aujourd'hui" }, { timeout: 5000 });
    expect([...list.querySelectorAll('li a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Opérations à vérifier3', '/a/comptabilite/alertes-finance'],
      ['Clients en retard de paiement2', '/a/comptabilite/factures?f=unpaid'], ['Marchés suivis à rendre sous 7 jours1', '/a/marches/echeances']]);
    expect(screen.getByRole('link', { name: 'Être prévenu sur cet appareil' }).getAttribute('href')).toBe(SETTINGS);
    expect(router.state.location.pathname).toBe('/apps');
  });

  it('opens the allowed screens only', async () => {
    phone('granted');
    const { router } = open('/apps');
    await waitFor(() => expect(listeners.length).toBeGreaterThan(0));
    const send = (to: string) => act(() => listeners.forEach((l) => l({ data: { mosaidOpen: to } } as MessageEvent)));
    for (const no of ['https://evil.example/', '//evil.example', '/a/marches/recommandes/../../x', '/a/comptabilite/factures']) {
      send(no);
      expect(router.state.location.pathname).toBe('/apps');
    }
    send(`/a/marches/appels-offres/${ME}`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/marches/appels-offres/${ME}`));
  });

  it('the app opened by the alert: the assistant opens once, the address is cleaned', async () => {
    phone('granted');
    const { router } = open('/apps?assistant=1', {}, { late: 1 });
    expect(await screen.findByRole('region', { name: "À voir aujourd'hui" }, { timeout: 5000 })).toBeTruthy();
    expect(router.state.location.search).toBe('');
  });
});

it('the list opens the same screens as the home tiles', () => {
  const tile = { late: 'owed', deadlines: 'tenders', stock: 'stock', papers: 'papers' } as const;
  for (const [part, to] of TODAY) {
    if (part === 'warnings') {
      expect(to).toBe('/a/comptabilite/alertes-finance'); // its own screen: no tile shows this figure
      continue;
    }
    const x = TARGETS[tile[part]]!;
    expect(to).toBe(`/a/${x.app}/${x.action}${x.query ? `?${x.query}` : ''}`);
  }
});
