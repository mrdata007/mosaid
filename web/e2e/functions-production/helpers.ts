import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

export const CONTROL = `http://127.0.0.1:${process.env.MOSAID_FT_CONTROL_PORT ?? 8421}`;
export const PIN = '482913';
export const state = () => JSON.parse(readFileSync(process.env.MOSAID_FT_STATE ?? join(tmpdir(), 'mosaid-ft-production.json'), 'utf8')) as {
  companyId: string;
  userIds: Record<string, string>;
  seeded: any;
};

export async function ctl<T = any>(path: string, body?: object): Promise<T> {
  const r = await fetch(CONTROL + path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${text}`);
  return JSON.parse(text) as T;
}
export const sql = <T = any>(q: string, params: unknown[] = []) => ctl<T[]>('/sql', { sql: q, params });
/** An op as a role straight on the API (setup and checks; the clicks are the UI's). */
export async function api<T = any>(role: string, name: string, input: object = {}): Promise<{ status: number; data: T; code?: string }> {
  const r = await ctl<{ status: number; body: { data?: T; code?: string } }>('/op', { role, name, input });
  return { status: r.status, data: r.body.data as T, code: r.body.code };
}
export async function ok<T = any>(role: string, name: string, input: object = {}): Promise<T> {
  const r = await api<T>(role, name, input);
  if (r.status !== 200) throw new Error(`${name} (${role}): ${r.status} ${r.code}`);
  return r.data;
}

/** A new browser context signed in as `role` (enrolment code from the control server, then the PIN). */
export async function signIn(browser: Browser, role: string, opts: { viewport?: { width: number; height: number }; locale?: string; mobile?: boolean } = {}): Promise<Page> {
  const { code } = await ctl<{ code: string }>(`/code?role=${role}`);
  const ctx: BrowserContext = await browser.newContext({
    viewport: opts.viewport ?? { width: 1280, height: 631 },
    deviceScaleFactor: opts.mobile ? 2 : 1,
    isMobile: opts.mobile,
    hasTouch: opts.mobile,
    locale: opts.locale ?? 'fr-FR',
  });
  const page = await ctx.newPage();
  await page.goto(`/enrol#c=${code}`);
  await page.getByLabel(/^(Code PIN|رمز)/).fill(PIN);
  await page.getByLabel(/(encore une fois|مرة أخرى)/).fill(PIN);
  await page.getByRole('button', { name: /Enregistrer le code PIN|حفظ/ }).click();
  await expect(page.locator('#app')).toHaveAttribute('data-permissions', /^[1-9][0-9]*$/, { timeout: 30_000 });
  return page;
}

/** Call an op from the signed-in page (the browser's own session). */
export function pageOp<T = any>(page: Page, name: string, input: object = {}): Promise<{ status: number; data: T; code?: string }> {
  return page.evaluate(
    async ([n, body]) => {
      const r = await fetch(`/v1/op/${n}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Mosaid-Web': '1' }, body: JSON.stringify(body) });
      const j = (await r.json()) as { data?: unknown; code?: string };
      return { status: r.status, data: j.data as never, code: j.code };
    },
    [name, input] as const,
  );
}

const n2 = new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: true });
export const money = (c: number) => `${n2.formatToParts(c / 100).map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.type === 'minusSign' ? '-' : p.value)).join('')} DH`;
export const flat = (s: string | null | undefined) => (s ?? '').replace(/[\s  ]/g, '');

export type Mark = '✅' | '❌' | '⚠️' | '—';
const RESULTS = process.env.MOSAID_FT_RESULTS ?? join(process.cwd(), '..', 'docs', 'functions', '.results');
/** Record the outcome of one map row: module file, a unique start of the row's first cell, the mark and a one-line note. */
export function mark(module: string, row: string, m: Mark, note = ''): void {
  mkdirSync(RESULTS, { recursive: true });
  appendFileSync(join(RESULTS, `${module}.jsonl`), JSON.stringify({ row, m, note }) + '\n');
  if (m === '❌' || m === '⚠️') console.log(`${m} [${module}] ${row}: ${note}`);
}
export function shotPath(module: string, id: string) {
  const p = join(process.cwd(), '..', 'docs', 'functions', 'shots', module, `${id}.png`);
  mkdirSync(dirname(p), { recursive: true });
  return p;
}

/**
 * Run one row's check; a thrown error is recorded as ❌ with a screenshot, the test goes on to the next row.
 * `fn` returns void for ✅, or a string for ⚠️ (the partial note).
 */
export async function row(module: string, page: Page, label: string, fn: () => Promise<void | string>): Promise<boolean> {
  try {
    const r = await fn();
    if (typeof r === 'string' && r) mark(module, label, '⚠️', r);
    else mark(module, label, '✅');
    return true;
  } catch (e) {
    const msg = String((e as Error).message ?? e).replace(new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g'), '').split('\n').filter((l) => l.trim()).slice(0, 4).join(' ').slice(0, 300);
    const id = label.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 60);
    await page.screenshot({ path: shotPath(module, id) }).catch(() => undefined);
    await page.locator('main').first().innerText({ timeout: 2000 }).then((t) => writeFileSync(shotPath(module, id).replace(/\.png$/, '.txt'), t.slice(0, 6000))).catch(() => undefined);
    mark(module, label, '❌', msg);
    return false;
  }
}

/** Make the role's PIN window lapse (the PIN typed 3 hours ago) so the next step-up op asks it again. */
export async function stalePin(role: string): Promise<void> {
  const uid = state().userIds[role];
  await sql(`UPDATE auth.sessions SET pin_verified_at = now() - interval '3 hours' WHERE user_id = $1`, [uid]);
}
