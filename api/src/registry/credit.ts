// Wholesale G3 (0165): customer credit, warn only. Reads are the app.* definer functions (they check
// payments.view / sales.view themselves); writes are one app.* call each (credit.manage, PIN in the contract).
import { companySetCreditWarnPct, customersCreditCheck, customersCreditColour, customersCreditHold, customersExposure, customersSetCredit, customersSetCreditHold, repCreditHolds } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, ok, str } from '../rows.js';

const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const CREDIT_ENTRIES = [
  registerOp(customersExposure, {
    sql: `SELECT e.customer_id::text AS customer_id, e.credit_limit_centimes, e.max_overdue_days, e.warn_pct,
                 e.invoices_open_centimes, e.pending_instruments_centimes, e.on_account_centimes, e.receivable_centimes,
                 e.delivered_not_invoiced_centimes, e.open_orders_centimes, e.exposure_centimes, e.oldest_overdue_days,
                 e.bounced_count, e.bounced_centimes, e.bounced_unsettled, e.colour
            FROM app.customer_exposure($1) e`,
    params: (i) => [i.customerId],
    guard: { permission: 'payments.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return {
        customerId: str(r.customer_id),
        creditLimitCentimes: numOrNull(r.credit_limit_centimes),
        maxOverdueDays: numOrNull(r.max_overdue_days),
        warnPct: Number(r.warn_pct),
        invoicesOpenCentimes: Number(r.invoices_open_centimes),
        pendingInstrumentsCentimes: Number(r.pending_instruments_centimes),
        onAccountCentimes: Number(r.on_account_centimes),
        receivableCentimes: Number(r.receivable_centimes),
        deliveredNotInvoicedCentimes: Number(r.delivered_not_invoiced_centimes),
        openOrdersCentimes: Number(r.open_orders_centimes),
        exposureCentimes: Number(r.exposure_centimes),
        oldestOverdueDays: numOrNull(r.oldest_overdue_days),
        bouncedCount: Number(r.bounced_count),
        bouncedCentimes: Number(r.bounced_centimes),
        bouncedUnsettled: r.bounced_unsettled === true,
        colour: str(r.colour) as never,
      };
    },
  }),
  registerOp(customersCreditCheck, {
    sql: `SELECT k.customer_id::text AS customer_id, k.credit_limit_centimes, k.max_overdue_days, k.exposure_centimes,
                 k.extra_centimes, k.total_after_centimes, k.oldest_overdue_days, k.bounced_unsettled, k.over_limit,
                 k.over_days, k.warn, k.colour
            FROM app.credit_check($1, $2, $3) k`,
    params: (i) => [i.customerId, i.extraCentimes, i.excludeOrderId],
    guard: { permission: 'payments.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return {
        customerId: str(r.customer_id),
        creditLimitCentimes: numOrNull(r.credit_limit_centimes),
        maxOverdueDays: numOrNull(r.max_overdue_days),
        exposureCentimes: Number(r.exposure_centimes),
        extraCentimes: Number(r.extra_centimes),
        totalAfterCentimes: Number(r.total_after_centimes),
        oldestOverdueDays: numOrNull(r.oldest_overdue_days),
        bouncedUnsettled: r.bounced_unsettled === true,
        overLimit: r.over_limit === true,
        overDays: r.over_days === true,
        warn: r.warn === true,
        colour: str(r.colour) as never,
      };
    },
  }),
  registerOp(customersCreditColour, {
    sql: `SELECT app.customer_credit_colour($1) AS colour`,
    params: (i) => [i.customerId],
    guard: { permission: 'sales.view' },
    map: (rows) => ({ colour: str(rows[0]?.colour) as never }),
  }),
  registerOp(customersSetCredit, {
    sql: `SELECT app.set_customer_credit_once($1, $2, $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.customerId, i.creditLimitCentimes, i.maxOverdueDays],
    guard: { permission: 'credit.manage' },
    map: idOf,
  }),
  registerOp(companySetCreditWarnPct, {
    sql: `SELECT app.set_credit_warn_pct($1) AS done`,
    params: (i) => [i.pct],
    guard: { permission: 'credit.manage' },
    map: ok,
  }),
  // 0186: the manual credit hold (sales.view; the database function also checks).
  registerOp(customersCreditHold, {
    sql: `SELECT h.customer_id::text AS customer_id, h.on_hold, h.reason, h.since, h.by_name FROM app.customer_credit_hold($1) h`,
    params: (i) => [i.customerId],
    guard: { permission: 'sales.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return { customerId: str(r.customer_id), onHold: r.on_hold === true, reason: strOrNull(r.reason), since: strOrNull(r.since), byName: strOrNull(r.by_name) };
    },
  }),
  registerOp(customersSetCreditHold, {
    sql: `SELECT app.set_customer_credit_hold_once($1, $2, $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.customerId, i.onHold, i.reason],
    guard: { permission: 'credit.manage' },
    map: idOf,
  }),
  registerOp(repCreditHolds, {
    sql: `SELECT h.customer_id::text AS customer_id, h.reason, h.since FROM app.rep_credit_holds() h`,
    params: () => [],
    guard: { permission: 'sales.own' },
    map: (rows) => rows.map((r) => ({ customerId: str(r.customer_id), reason: strOrNull(r.reason), since: strOrNull(r.since) })),
  }),
];
