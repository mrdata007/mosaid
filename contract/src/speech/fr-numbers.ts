// French: numbers -> pre-made clip ids (voice design §8b). Standard French (soixante-dix, quatre-vingts).
import { inRange } from './clips.js';

const MAX_INT = 999_999_999;

/** 1..999. `beforeMille`: "cent"/"quatre-vingt" lose their s before mille (kept at the end and before millions). */
function below1000(x: number, beforeMille: boolean): string[] {
  const h = Math.floor(x / 100), r = x % 100, out: string[] = [];
  if (h === 1) out.push('fr.cent');
  else if (h > 1) out.push(`fr.n.${h}`, r === 0 && !beforeMille ? 'fr.cents' : 'fr.cent');
  if (r > 0) out.push(r === 80 && beforeMille ? 'fr.n.80x' : `fr.n.${r}`);
  return out;
}

function groups(n: number): string[] {
  if (n === 0) return ['fr.n.0'];
  const M = Math.floor(n / 1_000_000), T = Math.floor(n / 1000) % 1000, R = n % 1000;
  const out: string[] = [];
  if (M > 0) out.push(...(M === 1 ? ['fr.n.1', 'fr.million'] : [...below1000(M, false), 'fr.millions']));
  if (T > 0) out.push(...(T === 1 ? [] : below1000(T, true)), 'fr.mille');
  if (R > 0) out.push(...below1000(R, false));
  return out;
}

export function frInteger(n: number): string[] | null {
  return inRange(n, MAX_INT) ? groups(n) : null;
}

export function frDays(n: number): string[] | null {
  return inRange(n, MAX_INT) ? [...groups(n), n <= 1 ? 'fr.jour' : 'fr.jours'] : null;
}

export function frAmount(centimes: number): string[] | null {
  if (!inRange(centimes, MAX_INT * 100 + 99)) return null;
  const D = Math.floor(centimes / 100), C = centimes % 100;
  const cents = [`fr.n.${C}`, C === 1 ? 'fr.centime' : 'fr.centimes'];
  if (D === 0 && C > 0) return cents;
  const out = groups(D);
  if (D >= 1_000_000 && D % 1_000_000 === 0) out.push('fr.de');
  out.push(D <= 1 ? 'fr.dirham' : 'fr.dirhams');
  if (C > 0) out.push('fr.et', ...cents);
  return out;
}
