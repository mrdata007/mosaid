// "A report from one sentence": which read answers each report (report-spec.ts says what can be asked). The browser and the
// Excel / PDF export both go through here, so the screen and the file always hold the same figures. They never go to the AI.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { AggCell, AggTotals, invoicesAggregate, ordersAggregate, quotesAggregate } from './analysis.js';
import { payablesAging, receivablesAging } from './accounting.js';
import { purchaseOrdersAggregate } from './purchasing.js';
import { reportHasPeriod, type ReportSpec } from './report-spec.js';
import { IsoDate } from './sales.js';

const spendInput = <const T extends readonly [string, ...string[]]>(rows: T) =>
  z.strictObject({
    rows: z.enum(rows),
    /** Supplier name, contains, any case. */
    supplier: z.string().trim().min(1).max(100).nullable().default(null),
    dateFrom: IsoDate.nullable().default(null),
    dateTo: IsoDate.nullable().default(null),
  });
const SpendAnswer = z.strictObject({
  cells: z.array(AggCell.pick({ rowKey: true, rowLabel: true, count: true, htCentimes: true, vatCentimes: true, ttcCentimes: true })),
  truncated: z.boolean(),
  totals: AggTotals.pick({ count: true, htCentimes: true, vatCentimes: true, ttcCentimes: true }),
});
export type SpendAnswer = z.infer<typeof SpendAnswer>;

/** purchases.view. Confirmed supplier bills (date = bill date) by supplier or month; credit notes count negative; openings left out. */
export const supplierInvoicesAggregate = defineOp({ name: 'supplier_invoices.aggregate', input: spendInput(['supplier', 'month']), output: SpendAnswer });
/** expenses.view. Confirmed expenses (date = expense date) by category, supplier or month. */
export const expensesAggregate = defineOp({ name: 'expenses.aggregate', input: spendInput(['category', 'supplier', 'month']), output: SpendAnswer });

export const SENTENCE_REPORT_OPS = [supplierInvoicesAggregate, expensesAggregate] as const;

/** The one read that answers a report: an existing op, with that op's own right. */
export function reportRead(s: ReportSpec) {
  const period = { dateFrom: s.from, dateTo: s.to };
  const search = (field: string) => (s.name === '' ? null : { field, text: s.name });
  switch (s.subject) {
    case 'sales': return { op: invoicesAggregate, input: { rows: s.by, filters: ['posted'], search: search('customer'), ...period } };
    case 'orders': return { op: ordersAggregate, input: { rows: s.by, search: search('customer'), ...period } };
    case 'quotes': return { op: quotesAggregate, input: { rows: s.by, search: search('customer'), ...period } };
    case 'purchase_orders': return { op: purchaseOrdersAggregate, input: { rows: s.by, search: search('supplier'), ...period } };
    case 'bills': return { op: supplierInvoicesAggregate, input: { rows: s.by, supplier: s.name || null, ...period } };
    case 'expenses': return { op: expensesAggregate, input: { rows: s.by, supplier: s.name || null, ...period } };
    case 'unpaid_customers': return { op: receivablesAging, input: {} };
    case 'unpaid_suppliers': return { op: payablesAging, input: {} };
  }
}

export interface ReportRow {
  key: string | null;
  label: string | null;
  /** Documents; for an unpaid report, null. */
  count: number | null;
  /** Without VAT; for an unpaid report, the part already late. */
  first: number;
  /** With VAT; for an unpaid report, all that is owed. */
  total: number;
}
export interface ReportFigures { rows: ReportRow[]; sum: Omit<ReportRow, 'key' | 'label'>; truncated: boolean }

const byName = (a: string, b: string) => a.toLocaleLowerCase('fr').includes(b.toLocaleLowerCase('fr'));

/** The read's answer as rows: months in order, everything else the largest first. */
export function reportFigures(s: ReportSpec, answer: unknown): ReportFigures {
  if (!reportHasPeriod(s.subject)) {
    const rows = (answer as z.infer<typeof receivablesAging.output>)
      .filter((r) => r.totalOpenCentimes !== 0 && (s.name === '' || byName(r.partnerName ?? '', s.name)))
      .map((r) => ({ key: r.partnerId, label: r.partnerName, count: null, first: r.totalOpenCentimes - r.notDueCentimes, total: r.totalOpenCentimes }))
      .sort((a, b) => b.total - a.total);
    const sum = (k: 'first' | 'total') => rows.reduce((n, r) => n + r[k], 0);
    return { rows, sum: { count: null, first: sum('first'), total: sum('total') }, truncated: false };
  }
  const a = answer as SpendAnswer;
  const rows = a.cells.map((c) => ({ key: c.rowKey, label: c.rowLabel, count: c.count, first: c.htCentimes, total: c.ttcCentimes }));
  if (s.by === 'month') rows.sort((x, y) => (x.key ?? '').localeCompare(y.key ?? ''));
  else rows.sort((x, y) => y.total - x.total);
  return { rows, sum: { count: a.totals.count, first: a.totals.htCentimes, total: a.totals.ttcCentimes }, truncated: a.truncated };
}
