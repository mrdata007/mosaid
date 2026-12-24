// 0193 password login (the "no device" screen) and the first connection (needs_setup): e-mail twice, own
// password twice, then the existing PIN screens. Invented people and passwords only.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixtureTransport, type Answer, type RouteFixtures } from '../../api/transport';
import '../../i18n';
import { SessionGate } from '../SessionGate';
import { passwordLength } from '../SetupPage';

const PIN = '482913';
const SHEET = 'K7QM-4HX2-0001';
const OWN = 'trois mots faciles';
const LOGIN = '06 12 34 56 78';
const EMAIL = 'karim.exemple@exemple.test';
const ok: Answer = { status: 200, body: { ok: true } };
const session = (state: string, displayName?: string): Answer => ({ status: 200, body: displayName ? { state, displayName } : { state } });
const fail = (status: number, code: string, extra: Record<string, unknown> = {}): Answer => ({ status, body: { code, ...extra } });

function setup(routes: RouteFixtures) {
  const transport = fixtureTransport([], routes);
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <p>{'signed-in-app'}</p>
    </SessionGate>,
  );
  return { transport, user };
}

const SECRETS = [PIN, SHEET, OWN];
const logSpies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  sessionStorage.clear();
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) logSpies.push(vi.spyOn(console, m));
});

afterEach(() => {
  // No password and no PIN in the URL, browser storage or a log line.
  for (const secret of SECRETS) {
    expect(window.location.href).not.toContain(secret);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(secret);
    for (const spy of logSpies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain(secret);
  }
  logSpies.splice(0).forEach((s) => s.mockRestore());
});

async function signInWith(user: ReturnType<typeof userEvent.setup>, login: string, password: string) {
  await user.type(await screen.findByLabelText('Identifiant'), login);
  await user.type(screen.getByLabelText('Mot de passe'), password);
  await user.click(screen.getByRole('button', { name: 'Continuer' }));
}

describe('password login on the "no device" screen', () => {
  it('takes a prepared sheet through first sign-in without storing it between steps', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': session('no_device'),
      'POST /v1/web/password/login': [{ status: 200, body: { next: 'prepare' } }, { status: 200, body: { needsPin: true } }],
    });
    await signInWith(user, LOGIN, SHEET);
    const fields = await screen.findAllByRole('textbox');
    await user.type(fields[0]!, EMAIL);
    await user.type(fields[1]!, EMAIL);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(screen.getByText(/recommencer avec la même fiche/)).toBeVisible();
    await user.type(screen.getByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/password/login')).toHaveLength(2);
  });
  it('shows the form with the password-manager hints', async () => {
    setup({ 'GET /v1/web/session': session('no_device') });
    expect(await screen.findByRole('heading', { name: "Connexion à Mosaid" })).toBeInTheDocument();
    expect(screen.getByLabelText('Identifiant')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Mot de passe')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText('Mot de passe')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeDisabled();
  });

  it('says under Continuer what is still missing', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('no_device') });
    const id = await screen.findByLabelText('Identifiant');
    const button = screen.getByRole('button', { name: 'Continuer' });
    expect(button).toHaveAccessibleDescription('Pour continuer, tapez votre identifiant et votre mot de passe.');
    await user.type(screen.getByLabelText('Mot de passe'), OWN);
    expect(button).toHaveAccessibleDescription('Pour continuer, complétez votre identifiant.');
    await user.clear(screen.getByLabelText('Mot de passe'));
    await user.type(id, LOGIN);
    expect(button).toHaveAccessibleDescription('Pour continuer, tapez votre mot de passe.');
    await user.type(screen.getByLabelText('Mot de passe'), OWN);
    expect(button).toBeEnabled();
    expect(screen.queryByText(/^Pour continuer/)).toBeNull();
  });

  it('new computer: right password -> the PIN -> signed in', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('no_device'), session('signed_out', 'Karim Exemple'), session('signed_in', 'Karim Exemple')],
      'POST /v1/web/password/login': { status: 200, body: { next: 'pin' } },
      'POST /v1/web/login': { status: 200, body: { expiresInSeconds: 43200 } },
    });
    await signInWith(user, LOGIN, OWN);
    expect(await screen.findByText('Bonjour Karim Exemple')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Code PIN/), PIN);
    await user.click(screen.getByRole('button', { name: 'Se connecter' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/password/login')?.input).toEqual({ login: LOGIN, password: OWN });
  });

  it('GA-02: first sign-in resumed in a new browser (password saved, no PIN yet) -> step 3 of 3 -> signed in', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('no_device'), session('signed_in', 'Karim Exemple')],
      'POST /v1/web/password/login': { status: 200, body: { next: 'setup_pin' } },
      'POST /v1/web/pin': ok,
      'POST /v1/web/login': { status: 200, body: { expiresInSeconds: 43200 } },
    });
    await signInWith(user, LOGIN, OWN);
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
    expect(screen.getByText('Étape 3 sur 3 · votre code PIN')).toBeInTheDocument();
    expect(screen.getByText('Votre mot de passe est enregistré.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Code PIN/), PIN);
    await user.type(screen.getByLabelText(/encore une fois/), PIN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le code PIN' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    expect(transport.calls.map((c) => c.name).filter((n) => /^POST \/v1\/web\/(password\/login|pin|login)$/.test(n))).toEqual(['POST /v1/web/password/login', 'POST /v1/web/pin', 'POST /v1/web/login']);
  });

  it('GA-02: a reload in the middle of the resumed step 3 keeps "Étape 3 sur 3"; then signed in, the flag is gone', async () => {
    const { user } = setup({
      'GET /v1/web/session': session('no_device'),
      'POST /v1/web/password/login': { status: 200, body: { next: 'setup_pin' } },
    });
    await signInWith(user, LOGIN, OWN);
    expect(await screen.findByText('Étape 3 sur 3 · votre code PIN')).toBeInTheDocument();
    cleanup(); // the reload: a new page, the server still says needs_pin
    const again = setup({
      'GET /v1/web/session': [session('needs_pin', 'Karim Exemple'), session('signed_in', 'Karim Exemple')],
      'POST /v1/web/pin': ok,
      'POST /v1/web/login': { status: 200, body: { expiresInSeconds: 43200 } },
    });
    expect(await screen.findByText('Étape 3 sur 3 · votre code PIN')).toBeInTheDocument();
    await again.user.type(screen.getByLabelText(/^Code PIN/), PIN);
    await again.user.type(screen.getByLabelText(/encore une fois/), PIN);
    await again.user.click(screen.getByRole('button', { name: 'Enregistrer le code PIN' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    cleanup();
    setup({ 'GET /v1/web/session': session('needs_pin', 'Karim Exemple') });
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
    expect(screen.queryByText('Étape 3 sur 3 · votre code PIN')).toBeNull();
  });

  it('wrong password -> one plain sentence with the 5-try rule; the password field is emptied, the identifier kept', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/password/login': fail(401, 'invalid_login') });
    await signInWith(user, LOGIN, 'pas le bon mot');
    expect(await screen.findByText('Identifiant ou mot de passe incorrect. Après 5 essais incorrects, attendez 15 minutes (plus longtemps si cela recommence).')).toBeInTheDocument();
    expect(screen.getByLabelText('Mot de passe')).toHaveValue('');
    expect(screen.getByLabelText('Identifiant')).toHaveValue(LOGIN);
  });

  it.each([
    [fail(403, 'shared_device'), /Cet appareil est partagé/],
    [fail(429, 'rate_limited'), /Trop d'essais. Attendez une minute/],
    [fail(409, 'too_many'), /Trop de navigateurs attendent votre code PIN/],
    [fail(401, 'pin_not_allowed'), /Demandez une nouvelle fiche d'accès à votre administrateur/],
    [fail(401, 'pin_not_allowed_owner'), /Contactez le support Mosaid pour une nouvelle fiche d'accès/],
    [fail(503, 'busy'), /Le serveur est très occupé/],
  ])('refusal %# -> its sentence', async (answer, text) => {
    const { user } = setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/password/login': answer });
    await signInWith(user, LOGIN, SHEET);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('an identifier too short is never sent', async () => {
    const { user, transport } = setup({ 'GET /v1/web/session': session('no_device') });
    await user.type(await screen.findByLabelText('Identifiant'), '061');
    await user.type(screen.getByLabelText('Mot de passe'), SHEET);
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeDisabled();
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/password/login')).toEqual([]);
  });
});

describe('first connection (needs_setup)', () => {
  const firstRoutes = (setupAnswer: Answer | Answer[]): RouteFixtures => ({
    'GET /v1/web/session': [session('no_device'), session('needs_setup', 'Karim Exemple'), session('signed_in', 'Karim Exemple')],
    'POST /v1/web/password/login': { status: 200, body: { next: 'setup' } },
    'POST /v1/web/setup': setupAnswer,
    'POST /v1/web/pin': ok,
    'POST /v1/web/login': { status: 200, body: { expiresInSeconds: 43200 } },
  });

  async function toPasswordStep(user: ReturnType<typeof userEvent.setup>) {
    await signInWith(user, LOGIN, SHEET);
    expect(await screen.findByRole('heading', { name: 'Première connexion' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('E-mail'), EMAIL);
    await user.type(screen.getByLabelText(/Le même e-mail/), EMAIL.toUpperCase());
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByText('Étape 2 sur 3 : votre mot de passe');
  }

  it('sheet -> e-mail -> password -> choose PIN -> signed in', async () => {
    const { user, transport } = setup(firstRoutes({ status: 200, body: { needsPin: true } }));
    await signInWith(user, LOGIN, SHEET);
    expect(await screen.findByRole('heading', { name: 'Première connexion' })).toBeInTheDocument();
    expect(screen.getByText('Bonjour Karim Exemple')).toBeInTheDocument();

    // e-mail typed twice; a difference is said, the second field emptied
    await user.type(screen.getByLabelText('E-mail'), EMAIL);
    await user.type(screen.getByLabelText(/Le même e-mail/), 'karim@exemple.test');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText('Les deux adresses ne correspondent pas.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Le même e-mail/)).toHaveValue('');
    await user.type(screen.getByLabelText(/Le même e-mail/), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));

    // password: help, live counter, the two fields for the password manager
    expect(await screen.findByText('12 caractères ou plus. Par exemple, trois mots faciles à retenir pour vous.')).toBeInTheDocument();
    const pw = screen.getByLabelText('Nouveau mot de passe');
    expect(pw).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText(/Le même mot de passe/)).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByText('0 caractère (12 minimum)')).toBeInTheDocument();
    await user.type(pw, 'court');
    expect(screen.getByText('5 caractères (12 minimum)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enregistrer le mot de passe' })).toBeDisabled();
    await user.clear(pw);
    await user.type(pw, OWN);
    expect(screen.getByText('18 caractères (12 minimum)')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));

    // then the existing PIN screen
    expect(await screen.findByRole('heading', { name: 'Choisissez votre code PIN' })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Code PIN/), PIN);
    await user.type(screen.getByLabelText(/encore une fois/), PIN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le code PIN' }));
    expect(await screen.findByText('signed-in-app')).toBeInTheDocument();
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/setup')?.input).toEqual({ email: EMAIL, password: OWN });
  });

  it('someone who already had a PIN types it after the set-up', async () => {
    const { user } = setup({
      ...firstRoutes({ status: 200, body: { needsPin: false } }),
      'GET /v1/web/session': [session('no_device'), session('needs_setup', 'Karim Exemple'), session('signed_out', 'Karim Exemple')],
    });
    await toPasswordStep(user);
    await user.type(screen.getByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
  });

  it('two different passwords -> said so, nothing sent', async () => {
    const { user, transport } = setup(firstRoutes(ok));
    await toPasswordStep(user);
    await user.type(screen.getByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), `${OWN}!`);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText('Les deux mots de passe ne correspondent pas.')).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.name === 'POST /v1/web/setup')).toEqual([]);
  });

  it.each([
    ['common', 'Ce mot de passe est trop connu. Choisissez-en un autre.'],
    ['personal', /Il ressemble trop à votre nom/],
    ['temporary', "C'est le mot de passe de la fiche d'accès. Choisissez le vôtre."],
    ['sequence', /Une suite trop simple/],
    ['repeated', /Le même caractère est répété/],
  ])('weak_password %s -> said in plain French', async (reason, text) => {
    const { user } = setup(firstRoutes(fail(400, 'weak_password', { reason })));
    await toPasswordStep(user);
    await user.type(screen.getByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByLabelText(/Le même mot de passe/)).toHaveValue('');
  });

  it('e-mail of another account -> back to step 1 with the sentence', async () => {
    const { user } = setup(firstRoutes(fail(409, 'email_taken')));
    await toPasswordStep(user);
    await user.type(screen.getByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText("Cette adresse est déjà utilisée par un autre compte. Saisissez la vôtre.")).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail')).toHaveValue(EMAIL);
  });

  it('a malformed e-mail is refused before anything is sent', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('needs_setup') });
    await user.type(await screen.findByLabelText('E-mail'), 'pas-un-email');
    await user.type(screen.getByLabelText(/Le même e-mail/), 'pas-un-email');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    expect(await screen.findByText(/Adresse e-mail incorrecte/)).toBeInTheDocument();
  });

  it('set-up no longer allowed -> plain sentence and back to the login', async () => {
    const { user } = setup({
      ...firstRoutes(fail(401, 'setup_not_allowed')),
      'GET /v1/web/session': [session('no_device'), session('needs_setup'), session('no_device')],
    });
    await toPasswordStep(user);
    await user.type(screen.getByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    expect(await screen.findByText(/n'est plus possible sur ce navigateur/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revenir à la connexion' }));
    expect(await screen.findByRole('heading', { name: "Connexion à Mosaid" })).toBeInTheDocument();
  });

  it('an unknown session state -> the error view (fail safe)', async () => {
    setup({ 'GET /v1/web/session': session('needs_something_new') });
    expect(await screen.findByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByText('signed-in-app')).toBeNull();
  });
});

describe('passwordLength', () => {
  it('counts characters as the server does (NFKC, code points)', () => {
    expect(passwordLength('abc')).toBe(3);
    expect(passwordLength('ﬁ')).toBe(2); // NFKC "fi"
    expect(passwordLength('😀😀')).toBe(2);
    expect(passwordLength('مرحبا بكم')).toBe(9);
  });
});

describe('focus after a refusal (QA)', () => {
  it('wrong password -> the emptied password field has the focus', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/password/login': fail(401, 'invalid_login') });
    await signInWith(user, LOGIN, 'pas le bon mot');
    await screen.findByText(/Identifiant ou mot de passe incorrect/);
    expect(screen.getByLabelText('Mot de passe')).toHaveFocus();
  });

  it('invalid_input -> "mal saisi" (not the 5-try sentence), the identifier has the focus', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('no_device'), 'POST /v1/web/password/login': fail(400, 'invalid_input') });
    await signInWith(user, LOGIN, SHEET);
    expect(await screen.findByText('Identifiant ou mot de passe mal saisi. Vérifiez puis réessayez.')).toBeInTheDocument();
    expect(screen.queryByText(/Après 5 essais/)).toBeNull();
    expect(screen.getByLabelText('Identifiant')).toHaveFocus();
  });

  it('set-up: bad e-mail -> first; e-mail mismatch -> second; password mismatch -> second; weak -> first password', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('needs_setup'), 'POST /v1/web/setup': fail(400, 'weak_password', { reason: 'common' }) });
    await user.type(await screen.findByLabelText('E-mail'), 'pas-un-email');
    await user.type(screen.getByLabelText(/Le même e-mail/), 'pas-un-email');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByText(/Adresse e-mail incorrecte/);
    expect(screen.getByLabelText('E-mail')).toHaveFocus();
    await user.clear(screen.getByLabelText('E-mail'));
    await user.type(screen.getByLabelText('E-mail'), EMAIL);
    await user.clear(screen.getByLabelText(/Le même e-mail/));
    await user.type(screen.getByLabelText(/Le même e-mail/), 'autre@exemple.test');
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await screen.findByText('Les deux adresses ne correspondent pas.');
    expect(screen.getByLabelText(/Le même e-mail/)).toHaveFocus();
    await user.type(screen.getByLabelText(/Le même e-mail/), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await user.type(await screen.findByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), `${OWN}!`);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    await screen.findByText('Les deux mots de passe ne correspondent pas.');
    expect(screen.getByLabelText(/Le même mot de passe/)).toHaveFocus();
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    await screen.findByText('Ce mot de passe est trop connu. Choisissez-en un autre.');
    expect(screen.getByLabelText('Nouveau mot de passe')).toHaveFocus();
  });

  it('set-up: e-mail taken -> back to step 1 with the focus on the e-mail; set-up dead -> the restart button', async () => {
    const { user } = setup({ 'GET /v1/web/session': session('needs_setup'), 'POST /v1/web/setup': [fail(409, 'email_taken'), fail(401, 'setup_not_allowed')] });
    await user.type(await screen.findByLabelText('E-mail'), EMAIL);
    await user.type(screen.getByLabelText(/Le même e-mail/), EMAIL);
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    await user.type(await screen.findByLabelText('Nouveau mot de passe'), OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    await screen.findByText("Cette adresse est déjà utilisée par un autre compte. Saisissez la vôtre.");
    await waitFor(() => expect(screen.getByLabelText('E-mail')).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Continuer' }));
    // the password typed before is kept; only its copy is emptied
    expect(await screen.findByLabelText('Nouveau mot de passe')).toHaveValue(OWN);
    await user.type(screen.getByLabelText(/Le même mot de passe/), OWN);
    await user.click(screen.getByRole('button', { name: 'Enregistrer le mot de passe' }));
    const restart = await screen.findByRole('button', { name: 'Revenir à la connexion' });
    await waitFor(() => expect(restart).toHaveFocus());
  });
});

describe('phone typed with Arabic-Indic digits (#361)', () => {
  const AR_PHONE = '+٢١٢٦١٢٣٤٥٦٧٨';
  const AR_PASSWORD = 'K7QM-٤HX2-٠٠٠١';

  it('the phone is sent as Western digits (same as typed in Western digits); the password goes exactly as typed', async () => {
    const { user, transport } = setup({
      'GET /v1/web/session': [session('no_device'), session('needs_setup', 'Karim Exemple')],
      'POST /v1/web/password/login': { status: 200, body: { next: 'setup' } },
    });
    await signInWith(user, AR_PHONE, AR_PASSWORD);
    await waitFor(() => expect(transport.calls.find((c) => c.name === 'POST /v1/web/password/login')).toBeTruthy());
    expect(transport.calls.find((c) => c.name === 'POST /v1/web/password/login')?.input).toEqual({ login: '+212612345678', password: AR_PASSWORD });
  });

  it('a half-typed Arabic-digit phone is still refused before anything is sent', async () => {
    const { user, transport } = setup({ 'GET /v1/web/session': session('no_device') });
    await user.type(await screen.findByLabelText('Identifiant'), '٠٦١٢');
    await user.type(screen.getByLabelText('Mot de passe'), OWN);
    expect(screen.getByRole('button', { name: 'Continuer' })).toBeDisabled();
    expect(transport.calls.some((c) => c.name === 'POST /v1/web/password/login')).toBe(false);
  });
});
