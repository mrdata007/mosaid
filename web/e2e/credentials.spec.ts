// 0193 credential onboarding in the built app, the API answered by fixtures (invented people and passwords):
// first connection with an access sheet (sheet -> e-mail -> own password -> PIN -> signed in), a new computer
// (own password -> PIN), a first sign-in resumed at the PIN (GA-02), a wrong sheet, and the admin who generates a
// sheet (shown once, gone after close).
import { expect, test, type Page } from './settled';
import { devicesList, meCompany, mePermissions } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { companyServer, demoFixtures } from '../src/apps/fixtures';
import { adminServer, GOOD_PIN, PERSON } from '../src/apps/parametres/fixtures';
import { mockApi, signedIn } from './mock-api';

const SHEET = 'K7QM-4HX2-0001';
const OWN = 'trois mots faciles';
const PIN = '482913';
const LOGIN = '06 12 34 56 78';
const EMAIL = 'karim.exemple@exemple.test';

/** One invented person: an unused access sheet, or (after the set-up) his own password. */
function personServer(start: { hasPassword: boolean; hasPin: boolean }) {
  let state = 'no_device';
  let password = start.hasPassword ? OWN : SHEET;
  let hasPin = start.hasPin;
  let tries = 0;
  const routes = {
    'GET /v1/web/session': () => ({ status: 200, body: { state, displayName: 'Karim Exemple' } }),
    'POST /v1/web/password/login': (body: unknown) => {
      const b = body as { login: string; password: string; setup?: { email: string; password: string } };
      tries += 1;
      if (b.login !== LOGIN || b.password !== password) return { status: 401, body: { code: 'invalid_login' } };
      if (password === SHEET) {
        if (!b.setup) return { status: 200, body: { next: 'prepare' } };
        if (b.setup.password === 'motdepasse123') return { status: 400, body: { code: 'weak_password', reason: 'common' } };
        password = b.setup.password;
        state = hasPin ? 'signed_out' : 'needs_pin';
        return { status: 200, body: { needsPin: !hasPin } };
      }
      // 0691 GA-02: own password saved, no PIN yet (first sign-in left before step 3): this browser chooses it
      if (!hasPin) {
        state = 'needs_pin';
        return { status: 200, body: { next: 'setup_pin' } };
      }
      state = 'signed_out';
      return { status: 200, body: { next: 'pin' } };
    },
    'POST /v1/web/pin': () => {
      hasPin = true;
      state = 'signed_out';
      return { status: 200, body: { ok: true } };
    },
    'POST /v1/web/login': (body: unknown) => {
      if ((body as { pin: string }).pin !== PIN) return { status: 401, body: { code: 'invalid_login' } };
      state = 'signed_in';
      return { status: 200, body: { expiresInSeconds: 43200 } };
    },
    'POST /v1/web/logout': () => {
      state = 'signed_out';
      return { status: 200, body: { ok: true } };
    },
  };
  return { routes, tries: () => tries };
}

async function nothingKept(page: Page, secrets: string[]) {
  const stored = await page.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie }));
  for (const s of secrets) {
    expect(stored).not.toContain(s);
    expect(page.url()).not.toContain(s);
  }
}

async function passwordLogin(page: Page, login: string, password: string) {
  await page.getByLabel('Identifiant').fill(login);
  await page.getByLabel('Mot de passe').fill(password);
  await page.getByRole('button', { name: 'Continuer' }).click();
}

test('first connection: access sheet -> e-mail -> own password -> PIN -> signed in', async ({ page }) => {
  const server = personServer({ hasPassword: false, hasPin: false });
  const seen = await mockApi(page, { routes: server.routes });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: "Connexion à Mosaid" })).toBeVisible();
  await expect(page.getByLabel('Identifiant')).toHaveAttribute('autocomplete', 'username');
  await expect(page.getByLabel('Mot de passe')).toHaveAttribute('autocomplete', 'current-password');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('credentials-login.png');
  await page.getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await page.getByRole('button', { name: 'Français' }).click();
  await passwordLogin(page, LOGIN, SHEET);

  await expect(page.getByRole('heading', { name: 'Première connexion' })).toBeVisible();
  await page.getByLabel('E-mail', { exact: true }).fill(EMAIL);
  await page.getByLabel('Le même e-mail, encore une fois').fill(EMAIL);
  await page.getByRole('button', { name: 'Continuer' }).click();

  await expect(page.getByText('12 caractères ou plus. Par exemple, trois mots faciles à retenir pour vous.')).toBeVisible();
  await expect(page).toHaveScreenshot('credentials-setup-password.png');
  // a refused password is said in plain French
  await page.getByLabel('Nouveau mot de passe').fill('motdepasse123');
  await page.getByLabel('Le même mot de passe, encore une fois').fill('motdepasse123');
  await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();
  await expect(page.getByText('Ce mot de passe est trop connu. Choisissez-en un autre.')).toBeVisible();
  await page.getByLabel('Nouveau mot de passe').fill(OWN);
  await expect(page.getByText('18 caractères (12 minimum)')).toBeVisible();
  await page.getByLabel('Le même mot de passe, encore une fois').fill(OWN);
  await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();

  await expect(page.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', '5');

  expect(seen.find((r) => r.path === '/v1/web/password/login')?.body).toEqual({ login: LOGIN, password: SHEET });
  expect(seen.filter((r) => r.path === '/v1/web/password/login').at(-1)?.body).toEqual({ login: LOGIN, password: SHEET, setup: { email: EMAIL, password: OWN } });
  expect(seen.filter((r) => r.webHeader !== '1')).toEqual([]);
  await nothingKept(page, [SHEET, OWN, PIN]);
});

test('closing the first sign-in tab at the password step leaves the access sheet usable', async ({ page, context }) => {
  const server = personServer({ hasPassword: false, hasPin: false });
  await mockApi(page, { routes: server.routes });
  await page.goto('/');
  await passwordLogin(page, LOGIN, SHEET);
  await page.getByLabel('E-mail', { exact: true }).fill(EMAIL);
  await page.getByLabel('Le même e-mail, encore une fois').fill(EMAIL);
  await page.getByRole('button', { name: 'Continuer' }).click();
  await expect(page.getByLabel('Nouveau mot de passe')).toBeVisible();
  await nothingKept(page, [SHEET, EMAIL]);
  await page.close();

  const reopened = await context.newPage();
  await mockApi(reopened, { routes: server.routes });
  await reopened.goto('/');
  await passwordLogin(reopened, LOGIN, SHEET);
  await expect(reopened.getByLabel('E-mail', { exact: true })).toBeVisible();
});

test('new computer: own password -> PIN -> signed in', async ({ page }) => {
  const server = personServer({ hasPassword: true, hasPin: true });
  await mockApi(page, { routes: server.routes });
  await page.goto('/');
  await passwordLogin(page, LOGIN, OWN);
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(page.getByText('Bonjour Karim Exemple')).toBeVisible();
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', '5');
  await nothingKept(page, [OWN, PIN]);
});

test('GA-02: browser lost after the password, before the PIN: the own password in a new browser resumes step 3', async ({ page }) => {
  const server = personServer({ hasPassword: true, hasPin: false });
  await mockApi(page, { routes: server.routes });
  await page.goto('/');
  await passwordLogin(page, LOGIN, OWN);
  await expect(page.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
  await expect(page.getByText('Étape 3 sur 3 · votre code PIN')).toBeVisible();
  // a reload in the middle of step 3 stays on step 3
  await page.reload();
  await expect(page.getByText('Étape 3 sur 3 · votre code PIN')).toBeVisible();
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', '5');
  await nothingKept(page, [OWN, PIN]);
});

test('wrong sheet: one plain sentence, the password field emptied, still on the login', async ({ page }) => {
  const server = personServer({ hasPassword: false, hasPin: false });
  await mockApi(page, { routes: server.routes });
  await page.goto('/');
  await passwordLogin(page, LOGIN, 'K7QM-4HX2-9999');
  await expect(page.getByText('Identifiant ou mot de passe incorrect. Après 5 essais incorrects, attendez 15 minutes (plus longtemps si cela recommence).')).toBeVisible();
  await expect(page.getByLabel('Mot de passe')).toHaveValue('');
  await expect(page.getByLabel('Identifiant')).toHaveValue(LOGIN);
  await expect(page.getByRole('heading', { name: "Connexion à Mosaid" })).toBeVisible();
  expect(server.tries()).toBe(1);
});

test('admin: Générer des identifiants (PIN) -> the access sheet shown once, gone after close', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-20T10:00:00Z'));
  const s = adminServer({});
  const OWNER = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage', 'partners.view'];
  const demo = demoFixtures().filter((f) => f.op !== mePermissions && f.op !== devicesList && f.op !== meCompany);
  const seen = await mockApi(page, { ops: [fixture(mePermissions, OWNER), ...companyServer({ isOwner: true }), ...demo, ...s.entries], routes: { ...signedIn, ...s.routes } });
  await page.goto(`/a/parametres/utilisateurs/${PERSON.karim}`);
  await page.getByRole('button', { name: 'Générer des identifiants' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Générer la fiche' }).click();
  await page.getByRole('dialog').getByLabel('Code PIN (6 chiffres)').fill(GOOD_PIN);
  await page.getByRole('dialog').getByRole('button', { name: 'Valider' }).click();

  const sheet = page.getByRole('dialog', { name: "Fiche d'accès" });
  await expect(sheet).toBeVisible();
  const password = s.state.sheets[0]!;
  await expect(sheet.getByText(password)).toBeVisible();
  await expect(sheet.getByText(/^Valable jusqu'au 25\/11\/2026/)).toBeVisible();
  await expect(sheet.getByText(/Ce mot de passe ne sera plus affiché/)).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Imprimer' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Copier' })).toBeVisible();
  // Compare the instructions and controls while keeping all access details out of screenshots.
  await expect(page).toHaveScreenshot('credentials-access-sheet.png', { mask: [sheet.locator('.mo-sheet dd')] });
  expect(seen.filter((r) => r.path === '/v1/auth/credentials').map((r) => r.body)).toEqual([{ userId: PERSON.karim }, { userId: PERSON.karim }]);
  await nothingKept(page, [password]);

  await sheet.getByRole('button', { name: 'Fermer' }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(password)).toHaveCount(0);
  await expect(page.getByText(/^Invité · expire le 25\/11\/2026/)).toBeVisible();
  await nothingKept(page, [password]);
});
