// 0194 S4 "Mot de passe oublié ?" (built, switched off): the link is hidden unless the server clearly says it can
// send e-mail codes (default hidden, any failure hidden); the reset screens (contact -> code + new password ->
// done, nothing signed in). Invented addresses and passwords only.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixtureTransport, type Answer, type RouteFixtures } from '../../api/transport';
import '../../i18n';
import { SessionGate } from '../SessionGate';

const CODE = '638104';
const NEW = 'figuier bleu du matin';
const MAIL = 'salma.exemple@exemple.test';
const ok: Answer = { status: 200, body: { ok: true } };
const session = (state: string): Answer => ({ status: 200, body: { state } });
const fail = (status: number, code: string, extra: Record<string, unknown> = {}): Answer => ({ status, body: { code, ...extra } });
const LINK = 'Mot de passe oublié ?';

function setup(routes: RouteFixtures) {
  const transport = fixtureTransport([], routes);
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <p>{'signed-in-app'}</p>
    </SessionGate>,
  );
  return { transport, user: userEvent.setup(), calls: (n: string) => transport.calls.filter((c) => c.name === n) };
}

const logSpies: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) logSpies.push(vi.spyOn(console, m));
});
afterEach(() => {
  for (const secret of [CODE, NEW]) {
    expect(window.location.href).not.toContain(secret);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(secret);
    for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(secret);
  }
  logSpies.splice(0).forEach((s) => s.mockRestore());
});

describe('"Mot de passe oublié ?" is hidden unless the server says sending works', () => {
  it.each([
    ['not answered (route missing: an older server)', undefined],
    ['available: false (no e-mail provider, today)', { status: 200, body: { available: false } }],
    ['an odd answer', { status: 200, body: { available: 'yes' } }],
    ['a server error', fail(500, 'internal')],
  ] as const)('%s -> hidden', async (_label, answer) => {
    const { calls } = setup({
      'GET /v1/web/session': session('no_device'),
      ...(answer ? { 'POST /v1/web/password/reset/available': answer as Answer } : {}),
    });
    await screen.findByLabelText('Identifiant');
    await waitFor(() => expect(calls('POST /v1/web/password/reset/available')).toHaveLength(1));
    expect(screen.queryByRole('button', { name: LINK })).toBeNull();
  });

  it('available: true -> shown under the password login', async () => {
    setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/password/reset/available': { status: 200, body: { available: true } } });
    expect(await screen.findByRole('button', { name: LINK })).toBeInTheDocument();
  });
});

describe('reset screens', () => {
  const routes = (finish: Answer | Answer[]): RouteFixtures => ({
    'GET /v1/web/session': session('no_device'),
    'POST /v1/web/password/reset/available': { status: 200, body: { available: true } },
    'POST /v1/web/password/reset/start': ok,
    'POST /v1/web/password/reset/finish': finish,
  });

  async function toCodeStep(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: LINK }));
    await user.type(await screen.findByLabelText('E-mail du compte'), MAIL);
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    expect(await screen.findByText(/un code vient d'y être envoyé/)).toBeInTheDocument();
  }
  async function typeCodeAndPassword(user: ReturnType<typeof userEvent.setup>, code = CODE, pw = NEW, again = NEW) {
    await user.type(screen.getByLabelText('Code reçu'), code);
    await user.type(screen.getByLabelText('Nouveau mot de passe'), pw);
    await user.type(screen.getByLabelText('Le même mot de passe, encore une fois'), again);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le nouveau mot de passe' }));
  }

  it('contact -> code + new password twice -> done; nothing signed in; the bodies are exactly what was typed', async () => {
    const { user, transport } = setup(routes(ok));
    await toCodeStep(user);
    await typeCodeAndPassword(user);
    expect(await screen.findByText(/Mot de passe enregistré/)).toBeInTheDocument();
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/password/reset/start')?.input).toEqual({ contact: MAIL });
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/password/reset/finish')?.input).toEqual({ code: CODE, password: NEW });
    expect(screen.queryByText('signed-in-app')).toBeNull();
  });

  it('two different passwords -> said, nothing sent', async () => {
    const { user, calls } = setup(routes(ok));
    await toCodeStep(user);
    await typeCodeAndPassword(user, CODE, NEW, `${NEW}x`);
    expect(await screen.findByText('Les deux mots de passe ne correspondent pas.')).toBeInTheDocument();
    expect(calls('POST /v1/web/password/reset/finish')).toHaveLength(0);
  });

  it.each([
    [fail(401, 'invalid_code'), 'Code incorrect ou expiré. Après 5 essais, demandez un nouveau code.'],
    [fail(400, 'weak_password', { reason: 'personal' }), /Il ressemble trop à votre nom/],
    [fail(503, 'recovery_unavailable'), /pas encore disponible/],
  ] as const)('refused (%o) -> the plain sentence, the fields emptied', async (answer, text) => {
    const { user } = setup(routes(answer));
    await toCodeStep(user);
    await typeCodeAndPassword(user);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByLabelText('Nouveau mot de passe')).toHaveValue('');
  });

  it('back -> the session again (the login screen)', async () => {
    const { user, calls } = setup(routes(ok));
    await user.click(await screen.findByRole('button', { name: LINK }));
    await user.click(screen.getByRole('button', { name: 'Revenir à la connexion' }));
    await waitFor(() => expect(calls('GET /v1/web/session').length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByLabelText('Identifiant')).toBeInTheDocument();
  });
});
