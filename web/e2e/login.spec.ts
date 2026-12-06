// The password sign-in screen (no_device, "Connexion à Mosaid") after the split-screen redesign: keyboard order,
// the show-password toggle's state, the refused sign-in, the half-typed identifier, the loading state, and no
// sideways scroll on a 375 px phone (French and Arabic). The API is answered by fixtures (invented values only).
import { expect, test, type Page } from '@playwright/test';
import { mockApi } from './mock-api';

const LOGIN = '0612345678';

async function open(page: Page, login: () => { status: number; body: unknown } = () => ({ status: 401, body: { code: 'invalid_login' } })) {
  await mockApi(page, {
    routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'no_device' } },
      'POST /v1/web/password/reset/available': { status: 200, body: { available: true } },
      'POST /v1/web/password/login': login,
    },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Connexion à Mosaid' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mot de passe oublié ?' })).toBeVisible();
}

test('keyboard order: language, identifier, password, show password, Continuer, forgotten password, owner recovery', async ({ page }) => {
  await open(page);
  await page.getByLabel('Identifiant').fill(LOGIN);
  await page.getByLabel('Mot de passe', { exact: true }).fill('un-essai-quelconque');
  const order = [
    page.getByLabel('Identifiant'),
    page.getByLabel('Mot de passe', { exact: true }),
    page.getByRole('button', { name: 'Afficher le mot de passe' }),
    page.getByRole('button', { name: 'Continuer' }),
    page.getByRole('button', { name: 'Mot de passe oublié ?' }),
    page.getByRole('button', { name: 'Propriétaire : code oublié ou compte bloqué ?' }),
  ];
  await page.getByRole('button', { name: 'العربية' }).focus();
  for (const el of order) {
    await page.keyboard.press('Tab');
    await expect(el).toBeFocused();
  }
});

test('Enter (the phone keyboard\'s "next") on the identifier goes on to the empty password, and sends nothing', async ({ page }) => {
  await open(page);
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/v1/web/password/login')) sent.push(r.url());
  });
  const id = page.getByLabel('Identifiant');
  await expect(id).toHaveAttribute('enterkeyhint', 'next');
  await id.fill(LOGIN);
  await id.press('Enter');
  await expect(page.getByLabel('Mot de passe', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Mot de passe', { exact: true })).toHaveAttribute('enterkeyhint', 'go');
  expect(sent).toHaveLength(0);
});

test('dark theme: the logo with the white word (indigo m) replaces the dark-ink one', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.mo-logo--dark')).toBeVisible();
  await expect(page.locator('.mo-logo--light')).toBeHidden();
  await expect(page.getByRole('img', { name: 'Mosaid' })).toHaveCount(1);
});

test('show password: one name, its state in aria-pressed, the field switches type and keeps its value', async ({ page }) => {
  await open(page);
  const field = page.getByLabel('Mot de passe', { exact: true });
  const toggle = page.getByRole('button', { name: 'Afficher le mot de passe' });
  await field.fill('secret-de-test');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(field).toHaveAttribute('type', 'password');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(field).toHaveAttribute('type', 'text');
  await expect(field).toHaveValue('secret-de-test');
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(field).toHaveAttribute('type', 'password');
});

test('refused sign-in: the sentence in an alert, both fields marked, the password emptied and focused', async ({ page }) => {
  await open(page);
  await page.getByLabel('Identifiant').fill(LOGIN);
  await page.getByLabel('Mot de passe', { exact: true }).fill('mauvais-mot-de-passe');
  await page.getByRole('button', { name: 'Continuer' }).click();
  await expect(page.getByRole('alert')).toHaveText('Identifiant ou mot de passe incorrect. Après 5 essais incorrects, attendez 15 minutes (plus longtemps si cela recommence).');
  await expect(page.getByLabel('Mot de passe', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('Mot de passe', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Identifiant')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Mot de passe', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('login-error.png');
});

test('half-typed identifier: said under the field when it is left, gone once it is complete', async ({ page }) => {
  await open(page);
  const id = page.getByLabel('Identifiant');
  await id.fill('061');
  await page.keyboard.press('Tab');
  await expect(page.getByText('Tapez un numéro de téléphone ou un e-mail complet.')).toBeVisible();
  await expect(id).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('button', { name: 'Continuer' })).toBeDisabled();
  await id.fill(LOGIN);
  await expect(page.getByText('Votre numéro de téléphone ou votre e-mail.')).toBeVisible();
  await expect(id).toHaveAttribute('aria-invalid', 'false');
});

test('loading: the button says Connexion… and stays busy until the server answers', async ({ page }) => {
  await open(page);
  await page.route('**/v1/web/password/login', () => new Promise(() => {}));
  await page.getByLabel('Identifiant').fill(LOGIN);
  await page.getByLabel('Mot de passe', { exact: true }).fill('un-essai-quelconque');
  await page.getByRole('button', { name: 'Continuer' }).click();
  const busy = page.getByRole('button', { name: 'Connexion…' });
  await expect(busy).toBeDisabled();
  await expect(busy).toHaveAttribute('aria-busy', 'true');
});

for (const lang of ['fr', 'ar'] as const) {
  test(`375 px phone, ${lang}: one column, no sideways scroll`, async ({ page }, info) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await open(page);
    if (lang === 'ar') {
      await page.getByRole('button', { name: 'العربية' }).click();
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    }
    await page.evaluate(() => document.fonts.ready);
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    expect(widths.scroll).toBeLessThanOrEqual(widths.client);
    // one column: the trust and publisher lines come under the form, which fits the phone's width
    const form = (await page.locator('form').boundingBox())!;
    const trust = (await page.locator('.mo-auth__trust').boundingBox())!;
    expect(trust.y).toBeGreaterThan(form.y + form.height);
    expect(form.x).toBeGreaterThanOrEqual(0);
    expect(form.x + form.width).toBeLessThanOrEqual(375);
    if (lang === 'ar' && info.project.name === 'phone') await expect(page).toHaveScreenshot('login-ar-375.png');
  });
}

test('desktop: the form on the reading-start side, what Mosaid is and who publishes it on the other', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'split screen is a desktop layout');
  await open(page);
  const form = (await page.locator('form').boundingBox())!;
  const aside = page.getByRole('complementary');
  await expect(aside.getByRole('heading', { name: 'Toute votre gestion au même endroit' })).toBeVisible();
  await expect(aside.getByText('Édité par RISMA Technologies SASU')).toBeVisible();
  const box = (await aside.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(form.x + form.width);
  await page.getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const formAr = (await page.locator('form').boundingBox())!;
  const boxAr = (await page.getByRole('complementary').boundingBox())!;
  expect(boxAr.x + boxAr.width).toBeLessThanOrEqual(formAr.x);
});

// The live state: the installable app is on, so the 12-digit code is offered, closed, as the second way in (SaaSFrame
// polish 2026-12-06). Phone and desktop, French open and closed, Arabic closed.
test('code à 12 chiffres: closed under the form, opens in place, French and Arabic', async ({ page }) => {
  await mockApi(page, {
    routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'no_device', pwa: 'on' } },
      'POST /v1/web/password/reset/available': { status: 200, body: { available: true } },
    },
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Connexion à Mosaid' })).toBeVisible();
  const toggle = page.getByRole('button', { name: 'J’ai un code à 12 chiffres' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Code à 12 chiffres')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('login-code-closed.png', { fullPage: true });
  await toggle.click();
  await expect(page.getByLabel('Code à 12 chiffres')).toBeFocused();
  await expect(page).toHaveScreenshot('login-code-open.png', { fullPage: true });
  await page.getByRole('button', { name: 'Fermer' }).click();
  await page.getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('button', { name: 'عندي رمز من 12 رقماً' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot('login-code-ar.png', { fullPage: true });
});
