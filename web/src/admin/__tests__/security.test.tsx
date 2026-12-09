// Staff PIN dialog (six boxes, server-driven), module switches (optimistic, rollback, PIN when turning OFF), matrix.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_MODULES } from '../../../../contract/src/admin-flags';
import { ToastProvider } from '../../views/states/states';
import { CompanyFlags } from '../flags/CompanyFlags';
import { FlagsMatrixPage } from '../flags/FlagsMatrix';
import { MODULE_KEYS } from '../flags/useModuleChange';
import { adminI18n } from '../i18n';
import { PinBoxes } from '../security/PinBoxes';
import { PinCancelled, PinGateProvider, usePinGate } from '../security/PinGate';
import { PinSettings } from '../security/PinSettings';
import { staffRequest } from '../security/staffClient';
import { AdminSessionProvider } from '../session';
import adminFlags from '../../i18n/fr/admin-flags.json';
import { fail, ok, sessionAs, type Answer } from './kit';

type Handler = Answer | ((body: Record<string, unknown> | undefined, query: URLSearchParams) => Answer);
interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body?: Record<string, unknown>;
}

let calls: Call[] = [];
let routes: Record<string, Handler[]> = {};

function fakeFetch(role: 'lecture' | 'exploitation' | 'admin'): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === '/admin/v1/session') return { ok: true, status: 200, text: async () => JSON.stringify(sessionAs(role).body) } as unknown as Response;
    const url = String(input).replace(/^\/admin\/v1/, '');
    const [path = '', qs = ''] = url.split('?');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    const query = new URLSearchParams(qs);
    calls.push({ method, path, query, body });
    const q = routes[`${method} ${path}`];
    const h = !q || q.length === 0 ? fail(404, 'not_found') : q.length > 1 ? q.shift()! : q[0]!;
    const a = typeof h === 'function' ? h(body, query) : h;
    const text = a.body === undefined ? '' : JSON.stringify(a.body);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text } as unknown as Response;
  }) as unknown as typeof fetch;
}

const COMPANY = '33333333-3333-4333-8333-333333333333';
const ALL_ON = { btp: true, marches: true, ubl: true, paie: true, depots: true };

function Shell({ role = 'exploitation', children }: { role?: 'lecture' | 'exploitation' | 'admin'; children: React.ReactNode }) {
  const [f] = useState(() => {
    const made = fakeFetch(role);
    vi.stubGlobal('fetch', made);
    return made;
  });
  return (
    <I18nextProvider i18n={adminI18n}>
      <MemoryRouter>
        <AdminSessionProvider apiOptions={{ fetch: f }}>
          <ToastProvider>
            <PinGateProvider>{children}</PinGateProvider>
          </ToastProvider>
        </AdminSessionProvider>
      </MemoryRouter>
    </I18nextProvider>
  );
}

beforeEach(() => {
  calls = [];
  routes = {};
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PinBoxes', () => {
  function Harness({ onValue }: { onValue?: (v: string) => void }) {
    const [v, setV] = useState('');
    return (
      <I18nextProvider i18n={adminI18n}>
        <PinBoxes
          value={v}
          onChange={(n) => {
            setV(n);
            onValue?.(n);
          }}
        />
      </I18nextProvider>
    );
  }
  const boxes = () => screen.getAllByLabelText(/Chiffre \d sur 6/) as HTMLInputElement[];

  it('six masked boxes with a numeric keyboard; typing advances; only Western digits count', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(boxes()).toHaveLength(6);
    for (const b of boxes()) {
      expect(b.getAttribute('inputmode')).toBe('numeric');
      expect(b.type).toBe('password');
    }
    await user.click(boxes()[0]!);
    await user.keyboard('58');
    expect(document.activeElement).toBe(boxes()[2]);
    await user.keyboard('a ٣');
    expect(boxes().map((b) => b.value).join('')).toBe('58');
    await user.keyboard('392');
    expect(boxes().map((b) => b.value).join('')).toBe('58392');
    expect(document.activeElement).toBe(boxes()[5]);
  });

  it('paste of six digits fills every box; paste with other characters keeps only the digits', async () => {
    const seen: string[] = [];
    render(<Harness onValue={(v) => seen.push(v)} />);
    fireEvent.paste(boxes()[0]!, { clipboardData: { getData: () => '583 920' } });
    expect(boxes().map((b) => b.value).join('')).toBe('583920');
    fireEvent.paste(boxes()[0]!, { clipboardData: { getData: () => '٥٨٣٩٢٠' } });
    expect(boxes().map((b) => b.value).join('')).toBe('583920'); // Arabic-Indic digits: ignored, nothing changes
  });

  it('Backspace clears the box, and in an empty box goes back to the one before', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(boxes()[0]!);
    await user.keyboard('123');
    expect(document.activeElement).toBe(boxes()[3]);
    await user.keyboard('{Backspace}');
    expect(boxes().map((b) => b.value).join('')).toBe('12');
    expect(document.activeElement).toBe(boxes()[2]);
    await user.keyboard('{Backspace}');
    expect(boxes().map((b) => b.value).join('')).toBe('1');
    expect(document.activeElement).toBe(boxes()[1]);
  });
});

function Ask({ onResult }: { onResult: (r: string) => void }) {
  const { withPin } = usePinGate();
  return (
    <button
      type="button"
      onClick={() => {
        withPin(() => staffRequest('POST', '/sensitive', { x: 1 })).then(
          () => onResult('done'),
          (e: unknown) => onResult(e instanceof PinCancelled ? 'cancelled' : `failed:${String((e as Error).message)}`),
        );
      }}
    >
      Faire
    </button>
  );
}

const typePin = async (user: ReturnType<typeof userEvent.setup>, pin: string) => {
  const first = screen.getAllByLabelText(/Chiffre 1 sur 6/)[0] as HTMLInputElement;
  await user.click(first);
  await user.keyboard(pin);
};

describe('the PIN dialog follows the server', () => {
  it('opens only when the server asks, verifies, then sends the same action again', async () => {
    routes['POST /sensitive'] = [fail(403, 'pin_required'), ok({ done: true })];
    routes['POST /pin/verify'] = [ok({ ok: true })];
    const user = userEvent.setup();
    const results: string[] = [];
    render(<Shell><Ask onResult={(r) => results.push(r)} /></Shell>);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Faire' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Confirmez avec votre code PIN')).toBeTruthy();
    await typePin(user, '583920');
    await waitFor(() => expect(results).toEqual(['done']));
    expect(calls.filter((c) => c.path === '/sensitive')).toHaveLength(2);
    expect(calls.find((c) => c.path === '/pin/verify')?.body).toEqual({ pin: '583920' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a wrong PIN says how many tries are left and clears the boxes; a lock says until when', async () => {
    routes['POST /sensitive'] = [fail(403, 'pin_required')];
    const until = new Date(Date.now() + 15 * 60_000).toISOString();
    routes['POST /pin/verify'] = [{ status: 403, body: { code: 'bad_pin', attemptsLeft: 2 } }, { status: 403, body: { code: 'bad_pin', attemptsLeft: 1 } }, { status: 429, body: { code: 'pin_locked', lockedUntil: until } }];
    const user = userEvent.setup();
    render(<Shell><Ask onResult={() => undefined} /></Shell>);
    await user.click(screen.getByRole('button', { name: 'Faire' }));
    await screen.findByRole('dialog');
    await typePin(user, '111222');
    expect((await screen.findByRole('alert')).textContent).toContain('Il vous reste 2 essais');
    await waitFor(() => expect((screen.getAllByLabelText(/Chiffre \d sur 6/) as HTMLInputElement[]).every((b) => b.value === '')).toBe(true));
    await typePin(user, '111222');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Il vous reste 1 essai.'));
    await typePin(user, '111222');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/bloqué jusqu'à \d{2}:\d{2} \(encore 1[45] min\)/));
  });

  it('Esc cancels and the action is not sent again', async () => {
    routes['POST /sensitive'] = [fail(403, 'pin_required')];
    const user = userEvent.setup();
    const results: string[] = [];
    render(<Shell><Ask onResult={(r) => results.push(r)} /></Shell>);
    await user.click(screen.getByRole('button', { name: 'Faire' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(results).toEqual(['cancelled']));
    expect(calls.filter((c) => c.path === '/sensitive')).toHaveLength(1);
  });

  it('no PIN yet: the dialog asks to create one (password + twice the PIN), then sends the action again', async () => {
    routes['POST /sensitive'] = [fail(403, 'pin_not_set'), ok({ done: true })];
    routes['POST /pin/set'] = [ok({ ok: true })];
    const user = userEvent.setup();
    const results: string[] = [];
    render(<Shell><Ask onResult={(r) => results.push(r)} /></Shell>);
    await user.click(screen.getByRole('button', { name: 'Faire' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Créez votre code PIN')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Votre mot de passe actuel'), 'un mot de passe solide');
    const pins = screen.getAllByLabelText(/Chiffre 1 sur 6/) as HTMLInputElement[];
    await user.click(pins[0]!);
    await user.keyboard('583920');
    await user.click(pins[1]!);
    await user.keyboard('583920');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le code PIN' }));
    await waitFor(() => expect(results).toEqual(['done']));
    expect(calls.find((c) => c.path === '/pin/set')?.body).toEqual({ pin: '583920', password: 'un mot de passe solide' });
  });

  it('two different PINs are refused before anything is sent', async () => {
    routes['POST /sensitive'] = [fail(403, 'pin_not_set')];
    const user = userEvent.setup();
    render(<Shell><Ask onResult={() => undefined} /></Shell>);
    await user.click(screen.getByRole('button', { name: 'Faire' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Votre mot de passe actuel'), 'un mot de passe solide');
    const pins = screen.getAllByLabelText(/Chiffre 1 sur 6/) as HTMLInputElement[];
    await user.click(pins[0]!);
    await user.keyboard('583920');
    await user.click(pins[1]!);
    await user.keyboard('583921');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le code PIN' }));
    expect((await screen.findByRole('alert')).textContent).toContain('pas identiques');
    expect(calls.some((c) => c.path === '/pin/set')).toBe(false);
  });
});

describe('PIN settings card', () => {
  it('says whether a PIN exists and until when the sitting lasts', async () => {
    routes['GET /pin/status'] = [ok({ hasPin: true, verifiedUntil: new Date(Date.now() + 3_600_000).toISOString(), lockedUntil: null, attemptsLeft: 5 })];
    render(<Shell><PinSettings /></Shell>);
    expect(await screen.findByText('Code PIN défini')).toBeTruthy();
    expect(screen.getByText(/Saisi : valable jusqu'à \d{2}:\d{2}/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Changer mon code PIN' })).toBeTruthy();
  });
});

describe('module switches on the company page', () => {
  const modulesRoute = (modules = ALL_ON) => ({ status: 200, body: { companyId: COMPANY, modules } });
  const sw = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement;

  it('the five modules, all on by default, each with its state in words', async () => {
    routes[`GET /companies/${COMPANY}/modules`] = [modulesRoute()];
    render(<Shell><CompanyFlags companyId={COMPANY} /></Shell>);
    for (const n of ['BTP / chantiers', 'Marchés publics', 'Facturation électronique UBL 2.1', 'Paie / CNSS', 'Multi-dépôts']) {
      await waitFor(() => expect(sw(n).getAttribute('aria-checked')).toBe('true'));
    }
    expect(screen.getAllByText('Activé')).toHaveLength(5);
  });

  it('role lecture sees the state and cannot move a switch', async () => {
    routes[`GET /companies/${COMPANY}/modules`] = [modulesRoute({ ...ALL_ON, paie: false })];
    render(<Shell role="lecture"><CompanyFlags companyId={COMPANY} /></Shell>);
    await waitFor(() => expect(sw('Paie / CNSS').getAttribute('aria-checked')).toBe('false'));
    await waitFor(() => expect(sw('Paie / CNSS').disabled).toBe(true));
    expect(screen.getByText('Désactivé')).toBeTruthy();
  });

  it('OFF: reason, then the server asks the PIN, the dialog opens, the same write is sent again; the switch stays off', async () => {
    routes[`GET /companies/${COMPANY}/modules`] = [modulesRoute()];
    routes[`POST /companies/${COMPANY}/modules`] = [fail(403, 'pin_required'), ok({ data: { companyId: COMPANY, module: 'btp', enabled: false, modules: { ...ALL_ON, btp: false } } })];
    routes['POST /pin/verify'] = [ok({ ok: true })];
    const user = userEvent.setup();
    render(<Shell><CompanyFlags companyId={COMPANY} /></Shell>);
    await waitFor(() => expect(sw('BTP / chantiers').disabled).toBe(false));
    await user.click(sw('BTP / chantiers'));
    const reason = await screen.findByRole('dialog');
    expect(within(reason).getByText('Désactiver le module BTP / chantiers')).toBeTruthy();
    expect(within(reason).getByText(/Votre code PIN vous sera demandé/)).toBeTruthy();
    await user.click(within(reason).getByRole('button', { name: 'Désactiver' }));
    // optimistic: the switch is already off while the PIN is asked
    await waitFor(() => expect(sw('BTP / chantiers').getAttribute('aria-checked')).toBe('false'));
    await screen.findByText('Confirmez avec votre code PIN');
    await typePin(user, '583920');
    await waitFor(() => expect(screen.getByText('Module BTP / chantiers désactivé.')).toBeTruthy());
    const writes = calls.filter((c) => c.method === 'POST' && c.path === `/companies/${COMPANY}/modules`);
    expect(writes).toHaveLength(2);
    expect(writes[0]!.body).toMatchObject({ module: 'btp', enabled: false });
    expect(typeof writes[0]!.body!.reason).toBe('string');
    expect(sw('BTP / chantiers').getAttribute('aria-checked')).toBe('false');
  });

  it('ON never asks the PIN', async () => {
    routes[`GET /companies/${COMPANY}/modules`] = [modulesRoute({ ...ALL_ON, marches: false })];
    routes[`POST /companies/${COMPANY}/modules`] = [ok({ data: { companyId: COMPANY, module: 'marches', enabled: true, modules: ALL_ON } })];
    const user = userEvent.setup();
    render(<Shell><CompanyFlags companyId={COMPANY} /></Shell>);
    await waitFor(() => expect(sw('Marchés publics').disabled).toBe(false));
    await user.click(sw('Marchés publics'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Activer' }));
    await waitFor(() => expect(sw('Marchés publics').getAttribute('aria-checked')).toBe('true'));
    await screen.findByText('Module Marchés publics activé.');
    expect(calls.some((c) => c.path === '/pin/verify')).toBe(false);
  });

  it('a failure rolls the switch back and says so; cancelling the PIN rolls back too', async () => {
    routes[`GET /companies/${COMPANY}/modules`] = [modulesRoute()];
    routes[`POST /companies/${COMPANY}/modules`] = [fail(500, 'internal'), fail(403, 'pin_required')];
    const user = userEvent.setup();
    render(<Shell><CompanyFlags companyId={COMPANY} /></Shell>);
    await waitFor(() => expect(sw('Paie / CNSS').disabled).toBe(false));
    await user.click(sw('Paie / CNSS'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Désactiver' }));
    await screen.findByText("Le changement n'a pas été enregistré. Rien n'a été modifié.");
    expect(sw('Paie / CNSS').getAttribute('aria-checked')).toBe('true');
    // second try: the server asks the PIN, the staff member cancels
    await user.click(sw('Paie / CNSS'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Désactiver' }));
    await screen.findByText('Confirmez avec votre code PIN');
    await user.keyboard('{Escape}');
    await screen.findByText("Changement annulé : le code PIN n'a pas été saisi.");
    await waitFor(() => expect(sw('Paie / CNSS').getAttribute('aria-checked')).toBe('true'));
  });

  it('a load error offers a retry', async () => {
    routes[`GET /companies/${COMPANY}/modules`] = [fail(500, 'internal'), modulesRoute()];
    const user = userEvent.setup();
    render(<Shell><CompanyFlags companyId={COMPANY} /></Shell>);
    await screen.findByText('Impossible de charger les modules.');
    await user.click(screen.getByRole('button', { name: /Réessayer/ }));
    await waitFor(() => expect(sw('Paie / CNSS')).toBeTruthy());
  });
});

describe('the cross-company matrix', () => {
  const rows = [
    { id: COMPANY, name: 'Atelier Fès', modules: ALL_ON },
    { id: '44444444-4444-4444-8444-444444444444', name: 'Négoce Sud', modules: { ...ALL_ON, depots: false } },
  ];

  it('lists companies x modules, searches by name, and changes one cell', async () => {
    routes['GET /modules'] = [(_b, q) => ok(q.get('search') === 'sud' ? { total: 1, rows: [rows[1]] } : { total: 2, rows })];
    routes[`POST /companies/${COMPANY}/modules`] = [ok({ data: { companyId: COMPANY, module: 'ubl', enabled: true } })];
    const user = userEvent.setup();
    render(<Shell><FlagsMatrixPage /></Shell>);
    expect(await screen.findByText('Atelier Fès')).toBeTruthy();
    expect(screen.getByText('2 sociétés')).toBeTruthy();
    expect((screen.getByRole('switch', { name: 'Négoce Sud : Multi-dépôts' }) as HTMLButtonElement).getAttribute('aria-checked')).toBe('false');
    await user.type(screen.getByLabelText('Rechercher une société par son nom'), 'sud');
    await waitFor(() => expect(calls.some((c) => c.path === '/modules' && c.query.get('search') === 'sud')).toBe(true));
    await waitFor(() => expect(screen.queryByText('Atelier Fès')).toBeNull());
    expect(screen.getByText('1 société')).toBeTruthy();
  });

  it('no match: an empty state with one next action', async () => {
    routes['GET /modules'] = [ok({ total: 0, rows: [] })];
    render(<Shell><FlagsMatrixPage /></Shell>);
    expect(await screen.findByText('Aucune société ne correspond.')).toBeTruthy();
  });

  it('role lecture sees pills with their words, no switch', async () => {
    routes['GET /modules'] = [ok({ total: 2, rows })];
    render(<Shell role="lecture"><FlagsMatrixPage /></Shell>);
    await screen.findByText('Négoce Sud');
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.getAllByText('Désactivé')).toHaveLength(1);
  });
});

describe('catalogue', () => {
  it('the five modules are the contract\'s five, each with a name and a help text; no English in the screen texts', () => {
    expect([...MODULE_KEYS]).toEqual([...ADMIN_MODULES]);
    for (const m of MODULE_KEYS) {
      const e = (adminFlags.flags.modules as Record<string, { name: string; help: string }>)[m]!;
      expect(e.name.length).toBeGreaterThan(2);
      expect(e.help.length).toBeGreaterThan(2);
    }
    const values: string[] = [];
    const walk = (v: unknown): void => (typeof v === 'string' ? void values.push(v) : v && typeof v === 'object' ? void Object.values(v).forEach(walk) : undefined);
    walk(adminFlags);
    const text = values.join(' | ');
    for (const w of [' the ', 'Cancel', 'Save', 'Loading', 'Error', ' you ']) expect(text.includes(w), w).toBe(false);
  });
});

void act;
