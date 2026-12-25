// Shared parts of the admin dashboard e2e (playwright.admin.config.ts): the state written by e2e/admin/server.ts,
// the two hosts, staff login through the real form, and a write through the reason dialog (D1-bis: a written
// reason is the only confirmation; no code, no step-up).
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export const APP_URL = 'http://localhost:4193';
export const ADMIN_URL = 'http://localhost:4194';
export const CUSTOMER_API = 'http://127.0.0.1:8190';
export const CONTROL = 'http://127.0.0.1:8192';

export interface StaffLogin {
  email: string;
  password: string;
}

export interface AdminE2eState {
  staff: { first: StaffLogin; admin: StaffLogin; lecture: StaffLogin; idle: StaffLogin };
  companies: { ended: string; lock: string; wall: string; ai: string };
  codes: { lock: string; wall: string };
}

export const state = (): AdminE2eState => JSON.parse(readFileSync(join(tmpdir(), 'mosaid-admin-e2e.json'), 'utf8')) as AdminE2eState;

/** The staff login form, then the shell (the menu bar answers). */
export async function staffLogin(page: Page, s: StaffLogin): Promise<void> {
  await page.goto(`${ADMIN_URL}/entreprises`);
  await expect(page.getByRole('heading', { name: 'Administration Mosaid' })).toBeVisible();
  await page.getByLabel('Adresse e-mail').fill(s.email);
  await page.getByLabel('Mot de passe').fill(s.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('navigation', { name: "Menu de l'administration" })).toBeVisible();
}

/** Goes to a screen from the header menu: a top-level link, or an entry of the « Plus » / « Diagnostics » menu button. */
export async function goTo(page: Page, name: string, group?: 'Plus' | 'Diagnostics'): Promise<void> {
  const nav = page.getByRole('navigation', { name: "Menu de l'administration" });
  if (group) {
    await nav.getByRole('button', { name: group, exact: true }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  } else {
    await nav.getByRole('link', { name, exact: true }).click();
  }
}

/** Opens a company from the Entreprises list (search by name, then the row's link). */
export async function openCompany(page: Page, name: string): Promise<void> {
  await page.getByRole('navigation', { name: "Menu de l'administration" }).getByRole('link', { name: 'Entreprises', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Rechercher une entreprise…' }).fill(name);
  await page.getByRole('searchbox', { name: 'Rechercher une entreprise…' }).press('Enter');
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

/**
 * The open reason dialog: type the reason, press Continuer. `firstPin` = a protected action by a staff member who has no
 * PIN yet: the server refuses it, the page has the PIN created (with the password), then sends the same action again.
 */
export async function confirmWithReason(page: Page, title: string | RegExp, reason: string, firstPin?: { password: string; pin: string }): Promise<void> {
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog).toBeVisible();
  const go = dialog.getByRole('button', { name: 'Continuer' });
  await expect(go).toBeDisabled(); // no reason yet: nothing can be sent
  await dialog.getByLabel('Motif (noté au journal)').fill(reason);
  await go.click();
  if (firstPin) {
    const setup = page.getByRole('dialog', { name: 'Créez votre code PIN' });
    await setup.getByLabel('Votre mot de passe actuel').fill(firstPin.password);
    for (const name of ['Nouveau code PIN', 'Confirmez le code PIN']) {
      await setup.getByRole('group', { name, exact: true }).locator('input').first().click();
      await page.keyboard.type(firstPin.pin);
    }
    await setup.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
    await expect(setup).toHaveCount(0);
  }
  await expect(dialog).toHaveCount(0);
}

/** A customer browser enrolled from an admin link (enrolment code) with its PIN: the app shell answers. */
export async function customerFromLink(browser: Browser, code: string, pin: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: APP_URL });
  const page = await context.newPage();
  await page.goto(`/enrol#c=${code}`);
  await expect(page.getByRole('heading', { name: 'Choisissez votre code PIN' })).toBeVisible();
  await page.getByLabel(/^Code PIN/).fill(pin);
  await page.getByLabel(/encore une fois/).fill(pin);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/);
  return { context, page };
}

/** A same-origin fetch from the page, with the headers our own admin page sends (credentials same-origin). */
export function pageFetch(page: Page, method: 'GET' | 'POST', path: string, body?: object, extra: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  return page.evaluate(
    async ([m, p, b, x]) => {
      const r = await fetch(p, {
        method: m,
        credentials: 'same-origin',
        headers: { 'X-Mosaid-Admin': '1', Accept: 'application/json', ...(b ? { 'Content-Type': 'application/json' } : {}), ...x },
        body: b ? JSON.stringify(b) : undefined,
      });
      return { status: r.status, text: await r.text() };
    },
    [method, path, body ?? null, extra] as const,
  );
}
