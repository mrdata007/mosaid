// 0194 S4 "Mon profil": the own e-mail (PIN again; recorded / claim / taken), the "Confirmez votre e-mail" box
// only when the server can send codes, and the password change (PIN again, wrong current, weak new one,
// no password of his own). Invented people and passwords only.
import { accountGet } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type Answer, type FixtureEntry, type RouteFixtures } from '../../api/transport';
import '../../i18n';
import { SessionGate } from '../../auth/SessionGate';
import { ProfilePage } from '../ProfilePage';

const PIN = '507318';
const CURRENT = 'ancien mot de passe vert';
const NEXT = 'nouveau mot du soleil';
const ok: Answer = { status: 200, body: { ok: true } };
const fail = (status: number, code: string, extra: Record<string, unknown> = {}): Answer => ({ status, body: { code, ...extra } });
const account = (o: Partial<{ email: string | null; emailVerified: boolean; emailClaim: string | null; hasPassword: boolean }> = {}) =>
  fixture(accountGet, { email: 'nadia@exemple.test', emailVerified: false, emailClaim: null, hasPassword: true, ...o });

function setup(entries: FixtureEntry[], routes: RouteFixtures = {}) {
  const transport = fixtureTransport(entries, { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } }, ...routes });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ProfilePage />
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
  for (const secret of [PIN, CURRENT, NEXT]) {
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(secret);
    for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(secret);
  }
  logSpies.splice(0).forEach((s) => s.mockRestore());
});

describe('Mon e-mail', () => {
  it('shows the address and its state; no confirmation box while the server cannot send codes', async () => {
    const { calls } = setup([account()], { 'POST /v1/web/password/reset/available': { status: 200, body: { available: false } } });
    expect(await screen.findByText('nadia@exemple.test (pas encore confirmé)')).toBeInTheDocument();
    await waitFor(() => expect(calls('POST /v1/web/password/reset/available')).toHaveLength(1));
    expect(screen.queryByText('Confirmez votre e-mail')).toBeNull();
  });

  it('sending available -> "Confirmez votre e-mail": a code, typed back', async () => {
    const { user, calls } = setup([account()], {
      'POST /v1/web/password/reset/available': { status: 200, body: { available: true } },
      'POST /v1/web/recovery/email/start': ok,
      'POST /v1/web/recovery/email/finish': ok,
    });
    expect(await screen.findByRole('heading', { name: 'Confirmez votre e-mail' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Recevoir un code' }));
    await user.type(await screen.findByLabelText('Code reçu'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls('POST /v1/web/recovery/email/finish')).toEqual([{ name: 'POST /v1/web/recovery/email/finish', input: { code: '123456' } }]));
  });

  it('STOP 3: the code start asks the PIN again when stale (step-up), then sends once more', async () => {
    const { user, calls } = setup([account()], {
      'POST /v1/web/password/reset/available': { status: 200, body: { available: true } },
      'POST /v1/web/recovery/email/start': [fail(401, 'pin_required'), ok],
      'POST /v1/auth/step-up': ok,
    });
    await user.click(await screen.findByRole('button', { name: 'Recevoir un code' }));
    await user.type(await screen.findByLabelText(/^Code PIN/), PIN);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByLabelText('Code reçu')).toBeInTheDocument();
    expect(calls('POST /v1/web/recovery/email/start')).toHaveLength(2);
  });

  it('a confirmed address: no confirmation box even when sending works', async () => {
    setup([account({ emailVerified: true })], { 'POST /v1/web/password/reset/available': { status: 200, body: { available: true } } });
    expect(await screen.findByText('nadia@exemple.test (confirmé)')).toBeInTheDocument();
    expect(screen.queryByText('Confirmez votre e-mail')).toBeNull();
  });

  it('change: PIN asked (step-up), then sent again once; recorded', async () => {
    const { user, calls } = setup([account()], {
      'POST /v1/web/account/email': [fail(401, 'pin_required'), { status: 200, body: { status: 'recorded' } }],
      'POST /v1/auth/step-up': ok,
    });
    await user.type(await screen.findByLabelText('Nouvel e-mail'), 'Nadia.Neuf@Exemple.test');
    await user.click(screen.getByRole('button', { name: "Enregistrer l'e-mail" }));
    await user.type(await screen.findByLabelText(/^Code PIN/), PIN);
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('E-mail enregistré.')).toBeInTheDocument();
    expect(calls('POST /v1/web/account/email').map((c) => c.input)).toEqual([{ email: 'nadia.neuf@exemple.test' }, { email: 'nadia.neuf@exemple.test' }]);
  });

  it.each([
    [{ status: 200, body: { status: 'claim' } } as Answer, /déjà enregistrée sur un autre compte/],
    [fail(409, 'email_taken'), "Cette adresse est déjà utilisée par un autre compte. Saisissez la vôtre."],
  ] as const)('answer %o -> said in plain words', async (answer, text) => {
    const { user } = setup([account()], { 'POST /v1/web/account/email': answer });
    await user.type(await screen.findByLabelText('Nouvel e-mail'), 'autre@exemple.test');
    await user.click(screen.getByRole('button', { name: "Enregistrer l'e-mail" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('a malformed address is never sent', async () => {
    const { user, calls } = setup([account()]);
    await user.type(await screen.findByLabelText('Nouvel e-mail'), 'bob<v@y.co>');
    await user.click(screen.getByRole('button', { name: "Enregistrer l'e-mail" }));
    expect(await screen.findByText(/Adresse e-mail incorrecte/)).toBeInTheDocument();
    expect(calls('POST /v1/web/account/email')).toHaveLength(0);
  });
});

describe('Mot de passe', () => {
  async function change(user: ReturnType<typeof userEvent.setup>, again = NEXT) {
    await user.type(await screen.findByLabelText('Mot de passe actuel'), CURRENT);
    await user.type(screen.getByLabelText('Nouveau mot de passe'), NEXT);
    await user.type(screen.getByLabelText('Le même mot de passe, encore une fois'), again);
    await user.click(screen.getByRole('button', { name: 'Changer le mot de passe' }));
  }

  it('right -> changed; the body is { current, next }; the fields are emptied', async () => {
    const { user, calls } = setup([account()], { 'POST /v1/web/account/password': ok });
    await change(user);
    expect(await screen.findByText('Mot de passe changé.')).toBeInTheDocument();
    expect(calls('POST /v1/web/account/password').map((c) => c.input)).toEqual([{ current: CURRENT, next: NEXT }]);
    expect(screen.getByLabelText('Mot de passe actuel')).toHaveValue('');
    expect(screen.getByLabelText('Mot de passe actuel')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText('Nouveau mot de passe')).toHaveAttribute('autocomplete', 'new-password');
  });

  it.each([
    [fail(403, 'wrong_password'), 'Mot de passe actuel incorrect. Après 5 essais incorrects, attendez 15 minutes (plus longtemps si cela recommence).'],
    [fail(400, 'weak_password', { reason: 'common' }), 'Ce mot de passe est trop connu. Choisissez-en un autre.'],
  ] as const)('refused %o -> plain sentence', async (answer, text) => {
    const { user } = setup([account()], { 'POST /v1/web/account/password': answer });
    await change(user);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('step-up cancelled -> "code PIN demandé", not sent again', async () => {
    const { user, calls } = setup([account()], { 'POST /v1/web/account/password': fail(401, 'pin_required') });
    await change(user);
    await user.click(await screen.findByRole('button', { name: 'Annuler' }));
    expect(await screen.findByText('Votre code PIN est demandé pour ce changement.')).toBeInTheDocument();
    expect(calls('POST /v1/web/account/password')).toHaveLength(1);
  });

  it('two different new passwords -> said, nothing sent', async () => {
    const { user, calls } = setup([account()], { 'POST /v1/web/account/password': ok });
    await change(user, `${NEXT}!`);
    expect(await screen.findByText('Les deux mots de passe ne correspondent pas.')).toBeInTheDocument();
    expect(calls('POST /v1/web/account/password')).toHaveLength(0);
  });

  it('no password of his own -> no form, the way to get one', async () => {
    setup([account({ hasPassword: false })]);
    expect(await screen.findByText(/Vous n'avez pas encore de mot de passe personnel/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Mot de passe actuel')).toBeNull();
  });
});
