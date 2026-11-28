// Login journey in the built app, the API answered by fixtures.
// The same journey against the real API: e2e/real-api/ (npm run e2e:api).
import { expect, test } from '@playwright/test';
import { mockApi } from './mock-api';

const CODE = 'A'.repeat(20) + 'b'.repeat(20) + '_-9';
const PIN = '482913';

test('enrol link -> choose PIN -> app -> logout -> login', async ({ page }) => {
  let state = 'no_device';
  const seen = await mockApi(page, {
    routes: {
      'GET /v1/web/session': () => ({ status: 200, body: { state, displayName: 'Samir Démo' } }),
      'POST /v1/web/enrol': () => {
        state = 'needs_pin';
        return { status: 200, body: { needsPin: true } };
      },
      'POST /v1/web/pin': { status: 200, body: { ok: true } },
      'POST /v1/web/login': () => {
        state = 'signed_in';
        return { status: 200, body: { expiresInSeconds: 43200 } };
      },
      'POST /v1/web/logout': () => {
        state = 'signed_out';
        return { status: 200, body: { ok: true } };
      },
    },
  });

  await page.goto(`/enrol#c=${CODE}`);
  await expect(page.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(page.url()).not.toContain(CODE);

  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();

  // signed in; an op went through (me.permissions answered by the fixtures)
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', '5');

  const stored = await page.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie }));
  expect(stored).not.toContain(PIN);
  expect(page.url()).not.toContain(PIN);
  expect(seen.filter((r) => r.webHeader !== '1')).toEqual([]);
  expect(seen.find((r) => r.path === '/v1/web/enrol')?.body).toEqual({ code: CODE });

  await page.getByRole('button', { name: 'Menu utilisateur' }).click();
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(page.getByText('Bonjour Samir Démo')).toBeVisible();
});

test('A4: stacked buttons on phone Login and PIN screens have at least 12 px vertical gap', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  // Login screen (no_device): Continuer / Mot de passe oublié
  await mockApi(page, {
    routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'no_device' } },
      'POST /v1/web/password/reset/available': { status: 200, body: { available: true } },
    },
  });
  await page.goto('/');
  const loginPrimary = page.getByRole('button', { name: 'Continuer' });
  const loginSecondary = page.getByRole('button', { name: /Mot de passe oublié/i });
  await expect(loginPrimary).toBeVisible();
  await expect(loginSecondary).toBeVisible();
  const la = (await loginPrimary.boundingBox())!;
  const lb = (await loginSecondary.boundingBox())!;
  expect(lb.y - (la.y + la.height)).toBeGreaterThanOrEqual(11.5);

  // PIN screen (signed_out): Se connecter / Propriétaire : code oublié…
  await mockApi(page, {
    routes: {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_out', displayName: 'Samir Démo' } },
    },
  });
  await page.goto('/');
  const primary = page.getByRole('button', { name: 'Se connecter' });
  const secondary = page.getByRole('button', { name: /code oublié/i });
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();
  const a = (await primary.boundingBox())!;
  const b = (await secondary.boundingBox())!;
  expect(b.y - (a.y + a.height)).toBeGreaterThanOrEqual(11.5);
});

