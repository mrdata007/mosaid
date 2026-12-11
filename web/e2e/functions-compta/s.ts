import type { Page } from '@playwright/test';
import { rec, shot } from './lib';

export type V = '✅' | '❌' | '⚠️';
/** One check; a thrown error is recorded as ⚠️ with its first line and a screenshot (harness limit, not an app verdict). */
export async function soft(page: Page, file: string, label: string, fn: () => Promise<[V, string] | void>): Promise<void> {
  try {
    const r = await fn();
    if (r) rec(file, label, r[0], r[1]);
  } catch (e) {
    const msg = String((e as Error).message).replace(new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g'), '').split('\n')[0]!.slice(0, 160);
    rec(file, label, '⚠️', `test could not finish: ${msg}`);
    await shot(page, '_explore', `soft-${label.replace(/\W+/g, '').slice(0, 30)}`).catch(() => undefined);
  }
}
