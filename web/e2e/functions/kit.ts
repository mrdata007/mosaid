// Function-test kit: result rows with effect checks, PDF reading, seed pools.
import { readFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { PIN, STATE_FILE } from './lib.js';
import { record, shot, watch, type Mark } from './ui.js';

export const seed = JSON.parse(readFileSync(STATE_FILE.replace('.json', '-seed.json'), 'utf8')) as any;

/** Marks a row "not testable" with the reason (or "not in live"). */
export class Skip extends Error {
  constructor(public readonly why: string, public readonly mark: Mark = '—') { super(why); }
}
/** A row that works but not fully: the note says what was not verified. */
export class Partial extends Error {}

export function module_(file: string, getPage: () => Page | undefined) {
  const counts: Record<string, number> = { '✅': 0, '❌': 0, '⚠️': 0, '—': 0 };
  async function row(section: string, label: string, fn: () => Promise<string | void>): Promise<void> {
    const only = process.env.FN_ONLY;
    if (only && !only.split('|').some((s) => section.startsWith(s))) return;
    let mark: Mark = '✅';
    let note = '';
    try {
      const r = await fn();
      if (typeof r === 'string' && r) note = r;
    } catch (e) {
      if (e instanceof Skip) {
        mark = e.mark;
        note = e.why;
      } else if (e instanceof Partial) {
        mark = '⚠️';
        note = e.message;
      } else {
        mark = '❌';
        note = String((e as Error).message ?? e).split('\n').slice(0, 7).join(' ').replace(/\s+/g, ' ').slice(0, 300);
        const p = getPage();
        if (p) await shot(p, file, `${section}-${label}`.replace(/[^a-zA-Z0-9À-ÿ]+/g, '_').slice(0, 90));
      }
    }
    counts[mark] = (counts[mark] ?? 0) + 1;
    record({ file, section, label, mark, note });
    console.log(`${mark} [${file}] ${section} :: ${label} ${note ? '— ' + note : ''}`);
  }
  return { row, counts };
}

const WIN = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
/** Text drawn by a server PDF (uncompressed streams, standard-font hex strings). */
export function pdfText(buf: Buffer): string {
  const s = buf.toString('latin1');
  const pieces: string[] = [];
  for (const m of s.matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
    let piece = '';
    for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) for (const b of Buffer.from(h[1]!, 'hex')) piece += WIN.get(b) ?? String.fromCharCode(b);
    pieces.push(piece);
  }
  return pieces.join('\n');
}

/** Clicks `trigger` and returns the bytes of the PDF the server made (document PDF route), or throws. */
export async function clickForPdf(page: Page, trigger: () => Promise<void>): Promise<Buffer> {
  const wait = page.waitForResponse((r) => /\/v1\/documents\/.+\/pdf/.test(r.url()) && r.request().method() === 'POST', { timeout: 20_000 });
  await trigger();
  const resp = await wait;
  const { fileId } = (await resp.json()) as { fileId: string };
  const file = await page.request.get(`/v1/files/${fileId}`, { headers: { 'X-Mosaid-Web': '1' } });
  if (file.status() !== 200) throw new Error(`pdf file ${file.status()}`);
  const buf = Buffer.from(await file.body());
  if (buf.length < 500 || buf.subarray(0, 4).toString() !== '%PDF') throw new Error(`pdf empty or invalid (${buf.length} bytes)`);
  return buf;
}

/** The n-th distinct customer id used by the seeded documents (all approved by the Checker unless listed pending). */
export const cid = (n: number): string => { const ids = [...new Set<string>(seed.chains.map((c: any) => c.customerId))]; return ids[n % ids.length]!; };

export const fmt = (centimes: number): string =>
  new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    .formatToParts(centimes / 100)
    .map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.value))
    .join('');

/** Pools of seeded records, used once each. */
const used = new Set<string>();
/** FN_REVERSE=1: this spec takes its records from the end of each pool, so two specs can run side by side. */
const pool = (): any[] => (process.env.FN_REVERSE ? [...seed.chains].reverse() : seed.chains);
export function take(kind: string, filter: (c: any) => boolean = () => true): any {
  const c = pool().find((x: any) => x.kind === kind && filter(x) && !used.has(x.quoteId ?? x.invoiceIds?.[0]));
  if (!c) throw new Skip(`no seeded ${kind} left`);
  used.add(c.quoteId ?? c.invoiceIds?.[0]);
  return c;
}

/** As take(), but the record must also pass an async check (e.g. a status read from the API). */
export async function takeBy(kind: string, check: (c: any) => Promise<boolean>): Promise<any> {
  for (const x of pool().filter((y: any) => y.kind === kind)) {
    const key = x.quoteId ?? x.invoiceIds?.[0];
    if (used.has(key)) continue;
    if (await check(x)) { used.add(key); return x; }
  }
  throw new Skip(`no seeded ${kind} in the needed state left`);
}

/** API calls made with the browser context's own cookie session (one session per person: a Bearer login would end it). */
export function apiFor(ctx: BrowserContext) {
  const raw = async (name: string, input: object = {}): Promise<{ status: number; body: any }> => {
    const go = async () => {
      const r = await ctx.request.post(`/v1/op/${name}`, { headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json', Origin: process.env.E2E_WEB ?? 'http://localhost:4410' }, data: input });
      const text = await r.text();
      let body: any = text;
      try { body = JSON.parse(text); } catch { /* text */ }
      return { status: r.status(), body };
    };
    let res = await go();
    if (res.status === 401 && res.body?.code === 'pin_required') {
      await ctx.request.post('/v1/auth/step-up', { headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json', Origin: process.env.E2E_WEB ?? 'http://localhost:4410' }, data: { pin: PIN } });
      res = await go();
    }
    return res;
  };
  const op = async <T = any>(name: string, input: object = {}): Promise<T> => {
    const r = await raw(name, input);
    if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data as T;
  };
  return { raw, op };
}

export async function openMenu(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'Actions' }).first().click();
  await page.getByRole('menuitem', { name: item }).click();
}
export async function gearItems(page: Page): Promise<string[]> {
  await page.getByRole('button', { name: 'Actions' }).first().click();
  const items = (await page.getByRole('menuitem').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
  await page.keyboard.press('Escape');
  return items;
}
export async function ready(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded').catch(() => undefined);
  await page.waitForTimeout(1500);
}
export { expect, watch };
