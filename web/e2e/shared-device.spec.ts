// 0155: the shared shop / site device in the built app, the API answered by fixtures. The device shows the
// faces of the people it may sign in; a person taps his face and types his own PIN. Placeholder names
// and no real photo (the photo route answers no image here, so the tile shows the initial instead).
import { expect, test } from '@playwright/test';
import { mockApi } from './mock-api';

const PIN = '482913';
const U1 = '00000000-0000-4000-8000-0000000000a1';
const U2 = '00000000-0000-4000-8000-0000000000a2';

test('shared device: faces -> tap -> PIN -> app -> logout -> faces again', async ({ page }) => {
  let state = 'shared';
  let wrong = 0;
  const seen = await mockApi(page, {
    routes: {
      'GET /v1/web/session': () => ({ status: 200, body: { state, displayName: state === 'shared' ? 'Tablette chantier' : 'Samira Exemple' } }),
      'GET /v1/web/shared/faces': {
        status: 200,
        body: {
          faces: [
            { userId: U1, displayName: 'Karim Exemple', faceFileId: '00000000-0000-4000-8000-0000000000f1' },
            { userId: U2, displayName: 'Samira Exemple', faceFileId: '00000000-0000-4000-8000-0000000000f2' },
          ],
        },
      },
      'POST /v1/web/shared/login': (body) => {
        const b = body as { userId: string; pin: string };
        if (b.pin !== PIN) {
          wrong += 1;
          return { status: 401, body: { code: 'invalid_login' } };
        }
        state = 'signed_in';
        return { status: 200, body: { expiresInSeconds: 1800 } };
      },
      'POST /v1/web/logout': () => {
        state = 'shared';
        return { status: 200, body: { ok: true } };
      },
    },
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sélection du profil' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Karim Exemple' })).toBeVisible();

  // Wrong person first: back to the faces.
  await page.getByRole('button', { name: 'Karim Exemple' }).click();
  await page.getByRole('button', { name: "Ce n'est pas moi" }).click();

  await page.getByRole('button', { name: 'Samira Exemple' }).click();
  await expect(page.getByText('Bonjour Samira Exemple')).toBeVisible();
  await page.getByLabel(/^Code PIN/).fill('111222');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByText('Code PIN incorrect.')).toBeVisible();
  expect(wrong).toBe(1);

  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', '5');
  expect(seen.filter((r) => r.path === '/v1/web/shared/login').at(-1)?.body).toEqual({ userId: U2, pin: PIN });
  // every JSON call carried the browser header (the <img> photo loads are plain GETs, no header needed)
  expect(seen.filter((r) => !r.path.startsWith('/v1/shared-faces/') && r.webHeader !== '1')).toEqual([]);

  const stored = await page.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage }, c: document.cookie }));
  expect(stored).not.toContain(PIN);
  expect(page.url()).not.toContain(PIN);

  await page.getByRole('button', { name: 'Menu utilisateur' }).click();
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
  await expect(page.getByRole('heading', { name: 'Sélection du profil' })).toBeVisible();
});
