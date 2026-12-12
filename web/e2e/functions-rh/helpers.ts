import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, type Page } from '@playwright/test';

export const PIN = '482913';
export const STATE = join(tmpdir(), 'mosaid-ft-rh.json');
export const AUTH = (role: string) => join(tmpdir(), `mosaid-ft-auth-${role}.json`);
export const state = () => JSON.parse(readFileSync(STATE, 'utf8')) as { codes: Record<string, string>; companyId: string; userIds: Record<string, string> };
export const WEB = process.env.MOSAID_FT_WEB ?? 'http://localhost:4450';
export const CONTROL = process.env.MOSAID_FT_CONTROL ?? 'http://127.0.0.1:8451';

/** Enrol a role (first link) in a fresh context and keep its cookies in a file. */
export async function enrolRole(browser: Browser, role: string): Promise<void> {
  const ctx = await browser.newContext({ baseURL: WEB, locale: 'fr', timezoneId: 'Africa/Casablanca' });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${state().codes[`${role}1`]}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await page.waitForFunction(() => /^[1-9][0-9]*$/.test(document.querySelector('#app')?.getAttribute('data-permissions') ?? ''));
  await ctx.storageState({ path: AUTH(role) });
  await ctx.close();
}

export async function asRole(browser: Browser, role: string, opts: { locale?: string; viewport?: { width: number; height: number } } = {}): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ baseURL: WEB, storageState: AUTH(role), locale: opts.locale ?? 'fr', timezoneId: 'Africa/Casablanca', viewport: opts.viewport ?? { width: 1280, height: 631 }, acceptDownloads: true });
  const page = await ctx.newPage();
  // a fresh 60-minute PIN window for every context (the suite is longer than one window)
  await page.goto('/');
  await page.waitForFunction(() => /^[1-9][0-9]*$/.test(document.querySelector('#app')?.getAttribute('data-permissions') ?? ''), undefined, { timeout: 20000 }).catch(() => undefined);
  await page.evaluate(async (pin) => {
    await fetch('/v1/auth/step-up', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify({ pin }) });
  }, PIN);
  return { ctx, page };
}

type OpAnswer = { status: number; body: { data?: unknown; code?: string; [k: string]: unknown } };

/** An op straight from the page, as our client sends it. Sends the PIN first when the API asks for it. */
export async function op(page: Page, name: string, input: object): Promise<OpAnswer> {
  const run = () =>
    page.evaluate(
      async ([n, body]) => {
        const r = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
        return { status: r.status, body: (await r.json().catch(() => ({}))) as OpAnswer['body'] };
      },
      [name, input] as const,
    );
  let r = await run();
  if (r.status === 401 && r.body.code === 'pin_required') {
    await page.evaluate(async (pin) => {
      await fetch('/v1/auth/step-up', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify({ pin }) });
    }, PIN);
    r = await run();
  }
  return r;
}

export async function sql(query: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
  const r = await fetch(`${CONTROL}/sql`, { method: 'POST', body: JSON.stringify({ sql: query, params }) });
  if (!r.ok) throw new Error(await r.text());
  return (await r.json()) as Record<string, unknown>[];
}

/** A fresh enrolment link code for a role (links live 10 minutes). */
export async function freshCode(role: string): Promise<string> {
  const r = await fetch(`${CONTROL}/enrol?role=${role}`);
  if (!r.ok) throw new Error(await r.text());
  return r.text();
}

/** Make every session's PIN window stale (3 h ago) in the database, so the next PIN-gated op asks for the PIN for real.
 * (The old clock shift moved only the API's clock; the database gates read their own, so they never asked.) */
export async function expirePin(): Promise<void> {
  await sql("UPDATE auth.sessions SET pin_verified_at = now() - interval '3 hours', step_up_renewed_at = now() - interval '3 hours'");
}
