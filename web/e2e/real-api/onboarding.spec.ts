import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const PIN = '482913';
const PASSWORD = 'Atelier orange cahier';
const fixture = () => {
  const path = process.env.E2E_STATE_FILE ?? join(tmpdir(), process.env.MOSAID_E2E_STATE ?? 'mosaid-real-api-e2e.json');
  return (JSON.parse(readFileSync(path, 'utf8')) as {
    onboarding: { ownerSheet: { login: string; temporaryPassword: string }; production: string; sales: string; shared: string; lockedOwner: string; completionOwner: string; setupOwner: string };
  }).onboarding;
};

async function createPin(page: Page, arabic = false, pin = PIN) {
  await page.getByLabel(arabic ? /^رمز PIN/ : /^Code PIN/).fill(pin);
  await page.getByLabel(arabic ? /مرة أخرى/ : /encore une fois/).fill(pin);
  await page.getByRole('button', { name: arabic ? 'حفظ رمز PIN' : 'Enregistrer le code PIN' }).click();
}

async function passwordLogin(page: Page, login: string, password: string) {
  await page.getByLabel('Identifiant').fill(login);
  await page.getByLabel('Mot de passe', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Continuer' }).click();
}

async function login(page: Page) {
  const bootstrap = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/v1/web/session' && url.searchParams.get('welcome') === '1';
  });
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  return (await bootstrap).json() as Promise<{ state: string; welcomePending?: boolean }>;
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Menu utilisateur' }).click();
  const logout = page.waitForResponse((response) => new URL(response.url()).pathname === '/v1/web/logout');
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
  expect((await logout).ok()).toBe(true);
  await page.goto('/');
}

function watchWelcome(page: Page) {
  const requests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/v1/op/onboarding.welcome_once' || /\/assets\/(?:welcome|WelcomeDialog)-/.test(path)) requests.push(path);
  });
  return requests;
}

function op(page: Page, name: string, data: object) {
  return page.request.post(`/v1/op/${name}`, {
    headers: { 'X-Mosaid-Web': '1', Origin: new URL(page.url()).origin },
    data,
  });
}

/** « Tout activer en une fois » on the real server: the PIN asked once, a wrong one first, and only what was ticked goes on. */
test('the owner turns everything on in one go, and only what they ticked', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(`/apps#c=${fixture().setupOwner}`);
  await createPin(page);
  await page.getByRole('dialog', { name: /Bienvenue/ }).getByRole('button', { name: 'Passer' }).click();
  const control = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? process.env.E2E_CONTROL_PORT ?? 8081}`;
  const read = async (name: string) => ((await (await op(page, name, {})).json()) as { data: Record<string, unknown> }).data;
  // the guide put away: Accueil still shows the way in
  await page.goto('/premiers-pas');
  await page.getByRole('button', { name: 'Masquer', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Masquer', exact: true })).toHaveCount(0);
  await page.goto('/a/accueil/accueil');
  await page.getByRole('link', { name: /Tout activer en une fois/ }).click();
  await page.getByRole('button', { name: 'Services', exact: true }).click();
  await page.getByRole('button', { name: 'Continuer' }).click();
  await expect(page.getByRole('heading', { name: 'Quelques questions' })).toBeVisible();
  const questions = page.getByRole('group').filter({ has: page.getByRole('button', { name: 'Oui' }) });
  for (const q of await questions.all()) await q.getByRole('button', { name: 'Oui' }).click();
  await page.getByRole('button', { name: 'Continuer' }).click();
  await expect(page.getByRole('heading', { name: 'Voici ce qui vous va' })).toBeVisible();
  expect(await read('company.team_chat')).toEqual({ on: false });

  // the PIN typed at sign-in is too old by now
  await fetch(`${control}/advance?ms=${61 * 60_000}`, { method: 'POST' });
  await page.getByRole('button', { name: /^Tout activer \(/ }).click();
  const pin = page.getByLabel(/Code PIN/);
  await expect(pin).toBeVisible();
  await fetch(`${control}/reset`, { method: 'POST' });
  await pin.fill('111222');
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expect(page.getByText('Code PIN incorrect.')).toBeVisible();
  await pin.fill(PIN);
  await page.getByRole('button', { name: 'Valider', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Continuer' })).toBeEnabled();
  await expect(page.getByText('Pas activé.')).toHaveCount(0);
  expect(await read('company.team_chat')).toEqual({ on: true });
  expect(await read('finance_agent.status')).toMatchObject({ enabled: true });
  expect(await read('me.company')).toMatchObject({ cashForecast: true, constructionPack: true });

  // nothing that leaves the company went on by itself; the photos go on with their own yes
  const outside = async () => [
    (await read('capture.status')).on, (await read('text_chat.status')).on, (await read('voice_chat.status')).on,
    (await read('inbox_public.status')).on, (await read('mail.settings_get')).masterOn, (await read('me.company')).customerPortal,
  ];
  expect(await outside()).toEqual([false, false, false, false, false, false]);
  await page.getByRole('button', { name: 'Continuer' }).click();
  await page.getByRole('button', { name: 'Oui, activer : Photos de factures et reçus' }).click();
  await expect(page.getByText('Activé', { exact: true })).toBeVisible();
  expect(await outside()).toEqual([true, false, false, false, false, false]);
  await page.getByRole('button', { name: 'Continuer' }).click();
  await expect(page.getByRole('heading', { name: 'Mosaid est prêt' })).toBeVisible();
  await page.goto('/a/accueil/accueil');
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  await expect(page.getByRole('link', { name: /Tout activer en une fois/ })).toHaveCount(0);
});

test('first sign-in claims welcome and opens the one-go setup, later sign-ins never request it', async ({ page, browser, baseURL, context }) => {
  test.setTimeout(60_000);
  const { ownerSheet } = fixture();
  // The provisional password stays on the access sheet until setup is completed.
  const firstTab = await context.newPage();
  await firstTab.goto('/');
  await passwordLogin(firstTab, ownerSheet.login, ownerSheet.temporaryPassword);
  await firstTab.getByLabel('E-mail', { exact: true }).fill('nadia.onboarding@example.test');
  await firstTab.getByLabel('Le même e-mail, encore une fois').fill('nadia.onboarding@example.test');
  await firstTab.getByRole('button', { name: 'Continuer' }).click();
  await expect(firstTab.getByLabel('Nouveau mot de passe', { exact: true })).toBeVisible();
  await firstTab.close();
  const requests = watchWelcome(page);
  await page.goto('/');
  await passwordLogin(page, ownerSheet.login, ownerSheet.temporaryPassword);
  await expect(page.getByRole('heading', { name: 'Première connexion' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: /Bienvenue/ })).toHaveCount(0);
  await page.getByLabel('E-mail', { exact: true }).fill('nadia.onboarding@example.test');
  await page.getByLabel('Le même e-mail, encore une fois').fill('nadia.onboarding@example.test');
  await page.getByRole('button', { name: 'Continuer' }).click();
  await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Le même mot de passe, encore une fois').fill(PASSWORD);
  await page.getByRole('button', { name: 'Enregistrer le mot de passe' }).click();
  await expect(page.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: /Bienvenue/ })).toHaveCount(0);
  const claim = page.waitForResponse((response) => new URL(response.url()).pathname === '/v1/op/onboarding.welcome_once');
  await createPin(page);

  const welcome = page.getByRole('dialog', { name: 'Bienvenue, Nadia' });
  await expect(welcome).toBeVisible();
  await expect(welcome.getByRole('button', { name: 'Passer' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(welcome).toHaveCount(0);
  // a new owner lands on « Tout activer en une fois » (docs/owner-setup.md), nothing chosen for them yet
  await expect(page).toHaveURL(/\/premiers-pas\/activer$/);
  await expect(page.getByRole('heading', { name: 'Votre métier', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continuer' })).toBeDisabled();
  expect(await (await claim).json()).toEqual({ data: { show: true } });
  expect(requests.filter((path) => path === '/v1/op/onboarding.welcome_once')).toHaveLength(1);
  expect(requests.some((path) => /\/assets\/WelcomeDialog-/.test(path))).toBe(true);

  // A fresh context has its own device cookie and cannot reuse the first session.
  const otherContext = await browser.newContext({ baseURL, viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    expect(await otherContext.cookies()).toEqual([]);
    expect((await context.cookies()).length).toBeGreaterThan(0);
    const otherPage = await otherContext.newPage();
    const otherRequests = watchWelcome(otherPage);
    await otherPage.goto('/');
    await passwordLogin(otherPage, ownerSheet.login, PASSWORD);
    await expect(otherPage.getByRole('heading', { name: 'Connexion' })).toBeVisible();
    await expect(otherPage.getByText('Bonjour Nadia Exemple')).toBeVisible();
    const otherSession = await login(otherPage);
    expect(otherSession.state).toBe('signed_in');
    expect(otherSession.welcomePending).not.toBe(true);
    await expect(otherPage.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
    await expect(otherPage.getByRole('dialog', { name: /Bienvenue/ })).toHaveCount(0);
    await otherPage.goto('/premiers-pas?lang=ar');
    await expect(otherPage.getByRole('heading', { name: 'الخطوات الأولى' })).toBeVisible();
    await expect(otherPage.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(otherPage.getByRole('heading', { name: 'بياناتك' })).toBeVisible();
    expect(await otherPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(otherRequests).toEqual([]);
  } finally {
    await otherContext.close();
  }

  // Go through the normal Accueil, Settings and guide navigation with server-backed status.
  await page.goto('/a/accueil/accueil');
  const card = page.getByRole('link', { name: /^Premiers pas/ });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.getByText('1 étape terminée sur 6')).toBeVisible();
  const dataStep = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Vos données' }) });
  const later = dataStep.getByRole('button', { name: 'Faire plus tard' });
  await later.click();
  await expect(page.getByRole('button', { name: 'Reprendre' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Reprendre' })).toBeVisible();

  // Create an actual record through the same API and session used by the app.
  const customer = await op(page, 'customers.create', { name: 'Client nouveau E2E' });
  expect(customer.ok()).toBe(true);
  await page.goto('/a/accueil/accueil');
  await expect(card).toContainText('2 étapes terminées sur 6');
  await card.click();
  const hide = page.getByRole('button', { name: 'Masquer', exact: true });
  await hide.click();
  await expect(hide).toHaveCount(0);
  await page.goto('/a/accueil/accueil');
  expect(await (await op(page, 'onboarding.status', {})).json()).toMatchObject({ data: { hidden: true } });
  await expect(card).toHaveCount(0);
  await page.goto('/a/parametres/general?section=societe');
  await page.getByRole('link', { name: 'Ouvrir le guide' }).click();
  await expect(page).toHaveURL(/\/premiers-pas$/);
  await expect(page.getByText('2 étapes terminées sur 6')).toBeVisible();

  const repeatRequests = watchWelcome(page);
  await signOut(page);
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  const repeatedSession = await login(page);
  expect(repeatedSession.state).toBe('signed_in');
  expect(repeatedSession.welcomePending).not.toBe(true);
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  await expect(page.getByRole('dialog', { name: /Bienvenue/ })).toHaveCount(0);
  expect(repeatRequests).toEqual([]);

  // An owner recovers on a clean device. The test harness captures only the synthetic SMS.
  const recovered = await browser.newContext({ baseURL });
  try {
    const recoveryPage = await recovered.newPage();
    const recoveryRequests = watchWelcome(recoveryPage);
    await recoveryPage.goto('/');
    await recoveryPage.getByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }).click();
    await recoveryPage.getByLabel('Téléphone ou e-mail').fill(ownerSheet.login);
    await recoveryPage.getByRole('button', { name: 'Recevoir un code' }).click();
    await expect(recoveryPage.getByLabel('Code reçu')).toBeVisible();
    const port = process.env.MOSAID_E2E_CONTROL_PORT ?? process.env.E2E_CONTROL_PORT ?? 8081;
    const codeUrl = `http://127.0.0.1:${port}/onboarding-recovery-code`;
    await expect.poll(async () => (await fetch(codeUrl)).status).toBe(200);
    const code = await (await fetch(codeUrl)).text();
    await recoveryPage.getByLabel('Code reçu').fill(code);
    await recoveryPage.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(recoveryPage.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
    await expect(recoveryPage.getByRole('dialog', { name: /Bienvenue/ })).toHaveCount(0);
    await createPin(recoveryPage, false, '729461');
    await expect(recoveryPage.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
    await expect(recoveryPage.getByRole('dialog', { name: /Bienvenue/ })).toHaveCount(0);
    expect(recoveryRequests).toEqual([]);
  } finally {
    await recovered.close();
  }
});

test('the Passer button immediately dismisses the regular welcome', async ({ page }) => {
  await page.goto(`/enrol#c=${fixture().sales}`);
  await createPin(page);
  const welcome = page.getByRole('dialog', { name: /Bienvenue/ });
  await welcome.getByRole('button', { name: 'Passer' }).click();
  await expect(welcome).toHaveCount(0);
  await expect(page).toHaveURL((url) => url.pathname === '/');
});

test('only the owner observing all five completed steps permanently dismisses the card', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(`/apps#c=${fixture().completionOwner}`);
  await createPin(page);
  await page.getByRole('dialog', { name: /Bienvenue/ }).getByRole('button', { name: 'Passer' }).click();

  const legal = await op(page, 'company.set_legal_details', {
    legalName: 'Atelier Progression SARL', legalForm: 'SARL', capitalCentimes: 10000,
    address: '1 rue fictive', ice: '001234567000089', taxId: '12345678',
    tradeRegister: '45678', tradeRegisterCity: 'Casablanca', professionalTax: '34567890', cnssNumber: '1234567',
  });
  expect(legal.ok()).toBe(true);
  const customer = await op(page, 'customers.create', { name: 'Client progression E2E' });
  expect(customer.ok()).toBe(true);
  const { data: { id: customerId } } = await customer.json() as { data: { id: string } };

  const hides: string[] = [];
  const hidePath = '/v1/op/onboarding.hide';
  page.on('request', (request) => { if (new URL(request.url()).pathname === hidePath) hides.push(request.method()); });
  const card = page.getByRole('link', { name: /^Premiers pas/ });
  await page.goto('/a/accueil/accueil');
  await expect(card).toContainText('4 étapes terminées sur 6');

  // The draft is saved while the owner is away from Accueil and the guide.
  await page.goto('/apps');
  const quote = await op(page, 'quotes.create', {
    customerId,
    lines: [{ description: 'Pose fictive', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }],
  });
  expect(quote.ok()).toBe(true);
  expect((await op(page, 'company.set_industry', { industries: ['menuiserie'] })).ok()).toBe(true);
  const status = () => op(page, 'onboarding.status', {}).then((response) => response.json());
  const expectAccueilObservation = async () => {
    await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
    // Resource timing belongs to the current document, so a previous page's refetch cannot satisfy this.
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName(new URL('/v1/op/onboarding.status', location.origin).href, 'resource').length)).toBeGreaterThan(0);
  };
  expect(await status()).toMatchObject({ data: { done: 6, total: 6, hidden: false } });
  expect((await op(page, 'customers.update', { customerId, fields: { name: 'Client progression renommé' } })).ok()).toBe(true);
  expect(await status()).toMatchObject({ data: { done: 6, hidden: false } });
  expect(hides).toEqual([]);

  const automaticHide = page.waitForResponse((response) => new URL(response.url()).pathname === hidePath);
  await page.goto('/a/accueil/accueil');
  expect(await (await automaticHide).json()).toEqual({ data: { ok: true } });
  expect(await status()).toMatchObject({ data: { done: 6, hidden: true } });
  await page.reload();
  await expectAccueilObservation();
  expect(await status()).toMatchObject({ data: { done: 6, hidden: true } });
  await expect(card).toHaveCount(0);

  // Archiving the only customer takes live data progress back to 5/6.
  expect((await op(page, 'customers.update', { customerId, fields: { active: false } })).ok()).toBe(true);
  await page.goto('/a/parametres/general?section=societe');
  await page.getByRole('link', { name: 'Ouvrir le guide' }).click();
  await expect(page.getByText('5 étapes terminées sur 6')).toBeVisible();
  const dataStep = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Vos données' }) });
  await expect(dataStep.getByText('À faire', { exact: true })).toBeVisible();
  expect(await status()).toMatchObject({ data: { done: 5, hidden: true } });
  await page.goto('/a/accueil/accueil');
  await expectAccueilObservation();
  await expect(card).toHaveCount(0);
  expect(hides).toEqual(['POST']);
});

test('a blocked owner can change guide flags and open offers while business writes stay blocked', async ({ page }) => {
  await page.goto(`/a/ventes/devis/new#c=${fixture().lockedOwner}`);
  await createPin(page);
  await page.getByRole('dialog', { name: /Bienvenue/ }).getByRole('button', { name: 'Passer' }).click();
  await expect(page.getByRole('heading', { name: 'Votre essai est terminé. Vos données sont conservées.' })).toBeVisible();
  await page.getByRole('link', { name: 'Premiers pas', exact: true }).click();
  await expect(page.getByText('1 étape terminée sur 6')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Importer des clients' })).toHaveCount(0);
  const dataStep = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Vos données' }) });
  await dataStep.getByRole('button', { name: 'Faire plus tard' }).click();
  await expect(dataStep.getByRole('button', { name: 'Reprendre' })).toBeVisible();
  const hide = page.getByRole('button', { name: 'Masquer', exact: true });
  await hide.click();
  await expect(hide).toHaveCount(0);
  expect(await (await op(page, 'onboarding.status', {})).json()).toMatchObject({ data: { hidden: true } });
  const refused = await op(page, 'customers.create', { name: 'Client refusé E2E' });
  expect(refused.status()).toBe(403);
  expect(await refused.json()).toEqual({ code: 'account_blocked' });
  await page.goto('/');
  await page.getByRole('link', { name: 'Voir les offres' }).click();
  await expect(page).toHaveURL(/\/abonnement$/);
});

test('shared face selection and a rejected PIN do not welcome, sessions stay distinct when switching people', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(`/enrol#c=${fixture().shared}`);
  await expect(page.getByRole('heading', { name: 'Qui êtes-vous ?' })).toBeVisible();
  for (const name of ['Samira Exemple', 'Yanis Exemple']) {
    const photo = page.getByRole('button', { name }).locator('img');
    await expect(photo).toHaveJSProperty('naturalWidth', 96);
  }
  await page.getByRole('button', { name: 'Samira Exemple' }).click();
  const requests = watchWelcome(page);
  await page.getByLabel(/^Code PIN/).fill('111222');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByText('Code PIN incorrect.')).toBeVisible();
  expect(requests).toEqual([]);

  const first = await login(page);
  expect(first).toMatchObject({ state: 'signed_in', welcomePending: true });
  const samira = page.getByRole('dialog', { name: 'Bienvenue, Samira' });
  await expect(samira.getByText('Vos tâches du jour')).toBeVisible();
  await samira.getByRole('button', { name: 'Passer' }).click();
  await signOut(page);

  await page.getByRole('button', { name: 'Yanis Exemple' }).click();
  const second = await login(page);
  expect(second).toMatchObject({ state: 'signed_in', welcomePending: true });
  await page.getByRole('dialog', { name: 'Bienvenue, Yanis' }).getByRole('button', { name: 'Passer' }).click();
  await signOut(page);

  await page.getByRole('button', { name: 'Samira Exemple' }).click();
  const repeatRequests = watchWelcome(page);
  const repeat = await login(page);
  expect(repeat.state).toBe('signed_in');
  expect(repeat.welcomePending).not.toBe(true);
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  await expect(page.getByRole('dialog', { name: /Bienvenue/ })).toHaveCount(0);
  expect(repeatRequests).toEqual([]);
});

test.describe('phone, Arabic and reduced motion', () => {
  test.use({ viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

  test('ordinary staff see a still welcome and no company guide', async ({ page }) => {
    await page.goto(`/enrol?lang=ar#c=${fixture().production}`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await createPin(page, true);

    const welcome = page.getByRole('dialog', { name: 'مرحباً، أمين' });
    const continueButton = welcome.getByRole('button', { name: 'متابعة' });
    await expect(continueButton).toBeFocused();
    await expect(welcome.getByRole('button')).toHaveCount(1);
    expect(await welcome.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
    const button = await continueButton.boundingBox();
    expect(button).not.toBeNull();
    expect(button!.height).toBeGreaterThanOrEqual(44);
    expect(button!.x).toBeGreaterThanOrEqual(0);
    expect(button!.x + button!.width).toBeLessThanOrEqual(320);
    await continueButton.click();
    await expect(welcome).toHaveCount(0);
    await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
    await expect(page).toHaveURL((url) => url.pathname === '/');

    const guideStatus = await op(page, 'onboarding.status', {});
    expect(guideStatus.status()).toBe(403);
    await page.goto('/premiers-pas?lang=ar');
    await expect(page.getByRole('alert').filter({ hasText: 'هذا الدليل مخصّص لمن يديرون الشركة أو فريقها.' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'بياناتك' })).toHaveCount(0);
  });
});
