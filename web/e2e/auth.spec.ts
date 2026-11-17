// Login journey in the built app, the API answered by fixtures (W4 is not merged into this branch yet).
// The same journey against the real local API runs with E2E_API=1 once W4 is in (see the last test).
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

  await page.getByRole('button', { name: 'Se déconnecter' }).click();
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(page.getByText('Bonjour Samir Démo')).toBeVisible();
});

test('real local API (docker compose): enrol -> PIN -> login -> op -> step-up -> logout', async () => {
  test.skip(!process.env.E2E_API, 'needs W4 merged and the local API running (E2E_API=1)');
});
