// 1380 the e-mailed activation link, the person's page: `/activer#t=<token>`. The token is wiped from the address bar,
// opening the page consumes nothing (a peek only), the person types his phone number (Arabic digits too), a wrong one is
// said plainly, a dead link shows ONE message whatever the reason, a right number walks on to the existing set-up with
// the e-mail prefilled. The token and the phone never reach the URL, browser storage or a log line.
// Invented people and numbers only.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixtureTransport, type Answer, type RouteFixtures } from '../../api/transport';
import '../../i18n';
import { SessionGate } from '../SessionGate';
import { activationTokenFromHash, hasActivationHash } from '../web-api';

const TOKEN = 'Tz3kQ8vN1xWb6HcJd0RaYe5UgMfPsLoI7ZqVnXhC2uA';
const PHONE = '06 12 34 56 78';
const EMAIL = 'karim.exemple@exemple.test';
const ok = (body: object): Answer => ({ status: 200, body });
const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const session = (state: string): Answer => ({ status: 200, body: { state } });

function setup(routes: RouteFixtures, url = `/activer#t=${TOKEN}`) {
  window.history.replaceState(null, '', url);
  const transport = fixtureTransport([], routes);
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <p>{'signed-in-app'}</p>
    </SessionGate>,
  );
  return { transport, user };
}

const logSpies: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) logSpies.push(vi.spyOn(console, m));
});
afterEach(() => {
  // the token and the phone are in no URL, no browser storage, no log line
  for (const secret of [TOKEN, '0612345678', '612345678']) {
    expect(window.location.href).not.toContain(secret);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(secret);
    for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(secret);
  }
  logSpies.splice(0).forEach((s) => s.mockRestore());
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('the address', () => {
  it('reads #t= on /activer only: 43 base64url characters; anything else is "a link with a bad token"', () => {
    expect(activationTokenFromHash(`#t=${TOKEN}`)).toBe(TOKEN);
    expect(activationTokenFromHash('#t=trop-court')).toBeNull();
    expect(activationTokenFromHash(`#c=${TOKEN}`)).toBeNull();
    expect(hasActivationHash({ pathname: '/activer', hash: '#t=x' })).toBe(true);
    expect(hasActivationHash({ pathname: '/activer/', hash: '#t=x' })).toBe(true);
    expect(hasActivationHash({ pathname: '/a/ventes', hash: '#t=x' })).toBe(false);
    expect(hasActivationHash({ pathname: '/activer', hash: '' })).toBe(false);
  });
});

describe('the activation page', () => {
  it('wipes the token from the address bar, asks the server only to peek, shows the company and the phone field', async () => {
    const { transport } = setup({ 'POST /v1/web/activate/peek': ok({ live: true, company: 'Atelier Exemple' }) });
    expect(await screen.findByText('Le compte de Atelier Exemple est prêt.')).toBeVisible();
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/');
    expect(screen.getByLabelText('Votre numéro de téléphone')).toHaveAttribute('type', 'tel');
    // nothing is consumed by opening the page: only a peek went out (no session read either)
    expect(transport.calls.map((c) => c.name)).toEqual(['POST /v1/web/activate/peek']);
    expect(transport.calls[0]!.input).toEqual({ token: TOKEN });
  });

  it('a wrong number is said plainly and the field is emptied; the right one walks on to the set-up with the e-mail prefilled and his name', async () => {
    const { user, transport } = setup({
      'POST /v1/web/activate/peek': ok({ live: true, company: 'Atelier Exemple' }),
      'POST /v1/web/activate': [fail(401, 'wrong_phone'), ok({ email: EMAIL, name: 'Karim Exemple' })],
    });
    const field = await screen.findByLabelText('Votre numéro de téléphone');
    await user.type(field, '06 00 00 00 00');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/ne correspond pas à votre compte/)).toBeVisible();
    expect(screen.getByLabelText('Votre numéro de téléphone')).toHaveValue('');
    await user.type(screen.getByLabelText('Votre numéro de téléphone'), PHONE);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Bonjour Karim Exemple')).toBeVisible();
    // the set-up: the address twice, already there; he may change it
    const fields = screen.getAllByRole('textbox');
    expect(fields[0]).toHaveValue(EMAIL);
    expect(fields[1]).toHaveValue(EMAIL);
    const calls = transport.calls.filter((c) => c.name === 'POST /v1/web/activate');
    expect(calls).toHaveLength(2);
    // the phone goes out as the server's E.164 (the schema normalises 06.. -> +212..)
    expect(calls[1]!.input).toEqual({ token: TOKEN, phone: '+212612345678' });
  });

  it('Arabic-Indic digits in the phone are accepted and sent as E.164', async () => {
    const { user, transport } = setup({
      'POST /v1/web/activate/peek': ok({ live: true, company: 'Atelier Exemple' }),
      'POST /v1/web/activate': ok({ email: EMAIL, name: 'Karim Exemple' }),
    });
    await user.type(await screen.findByLabelText('Votre numéro de téléphone'), '٠٦١٢٣٤٥٦٧٨');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByText('Bonjour Karim Exemple');
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/activate')!.input).toEqual({ token: TOKEN, phone: '+212612345678' });
  });

  it('a number that is not a number is refused in the browser (nothing is sent)', async () => {
    const { user, transport } = setup({ 'POST /v1/web/activate/peek': ok({ live: true, company: null }) });
    expect(await screen.findByText('Le compte de votre entreprise est prêt.')).toBeVisible();
    await user.type(screen.getByLabelText('Votre numéro de téléphone'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/n'est pas valide/)).toBeVisible();
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/activate')).toHaveLength(0);
  });

  it('a dead link (peek) and a link that dies on the way (five wrong numbers) show the SAME single message', async () => {
    const a = setup({ 'POST /v1/web/activate/peek': ok({ live: false, company: null }) });
    expect(await screen.findByRole('heading', { name: "Ce lien n'est plus valable" })).toBeVisible();
    expect(screen.queryByLabelText('Votre numéro de téléphone')).toBeNull();
    const textA = document.body.textContent;
    expect(a.transport.calls.map((c) => c.name)).toEqual(['POST /v1/web/activate/peek']);
    cleanup();
    const b = setup({ 'POST /v1/web/activate/peek': ok({ live: true, company: 'Atelier Exemple' }), 'POST /v1/web/activate': fail(401, 'activation_invalid') });
    await b.user.type(await screen.findByLabelText('Votre numéro de téléphone'), PHONE);
    await b.user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByRole('heading', { name: "Ce lien n'est plus valable" })).toBeVisible();
    expect(document.body.textContent).toBe(textA);
  });

  it('a link with a malformed token asks the server nothing and shows the dead message', async () => {
    const { transport } = setup({}, '/activer#t=abc');
    expect(await screen.findByRole('heading', { name: "Ce lien n'est plus valable" })).toBeVisible();
    expect(transport.calls).toHaveLength(0);
    expect(window.location.hash).toBe('');
  });

  it('the server cannot be reached: a retry button; a shared device and too many tries have their own sentence', async () => {
    const { user } = setup({ 'POST /v1/web/activate/peek': [fail(500, 'internal'), ok({ live: true, company: 'Atelier Exemple' })] });
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByText('Le compte de Atelier Exemple est prêt.')).toBeVisible();
    cleanup();
    const s = setup({ 'POST /v1/web/activate/peek': ok({ live: true, company: 'A' }), 'POST /v1/web/activate': fail(403, 'shared_device') });
    await s.user.type(await screen.findByLabelText('Votre numéro de téléphone'), PHONE);
    await s.user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/appareil est partagé/)).toBeVisible();
    cleanup();
    const m = setup({ 'POST /v1/web/activate/peek': ok({ live: true, company: 'A' }), 'POST /v1/web/activate': fail(429, 'rate_limited') });
    await m.user.type(await screen.findByLabelText('Votre numéro de téléphone'), PHONE);
    await m.user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/Trop d'essais/)).toBeVisible();
  });

  it('the set-up then goes on as after a sheet: e-mail, own password, then the PIN screen', async () => {
    const { user } = setup({
      'POST /v1/web/activate/peek': ok({ live: true, company: 'Atelier Exemple' }),
      'POST /v1/web/activate': ok({ email: EMAIL, name: 'Karim Exemple' }),
      'POST /v1/web/setup': ok({ needsPin: true }),
      'GET /v1/web/session': session('needs_pin'),
    });
    await user.type(await screen.findByLabelText('Votre numéro de téléphone'), PHONE);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByText('Bonjour Karim Exemple');
    await user.click(screen.getByRole('button', { name: 'Continuer' })); // the address as it is
    await user.type(screen.getByLabelText('Nouveau mot de passe'), 'trois mots faciles');
    await user.type(screen.getByLabelText(/Le même mot de passe/), 'trois mots faciles');
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible());
  });
});
