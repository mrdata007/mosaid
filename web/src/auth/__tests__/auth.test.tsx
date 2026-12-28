import { devicesRevoke, mePermissions } from '@erp/contract';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { createQueryClient } from '../../api/query';
import { failure, fixture, fixtureTransport, type Answer, type RouteFixtures, type FixtureEntry } from '../../api/transport';
import { DEMO_PERMISSIONS } from '../../apps/fixtures';
import '../../i18n';
import { compose } from '../../views/form/__tests__/ime';
import { SessionGate } from '../SessionGate';
import { useSession } from '../session';

const CODE = 'A'.repeat(20) + 'b'.repeat(20) + '_-9'; // 43 characters, the link code shape
const PIN = '482913';
const ok: Answer = { status: 200, body: { ok: true } };
const session = (state: string, displayName?: string): Answer => ({ status: 200, body: displayName ? { state, displayName } : { state } });
const fail = (status: number, code: string): Answer => ({ status, body: { code } });

const DEVICE = '00000000-0000-4000-8000-000000000003';

function SignedInApp() {
  const s = useSession();
  const [result, setResult] = useState('');
  return (
    <div>
      <p>{'signed-in-app'}</p>
      <button type="button" onClick={() => void s.client.callOp(devicesRevoke, { deviceId: DEVICE }).then(() => setResult('revoked'), (e: Error) => setResult(e.message))}>
        {'revoke'}
      </button>
      <button type="button" onClick={() => void s.client.callOp(mePermissions, {}).catch(() => undefined)}>
        {'load'}
      </button>
      <button type="button" onClick={() => void s.logout()}>
        {'logout'}
      </button>
      <output>{result}</output>
    </div>
  );
}

function setup(routes: RouteFixtures, ops: FixtureEntry[] = []) {
  const transport = fixtureTransport(ops, routes);
  const queryClient = createQueryClient();
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <SignedInApp />
    </SessionGate>,
  );
  return { transport, queryClient, user };
}

async function typePin(user: ReturnType<typeof userEvent.setup>, label: RegExp, pin: string) {
  await user.type(screen.getByLabelText(label), pin);
}

const logSpies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) logSpies.push(vi.spyOn(console, m));
});

afterEach(() => {
  // The PIN never reaches the URL, browser storage or a log line.
  expect(window.location.href).not.toContain(PIN);
  expect(JSON.stringify({ ...localStorage })).not.toContain(PIN);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain(PIN);
  expect(localStorage.length + sessionStorage.length).toBe(0);
  for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(PIN);
  logSpies.splice(0).forEach((s) => s.mockRestore());
});

describe('session states', () => {
  it('no_device -> "ask your admin for a link"', async () => {
    setup({ 'GET /v1/web/session': session('no_device') });
    expect(await screen.findByRole('heading', { name: "Connexion à Mosaid" })).toBeInTheDocument();
  });

  it('signed_in -> the app', async () => {
    setup({ 'GET /v1/web/session': session('signed_in', 'Samir') });
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
  });

  it('offline when asking the session -> error with retry', async () => {
    let n = 0;
    const { user } = setup({
      'GET /v1/web/session': () => {
        n += 1;
        if (n === 1) throw new TypeError('Failed to fetch');
        return session('signed_out');
      },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Pas de connexion au serveur');
    await user.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
  });
});

describe('typed 12-digit enrolment code (#372)', () => {
  const noDeviceApp = (pwa: string): Answer => ({ status: 200, body: { state: 'no_device', pwa } });
  const shortCalls = (t: { calls: { name: string; input?: unknown }[] }) => t.calls.filter((c) => c.name === 'POST /v1/web/enrol/short');
  // the code is a second way in, closed until the person asks for it
  const openCode = async (user: { click: (el: Element) => Promise<void> }) => {
    await user.click(await screen.findByRole('button', { name: 'J’ai un code à 12 chiffres' }));
    return screen.getByLabelText('Code à 12 chiffres');
  };

  it('closed by default: one choice opens the form in place with the cursor in the field, and closes it again', async () => {
    const { user } = setup({ 'GET /v1/web/session': noDeviceApp('on') });
    const toggle = await screen.findByRole('button', { name: 'J’ai un code à 12 chiffres' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('Code à 12 chiffres')).toBeNull();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleName('Fermer');
    expect(screen.getByLabelText('Code à 12 chiffres')).toHaveFocus();
    await user.click(toggle);
    expect(screen.queryByLabelText('Code à 12 chiffres')).toBeNull();
    // the password form stays the main way in
    expect(screen.getByLabelText('Identifiant')).toBeInTheDocument();
  });

  it('shown when the installable app is on; Western digits with spaces are sent as 12 digits, then the PIN is chosen', async () => {
    const { transport, user } = setup({ 'GET /v1/web/session': noDeviceApp('on'), 'POST /v1/web/enrol/short': { status: 200, body: { needsPin: true } } });
    const field = await openCode(user);
    const submit = screen.getByRole('button', { name: 'Valider le code' });
    expect(submit).toBeDisabled();
    await user.type(field, '1234 5678 9012');
    await user.click(submit);
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
    expect(shortCalls(transport)[0]!.input).toEqual({ code: '123456789012' });
  });

  it('the typed value is not rewritten while typing; fewer than 12 digits cannot be sent', async () => {
    const { transport, user } = setup({ 'GET /v1/web/session': noDeviceApp('on'), 'POST /v1/web/enrol/short': { status: 200, body: { needsPin: true } } });
    const field = (await openCode(user)) as HTMLInputElement;
    await user.type(field, '1234-5678');
    expect(field.value).toBe('1234-5678');
    expect(screen.getByRole('button', { name: 'Valider le code' })).toBeDisabled();
    await user.type(field, '-9012');
    expect(field.value).toBe('1234-5678-9012');
    await user.click(screen.getByRole('button', { name: 'Valider le code' }));
    await waitFor(() => expect(shortCalls(transport)).toHaveLength(1));
    expect(shortCalls(transport)[0]!.input).toEqual({ code: '123456789012' });
  });

  it('a refused code says so and the field is emptied (nothing kept)', async () => {
    const { user } = setup({ 'GET /v1/web/session': noDeviceApp('on'), 'POST /v1/web/enrol/short': fail(401, 'invalid_code') });
    const field = (await openCode(user)) as HTMLInputElement;
    await user.type(field, '123456789012');
    await user.click(screen.getByRole('button', { name: 'Valider le code' }));
    expect(await screen.findByText(/Ce code n'est pas valable/)).toBeInTheDocument();
    expect(field.value).toBe('');
  });

  it('the server pause (too many wrong codes) is explained', async () => {
    const { user } = setup({ 'GET /v1/web/session': noDeviceApp('on'), 'POST /v1/web/enrol/short': fail(429, 'short_code_paused') });
    await user.type(await openCode(user), '123456789012');
    await user.click(screen.getByRole('button', { name: 'Valider le code' }));
    expect(await screen.findByText(/en pause quelques minutes/)).toBeInTheDocument();
  });

  it('not offered when the installable app is off', async () => {
    setup({ 'GET /v1/web/session': noDeviceApp('off') });
    expect(await screen.findByRole('heading', { name: 'Connexion à Mosaid' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Code à 12 chiffres')).toBeNull();
  });
});

describe('enrol (link #c=)', () => {
  it('reads the code, wipes it from the address bar, posts it once, then asks for a PIN', async () => {
    window.history.replaceState(null, '', `/enrol#c=${CODE}`);
    const { transport } = setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/enrol': { status: 200, body: { needsPin: true } } });
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/');
    expect(transport.calls).toEqual([
      { name: 'GET /v1/web/session', input: undefined },
      { name: 'POST /v1/web/enrol', input: { code: CODE } },
    ]);
  });

  it('invalid_code -> "link used or expired"', async () => {
    window.history.replaceState(null, '', `/enrol#c=${CODE}`);
    setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/enrol': fail(401, 'invalid_code') });
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce lien a déjà servi ou a expiré');
  });

  it('a malformed code is not sent', async () => {
    window.history.replaceState(null, '', '/enrol#c=short');
    const { transport } = setup({});
    expect(await screen.findByRole('alert')).toHaveTextContent('Ce lien a déjà servi ou a expiré');
    expect(transport.calls).toEqual([]);
    expect(window.location.hash).toBe('');
  });

  it('browser already set up as someone -> asks before replacing; Remplacer posts the code', async () => {
    window.history.replaceState(null, '', '/enrol#c=' + CODE);
    const { user, transport } = setup({
      'GET /v1/web/session': session('signed_out', 'Karim'),
      'POST /v1/web/enrol': { status: 200, body: { needsPin: true } },
    });
    expect(await screen.findByRole('heading', { name: 'Ce navigateur est déjà enregistré' })).toBeInTheDocument();
    expect(screen.getByText(/Il est enregistré pour Karim/)).toBeInTheDocument();
    expect(transport.calls.map((c) => c.name)).toEqual(['GET /v1/web/session']);
    expect(window.location.hash).toBe('');
    await user.click(screen.getByRole('button', { name: 'Remplacer' }));
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
    expect(transport.calls.map((c) => c.name)).toEqual(['GET /v1/web/session', 'POST /v1/web/enrol']);
  });

  it('already set up -> Garder tel quel: the code is not used, normal login', async () => {
    window.history.replaceState(null, '', '/enrol#c=' + CODE);
    const { user, transport } = setup({ 'GET /v1/web/session': session('signed_out', 'Karim') });
    await screen.findByRole('heading', { name: 'Ce navigateur est déjà enregistré' });
    await user.click(screen.getByRole('button', { name: 'Ne rien changer' }));
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
    expect(transport.calls.map((c) => c.name)).not.toContain('POST /v1/web/enrol');
  });

  it('rate_limited and offline have their message', async () => {
    window.history.replaceState(null, '', `/enrol#c=${CODE}`);
    setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/enrol': fail(429, 'rate_limited') });
    expect(await screen.findByRole('alert')).toHaveTextContent("Trop d'essais. Attendez une minute");
  });
});

describe('choose PIN', () => {
  it('twice the same -> PIN saved, signed in', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('needs_pin'), session('signed_in', 'Samir')],
      'POST /v1/web/pin': ok,
      'POST /v1/web/login': { status: 200, body: { expiresInSeconds: 43200 } },
    });
    await screen.findByRole('heading', { name: 'Choisissez votre code PIN' });
    await typePin(user, /^Code PIN/, PIN);
    await typePin(user, /encore une fois/, PIN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le code PIN' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    // 1130: once signed in, the documents gate asks terms.pending before the app opens (this server has none: 404)
    expect(transport.calls.map((c) => c.name)).toEqual(['GET /v1/web/session', 'POST /v1/web/pin', 'POST /v1/web/login', 'GET /v1/web/session', 'terms.pending']);
  });

  it('two different PINs -> said so, nothing sent', async () => {
    const { user, transport } = setup({ 'GET /v1/web/session': session('needs_pin') });
    await screen.findByRole('heading', { name: 'Choisissez votre code PIN' });
    await typePin(user, /^Code PIN/, PIN);
    await typePin(user, /encore une fois/, '111222');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le code PIN' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Les deux codes PIN ne correspondent pas');
    expect(transport.calls.map((c) => c.name)).toEqual(['GET /v1/web/session']);
  });

  it('weak_pin -> "too easy to guess"', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('needs_pin'), 'POST /v1/web/pin': fail(400, 'weak_pin') });
    await screen.findByRole('heading', { name: 'Choisissez votre code PIN' });
    await typePin(user, /^Code PIN/, '123456');
    await typePin(user, /encore une fois/, '123456');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le code PIN' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('trop facile à deviner');
  });
});

describe('login', () => {
  it('#366: a PIN entered through an IME composition (pre-edit text, then commit) is not doubled and signs in', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('signed_out', 'Samir'), session('signed_in', 'Samir')],
      'POST /v1/web/login': { status: 200, body: { expiresInSeconds: 43200 } },
    });
    await screen.findByText('Bonjour Samir');
    const field = screen.getByLabelText(/^Code PIN/);
    compose(field, [PIN.slice(0, 2), PIN.slice(0, 4), PIN]);
    expect(field).toHaveValue(PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/login')?.input).toEqual({ pin: PIN });
  });

  it('shows the name, the PIN field only accepts 6 digits, then signs in', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('signed_out', 'Samir'), session('signed_in', 'Samir')],
      'POST /v1/web/login': { status: 200, body: { expiresInSeconds: 43200 } },
    });
    expect(await screen.findByText('Bonjour Samir')).toBeInTheDocument();
    const field = screen.getByLabelText(/^Code PIN/);
    expect(field).toHaveAttribute('type', 'password');
    expect(field).not.toHaveAttribute('name');
    await user.type(field, '48a2-9139999');
    expect(field).toHaveValue(PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/login')?.input).toEqual({ pin: PIN });
  });

  it('invalid_login -> "wrong PIN", field emptied', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('signed_out'), 'POST /v1/web/login': fail(401, 'invalid_login') });
    await screen.findByRole('heading', { name: 'Connexion' });
    await typePin(user, /^Code PIN/, PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Code PIN incorrect');
    expect(screen.getByLabelText(/^Code PIN/)).toHaveValue('');
  });

  it('5 wrong PINs in a row -> locked, "ask your admin"', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('signed_out'), 'POST /v1/web/login': fail(401, 'invalid_login') });
    await screen.findByRole('heading', { name: 'Connexion' });
    for (let i = 0; i < 5; i++) {
      await typePin(user, /^Code PIN/, PIN);
      await user.click(screen.getByRole('button', { name: 'Se connecter' }));
      if (i < 4) await screen.findByText('Code PIN incorrect. Réessayez.');
    }
    expect(await screen.findByRole('heading', { name: "Trop d'essais" })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Réessayez dans 15 minutes');
  });

  it('new_pin_required -> choose a new PIN', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('signed_out'), 'POST /v1/web/login': fail(401, 'new_pin_required') });
    await screen.findByRole('heading', { name: 'Connexion' });
    await typePin(user, /^Code PIN/, PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
  });

  it('rate_limited -> "wait a minute"', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('signed_out'), 'POST /v1/web/login': fail(429, 'rate_limited') });
    await screen.findByRole('heading', { name: 'Connexion' });
    await typePin(user, /^Code PIN/, PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Attendez une minute');
  });

  it('offline -> "no connection"', async () => {
    const { user } = setup({
      'GET /v1/web/session': session('signed_out'),
      'POST /v1/web/login': () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await screen.findByRole('heading', { name: 'Connexion' });
    await typePin(user, /^Code PIN/, PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pas de connexion au serveur');
  });
});

describe('signed in', () => {
  it('an op answering 401 no_session -> "session expired" -> login', async () => {
    // "Se reconnecter" reads the session again (0155: a shared device goes back to its faces); expired -> signed_out
    const { user } = setup({ 'GET /v1/web/session': [session('signed_in', 'Samir'), session('signed_out', 'Samir')] }, [failure(mePermissions, 401, 'no_session')]);
    await screen.findByText('signed-in-app');
    await user.click(screen.getByRole('button', { name: 'load' }));
    expect(await screen.findByRole('heading', { name: 'Session expirée' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Se reconnecter' }));
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
  });

  it('step-up: pin_required opens the dialog; the PIN confirms; the op is retried once', async () => {
    const { user, transport } = setup(
      { 'GET /v1/web/session': session('signed_in', 'Samir'), 'POST /v1/auth/step-up': [fail(401, 'invalid_login'), ok] },
      [failure(devicesRevoke, 401, 'pin_required'), fixture(devicesRevoke, { ok: true })],
    );
    await screen.findByText('signed-in-app');
    await user.click(screen.getByRole('button', { name: 'revoke' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText(/^Code PIN/)).toHaveFocus();
    await typePin(user, /^Code PIN/, '000111');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Code PIN incorrect');
    await typePin(user, /^Code PIN/, PIN);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('revoked')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(transport.calls.filter((c) => c.name === 'devices.revoke')).toHaveLength(2);
  });

  it('step-up cancelled (Esc) -> the op fails with pin_required, not retried', async () => {
    const { user, transport } = setup({ 'GET /v1/web/session': session('signed_in') }, [failure(devicesRevoke, 401, 'pin_required')]);
    await screen.findByText('signed-in-app');
    await user.click(screen.getByRole('button', { name: 'revoke' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    expect(await screen.findByText('pin_required')).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === 'devices.revoke')).toHaveLength(1);
  });

  it('step-up answering 401 no_session -> closes dialog, clears cache, transitions to "session expired" -> login', async () => {
    const { user, transport, queryClient } = setup(
      {
        'GET /v1/web/session': [session('signed_in', 'Samir'), session('signed_out', 'Samir')],
        'POST /v1/auth/step-up': fail(401, 'no_session'),
      },
      [failure(devicesRevoke, 401, 'pin_required')],
    );
    await screen.findByText('signed-in-app');
    queryClient.setQueryData(['cached-item'], { ok: true });
    await user.click(screen.getByRole('button', { name: 'revoke' }));
    await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await typePin(user, /^Code PIN/, PIN);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByRole('heading', { name: 'Session expirée' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(transport.calls.filter((c) => c.name === 'devices.revoke')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Se reconnecter' }));
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
  });

  it('logout -> POST /v1/web/logout, back to login', async () => {
    const { user, transport } = setup({ 'GET /v1/web/session': [session('signed_in', 'Samir'), session('signed_out', 'Samir')], 'POST /v1/web/logout': ok }, [fixture(mePermissions, DEMO_PERMISSIONS)]);
    await screen.findByText('signed-in-app');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'logout' }));
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Connexion' })).toBeInTheDocument());
    expect(transport.calls.map((c) => c.name)).toContain('POST /v1/web/logout');
  });
});

// ---- 0155: the shared shop / site device (face tiles + the person's own PIN) -----------------------

const U1 = '00000000-0000-4000-8000-0000000000a1';
const U2 = '00000000-0000-4000-8000-0000000000a2';
const F1 = '00000000-0000-4000-8000-0000000000f1';
const F2 = '00000000-0000-4000-8000-0000000000f2';
const FACES: Answer = {
  status: 200,
  body: {
    faces: [
      { userId: U1, displayName: 'Karim Placeholder', faceFileId: F1 },
      { userId: U2, displayName: 'Samira Placeholder', faceFileId: F2 },
    ],
  },
};
const loginOk: Answer = { status: 200, body: { expiresInSeconds: 1800 } };

describe('shared device', () => {
  it('shows the faces (photo from /v1/shared-faces/:id), tap -> PIN -> signed in as that person', async () => {
    const { user, transport } = setup(
      {
        'GET /v1/web/session': [session('shared', 'Tablette'), session('signed_in', 'Samira Placeholder')],
        'GET /v1/web/shared/faces': FACES,
        'POST /v1/web/shared/login': loginOk,
      },
      [fixture(mePermissions, DEMO_PERMISSIONS)],
    );
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
    const tile = await screen.findByRole('button', { name: 'Samira Placeholder' });
    expect(tile.querySelector('img')?.getAttribute('src')).toContain(`/v1/shared-faces/${F2}`);
    await user.click(tile);
    expect(screen.getByText('Bonjour Samira Placeholder')).toBeInTheDocument();
    await typePin(user, /Code PIN/, PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/shared/login')?.input).toEqual({ userId: U2, pin: PIN });
  });

  it('"Not me" (Ce n’est pas moi) goes back to the faces; 5 wrong PINs -> blocked message, no more PIN field', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': session('shared', 'Tablette'),
      'GET /v1/web/shared/faces': FACES,
      'POST /v1/web/shared/login': fail(401, 'invalid_login'),
    });
    await user.click(await screen.findByRole('button', { name: 'Karim Placeholder' }));
    await user.click(screen.getByRole('button', { name: "Ce n'est pas moi" }));
    await user.click(await screen.findByRole('button', { name: 'Karim Placeholder' }));
    for (let i = 0; i < 5; i++) {
      await typePin(user, /Code PIN/, PIN);
      await user.click(screen.getByRole('button', { name: 'Se connecter' }));
      if (i < 4) expect(await screen.findByText('Code PIN incorrect. Réessayez.')).toBeInTheDocument();
    }
    expect(await screen.findByText(/Votre accès est bloqué/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Code PIN/)).not.toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/shared/login')).toHaveLength(5);
  });

  it('nobody on the device -> a plain sentence', async () => {
    setup({ 'GET /v1/web/session': session('shared', 'Tablette'), 'GET /v1/web/shared/faces': { status: 200, body: { faces: [] } } });
    expect(await screen.findByText(/Aucune personne n'est encore enregistrée/)).toBeInTheDocument();
  });

  it('tiles refused (device revoked) -> back to "not registered"', async () => {
    setup({ 'GET /v1/web/session': [session('shared', 'Tablette'), session('no_device')], 'GET /v1/web/shared/faces': fail(401, 'no_device') });
    expect(await screen.findByRole('heading', { name: "Connexion à Mosaid" })).toBeInTheDocument();
  });

  it('logout on the shared device -> back to the faces', async () => {
    const { user } = setup(
      {
        'GET /v1/web/session': [session('signed_in', 'Samira Placeholder'), session('shared', 'Tablette')],
        'GET /v1/web/shared/faces': FACES,
        'POST /v1/web/logout': ok,
      },
      [fixture(mePermissions, DEMO_PERMISSIONS)],
    );
    await screen.findByText('signed-in-app');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'logout' }));
    });
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
  });

  it('signed in on the shared device: 2 minutes without a tap -> signed out, back to the faces', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { transport } = setup(
        {
          'GET /v1/web/session': [{ status: 200, body: { state: 'signed_in', displayName: 'Samira Placeholder', shared: true } }, session('shared', 'Tablette')],
          'GET /v1/web/shared/faces': FACES,
          'POST /v1/web/logout': ok,
        },
        [fixture(mePermissions, DEMO_PERMISSIONS)],
      );
      await screen.findByText('signed-in-app');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000 + 10);
      });
      expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
      expect(transport.calls.map((c) => c.name)).toContain('POST /v1/web/logout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a personal browser is never signed out for being idle', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { transport } = setup({ 'GET /v1/web/session': session('signed_in', 'Samir'), 'POST /v1/web/logout': ok }, [fixture(mePermissions, DEMO_PERMISSIONS)]);
      await screen.findByText('signed-in-app');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      });
      expect(screen.getByText('signed-in-app')).toBeInTheDocument();
      expect(transport.calls.map((c) => c.name)).not.toContain('POST /v1/web/logout');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('0156 owner recovery', () => {
  const CODE6 = '640218';

  it('login -> "Propriétaire : code oublié" -> contact -> code -> choose a new PIN', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('signed_out', 'Samir'), session('needs_pin')],
      'POST /v1/web/recovery/start': ok,
      'POST /v1/web/recovery/finish': { status: 200, body: { needsPin: true } },
    });
    await screen.findByRole('heading', { name: 'Connexion' });
    await user.click(screen.getByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }));
    await screen.findByRole('heading', { name: 'Récupérer le compte du propriétaire' });
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), '06 12 34 56 78');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    expect(await screen.findByText(/Si ce contact est celui d'un propriétaire/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Code reçu/), CODE6);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
    expect(transport.calls.map((c) => c.name)).toEqual([
      'GET /v1/web/session',
      'POST /v1/web/recovery/channels',
      'POST /v1/web/recovery/start',
      'POST /v1/web/recovery/finish',
      'GET /v1/web/session',
    ]);
    expect(transport.calls[2]!.input).toEqual({ contact: '06 12 34 56 78' });
    expect(transport.calls[3]!.input).toEqual({ code: CODE6 });
  });

  it('wrong code -> said so, field emptied; "Retour" goes back to the login', async () => {
    const { user } = setup({
      'GET /v1/web/session': session('no_device'),
      'POST /v1/web/recovery/start': ok,
      'POST /v1/web/recovery/finish': fail(401, 'invalid_code'),
    });
    await screen.findByRole('heading', { name: "Connexion à Mosaid" });
    await user.click(screen.getByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }));
    await user.type(await screen.findByLabelText('Téléphone ou e-mail'), 'patron@example.test');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    await user.type(await screen.findByLabelText(/Code reçu/), CODE6);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText(/Code incorrect ou expiré/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Code reçu/)).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Retour' }));
    expect(await screen.findByRole('heading', { name: "Connexion à Mosaid" })).toBeInTheDocument();
  });

  it('e-mail only server: asks for the e-mail; a phone number gets "add and verify an e-mail" and is never sent', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': session('signed_out'),
      'POST /v1/web/recovery/channels': { status: 200, body: { sms: false, email: true } },
      'POST /v1/web/recovery/start': ok,
    });
    await user.click(await screen.findByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }));
    expect(await screen.findByText(/La récupération se fait par e-mail uniquement\.$/)).toBeInTheDocument();
    const field = await screen.findByLabelText('E-mail');
    await user.type(field, '06 12 34 56 78');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    expect(await screen.findByText(/Ajoutez et vérifiez un e-mail pour pouvoir récupérer votre compte/)).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/recovery/start')).toHaveLength(0);
    await user.clear(field);
    await user.type(field, 'patron@example.test');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    // Same sentence for any e-mail (known or not), with the hint for an owner who has none verified.
    expect(await screen.findByText(/Si cet e-mail est l'e-mail vérifié d'un propriétaire/)).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/recovery/start').map((c) => c.input)).toEqual([{ contact: 'patron@example.test' }]);
  });

  it('the server refuses a phone (409 recovery_email_only) -> the same plain sentence', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('signed_out'), 'POST /v1/web/recovery/start': fail(409, 'recovery_email_only') });
    await user.click(await screen.findByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }));
    await user.type(await screen.findByLabelText('Téléphone ou e-mail'), '+212612345678');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    expect(await screen.findByText(/Ajoutez et vérifiez un e-mail pour pouvoir récupérer votre compte/)).toBeInTheDocument();
  });

  it('server without a code sender -> a plain sentence', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('signed_out'), 'POST /v1/web/recovery/start': fail(503, 'recovery_unavailable') });
    await user.click(await screen.findByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }));
    await user.type(await screen.findByLabelText('Téléphone ou e-mail'), '+212612345678');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    expect(await screen.findByText(/pas encore disponible/)).toBeInTheDocument();
  });
});

describe('recovery contact and code (#361, #366)', () => {
  it('the contact is sent as Western digits (read at send time); the code entered through an IME composition is not doubled', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('signed_out', 'Samir'), session('needs_pin')],
      'POST /v1/web/recovery/start': ok,
      'POST /v1/web/recovery/finish': { status: 200, body: { needsPin: true } },
    });
    await user.click(await screen.findByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }));
    await screen.findByRole('heading', { name: 'Récupérer le compte du propriétaire' });
    await user.type(screen.getByLabelText('Téléphone ou e-mail'), '٠٦ ١٢ ٣٤ ٥٦ ٧٨');
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    await screen.findByText(/Si ce contact est celui d'un propriétaire/);
    const code = screen.getByLabelText(/Code reçu/);
    compose(code, ['64', '640', '640218']);
    expect(code).toHaveValue('640218');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await screen.findByRole('heading', { name: 'Choisissez votre code PIN' });
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/recovery/start')?.input).toEqual({ contact: '06 12 34 56 78' });
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/recovery/finish')?.input).toEqual({ code: '640218' });
  });
});
