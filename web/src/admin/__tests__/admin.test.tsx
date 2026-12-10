// Admin dashboard web entry (plan slice A3, D1-bis): login with e-mail + password, forced password change
// (12-128 characters), a write = a reason only (no code, no step-up), role lecture sees no write button,
// logout, lost session -> login. The server is a fake fetch.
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
const EMAIL = 'ali@mosaid.ma';

const session = (role: 'lecture' | 'exploitation' | 'admin', mustChangePassword = false): Answer => ({
  status: 200,
  body: {
    staffId: ME,
    email: EMAIL,
    displayName: 'Ali',
    role,
    mustChangePassword,
    expiresAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
  },
});
const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const OK: Answer = { status: 200, body: { ok: true } };

const staffRow = (id: string, email: string, displayName: string) => ({
  id,
  email,
  displayName,
  role: 'exploitation',
  active: true,
  locked: false,
  mustChangePassword: false,
  createdAt: '2026-11-01T10:00:00.000Z',
  lastLoginAt: null,
});
const STAFF: Answer = { status: 200, body: { rows: [staffRow(ME, EMAIL, 'Ali'), staffRow(OTHER, 'samir@mosaid.ma', 'Samir')] } };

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
  await user.type(await screen.findByLabelText('Adresse e-mail'), EMAIL);
  await user.type(screen.getByLabelText('Mot de passe'), PASS);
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
  it('ok: e-mail + password in one request (no code field), then the shell; every call carries the admin header and the cookie', async () => {
    const { user, calls } = setup({
      'GET /session': [fail(401, 'no_session'), session('admin')],
      'POST /login': [{ status: 200, body: { mustChangePassword: false, expiresInSeconds: 604800 } }],
    });
    expect(await screen.findByLabelText('Adresse e-mail')).toBeInTheDocument();
    expect(screen.queryByLabelText(/code/i)).toBeNull();
    await typeLogin(user);
    expect(await screen.findByRole('link', { name: 'Aperçu' })).toBeInTheDocument();
    // the rarer screens sit behind the « Plus » menu button (closed: not in the page; open: reachable)
    expect(screen.queryByRole('link', { name: 'Équipe' })).toBeNull();
    const more = screen.getByRole('button', { name: 'Plus' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Journal' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Équipe' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(await screen.findByRole('searchbox', { name: 'Rechercher une entreprise…' })).toBeInTheDocument();

    const login = calls.find((c) => c.method === 'POST' && c.path === '/login');
    expect(login?.body).toEqual({ email: EMAIL, password: PASS });
    for (const c of calls) {
      expect(c.headers['X-Mosaid-Admin']).toBe('1');
      expect(c.credentials).toBe('same-origin');
    }
    expect(login?.headers['Content-Type']).toBe('application/json');
  });

  it('bad_credentials: one sentence, password cleared, still on the login page; rate_limited and busy said in plain words', async () => {
    const { user } = setup({ 'GET /session': [fail(401, 'no_session')], 'POST /login': [fail(401, 'bad_credentials'), fail(429, 'rate_limited'), fail(503, 'busy')] });
    await typeLogin(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou mot de passe incorrect.');
    expect(screen.getByLabelText('Mot de passe')).toHaveValue('');
    expect(screen.getByLabelText('Adresse e-mail')).toHaveValue(EMAIL);
    await user.type(screen.getByLabelText('Mot de passe'), PASS);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText(/Trop d'essais/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Mot de passe'), PASS);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText(/Le serveur est occupé/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Aperçu' })).toBeNull();
  });

  it('forced password change after a temporary password: 12 to 128 characters, then the shell', async () => {
    const NEXT = 'douze-car-ok';
    const { user, calls } = setup({
      'GET /session': [fail(401, 'no_session'), session('admin', true), session('admin')],
      'POST /login': [{ status: 200, body: { mustChangePassword: true, expiresInSeconds: 604800 } }],
      'POST /password': [OK],
    });
    await typeLogin(user);
    expect(await screen.findByText('Choisissez un nouveau mot de passe')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Aperçu' })).toBeNull();
    expect(screen.queryByLabelText(/code/i)).toBeNull();

    const typeNew = async (v: string) => {
      await user.clear(screen.getByLabelText('Nouveau mot de passe'));
      await user.clear(screen.getByLabelText('Nouveau mot de passe, encore une fois'));
      await user.type(screen.getByLabelText('Nouveau mot de passe'), v);
      await user.type(screen.getByLabelText('Nouveau mot de passe, encore une fois'), v);
      await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    };
    await user.type(screen.getByLabelText('Mot de passe actuel'), PASS);
    await typeNew('onze-car-ok');
    expect(await screen.findByRole('alert')).toHaveTextContent('au moins 12 caractères');
    await typeNew('x'.repeat(129));
    expect(await screen.findByRole('alert')).toHaveTextContent('au plus 128 caractères');
    await typeNew(PASS);
    expect(await screen.findByRole('alert')).toHaveTextContent("différent de l'actuel");
    expect(calls.some((c) => c.path === '/password')).toBe(false);

    await typeNew(NEXT);
    expect(await screen.findByRole('link', { name: 'Aperçu' })).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/password')?.body).toEqual({ current: PASS, next: NEXT });
  });

  it('a session the server ended (idle 12 h, 7 days, another login) -> back to the login page, said so', async () => {
    const { user } = setup({ 'GET /session': [session('admin')], 'GET /audit': [fail(401, 'no_session')] }, '/equipe');
    await user.click(await screen.findByRole('button', { name: 'Plus' }));
    await user.click(screen.getByRole('menuitem', { name: 'Journal' }));
    expect(await screen.findByText('Votre session a expiré. Reconnectez-vous.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Se connecter' })).toBeInTheDocument();
  });

  it('the idle time without a call -> logout sent, back to the login page', async () => {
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
    expect(await screen.findByText('samir@mosaid.ma')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Désactiver' })).toBeNull();
    expect(screen.getByText('Lecture seule')).toBeInTheDocument();
  });

  it('role admin: the write button is there (not on its own row); no "Lecture seule"', async () => {
    setup({ 'GET /session': [session('admin')], 'GET /staff': [STAFF] }, '/equipe');
    expect(await screen.findByText('samir@mosaid.ma')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Désactiver' })).toHaveLength(1);
    expect(screen.queryByText('Lecture seule')).toBeNull();
  });

  it('Journal lists the audit rows (GET /audit page 1)', async () => {
    const row = {
      id: '1',
      at: '2026-11-20T10:00:00.000Z',
      actor: 'staff',
      staffId: ME,
      staffEmail: EMAIL,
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
    expect(await screen.findByText('Membre de l’équipe désactivé')).toBeInTheDocument();
    expect(screen.queryByText('staff.disable')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Journal' })).toBeInTheDocument();
    expect(screen.getByText('Départ de la personne')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'GET' && c.path === '/audit')).toBe(true);
  });
});

describe('admin writes', () => {
  it('reason dialog only (no code): one write with a clientEventId and the reason, then the toast', async () => {
    const REASON = 'Samir a quitté Mosaid';
    const { user, calls } = setup(
      {
        'GET /session': [session('admin')],
        'GET /staff': [STAFF],
        [`POST /staff/${OTHER}/disable`]: [{ status: 200, body: { data: { ok: true } } }],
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

    expect(await screen.findByText('Samir est désactivé.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    const writes = calls.filter((c) => c.path === `/staff/${OTHER}/disable`);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toEqual({ clientEventId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/), reason: `court — ${REASON}` });
    expect(calls.some((c) => c.path === '/step-up')).toBe(false);
  });

  it('a refused write is said in plain words and not sent again', async () => {
    const { user, calls } = setup(
      {
        'GET /session': [session('admin')],
        'GET /staff': [STAFF],
        [`POST /staff/${OTHER}/disable`]: [fail(403, 'forbidden_role')],
      },
      '/equipe',
    );
    await user.click(await screen.findByRole('button', { name: 'Désactiver' }));
    await user.type(screen.getByLabelText('Motif (noté au journal)'), 'Départ de la personne');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Votre rôle ne permet pas cette action.')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === `/staff/${OTHER}/disable`)).toHaveLength(1);
  });
});

describe('admin api client', () => {
  const hooks = () => ({ onNoSession: vi.fn(), onPasswordChangeRequired: vi.fn() });

  it('a write is one request: body + clientEventId + trimmed reason; a refusal is thrown, never retried', async () => {
    const server = fakeServer({ 'POST /x': [fail(400, 'invalid_event')] });
    const h = hooks();
    const api = createAdminApi(h, { fetch: server.fetch, newId });
    const err = await api.write('/x', { a: 1 }, { reason: '  Une raison assez longue  ' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdminFailure);
    expect((err as AdminFailure).code).toBe('invalid_event');
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]?.body).toEqual({ a: 1, clientEventId: '00000000-0000-4000-8000-000000000001', reason: 'Une raison assez longue' });
  });

  it('busy (503) is a known code; step_up_required no longer is', async () => {
    const api = createAdminApi(hooks(), { fetch: fakeServer({ 'GET /a': [fail(503, 'busy')], 'GET /b': [fail(403, 'step_up_required')] }).fetch });
    await expect(api.get('/a')).rejects.toMatchObject({ status: 503, code: 'busy' });
    await expect(api.get('/b')).rejects.toMatchObject({ status: 403, code: 'unknown_code' });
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
