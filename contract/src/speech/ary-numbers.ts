// Darija: numbers -> pre-made clip ids (voice design §6.2). Rules are drafts until Ali checks the table.
import { inRange } from './clips.js';

const MAX_INT = 999_999_999;

function below1000(x: number, joined: boolean): string[] {
  const h = Math.floor(x / 100), r = x % 100, out: string[] = [];
  if (h > 0) out.push(joined ? `ary.and.h.${h}` : `ary.h.${h}`);
  if (r > 0) out.push(h > 0 || joined ? `ary.and.n.${r}` : `ary.n.${r}`);
  return out;
}

function groups(n: number): string[] {
  if (n === 0) return ['ary.n.0'];
  const M = Math.floor(n / 1_000_000), T = Math.floor(n / 1000) % 1000, R = n % 1000;
  const out: string[] = [];
  if (M > 0) out.push(...(M === 1 ? [] : below1000(M, false)), 'ary.million');
  if (T > 0) {
    const j = out.length > 0;
    if (T === 1) out.push(j ? 'ary.and.alf' : 'ary.alf');
    else if (T === 2) out.push(j ? 'ary.and.alfayn' : 'ary.alfayn');
    else if (T <= 10) out.push(j ? `ary.and.n.${T}` : `ary.n.${T}`, 'ary.alaf');
    else out.push(...below1000(T, j), 'ary.alf');
  }
  if (R > 0) out.push(...below1000(R, out.length > 0));
  return out;
}

/** n with a noun that has a singular-after-one, a dual, a 3–10 plural and an 11+ form. */
function counted(n: number, one: string, two: string | null, plural: string, many: string): string[] {
  if (n === 1) return [one, 'ary.n.1'];
  if (n === 2 && two) return [two];
  if (n >= 2 && n <= 10) return [...groups(n), plural];
  return [...groups(n), many];
}

export function aryInteger(n: number): string[] | null {
  return inRange(n, MAX_INT) ? groups(n) : null;
}

export function aryDays(n: number): string[] | null {
  return inRange(n, MAX_INT) ? counted(n, 'ary.youm', 'ary.youmayn', 'ary.yamat', 'ary.youm') : null;
}

export function aryAmount(centimes: number): string[] | null {
  if (!inRange(centimes, MAX_INT * 100 + 99)) return null;
  const D = Math.floor(centimes / 100), C = centimes % 100;
  if (D === 0 && C > 0) return [`ary.n.${C}`, 'ary.santim'];
  const out = counted(D, 'ary.dirham', null, 'ary.darahim', 'ary.dirham');
  if (C > 0) out.push(`ary.and.n.${C}`, 'ary.santim');
  return out;
}
