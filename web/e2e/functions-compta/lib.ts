import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Browser, type Locator, type Page } from '@playwright/test';

export const PIN = '482913';
export const CONTROL = 'http://127.0.0.1:8431';
export const STATE = JSON.parse(readFileSync(join(tmpdir(), 'mosaid-functions-compta.json'), 'utf8')) as {
  codes: Record<string, string>; companyId: string; warehouse: string; warehouse2: string; wood: string; customer1: string; supplier1: string;
};
const OUT = join(process.cwd(), '..', 'docs', 'functions', 'shots');
mkdirSync(OUT, { recursive: true });
const LOG = join(process.cwd(), '..', 'docs', 'functions', 'results.jsonl');

export type Verdict = '✅' | '❌' | '⚠️' | '—';
/** Record the verdict of one map row: file (comptabilite|achats|inventaire), the first-cell text it matches, verdict and one line. */
export function rec(file: string, label: string, verdict: Verdict, note = ''): void {
  appendFileSync(LOG, JSON.stringify({ file, label, verdict, note }) + '\n');
}

export async function sql<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
  const r = await fetch(`${CONTROL}/sql`, { method: 'POST', body: JSON.stringify({ sql: query, params }) });
  if (!r.ok) throw new Error(`sql ${r.status} ${await r.text()}`);
  return (await r.json()) as T[];
}

export async function login(browser: Browser, codeKey: string, opts: { locale?: 'fr' | 'ar'; viewport?: { width: number; height: number } } = {}): Promise<Page> {
  const locale = opts.locale ?? 'fr';
  const stateFile = join(tmpdir(), `mosaid-fc-state-${codeKey}.json`);
  const ctx = await browser.newContext({
    viewport: opts.viewport ?? { width: 1280, height: 631 }, baseURL: 'http://localhost:4430', locale: locale === 'ar' ? 'ar-MA' : 'fr-FR',
    timezoneId: 'Africa/Casablanca', acceptDownloads: true, ...(existsSync(stateFile) ? { storageState: stateFile } : {}),
  });
  const page = await ctx.newPage();
  if (existsSync(stateFile)) {
    await page.goto('/a/accueil/accueil');
    const re = await page.locator('#app').getAttribute('data-permissions', { timeout: 20_000 }).catch(() => null);
    if (re && /^[1-9]/.test(re)) { if (locale === 'ar') await page.locator('button[lang="ar"]').click().catch(() => undefined); return page; }
  }
  const role = codeKey.replace(/\d+$/, '');
  const fresh = await (await fetch(`${CONTROL}/code?role=${role}`)).text();
  await page.goto(`/enrol#c=${fresh}`);
  await expect(page.getByLabel(/^(Code PIN|رمز PIN)/)).toBeVisible({ timeout: 30_000 });
  if ((await page.locator('html').getAttribute('lang')) !== locale) await page.locator(`button[lang="${locale}"]`).click();
  await page.getByLabel(locale === 'ar' ? /^رمز PIN/ : /^Code PIN/).fill(PIN);
  await page.getByLabel(locale === 'ar' ? /مرة أخرى/ : /encore une fois/).fill(PIN);
  await page.getByRole('button', { name: locale === 'ar' ? 'حفظ رمز PIN' : 'Enregistrer le code PIN' }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 30_000 });
  await ctx.storageState({ path: stateFile });
  return page;
}

export async function op<T = any>(page: Page, name: string, input: object = {}): Promise<{ status: number; data: T; code?: string }> {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
      const j = (await r.json()) as { data?: unknown; code?: string };
      return { status: r.status, data: j.data as never, code: j.code };
    },
    [name, input] as const,
  );
}

/** Type the PIN when the step-up dialog shows. */
export async function pinIfAsked(page: Page, wait = 3000): Promise<boolean> {
  const input = page.getByLabel(/^Code PIN/);
  const asked = await input.waitFor({ state: 'visible', timeout: wait }).then(() => true, () => false);
  if (asked) {
    await input.fill(PIN);
    await page.getByRole('button', { name: 'Valider', exact: true }).click();
    await expect(input).toHaveCount(0, { timeout: 15_000 });
  }
  return asked;
}

export async function shot(page: Page, file: string, id: string): Promise<void> {
  const dir = join(OUT, file);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${id}.png`) });
}

/** "1 234 567,89" (any space) -> centimes. */
export function toCentimes(text: string): number {
  const m = /(-?[\d\s  .]+),(\d{2})/.exec(text.replace(/ | /g, ' '));
  if (!m) throw new Error(`no amount in "${text}"`);
  return Number(m[1]!.replace(/[\s.]/g, '')) * 100 * (m[1]!.trim().startsWith('-') ? 1 : 1) + (m[1]!.trim().startsWith('-') ? -1 : 1) * Number(m[2]);
}
export const fmt = (c: number): string => {
  const neg = c < 0;
  const a = Math.abs(c);
  const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+$)/g, ' ');
  return `${neg ? '-' : ''}${whole},${String(a % 100).padStart(2, '0')}`;
};

export async function pickMany2One(page: Page, label: string | RegExp, search: string, option: string | RegExp): Promise<void> {
  const box = page.getByRole('combobox', { name: label });
  await box.click();
  await box.fill(search);
  const opt = page.getByRole('option', { name: option }).first();
  await expect(opt).toBeVisible({ timeout: 10_000 });
  await opt.dispatchEvent('mousedown');
}

export function today(addDays = 0): string {
  const d = new Date(Date.now() + addDays * 86_400_000);
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Casablanca', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(d);
  const g = (x: string) => p.find((y) => y.type === x)!.value;
  return `${g('day')}/${g('month')}/${g('year')}`;
}

export const status = (page: Page): Locator => page.locator('.o-statusbar__step[aria-current="step"]');
export { expect };
