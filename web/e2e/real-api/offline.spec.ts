// Work without internet, against the REAL API and the real build (service worker included), on a phone: the app is opened,
// the network is cut, the depot and the site go on, the network comes back. playwright.offline.config.ts (own ports).
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const PIN = '482913';
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8292}`;

interface Setup {
  companyId: string;
  userId: string;
  site: string;
  store: string;
  depot: string;
  wood: string;
  codes: { owner: string; second: string; admin: string };
}

async function setup(page: { request: BrowserContext['request'] }): Promise<Setup> {
  const r = await page.request.post(`${CONTROL}/offline/setup`);
  expect(r.ok(), await r.text()).toBe(true);
  return (await r.json()) as Setup;
}
const at = (s: Setup, what: string, location: string, qty?: number) => `${CONTROL}/offline/${what}?company=${s.companyId}&user=${s.userId}&item=${s.wood}&location=${location}${qty === undefined ? '' : `&qty=${qty}`}`;
const level = async (page: Page, s: Setup, location = s.store) => Number(await (await page.request.get(at(s, 'level', location))).text());
const deliver = async (page: Page, s: Setup, qty: number, location = s.store) => expect((await page.request.post(at(s, 'receive', location, qty))).ok()).toBe(true);

const missing = new Set<string>();
test.beforeEach(() => missing.clear());
test.afterEach(() => expect([...missing], 'files missing in tools/offline-worker.mjs').toEqual([]));

async function signIn(ctx: BrowserContext, code: string, replace = false): Promise<Page> {
  // without a connection every file of the app must come from the phone
  ctx.on('requestfailed', (r) => {
    if (r.url().includes('/assets/') && r.failure()?.errorText !== 'net::ERR_ABORTED') missing.add(new URL(r.url()).pathname);
  });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  if (replace) await page.getByRole('button', { name: 'Remplacer' }).click();
  await page.getByLabel(/^Code PIN/).fill(PIN);
  const again = page.getByLabel(/encore une fois/);
  if (await again.isVisible()) await again.fill(PIN);
  await page.getByRole('button', { name: /Enregistrer le code PIN|Se connecter|Entrer/ }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
}

/** The app's files and the read-ahead are on the phone. */
async function readyOffline(page: Page): Promise<void> {
  await page.goto('/hors-ligne');
  await expect(page.getByText(/Dernière mise à jour/)).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}
/** What the browser really holds. */
const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ copies: unknown[]; outbox: unknown[] }>((resolve) => {
        const open = indexedDB.open('mosaid-offline');
        open.onsuccess = () => {
          const tx = open.result.transaction(['copies', 'outbox']);
          const a = tx.objectStore('copies').getAll();
          const b = tx.objectStore('outbox').getAll();
          tx.oncomplete = () => {
            open.result.close();
            resolve({ copies: a.result as unknown[], outbox: b.result as unknown[] });
          };
        };
      }),
  );
const kept = (page: Page) => page.getByText(/C'est gardé sur ce téléphone/);
const stockUrl = (s: Setup) => `/a/chantiers/terrain?p=${s.site}&v=stock`;
const card = (page: Page) => page.locator('.o-cw-card', { hasText: 'Planche bois' });
async function use(page: Page, qty: string) {
  await card(page).getByRole('button', { name: 'Utilisé' }).click();
  const box = page.getByRole('dialog');
  await box.getByRole('textbox').fill(qty);
  await box.getByRole('button', { name: 'Utilisé' }).click();
}
async function count(page: Page, qty: string) {
  await card(page).getByRole('button', { name: 'Compter' }).click();
  const box = page.getByRole('dialog');
  await box.getByRole('textbox').fill(qty);
  await box.getByRole('button', { name: 'Compter' }).click();
}
const phone = (browser: Browser) => browser.newContext();

test('the site works with the network cut, the app closed and opened again, and everything arrives once', async ({ browser }) => {
  const mine = await phone(browser);
  const s = await setup(mine);
  const p = await signIn(mine, s.codes.owner);
  await readyOffline(p);
  await mine.setOffline(true);

  // material used: kept, and the quantity on screen follows
  await p.goto(stockUrl(s));
  await expect(card(p)).toContainText('10');
  await use(p, '3');
  await expect(kept(p)).toBeVisible();
  await expect(card(p)).toContainText('7');
  await expect(p.getByText('1 saisie à envoyer')).toBeVisible();

  // the app is closed and opened again, still without network
  await p.close();
  const q = await mine.newPage();
  await q.goto(stockUrl(s));
  await expect(card(q)).toContainText('7');
  expect(await level(q, s).catch(() => 10)).toBe(10);
  await count(q, '6');
  await expect(card(q)).toContainText('6');

  // a request to the office
  await q.goto(`/a/chantiers/demande?p=${s.site}`);
  await q.getByRole('textbox').first().fill('Sable 0/3');
  await q.getByRole('button', { name: /^Envoyer/ }).click();
  await expect(q).toHaveURL(/\/hors-ligne$/);
  await expect(q.getByText('Sable 0/3')).toBeVisible();
  await expect(q.getByText('3 saisies à envoyer')).toBeVisible();
  await q.screenshot({ path: 'test-results/offline-waiting.png', fullPage: true });

  // a screen that needs the network says so, and the way back still works
  await q.goto('/a/ventes/devis');
  await expect(q.getByRole('alert')).toContainText('Vérifiez votre connexion');
  missing.clear();
  await q.goto('/hors-ligne');

  // back: everything leaves by itself, in order, once
  await mine.setOffline(false);
  await expect(q.getByText('Rien à envoyer.')).toBeVisible({ timeout: 40_000 });
  expect(await level(q, s)).toBe(6);
  await q.goto(`/a/chantiers/terrain?p=${s.site}&v=demandes`);
  await expect(q.locator('.o-cw-card')).toHaveCount(1);
  await mine.close();
});

test('the phone died before the browser wrote its small marks: the app still opens without network', async ({ browser }) => {
  const mine = await phone(browser);
  const s = await setup(mine);
  const p = await signIn(mine, s.codes.owner);
  await readyOffline(p);
  await p.goto(stockUrl(s));
  await mine.setOffline(true);
  await use(p, '3');
  await expect(card(p)).toContainText('7');
  await p.evaluate(() => localStorage.clear());
  await p.close();
  const q = await mine.newPage();
  await q.goto(stockUrl(s));
  await expect(card(q)).toContainText('7');
  await mine.setOffline(false);
  await expect.poll(() => level(q, s), { timeout: 40_000 }).toBe(7);
  await mine.close();
});

test('two people on the same stock: uses add up; a count overtaken by a delivery waits for a decision', async ({ browser }) => {
  const ctx = await phone(browser);
  const s = await setup(ctx);
  const page = await signIn(ctx, s.codes.owner);
  await readyOffline(page);
  await page.goto(stockUrl(s));
  await expect(card(page)).toContainText('10');
  await ctx.setOffline(true);
  await use(page, '2');
  await expect(card(page)).toContainText('8');
  await count(page, '7');
  await expect(card(page)).toContainText('7');

  // meanwhile 30 more are delivered
  const other = await browser.newContext();
  const o = await other.newPage();
  await deliver(o, s, 30);
  await ctx.setOffline(false);

  // the use counts (10 + 30 - 2); the count does not: the person decides
  await expect(page.getByText(/1 saisie à vérifier/).first()).toBeVisible({ timeout: 40_000 });
  expect(await level(page, s)).toBe(38);
  await page.goto('/hors-ligne');
  await expect(page.getByText(/Le stock a changé entre-temps/)).toBeVisible();
  await page.screenshot({ path: 'test-results/offline-check.png', fullPage: true });
  await page.getByRole('button', { name: 'Garder mon chiffre' }).click();
  await expect(page.getByText('Rien à envoyer.')).toBeVisible();
  await expect(page.getByText(/Le stock a changé entre-temps/)).toHaveCount(0);
  expect(await level(page, s)).toBe(7);
  await other.close();
  await ctx.close();
});

test('the depot: a transfer to the site and a count sheet without network', async ({ browser }) => {
  const ctx = await phone(browser);
  const s = await setup(ctx);
  const page = await signIn(ctx, s.codes.owner);
  // a count sheet of the depot opened with the network
  const sheet = await page.request.post('/v1/op/stock_counts.start', { headers: { 'x-mosaid-web': '1', origin: 'http://localhost:4292' }, data: { clientEventId: crypto.randomUUID(), locationId: s.depot } });
  expect(sheet.ok(), await sheet.text()).toBe(true);
  const countId = ((await sheet.json()) as { data: { countId: string } }).data.countId;
  await readyOffline(page);
  await page.getByRole('button', { name: 'Mettre à jour maintenant' }).click();
  await expect(page.getByText("C'est à jour.")).toBeVisible({ timeout: 60_000 });
  await ctx.setOffline(true);

  await page.goto(`/a/inventaire/ajustements/${countId}`);
  const qty = page.getByRole('textbox', { name: /Compté.*Planche bois/ });
  await qty.fill('48');
  await qty.blur();
  await expect(page.getByText('1 saisie à envoyer')).toBeVisible();
  await qty.fill('47');
  await qty.blur();
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByRole('textbox', { name: /Compté.*Planche bois/ })).toHaveValue('47');
  await ctx.setOffline(false);
  await expect(page.getByText(/à envoyer|Pas de réseau|ne répond pas/)).toHaveCount(0, { timeout: 40_000 });
  await page.reload();
  await expect(page.getByRole('textbox', { name: /Compté.*Planche bois/ })).toHaveValue('47');

  // 5 of the 50 go to the site
  await ctx.setOffline(true);
  await page.goto('/a/inventaire/interne/new');
  await page.getByRole('combobox', { name: 'Emplacement de destination' }).selectOption({ label: 'Chantier 2026-0001 Villa Hors Ligne' });
  await page.getByRole('combobox', { name: 'Produit 1' }).fill('Planche');
  await page.getByRole('option', { name: /Planche bois/ }).click();
  await page.getByRole('textbox', { name: 'Quantité 1' }).fill('5');
  await page.getByRole('button', { name: 'Transférer le stock' }).click();
  await expect(page).toHaveURL(/\/hors-ligne$/);
  await expect(page.getByText('Planche bois')).toBeVisible();
  await page.goto(stockUrl(s));
  await expect(card(page)).toContainText('15');
  await ctx.setOffline(false);
  await expect.poll(() => level(page, s), { timeout: 40_000 }).toBe(15);
  expect(await level(page, s, s.depot)).toBe(45);
  await ctx.close();
});

test('the roll call is made without network and leaves from any screen', async ({ browser }) => {
  const ctx = await phone(browser);
  const s = await setup(ctx);
  const page = await signIn(ctx, s.codes.owner);
  await readyOffline(page);
  await ctx.setOffline(true);
  await page.goto(`/a/pointage/appel?p=${s.site}`);
  await expect(page.getByRole('heading', { name: 'Villa Hors Ligne' })).toBeVisible();
  await page.getByRole('group', { name: 'Hassan Maçon' }).getByRole('button', { name: 'Présent' }).click();
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText(/L'appel est gardé sur ce téléphone/)).toBeVisible();
  // closed, then opened again on another screen: it leaves from there
  await page.goto('/hors-ligne');
  await expect(page.getByText('1 saisie à envoyer')).toBeVisible();
  await ctx.setOffline(false);
  await expect(page.getByText('Rien à envoyer.')).toBeVisible({ timeout: 40_000 });
  await page.goto(`/a/pointage/appel?p=${s.site}`);
  await expect(page.getByText(/Présents : 1/)).toBeVisible();
  await ctx.close();
});

test('no price on the phone; another person signs in and finds none of it; switched off, the phone is emptied', async ({ browser }) => {
  const ctx = await phone(browser);
  const s = await setup(ctx);
  const page = await signIn(ctx, s.codes.owner);
  await readyOffline(page);
  const held = await stored(page);
  expect(held.copies.length).toBeGreaterThan(5);
  const text = JSON.stringify(held.copies);
  expect(text).toContain('Planche bois');
  expect(text.match(/"[a-zA-Z]*(Centimes|Rate|Bps)":\s*"?[1-9]/g)).toBeNull();

  await page.goto(stockUrl(s));
  await ctx.setOffline(true);
  await use(page, '1');
  await expect(kept(page)).toBeVisible();
  await page.getByRole('button', { name: /^Menu utilisateur/ }).click();
  await page.getByRole('menuitem', { name: /Se déconnecter|Déconnexion/ }).click();
  await expect(card(page)).toHaveCount(0);
  await ctx.setOffline(false);
  await page.close();

  // someone else on the same phone: the first person's work stays, unsent
  const other = await signIn(ctx, s.codes.admin, true);
  await readyOffline(other);
  await other.waitForTimeout(2000);
  expect(await level(other, s)).toBe(10);
  expect((await stored(other)).outbox).toHaveLength(1);
  await other.screenshot({ path: 'test-results/offline-other.png', fullPage: true });

  // the owner's switch goes off: at the next opening the copies and the app's files go
  expect((await other.request.post(`${CONTROL}/offline/off?company=${s.companyId}`)).ok()).toBe(true);
  await other.reload();
  await expect.poll(async () => (await stored(other)).copies.length, { timeout: 20_000 }).toBe(0);
  await expect.poll(() => other.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length + (await caches.keys()).length)).toBe(0);
  expect((await stored(other)).outbox).toHaveLength(1);
  await ctx.close();
});

test('in Arabic, right to left, on a phone', async ({ browser }) => {
  const ctx = await phone(browser);
  const s = await setup(ctx);
  const page = await signIn(ctx, s.codes.owner);
  await readyOffline(page);
  await page.evaluate(() => localStorage.setItem('mosaid.v1.ui.lang', JSON.stringify('ar')));
  await page.reload();
  await page.waitForTimeout(1500);
  await ctx.setOffline(true);
  await page.goto('/hors-ligne');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/offline-ar.png', fullPage: true });
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await ctx.close();
});

test('signing out without network empties the phone but keeps the work; nobody else sends it', async ({ browser }) => {
  const ctx = await phone(browser);
  const s = await setup(ctx);
  const page = await signIn(ctx, s.codes.owner);
  await readyOffline(page);
  await page.goto(stockUrl(s));
  await ctx.setOffline(true);
  await use(page, '4');
  await expect(kept(page)).toBeVisible();
  await page.getByRole('button', { name: /^Menu utilisateur/ }).click();
  await page.screenshot({ path: 'test-results/offline-menu.png' });
  await page.getByRole('menuitem', { name: /Se déconnecter|Déconnexion/ }).click();
  await expect(card(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#app')).toHaveCount(0);
  const left = await stored(page);
  expect([left.copies.length, left.outbox.length]).toEqual([0, 1]);
  // the network is back: signed out for real, then the same person signs in and the work leaves
  await ctx.setOffline(false);
  await page.reload();
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.keyboard.press('Enter');
  await expect.poll(() => level(page, s), { timeout: 40_000 }).toBe(6);
  await ctx.close();
});
