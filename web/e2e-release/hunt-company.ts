import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { errors, expect, type Page } from '@playwright/test';
import fr from '../src/i18n/fr/auth.json' with { type: 'json' };
import ar from '../src/i18n/ar/auth.json' with { type: 'json' };
import { isWeakPin } from '../../api/src/auth/pin';
import { openAdminDb } from '../../api/src/cli/pg-db';
import { registerHunt } from '../../api/test/release-kit/register';
import { appOrigin, control, local, op, post } from './browser';

export type Lang = 'fr' | 'ar';
export type Sheet = { login: string; temporaryPassword: string };
export function pin(): string {
  let value: string;
  do { value = String(randomInt(1_000_000)).padStart(6, '0'); } while (isWeakPin(value) || value.endsWith('00'));
  return value;
}
export const password = () => randomBytes(18).toString('base64url');
const phone = () => '+2126' + String(randomInt(1_000_000)).padStart(6, '0') + '00';

export async function convert(name: string, email: string, ice: string, construction: boolean) {
  const site = process.env.R4_SITE_ORIGIN ?? appOrigin;
  const admin = process.env.R4_ADMIN_ORIGIN ?? 'http://127.0.0.1:4397';
  const cookie = process.env.R4_APP_ORIGIN ? process.env.R4_ADMIN_COOKIE : local().cookie;
  if (!cookie || (process.env.R4_APP_ORIGIN && !process.env.R4_ADMIN_ORIGIN)) throw new Error('Set R4_ADMIN_ORIGIN and R4_ADMIN_COOKIE for the target stack');
  const demo = await fetch(new URL('/v1/public/demo-request', site), {
    method: 'POST', redirect: 'error',
    headers: { origin: site, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ prenom: 'Nadia', nom: 'Test', email, taille: '1-10', entreprise: name, ice, js: '1' }),
  });
  expect(await demo.json()).toEqual({ ok: true, status: 'received' });
  async function staff<T>(path: string, data?: object): Promise<T> {
    const result = await fetch(new URL('/admin/v1/' + path, admin), {
      method: data ? 'POST' : 'GET', redirect: 'error',
      headers: { origin: admin, cookie: cookie!, 'x-mosaid-admin': '1', ...(data && { 'content-type': 'application/json' }) },
      body: data && JSON.stringify(data),
    });
    const body = await result.json();
    if (!result.ok) throw new Error('Admin ' + path + ': ' + result.status + ' ' + body.code);
    return body;
  }
  const { rows } = await staff<{ rows: { id: string; email: string; companyName: string }[] }>('demo-requests?status=new');
  const lead = rows.find(r => r.email === email && r.companyName === name);
  if (!lead) throw new Error('Fresh demo request missing from admin list');
  const reason = 'Préparation du parcours synthétique R4';
  const { data: co } = await staff<{ data: { companyId: string; ownerUserId: string; demoRequestId: string } }>(
    'demo-requests/' + lead.id + '/convert', { clientEventId: randomUUID(), reason, companyName: name,
      owner: { name: 'Nadia Test', phone: phone() }, admin: { name: 'Samir Test', phone: phone() } });
  expect(co.demoRequestId).toBe(lead.id);
  const fresh = { companyId: co.companyId, leadId: lead.id, email, name };
  if (process.env.R4_APP_ORIGIN) {
    const db = await openAdminDb(process.env.R4_DATABASE_URL!);
    try { await registerHunt(db, fresh); } finally { await db.close(); }
  } else await control('/register-hunt', fresh);
  if (construction) await staff('companies/' + co.companyId + '/plan-tier', { clientEventId: randomUUID(), reason, tier: 'marches' });
  const { data } = await staff<{ data: { sheet: Sheet } }>('companies/' + co.companyId + '/sheet',
    { clientEventId: randomUUID(), reason, userId: co.ownerUserId });
  return { companyId: co.companyId, sheet: data.sheet };
}

async function choosePin(page: Page, lang: Lang, value: string) {
  const words = lang === 'ar' ? ar : fr;
  await page.getByLabel(words.pin.label, { exact: true }).fill(value);
  await page.getByLabel(words.pin.again, { exact: true }).fill(value);
  await page.getByRole('button', { name: words.choosePin.submit }).click();
}

export async function activateOwner(page: Page, lang: Lang, sheet: Sheet, email: string, secret: string, ownerPin: string, allowGuideLink = false) {
  const words = lang === 'ar' ? ar : fr;
  const field = (label: string) => page.getByLabel(label, { exact: true });
  const button = (label: string) => page.getByRole('button', { name: label, exact: true });
  await page.goto('/?lang=' + lang);
  await expect(page.locator('html')).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  await field(words.password.login).fill(sheet.login);
  await field(words.password.password).fill(sheet.temporaryPassword);
  await button(words.password.submit).click();
  await field(words.setup.email).fill(email);
  await field(words.setup.emailAgain).fill(email);
  await button(words.setup.next).click();
  await field(words.setup.password).fill(secret);
  await field(words.setup.passwordAgain).fill(secret);
  await button(words.setup.save).click();
  await choosePin(page, lang, ownerPin);
  // A target may already have published terms. Use the signed-in person's displayed controls.
  const welcome = page.getByRole('dialog');
  const gate = page.getByRole('heading', { name: words.terms.ownerTitle });
  const timeout = allowGuideLink ? 5_000 : 30_000;
  // The product gives the welcome one second to appear. A human hunter can still use its Accueil card.
  // The catalogue regression requires the automatic path and propagates every timeout.
  async function appeared(wait: Promise<void>) {
    try { await wait; return true; } catch (error) {
      if (allowGuideLink && error instanceof errors.TimeoutError) return false;
      throw error;
    }
  }
  await appeared(welcome.or(gate).first().waitFor({ state: 'visible', timeout }));
  if (await gate.isVisible()) {
    const boxes = page.locator('[data-block]:not([data-block="ai_data"])').getByRole('checkbox');
    for (const box of await boxes.all()) await box.check();
    await button(words.terms.enterOwner).click();
    await appeared(welcome.waitFor({ state: 'visible', timeout }));
  }
  const shown = await welcome.isVisible();
  let automatic = false;
  if (shown) {
    await welcome.getByRole('button', { name: lang === 'ar' ? /تخط|تجاوز/ : 'Passer' }).click();
    // The welcome leads to « Tout activer en une fois » (docs/owner-setup.md); the guide stays one click away.
    automatic = await appeared(page.waitForURL(/\/premiers-pas\/activer/, { timeout }));
  }
  if (automatic) {
    await expect(page.getByText(lang === 'ar' ? 'تفعيل كل شيء دفعة واحدة' : 'Tout activer en une fois', { exact: true })).toBeVisible();
    await page.goto('/premiers-pas?lang=' + lang);
  }
  if (!automatic) {
    if (!allowGuideLink) throw new Error('First owner login did not automatically open the setup');
    await page.goto('/a/accueil/accueil?lang=' + lang);
    await page.locator('a[href="/premiers-pas"]').first().click();
  }
  await expect(page.getByRole('heading', { name: lang === 'ar' ? 'الخطوات الأولى' : 'Premiers pas', exact: true })).toBeVisible();
  return { welcomeShown: shown, openedVia: automatic ? 'welcome' : 'accueil' };
}

export async function addChecker(owner: Page, page: Page, lang: Lang, staffPin: string) {
  const roles = await op<{ id: string; templateKey: string }[]>(owner, 'roles.list');
  const role = roles.find(r => r.templateKey === 'checker');
  if (!role) throw new Error('Missing Checker role');
  const { id } = await op<{ id: string }>(owner, 'people.create', { displayName: 'Salma R4', phone: phone(), roleId: role.id });
  const { code } = await post<{ code: string }>(owner, '/v1/auth/enrolments', { forUserId: id, isShop: false, label: 'R4 Checker' });
  await page.goto('/enrol?lang=' + lang + '#c=' + code);
  await choosePin(page, lang, staffPin);
  await expect.poll(async () => (await op<{ hasPin: boolean; userId: string }[]>(owner, 'people.list')).find(u => u.userId === id)?.hasPin).toBe(true);
  await expect.poll(async () => (await page.request.get('/v1/web/session', { headers: { 'x-mosaid-web': '1' } })).json()).toMatchObject({ state: 'signed_in' });
}

export async function approveWaiting(checker: Page) {
  const pending = await op<{ id: string }[]>(checker, 'checks.waiting');
  for (const { id } of pending) await op(checker, 'checks.decide', { checkId: id, approve: true });
}

export async function invoice(owner: Page, checker: Page, customerId: string, description: string, date: string, price: number) {
  const { id } = await op<{ id: string }>(owner, 'invoices.create', { clientEventId: randomUUID(), customerId,
    invoiceDate: date, dueDate: date, lines: [{ description, qty: 1, unitPriceCentimes: price, vatRateBp: 2000 }] });
  const { checkId } = await op<{ checkId: string }>(owner, 'invoices.request_check', { invoiceId: id });
  await op(checker, 'checks.decide', { checkId, approve: true });
  const { number } = await op<{ number: number }>(owner, 'invoices.post', { invoiceId: id });
  const posted = await op<{ displayNumber: string; status: string; number: number }>(owner, 'invoices.get', { invoiceId: id });
  expect(posted).toMatchObject({ number, status: 'posted' });
  return { id, number, display: posted.displayNumber };
}

export function savePrivate(dir: string, name: string, value: string | Buffer) {
  writeFileSync(join(dir, name), value, { flag: 'wx', mode: 0o600 });
}
