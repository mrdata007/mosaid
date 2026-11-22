import { parseAmountFr } from '../notices/parse.js';

/** A MAD amount in the public API is text; arithmetic in the audit is integer centimes. */
export function estimateCentimes(value: string): bigint {
  if (/\bTTC\b/i.test(value)) throw new Error('estimate_requires_ht');
  const parsed = parseAmountFr(value);
  if (parsed === null || parsed <= 0) throw new Error('invalid_estimate');
  return BigInt(parsed);
}

export type Nature = 'travaux' | 'fournitures' | 'services';
export const lowerPercent = (category: Nature) => (category === 'travaux' ? 80 : 75);
