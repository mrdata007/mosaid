// Admin dashboard web entry (plan slice A3): login, forced passphrase change, step-up retry with the same
// clientEventId, role lecture sees no write button, logout, lost session -> login. The server is a fake fetch.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminApp } from '../AdminApp';
import { AdminFailure, createAdminApi } from '../api';
import { adminI18n } from '../i18n';
import { AdminSessionProvider } from '../session';

type Answer = { status: number; body?: unknown };
type Handler = Answer | ((body: unknown) => Answer);

interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
  credentials: RequestCredentials | undefined;
}

const ME = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const PASS = 'correct horse battery staple';
const CODE = '123456';

const session = (role: 'lecture' | 'exploitation' | 'admin', mustChangePassword = false): Answer => ({
  status: 200,
  body: {
    staffId: ME,
    login: 'ali',
    displayName: 'Ali',
    role,
    mustChangePassword,
    stepUpFresh: false,
    expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString(),
  },
});
const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const OK: Answer = { status: 200, body: { ok: true } };

const staffRow = (id: string, login: string, displayName: string) => ({
  id,
  login,
  displayName,
  role: 'exploitation',
  active: true,
  locked: false,
  mustChangePassword: false,
  createdAt: '2026-11-01T10:00:00.000Z',
  lastLoginAt: null,
});
const STAFF: Answer = { status: 200, body: { rows: [staffRow(ME, 'ali', 'Ali'), staffRow(OTHER, 'samir', 'Samir')] } };

/** A fake server: per "METHOD /path" a queue of answers (the last one repeats). */
function fakeServer(routes: Record<string, Handler[]>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.replace(/^\/admin\/v1/, '').split('?')[0] ?? '';
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ method, path, body, headers: { ...(init?.headers as Record<string, string>) }, credentials: init?.credentials });
    const q = routes[`${method} ${path}`];
    if (!q || q.length === 0) return response(fail(404, 'not_found'));
    const h = q.length > 1 ? q.shift()! : q[0]!;
    return response(typeof h === 'function' ? h(body) : h);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

function response(a: Answer): Response {
  const text = a.body === undefined ? '' : JSON.stringify(a.body);
  return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text } as unknown as Response;
}

let ids = 0;
const newId = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

function setup(routes: Record<string, Handler[]>, path = '/entreprises') {
  const server = fakeServer(routes);
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={adminI18n}>
      <MemoryRouter initialEntries={[path]}>
        <AdminSessionProvider apiOptions={{ fetch: server.fetch, newId }}>
          <AdminApp />
        </AdminSessionProvider>
      </MemoryRouter>
    </I18nextProvider>,
  );
  return { ...server, user };
}

async function typeLogin(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Identifiant'), 'ali');
  await user.type(screen.getByLabelText('Phrase secrète'), PASS);
  await user.type(screen.getByLabelText(/application d'authentification/), CODE);
  await user.click(screen.getByRole('button', { name: 'Se connecter' }));
}

beforeEach(() => {
  ids = 0;
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  // nothing typed is kept by the page
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(PASS);
  expect(localStorage.length + sessionStorage.length).toBe(0);
});

describe('admin login', () => {
  it('ok: login + passphrase + code in one request, then the shell; every call carries the admin header and the cookie', async () => {
    const { user, calls } = setup({
      'GET /session': [fail(401, 'no_session'), session('admin')],
      'POST /login': [{ status: 200, body: { mustChangePassword: false, expiresInSeconds: 28800 } }],
    });
    await typeLogin(user);
    expect(await screen.findByRole('link', { name: 'Journal' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Équipe' })).toBeInTheDocument();
    expect(screen.getByText('Bientôt disponible')).toBeInTheDocument();

    const login = calls.find((c) => c.method === 'POST' && c.path === '/login');
    expect(login?.body).toEqual({ login: 'ali', password: PASS, code: CODE });
    for (const c of calls) {
      expect(c.headers['X-Mosaid-Admin']).toBe('1');
      expect(c.credentials).toBe('same-origin');
    }
    expect(login?.headers['Content-Type']).toBe('application/json');
  });

  it('bad_credentials: one sentence, passphrase and code cleared, still on the login page', async () => {
    const { user } = setup({ 'GET /session': [fail(401, 'no_session')], 'POST /login': [fail(401, 'bad_credentials')] });
    await typeLogin(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Identifiant, phrase secrète ou code incorrect.');
    expect(screen.getByLabelText('Phrase secrète')).toHaveValue('');
    expect(screen.getByLabelText(/application d'authentification/)).toHaveValue('');
    expect(screen.getByLabelText('Identifiant')).toHaveValue('ali');
    expect(screen.queryByRole('link', { name: 'Journal' })).toBeNull();
  });

  it('forced passphrase change at first login, then the shell', async () => {
    const NEXT = 'a much longer new passphrase';
    const { user, calls } = setup({
      'GET /session': [fail(401, 'no_session'), session('admin', true), session('admin')],
      'POST /login': [{ status: 200, body: { mustChangePassword: true, expiresInSeconds: 28800 } }],
      'POST /password': [OK],
    });
    await typeLogin(user);
    expect(await screen.findByText('Choisissez une nouvelle phrase secrète')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Journal' })).toBeNull();

    await user.type(screen.getByLabelText('Phrase secrète actuelle'), PASS);
    await user.type(screen.getByLabelText('Nouvelle phrase secrète'), 'too short');
    await user.type(screen.getByLabelText('Nouvelle phrase secrète, encore une fois'), 'too short');
    await user.type(screen.getByLabelText(/application d'authentification/), CODE);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('au moins 14 caractères');
    expect(calls.some((c) => c.path === '/password')).toBe(false);

    await user.clear(screen.getByLabelText('Nouvelle phrase secrète'));
    await user.clear(screen.getByLabelText('Nouvelle phrase secrète, encore une fois'));
    await user.type(screen.getByLabelText('Nouvelle phrase secrète'), NEXT);
    await user.type(screen.getByLabelText('Nouvelle phrase secrète, encore une fois'), NEXT);
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByRole('link', { name: 'Journal' })).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/password')?.body).toEqual({ current: PASS, next: NEXT, code: CODE });
  });

  it('a session the server ended (idle, 8 h, another login) -> back to the login page, said so', async () => {
    const { user } = setup({ 'GET /session': [session('admin')], 'GET /audit': [fail(401, 'no_session')] }, '/equipe');
    await user.click(await screen.findByRole('link', { name: 'Journal' }));
    expect(await screen.findByText('Votre session a expiré. Reconnectez-vous.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Se connecter' })).toBeInTheDocument();
  });

  it('30 minutes without a call -> logout sent, back to the login page', async () => {
    const server = fakeServer({ 'GET /session': [session('admin')], 'POST /logout': [OK] });
    render(
      <I18nextProvider i18n={adminI18n}>
        <MemoryRouter initialEntries={['/entreprises']}>
          <AdminSessionProvider apiOptions={{ fetch: server.fetch, newId }} idleMs={50}>
            <AdminApp />
          </AdminSessionProvider>
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(await screen.findByText('Votre session a expiré. Reconnectez-vous.')).toBeInTheDocument();
    await waitFor(() => expect(server.calls.some((c) => c.method === 'POST' && c.path === '/logout')).toBe(true));
  });
});

describe('admin shell', () => {
  it('logout: POST /logout, back to the login page', async () => {
    const { user, calls } = setup({ 'GET /session': [session('exploitation')], 'POST /logout': [OK] });
    await user.click(await screen.findByRole('button', { name: 'Ali' }));
    await user.click(screen.getByRole('menuitem', { name: 'Se déconnecter' }));
    expect(await screen.findByRole('button', { name: 'Se connecter' })).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/logout')).toHaveLength(1);
    // a chosen logout is not an expired session
    expect(screen.queryByText('Votre session a expiré. Reconnectez-vous.')).toBeNull();
  });

  it('role lecture: no write button, "Lecture seule" in the navbar', async () => {
    setup({ 'GET /session': [session('lecture')], 'GET /staff': [STAFF] }, '/equipe');
    expect(await screen.findByText('samir')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Désactiver' })).toBeNull();
    expect(screen.getByText('Lecture seule')).toBeInTheDocument();
  });

  it('role admin: the write button is there (not on its own row); no "Lecture seule"', async () => {
    setup({ 'GET /session': [session('admin')], 'GET /staff': [STAFF] }, '/equipe');
    expect(await screen.findByText('samir')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Désactiver' })).toHaveLength(1);
    expect(screen.queryByText('Lecture seule')).toBeNull();
  });

  it('Journal lists the audit rows (GET /audit page 1)', async () => {
    const row = {
      id: '1',
      at: '2026-11-20T10:00:00.000Z',
      actor: 'staff',
      staffId: ME,
      staffLogin: 'ali',
      action: 'staff.disable',
      companyId: null,
      target: OTHER,
      reason: 'Départ de la personne',
      before: null,
      after: null,
      clientEventId: null,
      ip: null,
      result: 'ok',
    };
    const { calls } = setup({ 'GET /session': [session('lecture')], 'GET /audit': [{ status: 200, body: { rows: [row], total: 1 } }] }, '/journal');
    expect(await screen.findByText('staff.disable')).toBeInTheDocument();
    expect(screen.getByText('Départ de la personne')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'GET' && c.path === '/audit')).toBe(true);
  });
});

describe('admin writes', () => {
  it('step_up_required -> code dialog (single) -> retried ONCE with the same clientEventId and reason', async () => {
    const REASON = 'Samir a quitté Mosaid';
    const { user, calls } = setup(
      {
        'GET /session': [session('admin')],
        'GET /staff': [STAFF],
        [`POST /staff/${OTHER}/disable`]: [fail(403, 'step_up_required'), { status: 200, body: { data: { ok: true } } }],
        'POST /step-up': [OK],
      },
      '/equipe',
    );
    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    const dialog = screen.getByRole('dialog', { name: 'Désactiver Samir' });
    const confirm = within(dialog).getByRole('button', { name: 'Continuer' });
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), 'court');
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Motif (noté au journal)'), ' — ' + REASON);
    await user.click(confirm);

    const step = await screen.findByRole('dialog', { name: 'Code pour cette action' });
    await user.type(within(step).getByLabelText('Code (6 chiffres)'), CODE);
    await user.click(within(step).getByRole('button', { name: 'Valider' }));

    expect(await screen.findByText('Samir est désactivé.')).toBeInTheDocument();
    const writes = calls.filter((c) => c.path === `/staff/${OTHER}/disable`);
    expect(writes).toHaveLength(2);
    expect(writes[0]?.body).toEqual(writes[1]?.body);
    expect(writes[0]?.body).toEqual({ clientEventId: '00000000-0000-4000-8000-000000000001', reason: `court — ${REASON}` });
    expect(calls.find((c) => c.path === '/step-up')?.body).toEqual({ code: CODE, single: true });
    // the step-up comes between the two tries
    const order = calls.map((c) => c.path).filter((p) => p !== '/session' && p !== '/staff');
    expect(order).toEqual([`/staff/${OTHER}/disable`, '/step-up', `/staff/${OTHER}/disable`]);
  });

  it('a wrong code keeps the dialog open; cancel -> nothing retried, said in plain words', async () => {
    const { user, calls } = setup(
      {
        'GET /session': [session('admin')],
        'GET /staff': [STAFF],
        [`POST /staff/${OTHER}/disable`]: [fail(403, 'step_up_required')],
        'POST /step-up': [fail(401, 'bad_credentials')],
      },
      '/equipe',
    );
    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    await user.type(screen.getByLabelText('Motif (noté au journal)'), 'Départ de la personne');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    const step = await screen.findByRole('dialog', { name: 'Code pour cette action' });
    await user.type(within(step).getByLabelText('Code (6 chiffres)'), CODE);
    await user.click(within(step).getByRole('button', { name: 'Valider' }));
    expect(await within(step).findByRole('alert')).toHaveTextContent('Code incorrect');
    await user.click(within(step).getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByText("Code annulé. Rien n'a été modifié.")).toBeInTheDocument();
    expect(calls.filter((c) => c.path === `/staff/${OTHER}/disable`)).toHaveLength(1);
  });
});

describe('admin api client', () => {
  const hooks = () => ({ stepUp: vi.fn(async () => true), onNoSession: vi.fn(), onPasswordChangeRequired: vi.fn() });

  it('normal step-up for a normal write; a second step_up_required is not retried again', async () => {
    const server = fakeServer({ 'POST /x': [fail(403, 'step_up_required')] });
    const h = hooks();
    const api = createAdminApi(h, { fetch: server.fetch, newId });
    const err = await api.write('/x', { a: 1 }, { reason: '  Une raison assez longue  ' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdminFailure);
    expect((err as AdminFailure).code).toBe('step_up_required');
    expect(h.stepUp).toHaveBeenCalledTimes(1);
    expect(h.stepUp).toHaveBeenCalledWith(false);
    expect(server.calls).toHaveLength(2);
    expect(server.calls[0]?.body).toEqual({ a: 1, clientEventId: '00000000-0000-4000-8000-000000000001', reason: 'Une raison assez longue' });
  });

  it('maps { code } answers, a network failure and an unknown code', async () => {
    const h = hooks();
    const api = createAdminApi(h, { fetch: fakeServer({ 'GET /a': [fail(403, 'forbidden_role')], 'GET /b': [fail(500, 'something_else')], 'GET /c': [fail(403, 'password_change_required')] }).fetch });
    await expect(api.get('/a')).rejects.toMatchObject({ status: 403, code: 'forbidden_role' });
    await expect(api.get('/b')).rejects.toMatchObject({ status: 500, code: 'unknown_code' });
    await expect(api.get('/c')).rejects.toMatchObject({ code: 'password_change_required' });
    expect(h.onPasswordChangeRequired).toHaveBeenCalledTimes(1);
    const down = createAdminApi(h, { fetch: (async () => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch });
    await expect(down.get('/a')).rejects.toMatchObject({ status: 0, code: 'network' });
    expect(h.onNoSession).not.toHaveBeenCalled();
  });

  it('no_session on a data call -> onNoSession; on /session or /login -> not (an answer, not a lost session)', async () => {
    const h = hooks();
    const api = createAdminApi(h, { fetch: fakeServer({ 'GET /session': [fail(401, 'no_session')], 'GET /staff': [fail(401, 'no_session')] }).fetch });
    await expect(api.get('/session')).rejects.toMatchObject({ code: 'no_session' });
    expect(h.onNoSession).not.toHaveBeenCalled();
    await act(async () => {
      await expect(api.get('/staff')).rejects.toMatchObject({ code: 'no_session' });
    });
    expect(h.onNoSession).toHaveBeenCalledTimes(1);
  });
});
