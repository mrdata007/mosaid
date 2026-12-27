// Messages (database 1628) against the REAL API: the owner turns it on, two office people write to each other and see it
// arrive by themselves (text, Arabic, a photo), a third is in a group; the owner reads a private conversation and that look
// is in the log; a worker, an outsider of the chat and another company get nothing. Drawn on a phone and on a computer.
import { createECDH } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';

const PIN = '482913';
const CONTROL = `http://127.0.0.1:${process.env.MOSAID_E2E_CONTROL_PORT ?? 8081}`;
const SHOTS = 'test-results/messages-shots';
// a 1 x 1 PNG
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1440, height: 900 };

async function signIn(browser: Browser, code: string, viewport = COMPUTER): Promise<Page> {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport === PHONE, isMobile: viewport === PHONE });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return page;
}

function op<T = unknown>(page: Page, name: string, input: object): Promise<{ status: number; data: T; code?: string }> {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
      const j = (await r.json()) as { data?: unknown; code?: string };
      return { status: r.status, data: j.data as never, code: j.code };
    },
    [name, input] as const,
  );
}

// the pages ask for news by themselves: none may go on during the next test (one database connection for all)
test.afterEach(async ({ browser }) => {
  for (const c of browser.contexts()) await c.close();
});

const box = (page: Page) => page.getByRole('textbox', { name: 'Écrire un message' });
const said = (page: Page, text: string) => page.locator('.mo-msg-item__text', { hasText: text });

test('real API Messages: switch, two people, a photo, a group, monitoring with its log, and every wall', async ({ browser, request }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const codes = (await (await request.post(`${CONTROL}/messages/setup`)).json()) as Record<'owner' | 'ventes' | 'achats' | 'worker' | 'other', string>;
  const owner = await signIn(browser, codes.owner);
  const salma = await signIn(browser, codes.ventes);

  // off for a new company: nobody sees it
  await expect(owner.getByRole('link', { name: /^Messages/ })).toHaveCount(0);
  expect((await op(salma, 'team_chat.list', {})).status).toBe(409);
  await owner.goto('/a/parametres/general?section=metiers');
  await owner.getByRole('checkbox', { name: /Activer Messages/ }).click();
  await expect(owner.getByRole('link', { name: 'Messages', exact: true }).first()).toBeVisible();

  // Salma writes first, on a computer; Omar has a phone
  await salma.goto('/a/messages/discussions');
  await expect(salma.getByText('Aucune discussion')).toBeVisible();
  await salma.screenshot({ path: `${SHOTS}/empty-fr-computer.png` });
  await salma.getByRole('button', { name: 'Nouveau message' }).click();
  await expect(salma.getByRole('dialog').getByRole('button', { name: /Hassan Ouvrier/ })).toHaveCount(0);
  await salma.screenshot({ path: `${SHOTS}/new-fr-computer.png` });
  await salma.getByRole('dialog').getByRole('button', { name: /عمر العلوي/ }).click();
  await box(salma).fill('Bonjour Omar, il reste combien de panneaux de chêne ?');
  await box(salma).press('Enter');
  await expect(said(salma, 'panneaux de chêne')).toBeVisible();

  const omar = await signIn(browser, codes.achats, PHONE);
  await omar.goto('/apps');
  await omar.getByRole('link', { name: 'Messages : 1 non lu' }).click();
  await omar.getByRole('link', { name: /Salma Bennis/ }).click();
  await expect(said(omar, 'panneaux de chêne')).toBeVisible();
  await box(omar).fill('السلام عليكم سلمى\nبقي 24 لوحًا، سأرسل لك صورة.');
  await omar.getByRole('button', { name: 'Envoyer' }).click();
  // it arrives by itself on the other screen
  await expect(said(salma, 'بقي 24 لوحًا')).toBeVisible({ timeout: 10_000 });
  await omar.getByTestId('chat-files').setInputFiles({ name: 'stock chêne.png', mimeType: 'image/png', buffer: PHOTO });
  await omar.getByRole('button', { name: 'Envoyer' }).click();
  const photo = salma.getByRole('link', { name: 'Photo : stock chêne.png' });
  await expect(photo).toBeVisible({ timeout: 10_000 });
  const photoUrl = (await photo.getAttribute('href'))!;
  expect((await salma.request.get(photoUrl)).status()).toBe(200);
  await expect(photo.locator('img')).toHaveJSProperty('naturalWidth', 1);
  await salma.mouse.move(0, 0);
  await salma.screenshot({ path: `${SHOTS}/chat-fr-computer.png` });
  await omar.screenshot({ path: `${SHOTS}/chat-fr-phone.png` });
  // Omar has it open: nothing left to count
  await expect.poll(async () => (await op<{ unread: number }>(omar, 'team_chat.state', {})).data.unread).toBe(0);

  // Salma deletes a message: gone for Omar by itself
  await box(salma).fill('Mot de passe : 1234');
  await box(salma).press('Enter');
  await expect(said(omar, 'Mot de passe')).toBeVisible({ timeout: 10_000 });
  await salma.getByRole('button', { name: 'Supprimer ce message' }).last().click();
  await salma.getByRole('dialog').getByRole('button', { name: 'Supprimer ce message' }).click();
  await expect(said(omar, 'Mot de passe')).toHaveCount(0, { timeout: 10_000 });

  // a group, in Arabic too
  await omar.getByRole('button', { name: 'Retour aux discussions' }).click();
  await omar.getByRole('button', { name: 'Nouveau groupe' }).click();
  await omar.getByLabel('Nom du groupe').fill('Livraisons Fès');
  await omar.getByRole('checkbox', { name: 'Salma Bennis' }).check();
  await omar.screenshot({ path: `${SHOTS}/group-fr-phone.png` });
  await omar.getByRole('button', { name: 'Créer le groupe' }).click();
  await box(omar).fill('Camion prêt à 14 h.');
  await omar.getByRole('button', { name: 'Envoyer' }).click();
  await expect(said(omar, 'Camion prêt')).toBeVisible();
  for (const [page, name] of [[omar, 'phone'], [salma, 'computer']] as const) {
    await page.goto('/a/messages/discussions?lang=ar');
    await expect(page.getByRole('heading', { name: 'المحادثات' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Livraisons Fès/ })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/list-ar-${name}.png` });
    await page.getByRole('link', { name: name === 'phone' ? /^\s*Salma Bennis/ : /^\s*عمر العلوي/ }).click();
    await expect(said(page, 'بقي 24 لوحًا')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/chat-ar-${name}.png` });
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.screenshot({ path: `${SHOTS}/chat-ar-dark-${name}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }

  // the owner is in none of these: the normal screen shows nothing, monitoring reads all of it, and it is written down
  await owner.goto('/a/messages/discussions');
  await expect(owner.getByText('Aucune discussion')).toBeVisible();
  await owner.goto('/a/messages/controle');
  await owner.screenshot({ path: `${SHOTS}/monitor-list-computer.png` });
  await owner.getByRole('link', { name: /Salma Bennis.*عمر العلوي|عمر العلوي.*Salma Bennis/ }).filter({ hasText: /5 messages|4 messages/ }).click();
  await expect(said(owner, 'Mot de passe : 1234')).toBeVisible();
  await expect(owner.getByText('Supprimé par son auteur')).toBeVisible();
  await owner.screenshot({ path: `${SHOTS}/monitor-computer.png` });
  expect((await owner.request.get(photoUrl)).status()).toBe(200);
  await owner.goto('/a/messages/journal');
  await expect(owner.getByText(/^Karim Patron a ouvert :/)).toHaveCount(1);
  await owner.screenshot({ path: `${SHOTS}/log-computer.png` });

  // the walls, asked straight from the server
  const chat = (await op<{ id: string; kind: string }[]>(salma, 'team_chat.list', {})).data.find((c) => c.kind === 'direct')!.id;
  expect((await op(owner, 'team_chat.thread', { chatId: chat })).status).toBe(404);
  expect((await op(salma, 'team_chat.monitor_thread', { chatId: chat })).status).toBe(403);
  const worker = await signIn(browser, codes.worker, PHONE);
  expect((await op(worker, 'team_chat.list', {})).status).toBe(403);
  expect((await worker.request.get(photoUrl)).status()).toBe(404);
  const neighbour = await signIn(browser, codes.other);
  expect((await op(neighbour, 'company.set_team_chat', { on: true })).status).toBe(200);
  expect((await op(neighbour, 'team_chat.thread', { chatId: chat })).status).toBe(404);
  expect((await op(neighbour, 'team_chat.monitor_thread', { chatId: chat })).status).toBe(404);
  expect((await neighbour.request.get(photoUrl)).status()).toBe(404);

  // off again: gone from the screens at once, nothing lost
  await op(owner, 'company.set_team_chat', { on: false });
  expect((await op(salma, 'team_chat.list', {})).status).toBe(409);
  expect((await salma.request.get(photoUrl)).status()).not.toBe(200);
  await op(owner, 'company.set_team_chat', { on: true });
  expect((await op<unknown[]>(salma, 'team_chat.list', {})).data).toHaveLength(2);
});

test('real API Messages: alerts on the phone, from the tap to the chat it opens', async ({ browser, request }) => {
  test.setTimeout(120_000);
  mkdirSync(SHOTS, { recursive: true });
  const codes = (await (await request.post(`${CONTROL}/messages/setup`)).json()) as Record<'owner' | 'ventes' | 'achats', string>;
  const owner = await signIn(browser, codes.owner);
  expect((await op(owner, 'company.set_team_chat', { on: true })).status).toBe(200);
  const salma = await signIn(browser, codes.ventes);
  const omar = await signIn(browser, codes.achats, PHONE);
  await omar.context().grantPermissions(['notifications']);
  // Google's own service cannot be reached from a test: only its answer to the browser is invented
  await omar.context().addInitScript((point) => {
    let on = false;
    const key = Uint8Array.from(point);
    let served: ArrayBuffer;
    const sub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/phone-of-omar',
      get options() { return { applicationServerKey: served }; },
      getKey: (n: string) => (n === 'auth' ? new Uint8Array(16).fill(7) : key).buffer,
      unsubscribe: async () => !(on = false),
    };
    PushManager.prototype.getSubscription = async () => (on ? (sub as never) : null);
    PushManager.prototype.subscribe = async (o) => {
      const raw = atob(String(o!.applicationServerKey).replaceAll('-', '+').replaceAll('_', '/'));
      served = Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer;
      on = true;
      return sub as never;
    };
  }, [...createECDH('prime256v1').generateKeys()]);
  await omar.goto('/a/messages/discussions');
  await expect(omar.getByRole('button', { name: 'Activer les alertes' })).toBeVisible();
  await omar.screenshot({ path: `${SHOTS}/alerts-off-fr-phone.png` });
  await omar.getByRole('button', { name: 'Activer les alertes' }).click();
  await expect(omar.getByText(/vous voyez qui écrit, jamais le texte/)).toBeVisible();
  await omar.screenshot({ path: `${SHOTS}/alerts-on-fr-phone.png` });

  const chat = (await op<{ id: string }>(salma, 'team_chat.open', { userId: (await op<{ me: string }>(omar, 'team_chat.state', {})).data.me })).data.id;
  const write = (body: string) => op(salma, 'team_chat.send', { chatId: chat, clientEventId: crypto.randomUUID(), body, files: [] });
  const sent = async () => ((await (await request.get(`${CONTROL}/messages/alerts`)).json()) as string[]).filter((u) => u.endsWith('phone-of-omar')).length;
  // he has the chat open: he reads it there, the phone stays quiet
  await omar.goto(`/a/messages/discussions?c=${chat}`);
  await write('Tu es là ?');
  await expect(said(omar, 'Tu es là ?')).toBeVisible({ timeout: 10_000 });
  await omar.waitForTimeout(5_000);
  expect(await sent()).toBe(0);
  // elsewhere in the app: the server rings once
  await omar.goto('/apps');
  await write('Le code est 4821');
  await expect.poll(sent, { timeout: 15_000 }).toBe(1);

  // what the phone then shows, and the tap
  const worker = omar.context().serviceWorkers().find((w) => w.url().endsWith('/alerts-sw.js'))!;
  const shown = await worker.evaluate(async (c) => {
    // the page's types do not know a service worker's own words
    const me = self as unknown as EventTarget & { registration: ServiceWorkerRegistration };
    const Ev = globalThis as unknown as Record<'PushEvent' | 'NotificationEvent', new (type: string, init: object) => Event>;
    me.dispatchEvent(new Ev.PushEvent('push', { data: JSON.stringify({ title: 'Salma Bennis', body: 'Nouveau message', chat: c, lang: 'fr' }) }));
    for (let i = 0; i < 50 && (await me.registration.getNotifications()).length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    const [n] = await me.registration.getNotifications();
    if (!n) return null;
    me.dispatchEvent(new Ev.NotificationEvent('notificationclick', { notification: n }));
    return { title: n.title, body: n.body, tag: n.tag };
  }, chat);
  expect(shown).toEqual({ title: 'Salma Bennis', body: 'Nouveau message', tag: `chat-${chat}` });
  await expect(omar).toHaveURL(new RegExp(`/a/messages/discussions\\?c=${chat}$`));
  await expect(said(omar, 'Le code est 4821')).toBeVisible();

  await omar.goto('/a/messages/discussions?lang=ar');
  await expect(omar.locator('.mo-msg-alerts')).toBeVisible();
  await omar.screenshot({ path: `${SHOTS}/alerts-on-ar-phone.png` });

  // said no: the phone's own address ends
  await omar.goto('/a/messages/discussions?lang=fr');
  await omar.getByRole('button', { name: 'Désactiver les alertes' }).click();
  await expect(omar.getByRole('button', { name: 'Activer les alertes' })).toBeVisible();
});

test('real API Messages: @name in a note of a quote and of a Marché folder, the Notes tab, and nobody without the right', async ({ browser, request }) => {
  test.setTimeout(180_000);
  mkdirSync(SHOTS, { recursive: true });
  const s = (await (await request.post(`${CONTROL}/messages/setup`)).json()) as Record<'owner' | 'ventes' | 'achats' | 'quote' | 'customer', string>;
  const owner = await signIn(browser, s.owner);
  expect((await op(owner, 'company.set_team_chat', { on: true })).status).toBe(200);
  const salma = await signIn(browser, s.ventes, PHONE);
  const omar = await signIn(browser, s.achats);
  const note = (page: Page) => page.getByRole('textbox', { name: 'Enregistrer une note interne…' });

  // the boss names Salma on the quote
  await owner.goto(`/a/ventes/devis/${s.quote}`);
  await owner.getByRole('button', { name: 'Note', exact: true }).click();
  await note(owner).pressSequentially('Tu peux revoir le prix ? @salma ben');
  await expect(owner.getByRole('option', { name: 'Salma Bennis' })).toBeVisible();
  await owner.locator('.o-chatter').scrollIntoViewIfNeeded();
  await owner.screenshot({ path: `${SHOTS}/note-at-fr-computer.png` });
  await owner.keyboard.type('n');
  await owner.keyboard.press('Enter');
  await expect(note(owner)).toHaveValue('Tu peux revoir le prix ? @Salma Bennis ');
  await owner.getByRole('button', { name: 'Publier' }).click();
  await expect(owner.locator('.o-chatter').getByText('Tu peux revoir le prix ? @Salma Bennis')).toBeVisible();

  // on her phone: the counter, the Notes tab, the quote at its notes; then nothing left to count
  await salma.goto('/apps');
  await salma.getByRole('link', { name: 'Messages : 1 non lu' }).click();
  await expect(salma).toHaveURL(/v=notes$/);
  const line = salma.getByRole('link', { name: /^@?\s*Devis/ });
  await expect(line).toContainText('Karim Patron');
  await salma.screenshot({ path: `${SHOTS}/notes-fr-phone.png` });
  await line.click();
  await expect(salma.getByText('Tu peux revoir le prix ? @Salma Bennis')).toBeInViewport();
  await expect.poll(async () => (await op<{ workUnread: number }>(salma, 'team_chat.state', {})).data.workUnread).toBe(0);
  // she answers without naming: the boss follows, it comes by itself on the open page
  await salma.getByRole('button', { name: 'Note', exact: true }).click();
  await note(salma).fill('تمت المراجعة، 48 000 درهم.');
  await salma.screenshot({ path: `${SHOTS}/note-write-fr-phone.png` });
  await salma.getByRole('button', { name: 'Publier' }).click();
  await expect(owner.locator('.o-chatter').getByText('تمت المراجعة')).toBeVisible({ timeout: 30_000 });

  // the folder: Omar may not open it, so he is not in the list and naming him by hand tells him nothing
  const folder = (await op<{ id: string }>(owner, 'marche_folders.save', { clientEventId: crypto.randomUUID(), folderId: null, fields: { code: 'D-7', title: 'Lycée de Fès', customerId: s.customer } })).data.id;
  await owner.goto(`/a/marches/dossiers?id=${folder}`);
  await owner.getByRole('tab', { name: 'Notes' }).click();
  await owner.getByRole('button', { name: 'Note', exact: true }).click();
  await note(owner).pressSequentially('Livraison lundi @');
  await expect(owner.getByRole('option', { name: 'Salma Bennis' })).toBeVisible();
  await expect(owner.getByRole('option', { name: /عمر/ })).toHaveCount(0);
  await owner.screenshot({ path: `${SHOTS}/folder-at-fr-computer.png` });
  await owner.getByRole('option', { name: 'Salma Bennis' }).click();
  await owner.getByRole('button', { name: 'Publier' }).click();
  const record = { recordType: 'marche_folder', recordId: folder };
  const me = (await op<{ me: string }>(omar, 'team_chat.state', {})).data.me;
  const forced = await op(owner, 'notes.post', { ...record, body: '@عمر', clientEventId: crypto.randomUUID(), mentions: [me] });
  expect(forced.status).toBe(200);
  expect((await op(omar, 'chatter.thread', { ...record, before: null, limit: 20, q: null })).status).toBeGreaterThanOrEqual(400);
  expect((await op<unknown[]>(omar, 'team_chat.work', {})).data).toEqual([]);
  for (const [page, name] of [[salma, 'phone'], [owner, 'computer']] as const) {
    await page.goto('/a/messages/discussions?v=notes&lang=ar');
    await expect(page.locator('.mo-msg-row').first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/notes-ar-${name}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
  await salma.getByRole('link', { name: /ملف/ }).click();
  await expect(salma.getByText('Livraison lundi @Salma Bennis')).toBeInViewport();
  await salma.screenshot({ path: `${SHOTS}/folder-ar-phone.png` });
});
