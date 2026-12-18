// Wholesale G5 (0167, REVIEW STOP: money): cheques / LCN portfolio, bank deposit slip, customer
// statement, late supplier bills. One app.* call each; the permission is the database's
// (payments.view / payments.record, supplier_payments.view for money out, company.edit for the
// settings). bank_deposits.done: PIN from the contract (stepUp), replay-safe by clientEventId.
import {
  bankDepositsCancel,
  bankDepositsDone,
  bankDepositsGet,
  bankDepositsList,
  bankDepositsSave,
  billsLateList,
  companySetLateBillDays,
  customersStatement,
  instrumentsAlerts,
  instrumentsList,
  instrumentsRejectionReasons,
  instrumentsTotals,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, str, strOrNull } from '../rows.js';

const listOf = (rows: Record<string, unknown>[]): unknown[] => (Array.isArray(rows[0]?.list) ? (rows[0]!.list as unknown[]) : []);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Only the keys the caller sent (absent = unchanged in the database; null = cleared). */
function slipJson(i: { id?: string; bankName?: string | null; bankAccount?: string | null; bankAccountId?: string | null; depositedOn?: string | null; note?: string | null; paymentIds?: string[] }): string {
  const o: Record<string, unknown> = {};
  if (i.id !== undefined) o.id = i.id;
  if (i.bankName !== undefined) o.bank_name = i.bankName;
  if (i.bankAccount !== undefined) o.bank_account = i.bankAccount;
  if (i.bankAccountId !== undefined) o.bank_account_id = i.bankAccountId;
  if (i.depositedOn !== undefined) o.deposited_on = i.depositedOn;
  if (i.note !== undefined) o.note = i.note;
  if (i.paymentIds !== undefined) o.payment_ids = i.paymentIds;
  return JSON.stringify(o);
}

/** The portfolio filters as the database reads them (only the ones set). */
function filterJson(i: {
  bankName: string | null; bankAccountId: string | null; minCentimes: number | null; maxCentimes: number | null;
  issueFrom: string | null; issueTo: string | null; dueFrom: string | null; dueTo: string | null;
  depositFrom: string | null; depositTo: string | null;
}): string {
  const o: Record<string, unknown> = {};
  if (i.bankName !== null) o.bank_name = i.bankName;
  if (i.bankAccountId !== null) o.bank_account_id = i.bankAccountId;
  if (i.minCentimes !== null) o.min_centimes = i.minCentimes;
  if (i.maxCentimes !== null) o.max_centimes = i.maxCentimes;
  if (i.issueFrom !== null) o.issue_from = i.issueFrom;
  if (i.issueTo !== null) o.issue_to = i.issueTo;
  if (i.dueFrom !== null) o.due_from = i.dueFrom;
  if (i.dueTo !== null) o.due_to = i.dueTo;
  if (i.depositFrom !== null) o.deposit_from = i.depositFrom;
  if (i.depositTo !== null) o.deposit_to = i.depositTo;
  return JSON.stringify(o);
}

export const PORTFOLIO_ENTRIES = [
  registerOp(instrumentsList, {
    sql: `SELECT x.payment_id::text AS payment_id, x.direction, x.method::text AS method, x.year, x.number, x.instrument_number,
                 x.bank_name, x.drawer_name, x.amount_centimes::text AS amount, x.paid_on::text AS paid_on, x.due_date::text AS due_date,
                 x.agreed_due_date::text AS agreed_due_date, x.status::text AS status, x.status_changed_on::text AS status_changed_on,
                 x.partner_id::text AS partner_id, x.partner_name, x.days_late, x.bank_deposit_id::text AS bank_deposit_id,
                 x.bank_deposit_status, x.bank_deposit_number, x.reject_reason_code, x.reject_reason,
                 x.deposited_on::text AS deposited_on, x.bank_account_id::text AS bank_account_id
            FROM app.instruments_portfolio_filtered($1::jsonb, $2::jsonb) x`,
    params: (i) => [
      JSON.stringify({
        direction: i.direction,
        depositable: i.depositable,
        ...(i.statuses !== null ? { statuses: i.statuses } : {}),
        ...(i.due !== null ? { due: i.due } : {}),
        ...(i.customerId !== null ? { customer_id: i.customerId } : {}),
        ...(i.supplierId !== null ? { supplier_id: i.supplierId } : {}),
        ...(i.asOf !== null ? { as_of: i.asOf } : {}),
      }),
      filterJson(i),
    ],
    // Money out needs supplier_payments.view instead (checked by the database); the default body is "in".
    guard: { permission: 'payments.view' },
    map: (rows) =>
      rows.map((r) => ({
        paymentId: str(r.payment_id),
        direction: str(r.direction) as 'in' | 'out',
        method: str(r.method) as 'cheque' | 'lcn',
        year: int(r.year),
        number: int(r.number),
        instrumentNumber: strOrNull(r.instrument_number),
        bankName: strOrNull(r.bank_name),
        drawerName: strOrNull(r.drawer_name),
        amountCentimes: int(r.amount),
        paidOn: str(r.paid_on),
        dueDate: str(r.due_date),
        agreedDueDate: strOrNull(r.agreed_due_date),
        status: str(r.status) as never,
        statusChangedOn: str(r.status_changed_on),
        partnerId: str(r.partner_id),
        partnerName: str(r.partner_name),
        daysLate: numOrNull(r.days_late),
        bankDepositId: strOrNull(r.bank_deposit_id),
        bankDepositStatus: strOrNull(r.bank_deposit_status) as never,
        bankDepositNumber: strOrNull(r.bank_deposit_number),
        rejectReasonCode: strOrNull(r.reject_reason_code) as never,
        rejectReason: strOrNull(r.reject_reason),
        depositedOn: strOrNull(r.deposited_on),
        bankAccountId: strOrNull(r.bank_account_id),
      })),
  }),
  registerOp(instrumentsTotals, {
    sql: `SELECT app.instruments_totals($1::jsonb, $2::jsonb) AS v`,
    params: (i) => [
      JSON.stringify({
        direction: i.direction,
        ...(i.due !== null ? { due: i.due } : {}),
        ...(i.customerId !== null ? { customer_id: i.customerId } : {}),
        ...(i.supplierId !== null ? { supplier_id: i.supplierId } : {}),
        ...(i.asOf !== null ? { as_of: i.asOf } : {}),
      }),
      filterJson(i),
    ],
    // Money out needs supplier_payments.view instead (checked by the database); the default body is "in".
    guard: { permission: 'payments.view' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(instrumentsRejectionReasons, {
    sql: `SELECT app.instrument_rejection_reasons_list($1) AS v`,
    params: (i) => [i.kind],
    guard: 'member_no_shop',
    map: (rows) => (rows[0]?.v ?? []) as never,
  }),
  registerOp(instrumentsAlerts, {
    sql: `SELECT app.cheques_alerts($1::date) || jsonb_build_object('issuedFollowup', app.issued_followup($1::date)) AS v`,
    params: (i) => [i.asOf],
    guard: { anyOf: ['payments.view', 'supplier_payments.view'] },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(bankDepositsList, {
    sql: `WITH g AS (SELECT app.require_permission('payments.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', d.id, 'status', d.status, 'displayNumber', d.display_number, 'bankName', d.bank_name,
                           'bankAccount', d.bank_account, 'depositedOn', d.deposited_on, 'totalCentimes', d.total_centimes,
                           'lineCount', (SELECT count(*) FROM public.bank_deposit_lines l
                                          WHERE l.company_id = d.company_id AND l.bank_deposit_id = d.id
                                            AND (NOT l.released OR d.status = 'cancelled')),
                           'createdAtLocal', app.casablanca_local(d.created_at), 'doneAtLocal', app.casablanca_local(d.done_at))
                         ORDER BY d.created_at DESC, d.id)
                    FROM public.bank_deposits d
                   WHERE d.company_id = app.current_company_id() AND ($1::text IS NULL OR d.status = $1::text)) AS list
            FROM g`,
    params: (i) => [i.status],
    guard: { permission: 'payments.view' },
    map: (rows) => listOf(rows) as never,
  }),
  registerOp(bankDepositsGet, {
    sql: `SELECT app.bank_deposit_get($1) AS v`,
    params: (i) => [i.id],
    guard: { permission: 'payments.view' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(bankDepositsSave, {
    sql: `SELECT app.save_bank_deposit($1::jsonb)::text AS id`,
    params: (i) => [slipJson(i)],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(bankDepositsCancel, {
    sql: `SELECT app.cancel_bank_deposit($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'payments.record' },
    map: ok,
  }),
  registerOp(bankDepositsDone, {
    sql: `SELECT app.bank_deposit_done_once($1, $2, $3::date)::text AS id`,
    params: (i) => [i.clientEventId, i.id, i.depositedOn],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(customersStatement, {
    // 1571: a line of a facture d'acompte says so (isDeposit: true, on those lines only); everything else as the
    // function answers it.
    sql: `WITH s AS (SELECT app.customer_statement($1, $2::date, $3::date)::jsonb AS v)
          SELECT CASE WHEN jsonb_typeof(s.v -> 'lines') = 'array' THEN jsonb_set(s.v, '{lines}', coalesce((
                   SELECT jsonb_agg(CASE WHEN e ->> 'kind' = 'invoice' AND EXISTS (
                                           SELECT 1 FROM public.invoices i
                                            WHERE i.company_id = app.current_company_id() AND i.id = (e ->> 'documentId')::uuid AND i.is_deposit)
                                         THEN e || '{"isDeposit": true}'::jsonb ELSE e END ORDER BY t.o)
                     FROM jsonb_array_elements(s.v -> 'lines') WITH ORDINALITY AS t(e, o)), '[]'::jsonb))
                 ELSE s.v END AS v
            FROM s`,
    params: (i) => [i.customerId, i.from, i.to],
    guard: { permission: 'payments.view' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(billsLateList, {
    sql: `WITH a AS (SELECT coalesce($1::date, app.today()) AS as_of)
          SELECT a.as_of::text AS as_of, c.late_bill_days_first AS first_days, c.late_bill_days_second AS second_days,
                 (SELECT json_agg(json_build_object(
                           'billId', b.bill_id, 'kind', b.kind, 'supplierId', b.supplier_id, 'supplierName', b.supplier_name,
                           'supplierRef', b.supplier_ref, 'year', b.year, 'number', b.number, 'invoiceDate', b.invoice_date,
                           'dueDate', b.due_date, 'totalCentimes', b.total_centimes, 'openCentimes', b.open_centimes,
                           'settledOn', b.settled_on, 'daysToPay', b.days_to_pay, 'band', b.band)
                         ORDER BY b.days_to_pay DESC, b.invoice_date, b.bill_id)
                    FROM app.late_supplier_bills(a.as_of, $2::date) b) AS list
            FROM a
            JOIN public.companies c ON c.id = app.current_company_id()`,
    params: (i) => [i.asOf, i.from],
    guard: { permission: 'supplier_payments.view' },
    map: (rows) => {
      const r = rows[0] ?? {};
      return { asOf: str(r.as_of), firstDays: int(r.first_days), secondDays: int(r.second_days), rows: listOf(rows) as never };
    },
  }),
  registerOp(companySetLateBillDays, {
    sql: `SELECT app.set_late_bill_days($1, $2) AS done`,
    params: (i) => [i.firstDays, i.secondDays],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
];
