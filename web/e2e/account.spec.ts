// 0194 S4 in the built app, the API answered by fixtures (invented people and passwords): "Mot de passe oublié ?"
// stays hidden unless the server says it can send e-mail codes (today: no provider, hidden), and a signed-in
// person changes his password from Mon profil (PIN asked again, then the change).
import { expect, test, type Page } from '@playwright/test';
import { accountGet } from '@erp/contract';
import { fixture } from '../src/api/transport';
import { mockApi, signedIn } from './mock-api';

const CURRENT = 'ancien mot de passe vert';
const NEXT = 'nouveau mot du soleil';
const PIN = '507318';
const noDevice = { 'GET /v1/web/session': { status: 200, body: { state: 'no_device' } } };

async function nothingKept(page: Page, secrets: string[]) {
  const stored = await page.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie }));
  for (const s of secrets) {
    expect(stored).not.toContain(s);
    expect(page.url()).not.toContain(s);
  }
}

test('"Mot de passe oublié ?" hidden: no answer (older server) and available: false (no e-mail provider)', async ({ page }) => {
  for (const routes of [noDevice, { ...noDevice, 'POST /v1/web/password/reset/available': { status: 200, body: { available: false } } }]) {
    const seen = await mockApi(page, { routes });
    await page.goto('/');
    await expect(page.getByLabel('Identifiant')).toBeVisible();
    await expect.poll(() => seen.filter((r) => r.path === '/v1/web/password/reset/available').length).toBe(1);
    await expect(page.getByRole('button', { name: 'Mot de passe oublié ?' })).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('"Mot de passe oublié ?" shown only when the server says available: true; it opens the reset screen', async ({ page }) => {
  await mockApi(page, { routes: { ...noDevice, 'POST /v1/web/password/reset/available': { status: 200, body: { available: true } } } });
  await page.goto('/');
  await page.getByRole('button', { name: 'Mot de passe oublié ?' }).click();
  await expect(page.getByRole('heading', { name: 'Mot de passe oublié' })).toBeVisible();
  await expect(page.getByLabel('E-mail du compte')).toBeVisible();
});

test('Mon profil: change the password (PIN asked again, then sent once more)', async ({ page }) => {
  let pinAsked = false;
  const seen = await mockApi(page, {
    first: [fixture(accountGet, { email: 'samir@exemple.test', emailVerified: true, emailClaim: null, hasPassword: true })],
    routes: {
      ...signedIn,
      'POST /v1/web/account/password': () => {
        if (!pinAsked) return { status: 401, body: { code: 'pin_required' } };
        return { status: 200, body: { ok: true } };
      },
      'POST /v1/auth/step-up': () => {
        pinAsked = true;
        return { status: 200, body: { ok: true } };
      },
    },
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Menu utilisateur' }).click();
  await page.getByRole('menuitem', { name: 'Mon profil' }).click();
  await expect(page.getByRole('heading', { name: 'Mon profil' })).toBeVisible();
  await expect(page.getByText('samir@exemple.test (confirmé)')).toBeVisible();
  // no e-mail provider: no confirmation box anywhere
  await expect(page.getByText('Confirmez votre e-mail')).toHaveCount(0);
  await page.getByLabel('Mot de passe actuel').fill(CURRENT);
  await page.getByLabel('Nouveau mot de passe').fill(NEXT);
  await page.getByLabel('Le même mot de passe, encore une fois').fill(NEXT);
  await page.getByRole('button', { name: 'Changer le mot de passe' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/^Code PIN/).fill(PIN);
  await dialog.getByRole('button', { name: 'Valider' }).click();
  await expect(page.getByText('Mot de passe changé.')).toBeVisible();
  await expect(page.getByLabel('Mot de passe actuel')).toHaveValue('');
  expect(seen.filter((r) => r.path === '/v1/web/account/password').map((r) => r.body)).toEqual([
    { current: CURRENT, next: NEXT },
    { current: CURRENT, next: NEXT },
  ]);
  expect(seen.filter((r) => r.path.startsWith('/v1/web/account') && r.webHeader !== '1')).toEqual([]);
  await nothingKept(page, [CURRENT, NEXT, PIN]);
});
