// Calculateur de devis (architecture 2026-12-05 v2, 2.3): exact decimal arithmetic for quantities, no float anywhere.
// A value is a bigint holding the number x 10^6 (6 decimals inside). Rounding is half away from zero, like
// PostgreSQL round(numeric), so the web preview and the official value (API, SQL) agree to the last digit.

export type Dec = bigint;

export const DP = 6;
export const SCALE = 1_000_000n;
const POW10: readonly bigint[] = [1n, 10n, 100n, 1000n, 10000n, 100000n, 1000000n];

const abs = (a: bigint): bigint => (a < 0n ? -a : a);

/** n / d rounded half away from zero (d != 0). */
export function roundDiv(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new Error('division by zero');
  const neg = (n < 0n) !== (d < 0n);
  const an = abs(n);
  const ad = abs(d);
  const q = an / ad;
  const r = an % ad;
  const out = r * 2n >= ad ? q + 1n : q;
  return neg ? -out : out;
}

/** ceil(n / d) for d > 0. */
export function ceilDiv(n: bigint, d: bigint): bigint {
  const q = n / d;
  return n % d !== 0n && n > 0n ? q + 1n : q;
}

/** floor(n / d) for d > 0. */
export function floorDiv(n: bigint, d: bigint): bigint {
  const q = n / d;
  return n % d !== 0n && n < 0n ? q - 1n : q;
}

/** "12", "-3.5", "0.125": more than 6 decimals are rounded half away from zero. Anything else: null. */
export function parseDec(text: string): Dec | null {
  const m = /^(-?)([0-9]{1,15})(?:\.([0-9]{1,12}))?$/.exec(text.trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1n : 1n;
  const frac = m[3] ?? '';
  const whole = BigInt(m[2]!);
  if (frac.length <= DP) return sign * (whole * SCALE + BigInt(frac.padEnd(DP, '0')));
  const digits = BigInt(m[2]! + frac);
  return sign * roundDiv(digits, 10n ** BigInt(frac.length - DP));
}

export const decOf = (n: number | bigint): Dec => BigInt(n) * SCALE;
export const add = (a: Dec, b: Dec): Dec => a + b;
export const sub = (a: Dec, b: Dec): Dec => a - b;
export const mul = (a: Dec, b: Dec): Dec => roundDiv(a * b, SCALE);
/** a / b (b != 0), 6 decimals, half away from zero. */
export const div = (a: Dec, b: Dec): Dec => roundDiv(a * SCALE, b);

/** Rounded to `dp` decimals (0..6), half away from zero. */
export function roundTo(a: Dec, dp: number): Dec {
  const q = POW10[DP - dp]!;
  return roundDiv(a, q) * q;
}

/** Nearest multiple of step (step > 0), half away from zero. */
export const roundStep = (a: Dec, step: Dec): Dec => roundDiv(a, step) * step;
/** Smallest multiple of step >= a (step > 0). */
export const ceilStep = (a: Dec, step: Dec): Dec => ceilDiv(a, step) * step;
/** Largest multiple of step <= a (step > 0). */
export const floorStep = (a: Dec, step: Dec): Dec => floorDiv(a, step) * step;

/** Text with exactly `dp` decimals (rounded half away from zero first), e.g. "12.500". */
export function formatDec(a: Dec, dp = 3): string {
  const r = roundDiv(a, POW10[DP - dp]!);
  const neg = r < 0n;
  const s = abs(r).toString().padStart(dp + 1, '0');
  const body = dp === 0 ? s : `${s.slice(0, s.length - dp)}.${s.slice(s.length - dp)}`;
  return neg ? `-${body}` : body;
}

/** Text without trailing zeros ("12.5", "3"). */
export function formatDecShort(a: Dec): string {
  const t = formatDec(a, DP);
  return t.includes('.') ? t.replace(/0+$/, '').replace(/\.$/, '') : t;
}
