// The WhatsApp inbox: a signed webhook arrives, the menu says it, the team answers, the fake provider sends, the read mark
// comes back, the contact writes again; a refused and an uncertain answer; the closed window; the same on a phone.
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_URL, CONTROL, goTo, staffLogin, state } from './helpers';

const nav = (page: Page) => page.getByRole('navigation', { name: "Menu de l'administration" });
const meta = async (value: object) => expect(await (await fetch(`${CONTROL}/wa`, { method: 'POST', body: JSON.stringify(value) })).text()).toBe('200');
const writes = (from: string, name: string, body: string) =>
  meta({ contacts: [{ wa_id: from, profile: { name } }], messages: [{ id: `wamid.${randomUUID()}`, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body } }] });
const sent = async () => (await (await fetch(`${CONTROL}/wa/sent`)).json()) as { texts: { toE164?: string; body: string }[]; ids: string[] };
const answer = async (page: Page, text: string) => {
  await page.getByRole('textbox', { name: 'Votre réponse' }).fill(text);
  await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
};
const line = (page: Page, text: string) => page.getByRole('listitem').filter({ hasText: text }).last();

test('10. WhatsApp: arrives, badge, answer, sent, read, writes again', async ({ page }) => {
  test.setTimeout(120_000); // several real waits: the 2 s send and the 6 s refresh
  const from = '212600000101';
  await writes(from, 'Contact Bureau', 'Bonjour, je veux une démo');
  await staffLogin(page, state().staff.admin);
  await expect(nav(page).getByRole('link', { name: 'WhatsApp, conversations non lues : 1' })).toBeVisible();
  await nav(page).getByRole('link', { name: /^WhatsApp/ }).click();
  await page.getByRole('link', { name: /Contact Bureau/ }).click();
  const thread = page.getByRole('region', { name: 'Messages' }).first();
  await expect(thread.getByText('Bonjour, je veux une démo')).toBeVisible();
  await expect(thread.getByText('Réponse automatique', { exact: true })).toBeVisible(); // the bot answered first
  await expect(nav(page).getByRole('link', { name: 'WhatsApp', exact: true })).toBeVisible(); // read: no badge any more

  await answer(page, 'Bonjour, demain à 10 h ?');
  await expect(line(page, 'Bonjour, demain à 10 h ?')).toContainText('Envoyé', { timeout: 15_000 });
  const s = await sent();
  expect(s.texts.filter((x) => x.body === 'Bonjour, demain à 10 h ?')).toEqual([{ toE164: `+${from}`, body: 'Bonjour, demain à 10 h ?' }]);
  await expect(page.getByRole('switch', { name: /Réponses automatiques/ })).not.toBeChecked();
  await meta({ statuses: [{ id: 'wamid.any', status: 'read', biz_opaque_callback_data: s.ids[0] }] });
  await expect(line(page, 'Bonjour, demain à 10 h ?')).toContainText('Lu', { timeout: 15_000 });

  const before = (await sent()).texts.length;
  await writes(from, 'Contact Bureau', 'Parfait, merci');
  await expect(thread.getByText('Parfait, merci')).toBeVisible({ timeout: 15_000 });
  expect((await sent()).texts.length).toBe(before); // the bot stays silent after a person

  for (const [how, said] of [['refused', 'Ce contact ne peut pas recevoir ce message sur WhatsApp.'], ['cut', "le client l'a peut-être reçu"]] as const) {
    await fetch(`${CONTROL}/wa/next?${how}`, { method: 'POST' });
    await answer(page, `Essai ${how}`);
    await expect(line(page, `Essai ${how}`)).toContainText(said, { timeout: 15_000 });
  }
  await line(page, 'Essai refused').getByRole('button', { name: 'Reprendre le texte' }).click();
  await expect(page.getByRole('textbox', { name: 'Votre réponse' })).toHaveValue('Essai refused');
  await expect(page.getByRole('textbox', { name: 'Votre réponse' })).toBeFocused();
  await page.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await expect.poll(async () => (await sent()).texts.filter((x) => x.body === 'Essai refused').length, { timeout: 15_000 }).toBe(1);

  await fetch(`${CONTROL}/wa/age?phone=${from}`, { method: 'POST' });
  await expect(page.getByRole('link', { name: 'Écrire depuis mon WhatsApp' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('textbox', { name: 'Votre réponse' })).toHaveCount(0);

  // the journal: labels and ids, never a text
  await goTo(page, 'Journal', 'Plus');
  await expect(page.getByText('Réponse WhatsApp envoyée').first()).toBeVisible();
  await expect(page.getByText('Essai refused')).toHaveCount(0);
});

test('10b. WhatsApp on a phone: the badge on the menu button, one pane at a time, the answer box in sight', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true });
  const page = await context.newPage();
  await writes('212600000102', 'Contact Téléphone', 'Bonjour depuis un téléphone');
  await staffLogin(page, state().staff.admin);
  await nav(page).getByRole('button', { name: "Menu de l'administration, conversations WhatsApp non lues : 1" }).click();
  await page.getByRole('menuitem', { name: /^WhatsApp/ }).click();
  await page.getByRole('link', { name: /Contact Téléphone/ }).click();
  const box = page.getByRole('textbox', { name: 'Votre réponse' });
  await expect(box).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Envoyer', exact: true })).toBeInViewport({ ratio: 1 });
  expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  // one line above the messages: back, who, « ⋯ » with the two rarer actions
  const head = page.locator('.mo-wa-head');
  expect((await head.boundingBox())!.height).toBeLessThanOrEqual(80);
  await page.getByRole('button', { name: "Plus d'actions" }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: /Réponses automatiques/ })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('menuitem', { name: 'Supprimer la conversation' })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await answer(page, 'Bien reçu');
  await expect(line(page, 'Bien reçu')).toContainText('Envoyé', { timeout: 15_000 });
  await page.getByRole('link', { name: 'Retour aux conversations' }).click();
  await expect(page).toHaveURL(`${ADMIN_URL}/whatsapp`);
  await expect(page.getByRole('link', { name: /Contact Téléphone/ })).toContainText('Vous : Bien reçu');
  await context.close();
});
