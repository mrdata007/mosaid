// UI helpers of the function tests: role sessions (storageState), result recording, screenshots.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { PIN, readState, STATE_FILE } from './lib.js';

const BASE = STATE_FILE.replace('.json', '');
export const AUTH_DIR = `${BASE}-auth`;
export const RESULTS = `${BASE}-results.jsonl`;
export const SHOTS = process.env.E2E_SHOTS ?? `${BASE}-shots`;

/** An enrolled browser context for a role (enrols once with its code[0], then reuses the saved state). */
export async function roleContext(browser: Browser, role: string, opts: { locale?: string; viewport?: { width: number; height: number } } = {}): Promise<BrowserContext> {
  mkdirSync(AUTH_DIR, { recursive: true });
  const file = join(AUTH_DIR, `${role}.json`);
  const common = { locale: opts.locale ?? 'fr-MA', viewport: opts.viewport ?? { width: 1280, height: 631 }, timezoneId: 'Africa/Casablanca', acceptDownloads: true };
  if (existsSync(file)) return browser.newContext({ ...common, storageState: file });
  const ctx = await browser.newContext(common);
  const page = await ctx.newPage();
  let ok = false;
  for (const code of readState().codes[role]!) {
    await page.goto(`/enrol#c=${code}`);
    // Enrolment renders after the server answers. An immediate visibility check
    // consumed the next code before the first PIN prompt appeared.
    ok = await page.getByLabel(/^Code PIN/).first().waitFor({ state: 'visible', timeout: 6000 }).then(() => true, () => false);
    if (ok) break;
  }
  if (!ok) throw new Error(`no usable enrolment code left for ${role}`);
  await page.getByLabel(/^Code PIN/).fill(PIN);
  await page.getByLabel(/encore une fois/).fill(PIN);
  await page.getByRole('button', { name: 'Enregistrer le code PIN' }).click();
  await page.locator('#app').waitFor();
  await page.waitForFunction(() => /^[1-9][0-9]*$/.test(document.querySelector('#app')?.getAttribute('data-permissions') ?? ''), null, { timeout: 30_000 });
  await ctx.storageState({ path: file });
  await page.close();
  return ctx;
}

export type Mark = '✅' | '❌' | '⚠️' | '—';
export interface Result { file: string; section: string; label: string; mark: Mark; note: string }
export function record(r: Result): void {
  mkdirSync(dirname(RESULTS), { recursive: true });
  appendFileSync(RESULTS, `${JSON.stringify(r)}\n`);
}
export const readResults = (): Result[] => (existsSync(RESULTS) ? readFileSync(RESULTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Result) : []);

export async function shot(page: Page, folder: string, id: string): Promise<string> {
  const dir = join(SHOTS, folder);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.png`);
  await page.screenshot({ path }).catch(() => undefined);
  return path;
}

/** Collects the page's console errors / failed API answers so a row can say "the screen threw". */
export function watch(page: Page): { errors: string[] } {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.url().includes('/v1/op/') && r.status() >= 500) errors.push(`api ${r.status()} ${r.url().split('/v1/op/')[1]}`);
  });
  return { errors };
}
export function saveText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
