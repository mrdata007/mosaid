/** Server accounting only. Never serialize provider costs in a tenant response. */
export const MICRO_USD_PER_AI_CREDIT = 4_000;
export function aiCreditCapMicroUsd(credits: number): number {
  const cap = credits * MICRO_USD_PER_AI_CREDIT;
  if (!Number.isSafeInteger(credits) || credits < 0 || !Number.isSafeInteger(cap)) throw new RangeError('invalid credits');
  return cap;
}
