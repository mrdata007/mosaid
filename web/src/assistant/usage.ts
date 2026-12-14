// The month's AI allowance as members see it (1521): a whole percent, a level and the reset day. Pure helpers,
// shared by the Mosaid IA panel and Paramètres (formule). Western digits in French and Arabic.
import { AI_USAGE_NEAR_PERCENT, type AiUsageLevel } from '@erp/contract';

/**
 * The input every text_chat.status call of this web sends: ask for the usage share (1521). One value so all
 * callers share one cache entry. (Without the flag the API answers the pre-1521 shape, for older tabs.)
 */
export const TEXT_STATUS_INPUT = { withUsage: true } as const;

/** Level of a whole percent, the same thresholds as the database: 'near' from 80, 'exhausted' at 100. */
export function usageLevelOf(percent: number): AiUsageLevel {
  if (percent >= 100) return 'exhausted';
  if (percent >= AI_USAGE_NEAR_PERCENT) return 'near';
  return 'ok';
}

/** Whole percent 0-100 of `used` out of `quota` (floored; a quota of 0 reads full). */
export function usagePercent(used: number, quota: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(quota) || quota <= 0) return 100;
  return Math.min(100, Math.max(0, Math.floor((used * 100) / quota)));
}

/** First day of next month in Casablanca (the month the AI counters use), YYYY-MM-DD. */
export function nextMonthStart(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', numberingSystem: 'latn' }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')?.value);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}

/** YYYY-MM-DD -> DD/MM/YYYY, Western digits whatever the language. */
export function formatResetDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}
