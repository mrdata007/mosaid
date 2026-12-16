import { z } from 'zod';
import type { CashProjection } from './ops/cash-thirteen-weeks.js';

export const cashSimulationInput = z.strictObject({
  date: z.iso.date(),
  centimes: z.string().regex(/^[1-9][0-9]{0,17}$/),
  frequency: z.enum(['once', 'weekly', 'monthly']),
});
export type CashAssumption = z.infer<typeof cashSimulationInput>;
type Low = { date: string; centimes: string };

function lower(previous: Low | undefined, date: string, amount: bigint): Low {
  return previous && BigInt(previous.centimes) <= amount ? previous : { date, centimes: String(amount) };
}

// 1539 returns 91 consecutive daily closes. Use the authorized closes as-is,
// including prudent dates, exclusions and scenario-specific receipt handling.
export function simulateCash(data: CashProjection, assumption: CashAssumption) {
  const { date, centimes, frequency } = cashSimulationInput.parse(assumption);
  const days = data.weeks.flatMap(w => w.days);
  const start = days.findIndex(d => d.day === date);
  if (start < 0) return { state: 'outside' } as const;
  if (data.basis !== 'ready' || !data.opening) return { state: 'unavailable' } as const;
  const dates: string[] = [];
  const anchor = date.slice(-2);
  let total = 0n;
  let beforeWith: Low | undefined, beforeWithout: Low | undefined;
  let afterWith: Low | undefined, afterWithout: Low | undefined;
  for (const [i, day] of days.entries()) {
    if (day.with === null || day.without === null) return { state: 'unavailable' } as const;
    // In a short month only, move to its last day. Retain the original anchor.
    const dom = day.day.slice(-2);
    const monthEnd = new Date(Date.parse(day.day + 'T00:00:00Z') + 86400000).getUTCDate() === 1;
    if (i === start || (i > start && (
      (frequency === 'weekly' && (i - start) % 7 === 0) ||
      (frequency === 'monthly' && (dom === anchor || (dom < anchor && monthEnd)))
    ))) {
      dates.push(day.day);
      total += BigInt(centimes);
    }
    const receipts = BigInt(day.with);
    const outgoingOnly = BigInt(day.without);
    beforeWith = lower(beforeWith, day.day, receipts);
    afterWith = lower(afterWith, day.day, receipts - total);
    beforeWithout = lower(beforeWithout, day.day, outgoingOnly);
    afterWithout = lower(afterWithout, day.day, outgoingOnly - total);
  }
  return {
    state: 'ready', dates, totalCentimes: String(total),
    with: { before: beforeWith!, after: afterWith! },
    without: { before: beforeWithout!, after: afterWithout! },
  } as const;
}
