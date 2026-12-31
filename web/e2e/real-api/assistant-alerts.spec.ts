// The assistant's alerts (database 1634) against the REAL API: the owner says yes on their phone, the server looks and rings,
// what the phone shows, and what each tap opens. Drawn on a phone and on a computer, in French and in Arabic.
import { createECDH } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';

const PIN = '482913';
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8081}`;
const SHOTS = 'test-results/assistant-alerts-shots';
const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1440, height: 900 };
const SETTINGS = '/profil';

async function signIn(browser: Browser, code: string, viewport = COMPUTER): Promise<Page> {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport === PHONE, isMobile: viewport === PHONE, deviceScaleFactor: 2 });
  await ctx.grantPermissions(['notifications']);
  // Google's own service cannot be reached from a test: only its answer to the browser is invented
  await ctx.addInitScript((point) => {
    const key = Uint8Array.from(point);
    PushManager.prototype.getSubscription = async () => null;
    PushManager.prototype.subscribe = async () => ({
      endpoint: 'https://fcm.googleapis.com/fcm/send/phone-of-the-owner', options: {}, unsubscribe: async () => true,
      getKey: (n: string) => (n === 'auth' ? new Uint8Array(16).fill(7) : key).buffer,
    }) as never;
  }, [...createECDH('prime256v1').generateKeys()]);
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
}

test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

/** What the phone does with an alert: shown, then tapped. */
async function tap(page: Page, alert: object) {
  const worker = page.context().serviceWorkers().find((w) => w.url().endsWith('/alerts-sw.js'))!;
  return worker.evaluate(async (data) => {
    const me = self as unknown as EventTarget & { registration: ServiceWorkerRegistration };
    const Ev = globalThis as unknown as Record<'PushEvent' | 'NotificationEvent', new (type: string, init: object) => Event>;
    for (const n of await me.registration.getNotifications()) n.close();
    me.dispatchEvent(new Ev.PushEvent('push', { data: JSON.stringify(data) }));
    for (let i = 0; i < 50 && (await me.registration.getNotifications()).length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    const [n] = await me.registration.getNotifications();
    if (!n) return null;
    me.dispatchEvent(new Ev.NotificationEvent('notificationclick', { notification: n }));
    return n.tag;
  }, alert);
}

test('real API assistant alerts: yes on the phone, the morning round, the taps, no more', async ({ browser, request }) => {
  test.setTimeout(180_000);
  mkdirSync(SHOTS, { recursive: true });
  const codes = (await (await request.post(`${CONTROL}/assistant/setup`)).json()) as Record<'owner' | 'worker', string>;
  const round = async (at: string) => (await (await request.post(`${CONTROL}/assistant/round?at=${at}`)).json()) as { looked: number; sent: number; failed: number };
  const page = await signIn(browser, codes.owner, PHONE);

  await page.goto(SETTINGS);
  const business = page.getByRole('checkbox', { name: /Chaque matin à 8 h/ });
  const marches = page.getByRole('checkbox', { name: /Marchés publics/ });
  await expect(business).not.toBeChecked();
  await page.screenshot({ path: `${SHOTS}/settings-fr-phone.png` });
  await business.click();
  await expect(page.getByText(/Une alerte d'essai arrive/)).toBeVisible();
  await expect(business).toBeChecked();
  await marches.click();
  await expect(marches).toBeChecked();

  // the owner switches the nightly warnings on (1636), PIN asked; the night finds 25 000 DH taken in cash
  await page.goto('/a/comptabilite/reglages-finance');
  const switchOn = page.getByRole('button', { name: 'Activer (PIN)' });
  await expect(switchOn).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/warnings-switch-fr-phone.png`, fullPage: true });
  await switchOn.click();
  const pin = page.getByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  // the PIN typed at sign-in may still be fresh enough
  if (await pin.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await pin.getByRole('textbox').or(pin.locator('input')).first().fill(PIN);
    await pin.getByRole('button', { name: /Confirmer|Valider/ }).click();
  }
  await expect(page.getByRole('button', { name: 'Désactiver' })).toBeVisible();
  // their own rule (1639): a cash box above 20 000 DH, typed as people type it; the others stay empty
  const own = page.locator('[data-own-rules]');
  const till = own.getByLabel(/L’argent resté dans une caisse/);
  await till.fill('vingt mille');
  await expect(own.getByRole('alert')).toHaveText(/Écrivez un montant/);
  await expect(own.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  await till.fill('20 000 dh');
  await own.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(own.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  await page.reload();
  await expect(till).toHaveValue('20000');
  await expect(own.getByLabel(/Une dépense/)).toHaveValue('');
  await own.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/own-rules-fr-phone.png` });
  await page.goto('/a/comptabilite/reglages-finance?lang=ar');
  await expect(own.getByLabel(/المال الباقي في الصندوق/)).toHaveValue('20000');
  await own.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/own-rules-ar-phone.png` });
  await page.goto('/a/comptabilite/reglages-finance?lang=fr');
  expect(await (await request.post(`${CONTROL}/assistant/night`)).json()).toMatchObject([{ r: { status: 'ok', created: 2 } }]);

  // the hello, then the next morning at 10:00: the list, and the tender in seven days is six days away by then
  const day = (n: number, time: string) => new Date(`${new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)}T${time}:00Z`).toISOString();
  expect(await round(day(0, '02:00'))).toMatchObject({ sent: 1, failed: 0 });
  const nextMonday = (8 - new Date().getUTCDay()) % 7 || 7;
  expect((await round(day(nextMonday, '09:00'))).sent).toBeGreaterThanOrEqual(1);
  expect((await round(day(nextMonday, '09:01'))).sent).toBe(0);

  // the morning alert opens the assistant where the person is, with the list
  await page.goto('/apps');
  await expect(page.getByRole('button', { name: 'Mosaid IA', exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await tap(page, { title: "À voir aujourd'hui · Atlas", body: '1 produit à commander', go: 'assistant', lang: 'fr' })).toBe('assistant-assistant');
  const today = page.getByRole('region', { name: "À voir aujourd'hui" });
  await expect(today.getByRole('link', { name: /Produits à commander/ })).toBeVisible();
  await expect(today.getByRole('link', { name: /Marchés suivis/ })).toBeVisible();
  await expect(today.getByRole('link').first()).toHaveText(/Opérations à vérifier\s*2/);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/today-fr-phone.png` });
  await today.getByRole('link', { name: /Opérations à vérifier/ }).click();
  await expect(page).toHaveURL(/\/a\/comptabilite\/alertes-finance/);
  await expect(page.locator('main :not(option)', { hasText: /^Encaissement espèces/ }).last()).toBeVisible();
  await expect(page.getByText(/La caisse « Caisse » contient 25\s000\sDH : au-dessus de votre limite de 20\s000\sDH/).first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/warnings-fr-phone.png`, fullPage: true });
  await page.goto('/a/comptabilite/alertes-finance?lang=ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${SHOTS}/warnings-ar-phone.png`, fullPage: true });
  await page.goto('/?assistant=1&lang=fr');
  await today.getByRole('link', { name: /Documents à renouveler/ }).click();
  await expect(page).toHaveURL(/\/a\/documents\/pieces\?f=expiring,expired/);

  // the others open their screens; an address of somebody else's making opens nothing
  await tap(page, { title: 'x', body: 'y', go: 'tenders', lang: 'fr' });
  await expect(page).toHaveURL(/\/a\/marches\/recommandes/);
  await tap(page, { title: 'x', body: 'y', go: 'deadlines', lang: 'fr' });
  await expect(page).toHaveURL(/\/a\/marches\/echeances/);
  expect(await tap(page, { title: 'x', body: 'y', go: 'constructor', to: 'https://evil.example', lang: 'fr' })).toBe('chat-');

  // the app opened by the alert
  await page.goto('/?assistant=1');
  await expect(today).toBeVisible();
  await expect(page).not.toHaveURL(/assistant=1/);

  await page.goto(`${SETTINGS}?lang=ar`);
  await expect(page.getByRole('checkbox').first()).toBeChecked();
  await page.screenshot({ path: `${SHOTS}/settings-ar-phone.png` });
  await page.goto('/?assistant=1&lang=ar');
  await expect(page.locator('.mo-asst-today')).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/today-ar-phone.png` });

  await page.goto(`${SETTINGS}?lang=fr`);
  await business.click();
  await marches.click();
  await expect(marches).not.toBeChecked();
  expect((await round(day(nextMonday + 7, '09:00'))).looked).toBe(0);

  const pc = await signIn(browser, (await (await request.post(`${CONTROL}/assistant/setup`)).json() as typeof codes).owner);
  await pc.goto(SETTINGS);
  await expect(pc.getByRole('checkbox', { name: /Chaque matin à 8 h/ })).toBeVisible();
  await pc.screenshot({ path: `${SHOTS}/settings-fr-computer.png` });
  await pc.goto('/?assistant=1');
  await expect(pc.locator('.mo-asst-today')).toBeVisible();
  await pc.waitForTimeout(400);
  await pc.screenshot({ path: `${SHOTS}/today-fr-computer.png` });

  // a worker has nothing to be told: no switch
  const worker = await signIn(browser, codes.worker);
  await worker.goto(SETTINGS);
  await expect(worker.getByText('Alertes sur cet appareil')).toHaveCount(0);
});
