// Types and the small pure rules of the tenants screens (no React): answer shapes from the contract, the activation preview
// (it mirrors record_payment_once so the dialog shows what the database will decide), KPI deltas, sorting keys.
import type { z } from '@erp/contract';
import type {
  AdminExecutiveAnswer,
  AdminRenewalsAnswer,
  AdminTenantActivationRefAnswer,
  AdminTenantOverviewAnswer,
  AdminTenantSearchAnswer,
  AdminTenantsAnswer,
} from '@erp/contract';

export type TenantsAnswer = z.output<typeof AdminTenantsAnswer>;
export type TenantRow = TenantsAnswer['rows'][number];
export type TenantOverview = z.output<typeof AdminTenantOverviewAnswer>;
/** 1519: the activation form's own read (references and the recorded discount). */
export type ActivationRefAnswer = z.output<typeof AdminTenantActivationRefAnswer>;
export type RenewalsAnswer = z.output<typeof AdminRenewalsAnswer>;
export type SearchAnswer = z.output<typeof AdminTenantSearchAnswer>;
export type ExecutiveAnswer = z.output<typeof AdminExecutiveAnswer>;

export const PLAN_TIERS = ['atelier', 'pro', 'marches'] as const;
export const STATUS_FILTERS = ['active', 'trial', 'expired', 'suspended', 'dormant'] as const;
export const SECTORS = ['btp', 'amenagement', 'negoce', 'fabrication'] as const;
export const SORTS = ['name', 'plan', 'status', 'paid_until', 'users', 'activity', 'created'] as const;
export type Sort = (typeof SORTS)[number];

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'YYYY-MM-DD' + n days, in UTC so the browser's time zone never moves the day. */
export function addDays(day: string, n: number): string {
  const m = DAY_RE.exec(day);
  if (!m) return day;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Last day of a period that starts on `start` (inclusive): quarterly 3 months, semiannual 6 months, yearly 12 months, minus one day. Same rule as the database. */
export function periodEnd(start: string, period: 'quarterly' | 'semiannual' | 'yearly'): string {
  const m = DAY_RE.exec(start);
  if (!m) return start;
  const months = period === 'yearly' ? 12 : period === 'semiannual' ? 6 : 3;
  const target = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(Number(m[3]), lastDay));
  return addDays(target.toISOString().slice(0, 10), -1);
}

/** Where the period a payment opens starts (record_payment_once): after the old period while it, with its grace, is not over; the end of a running trial; else the day received. */
export function periodStart(o: { receivedOn: string; planState: string; paidUntil: string | null; graceUntil: string | null; trialEndsOn: string | null }): string {
  if (o.paidUntil && o.graceUntil && o.graceUntil >= o.receivedOn) return addDays(o.paidUntil, 1);
  if (o.planState === 'trial' && o.trialEndsOn && o.trialEndsOn > o.receivedOn) return o.trialEndsOn;
  return o.receivedOn;
}

/** TTC of an HT amount in centimes, VAT rounded half up (app._vat_centimes). */
export function ttcOf(htCentimes: number, vatBp: number): number {
  return htCentimes + Math.floor((htCentimes * vatBp + 5000) / 10000);
}

/** The grid price HT (centimes) of a plan and period, or null. */
export function gridHt(o: TenantOverview, tier: string, period: 'quarterly' | 'semiannual' | 'yearly'): number | null {
  const row = o.priceGrid.find((g) => g.planTier === tier);
  return row ? (period === 'yearly' ? row.yearlyHtCentimes : row.quarterlyHtCentimes * (period === 'semiannual' ? 2 : 1)) : null;
}

/** 1518: the setup fee HT this payment carries: a trial company's first quarterly payment only (never yearly, never after a payment). */
export function setupHt(o: TenantOverview, tier: string, period: 'quarterly' | 'semiannual' | 'yearly'): number {
  if (o.subscription && o.subscription.planTier === tier && o.subscription.period === period) return o.subscription.setupHtCentimes ?? 0; // absent on an answer of an older server = no fee
  if (o.setupDue !== true || period !== 'quarterly') return 0;
  return o.priceGrid.find((g) => g.planTier === tier)?.setupHtCentimes ?? 0;
}

/**
 * 1519: the reference an activation with an empty field records, from the activation form's own read. The same plan and period:
 * the stored reference. Another plan or period (always the case for a legacy monthly row), or no plan choice yet: the activation
 * records a new plan choice first, which gets the next reference. Null while the read is missing or failed: no reference is
 * shown rather than a wrong one.
 */
export function activationRef(r: ActivationRefAnswer | null, tier: string, period: 'quarterly' | 'semiannual' | 'yearly'): string | null {
  if (!r) return null;
  if (r.planTier === tier && r.period === period) return r.paymentRef;
  return r.nextPaymentRef;
}

/**
 * 1519: changing plan or period drops a discount only when one was really recorded: the price below its own list price. No
 * warning without the read (missing or failed) and none without a plan choice; a monthly price is never compared with a quarter.
 */
export function discountDroppedBy(r: ActivationRefAnswer | null, tier: string, period: 'quarterly' | 'semiannual' | 'yearly'): boolean {
  if (!r || r.planTier === null || (r.planTier === tier && r.period === period)) return false;
  return r.amountHtCentimes !== null && r.listHtCentimes !== null && r.amountHtCentimes < r.listHtCentimes;
}

/**
 * The TTC amount of a plan and period (the chosen subscription's own price when it is the same plan, else the grid), or null.
 * 1518: includes the setup fee when this payment carries it (VAT on the total, as the server computes it).
 */
export function gridTtc(o: TenantOverview, tier: string, period: 'quarterly' | 'semiannual' | 'yearly'): number | null {
  if (o.subscription && o.subscription.planTier === tier && o.subscription.period === period) return o.subscription.amountTtcCentimes;
  const row = o.priceGrid.find((g) => g.planTier === tier);
  if (!row) return null;
  return ttcOf((period === 'yearly' ? row.yearlyHtCentimes : row.quarterlyHtCentimes * (period === 'semiannual' ? 2 : 1)) + setupHt(o, tier, period), o.vatBp);
}

/** '1 234,56' or '1234.5' -> centimes; null when it is not an amount. Western digits only. */
export function dhToCentimes(raw: string): number | null {
  const v = raw.replace(/[\s  ]/g, '');
  if (!/^\d{1,9}([.,]\d{1,2})?$/.test(v)) return null;
  const [whole = '0', frac = ''] = v.replace(',', '.').split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

/** Centimes -> '896,40' for a field (no currency, no group). */
export function centimesField(c: number): string {
  return `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`;
}

export type Direction = 'up' | 'down' | 'flat';
export function direction(value: number, previous: number): Direction {
  return value > previous ? 'up' : value < previous ? 'down' : 'flat';
}

/** Whole-percent change, null when there is no base to compare with. */
export function percentChange(value: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((value - previous) / previous) * 100);
}

/** The pills a row shows besides its status. */
export function extraPills(r: Pick<TenantRow, 'billing' | 'dormant'>): ('overdue' | 'dormant')[] {
  const out: ('overdue' | 'dormant')[] = [];
  if (r.billing === 'overdue') out.push('overdue');
  if (r.dormant) out.push('dormant');
  return out;
}
