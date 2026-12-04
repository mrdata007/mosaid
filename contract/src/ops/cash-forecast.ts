// W5-2: Cash forecast and recurring fixed items (spec 2026-12-03-w5-architecture.md §2).
// Read-only on money; zero ledger postings; never exposed to AI models or connectors (DB AI wall).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

export const CashRecurringDirection = z.enum(['out', 'in']);
export const CashRecurringCategory = z.enum([
  'rent',
  'loan',
  'leasing',
  'utilities',
  'insurance',
  'accountant',
  'tax',
  'other',
]);
export const CashRecurringFrequency = z.enum(['monthly', 'quarterly', 'yearly']);

export const CashRecurringItem = z.strictObject({
  id: Id,
  label: z.string().min(1).max(200),
  direction: CashRecurringDirection,
  amountCentimes: z.number().int().min(1),
  category: CashRecurringCategory,
  frequency: CashRecurringFrequency,
  dayOfMonth: z.number().int().min(1).max(31),
  startOn: IsoDate,
  endOn: IsoDate.nullable(),
  active: z.boolean(),
  createdAt: Timestamp,
});

export const CashForecastLineKind = z.enum([
  'customer_invoice',
  'customer_invoice_late',
  'cheque_in',
  'lcn_in',
  'supplier_bill',
  'cheque_out',
  'lcn_out',
  'recurring',
  'vat',
  'payroll_net',
  'payroll_cnss',
  'payroll_ir',
  /** #300 payroll cheques without a pay-run line (CIMR, staff advances): anonymous total, payroll users only. */
  'payroll_other',
]);

export const CashForecastCertainty = z.enum(['committed', 'expected', 'uncertain']);

export const CashForecastRefType = z.enum([
  'invoice',
  'payment_in',
  'supplier_invoice',
  'payment_out',
  'issued_instrument',
  'cash_recurring_item',
  'vat',
  'pay_run',
]);

export const CashForecastLine = z.strictObject({
  date: IsoDate,
  prudentDate: IsoDate.nullable(),
  agreedDate: IsoDate.nullable(),
  kind: CashForecastLineKind,
  direction: CashRecurringDirection,
  certainty: CashForecastCertainty,
  estimate: z.boolean(),
  amountCentimes: z.number().int().min(1),
  label: z.string().nullable(),
  docRef: z.string().nullable(),
  category: CashRecurringCategory.nullable(),
  refType: CashForecastRefType,
  refId: Id.nullable(),
});

export const CashForecastDay = z.strictObject({
  date: IsoDate,
  prudentInCentimes: z.number().int().min(0),
  prudentOutCentimes: z.number().int().min(0),
  prudentBalanceCentimes: z.number().int(),
  agreedInCentimes: z.number().int().min(0),
  agreedOutCentimes: z.number().int().min(0),
  agreedBalanceCentimes: z.number().int(),
});

export const CashForecastLowPoint = z.strictObject({
  date: IsoDate,
  balanceCentimes: z.number().int(),
});

export const CashForecastAnswer = z.enum(['ok', 'tight', 'short']);

export const CashForecastResult = z.strictObject({
  asOf: IsoDate,
  daysCount: z.number().int().min(1).max(120),
  until: IsoDate,
  start: z.strictObject({
    cashCentimes: z.number().int(),
    bankCentimes: z.number().int().nullable(),
    totalCentimes: z.number().int(),
    bankAsOf: IsoDate.nullable(),
    stale: z.boolean(),
  }),
  payrollIncluded: z.boolean(),
  payrollExcludedBanner: z.boolean(),
  vatIncluded: z.boolean(),
  chequesOutCount: z.number().int().min(0),
  chequesOutCentimes: z.number().int().min(0),
  uncertainCount: z.number().int().min(0),
  uncertainTotalCentimes: z.number().int().min(0),
  lines: z.array(CashForecastLine),
  days: z.array(CashForecastDay),
  lowPoint: z.strictObject({
    prudent: CashForecastLowPoint,
    agreed: CashForecastLowPoint,
  }),
  answer: CashForecastAnswer,
});

/** payments.view + cash.view + supplier_payments.view. Pure read; blocked on AI/connector channels in DB (app._payroll_ai_channel()). */
export const cashForecastGet = defineOp({
  name: 'cash_forecast.get',
  input: z.strictObject({
    days: z.number().int().min(1).max(120).optional(),
  }),
  output: CashForecastResult,
});

/** cash_forecast.manage. List recurring fixed items (active only by default). */
export const cashRecurringList = defineOp({
  name: 'cash_recurring.list',
  input: z.strictObject({
    includeInactive: z.boolean().optional(),
  }),
  output: z.array(CashRecurringItem),
});

const RecurringFields = {
  label: z.string().trim().min(1).max(200),
  direction: CashRecurringDirection,
  amountCentimes: z.number().int().min(1).max(1_000_000_000_000),
  category: CashRecurringCategory,
  frequency: CashRecurringFrequency,
  dayOfMonth: z.number().int().min(1).max(31),
  startOn: IsoDate,
  endOn: IsoDate.nullable().optional(),
};

/** cash_forecast.manage. Create a recurring cash item. No PIN. */
export const cashRecurringCreate = defineOp({
  name: 'cash_recurring.create',
  input: z.strictObject(RecurringFields),
  output: IdAnswer,
});

/** cash_forecast.manage. Update a recurring cash item. No PIN. */
export const cashRecurringUpdate = defineOp({
  name: 'cash_recurring.update',
  input: z.strictObject({ id: Id, ...RecurringFields }),
  output: IdAnswer,
});

/** cash_forecast.manage. Archive or restore a recurring cash item. No PIN. */
export const cashRecurringArchive = defineOp({
  name: 'cash_recurring.archive',
  input: z.strictObject({
    id: Id,
    active: z.boolean().optional(),
  }),
  output: z.strictObject({ active: z.boolean() }),
});

export const CASH_FORECAST_OPS = [
  cashForecastGet,
  cashRecurringList,
  cashRecurringCreate,
  cashRecurringUpdate,
  cashRecurringArchive,
] as const;

export type CashForecast = z.infer<typeof CashForecastResult>;
export type CashForecastLineItem = z.infer<typeof CashForecastLine>;
export type CashRecurring = z.infer<typeof CashRecurringItem>;
