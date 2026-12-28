// A page that fails to load says so with the turning loop and comes back without a click (lib/recovery.ts, public/recover.js).
import { expect, test, type Page } from '@playwright/test';
import { mockApi } from './mock-api';

test.setTimeout(60_000);

/** The server: `up` answers as usual, down answers 502 (the API restarting behind Caddy). */
async function server(page: Page) {
  const state = { up: true, probes: 0 };
  await page.route('**/healthz', (route) => {
    state.probes++;
    return state.up ? route.fulfill({ json: { ok: true } }) : route.fulfill({ status: 502, body: '' });
  });
  await page.route('**/v1/**', (route) => (state.up ? route.fallback() : route.fulfill({ status: 502, body: '' })));
  return state;
}

test('a list the server could not give comes back by itself, in French and in Arabic', async ({ page }) => {
  for (const lang of ['fr', 'ar']) {
    await mockApi(page);
    const s = await server(page);
    await page.goto(`/apps?lang=${lang}`);
    await expect(page.locator('#contenu')).toBeVisible();
    s.up = false;
    await page.evaluate(() => {
      history.pushState({}, '', '/a/ventes/devis');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    const failed = page.locator('#contenu .o-state--error').first();
    await expect(failed).toContainText(lang === 'fr' ? 'Nouvel essai automatique' : 'نعيد المحاولة تلقائياً');
    await expect(failed.locator('.o-loop')).toBeVisible();
    s.up = true;
    await expect(page.locator('.o-list-view .o-list__row, .o-list-view .o-card').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.o-state--error')).toHaveCount(0);
    await page.unrouteAll();
  }
});

test('the app opened while the server is down opens by itself when it is back', async ({ page }) => {
  await mockApi(page);
  const s = await server(page);
  s.up = false;
  await page.goto('/apps');
  await expect(page.locator('.o-loop-line')).toBeVisible();
  s.up = true;
  await expect(page.locator('#contenu')).toBeVisible({ timeout: 30_000 });
});

test('a screen whose file is gone (a new version was put online) opens the page again', async ({ page }) => {
  await mockApi(page);
  await server(page);
  await page.goto('/apps');
  await expect(page.locator('#contenu')).toBeVisible();
  let gone = true;
  let opened = 0;
  page.on('load', () => { opened++; });
  // what Caddy answers for a file of the old version: the page itself
  await page.route('**/assets/*.js', (route) => (gone ? route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }) : route.fallback()));
  await page.evaluate(() => {
    history.pushState({}, '', '/a/contacts/contacts?view=list');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.locator('.o-state--error .o-loop')).toBeVisible();
  opened = 0;
  gone = false;
  await expect.poll(() => opened, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page).toHaveURL(/contacts\/contacts/);
  await expect(page.locator('.o-list-view')).toBeVisible();
});

test('the app\'s own files do not come: no white page, and three reloads at most', async ({ page }) => {
  await mockApi(page);
  await server(page);
  let cut = true;
  await page.route('**/assets/index-*.js', (route) => (cut ? route.abort() : route.fallback()));
  await page.goto('/apps');
  await expect(page.locator('.recover__loop')).toBeVisible();
  cut = false;
  await expect(page.locator('#contenu')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.recover')).toHaveCount(0);

  cut = true;
  await page.evaluate(() => localStorage.setItem('mosaid.v1.recover.reloads', JSON.stringify({ n: 3, at: Date.now() })));
  await page.reload();
  await expect(page.locator('.recover__stop')).toBeVisible();
  await expect(page.locator('.recover button')).toBeVisible();
});

test('a slow connection is not a failed one: nothing reloads while the Arabic words are on their way', async ({ page }) => {
  await mockApi(page);
  await server(page);
  await page.route('**/assets/*.js', async (route) => {
    if (!/\/assets\/(index|zod-init)-/.test(route.request().url())) await new Promise((done) => setTimeout(done, 5_000));
    await route.fallback();
  });
  let opened = 0;
  page.on('load', () => { opened++; });
  await page.goto('/apps?lang=ar');
  await page.waitForTimeout(4_000);
  await expect(page.locator('.recover')).toHaveCount(0);
  await expect(page.locator('#contenu')).toBeVisible({ timeout: 40_000 });
  expect(opened).toBe(1);
});

test('the server drops while someone is typing: the screen and the words stay', async ({ page }) => {
  await mockApi(page);
  const s = await server(page);
  await page.goto('/a/ventes/devis');
  await expect(page.locator('#contenu')).toBeVisible();
  const search = page.locator('.o-searchview__input');
  await search.fill('Atlas');
  s.up = false;
  // the rights are read again in the background when the person comes back to the tab
  const read = page.waitForResponse((r) => r.status() === 502);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  await read;
  await page.waitForTimeout(5_000);
  await expect(page.locator('#contenu')).toBeVisible();
  await expect(search).toHaveValue('Atlas');
});
