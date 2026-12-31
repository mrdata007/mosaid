// Money writes (Plan 4b, REVIEW STOP): one app.*_once call each (0047: permission, event lock, replay,
// then the existing function). stepUp is enforced by the executor from the contract.
import {
  fiscalCompanySet, fiscalCustomerSet, fiscalSupplierSet, fiscalSaleSet, fiscalPurchaseSet, fiscalWithholdingAdvice,
  billsAttachFile,
  billsConfirm,
  billsPropose,
  billsReject,
  billsRequestCheck,
  billsUpdate,
  cashBankBalanceSet,
  cashCount,
  cashMove,
  expensesCancel,
  expensesCategories,
  expensesConfirm,
  expensesCreateCategory,
  expensesGet,
  expensesHabit,
  expensesList,
  expensesReject,
  paymentsAllocate,
  paymentsConfirmProposal,
  paymentsProposalGet,
  paymentsProposals,
  paymentsPropose,
  paymentsRejectProposal,
  paymentsReleaseAllocation,
  supplierPaymentsAllocate,
  supplierPaymentsReleaseAllocation,
  creditNotesCreate,
  creditNotesPost,
  creditNotesReturnLots,
  paymentsRecord,
  paymentsSetStatus,
  paymentsEndorse,
  paymentsReturnEndorsement,
  paymentsProtest,
  paymentsSettleBounced,
  supplierPaymentsRecord,
  paymentsWriteWarning,
  supplierPaymentsSetStatus,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ApiError } from '../errors.js';
import { idOf, ok, savedDraft, snakeKeys, str } from '../rows.js';

/** The database's instrument keys (migration 0033, payments): number, bank_name, drawer_name, due_date. */
const instrument = (i: { instrumentNumber?: string; bankName?: string; drawerName?: string; dueDate?: string }) =>
  JSON.stringify({
    ...(i.instrumentNumber !== undefined ? { number: i.instrumentNumber } : {}),
    ...(i.bankName !== undefined ? { bank_name: i.bankName } : {}),
    ...(i.drawerName !== undefined ? { drawer_name: i.drawerName } : {}),
    ...(i.dueDate !== undefined ? { due_date: i.dueDate } : {}),
  });

const allocations = (a: readonly { documentId: string; amountCentimes: number; fiscal?: Record<string, unknown> }[]) =>
  JSON.stringify(a.map((x) => ({ document_id: x.documentId, amount_centimes: x.amountCentimes, ...(x.fiscal ? { fiscal: snakeKeys(x.fiscal) } : {}) })));

const listOf = (rows: Record<string, unknown>[]): unknown[] => (Array.isArray(rows[0]?.list) ? (rows[0]!.list as unknown[]) : []);

export const MONEY_ENTRIES = [
  registerOp(fiscalCompanySet, {
    sql: "SELECT app.set_cgi_party('company',$1,$2::app.cgi_party_kind,$3,$4,$5::date,$6)",
    params: i => [i.id, i.kind, i.publicProcurement, i.turnoverCentimes, i.arfIssuedOn, i.arfChange ?? null], guard: { permission: 'company.edit' }, map: ok,
  }),
  registerOp(fiscalCustomerSet, {
    sql: "SELECT app.set_cgi_party('customer',$1,$2::app.cgi_party_kind,$3,$4,NULL)",
    params: i => [i.id, i.kind, i.publicProcurement, i.turnoverCentimes], guard: { permission: 'sales.manage' }, map: ok,
  }),
  registerOp(fiscalSupplierSet, {
    sql: "SELECT app.set_cgi_party('supplier',$1,$2::app.cgi_party_kind,true,NULL,$3::date,$4)",
    params: i => [i.id, i.kind, i.arfIssuedOn, i.arfChange ?? null], guard: { permission: 'purchases.manage' }, map: ok,
  }),
  registerOp(fiscalSaleSet, {
    sql: "SELECT app.set_cgi_operation('in',$1,$2::app.cgi_operation)",
    params: i => [i.id, i.operation], guard: { permission: 'sales.manage' }, map: ok,
  }),
  registerOp(fiscalPurchaseSet, {
    sql: "SELECT app.set_cgi_operation('out',$1,$2::app.cgi_operation)",
    params: i => [i.id, i.operation], guard: { permission: 'purchases.manage' }, map: ok,
  }),
  // 1614: a read; the function asks for the permission of the direction
  registerOp(fiscalWithholdingAdvice, {
    sql: 'SELECT app.withholding_advice($1, $2, $3::date, $4::bigint, $5::bigint, $6::uuid) AS v',
    params: (i) => [i.direction, i.documentId, i.paidOn, i.amountCentimes ?? null, i.grossCentimes ?? null, i.paymentId ?? null],
    guard: { anyOf: ['payments.record', 'supplier_payments.record'] },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  registerOp(paymentsWriteWarning, {
    sql: `SELECT art_193_warning FROM app.payment_write_warning($1)`,
    params: (i) => [i.clientEventId],
    guard: { anyOf: ['payments.record', 'supplier_payments.record'] },
    map: (rows) => ({ art193Warning: rows[0]?.art_193_warning === true }),
  }),
  registerOp(paymentsRecord, {
    sql: `SELECT app.record_customer_payment_noted($1, $2, $3::app.payment_method, $4, $5::date, $6::jsonb, $7, $8::jsonb, $9::uuid)::text AS id`,
    params: (i) => [i.clientEventId, i.customerId, i.method, i.amountCentimes, i.paidOn, instrument(i.instrument), i.cashRegisterId, allocations(i.allocations), i.bankAccountId ?? null],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsRecord, {
    sql: `SELECT app.record_supplier_payment_noted($1, $2, $3::app.payment_method, $4, $5::date, $6::jsonb, $7, $8::jsonb, $9::uuid)::text AS id`,
    params: (i) => [i.clientEventId, i.supplierId, i.method, i.amountCentimes, i.paidOn, instrument(i.instrument), i.cashRegisterId, allocations(i.allocations), i.bankAccountId ?? null],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  // 0666 + 0911 (#153): the chosen lots (batchId) are part of the same client event as the create: they are in the
  // replay fingerprint (a replay with other lots -> invalid_event) and a replay writes nothing
  registerOp(creditNotesCreate, {
    sql: `SELECT app.create_credit_note_once($1, $2, $3::jsonb, $4::date, $5::jsonb)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.invoiceId,
      JSON.stringify(i.lines.map(({ batchId: _batch, ...l }) => snakeKeys(l))),
      i.date,
      JSON.stringify(i.lines.filter((l) => l.batchId).map((l) => ({ invoice_line_id: l.invoiceLineId, batch_id: l.batchId }))),
    ],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(creditNotesReturnLots, {
    sql: `SELECT app.credit_return_lots($1) AS v`,
    params: (i) => [i.invoiceId],
    guard: { anyOf: ['sales.manage', 'sales.post'] },
    map: (rows) => (rows[0]?.v ?? []) as never,
  }),
  registerOp(billsConfirm, {
    sql: `SELECT app.confirm_bill_checked_once($1, $2, $3, $4::text)::text AS id`,
    params: (i) => [i.clientEventId, i.billId, i.receiveLocationId, i.expectedRevision ?? null],
    guard: { permission: 'purchases.post' },
    map: idOf,
  }),
  // 0055: post a draft credit note (sales.post), cheque / LCN cleared or bounced, reject a proposed bill.
  registerOp(creditNotesPost, {
    sql: `SELECT app.post_credit_note_once($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.creditNoteId],
    guard: { permission: 'sales.post' },
    map: idOf,
  }),
  registerOp(paymentsSetStatus, {
    sql: `SELECT app.set_payment_status_once($1, $2, 'in', $3::app.payment_status, $4::date, $5, $6)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.status, i.statusOn, i.rejectReasonCode ?? null, i.rejectReason ?? null],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsSetStatus, {
    sql: `SELECT app.set_payment_status_once($1, $2, 'out', $3::app.payment_status, $4::date, $5, $6)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.status, i.statusOn, i.rejectReasonCode ?? null, i.rejectReason ?? null],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  // 1485: follow-up states of received cheques / LCN (endorsed, protest, bounced then settled).
  registerOp(paymentsEndorse, {
    sql: `SELECT app.instrument_endorse_once($1, $2, $3, $4::date, $5::jsonb, $6)::text AS id`,
    params: (i) => [
      i.clientEventId, i.paymentId, i.supplierId, i.endorsedOn,
      JSON.stringify(i.allocations.map((a) => ({ document_id: a.documentId, amount_centimes: a.amountCentimes }))),
      i.note ?? null,
    ],
    guard: { allOf: ['payments.record', 'supplier_payments.record'] },
    map: idOf,
  }),
  registerOp(paymentsReturnEndorsement, {
    sql: `SELECT app.instrument_endorsement_return_once($1, $2, $3::date, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.returnedOn, i.note ?? null],
    guard: { allOf: ['payments.record', 'supplier_payments.record'] },
    map: idOf,
  }),
  registerOp(paymentsProtest, {
    sql: `SELECT app.instrument_protest_once($1, $2, $3::date, $4::bigint, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.protestOn, i.costCentimes, i.note ?? null],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(paymentsSettleBounced, {
    sql: `SELECT app.bounce_settle_once($1, $2, $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.settledByPaymentId, i.note ?? null],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(billsReject, {
    sql: `SELECT app.reject_supplier_invoice($1) AS done`,
    params: (i) => [i.billId],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  // 0074: allocate / release an existing payment (permission of the direction, then the event).
  registerOp(paymentsAllocate, {
    sql: `SELECT app.allocate_payment_noted($1, 'in', $2, $3, $4,$5::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.documentId, i.amountCentimes, JSON.stringify(snakeKeys(i.fiscal ?? {}))],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsAllocate, {
    sql: `SELECT app.allocate_payment_noted($1, 'out', $2, $3, $4,$5::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.paymentId, i.documentId, i.amountCentimes, JSON.stringify(snakeKeys(i.fiscal ?? {}))],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  registerOp(paymentsReleaseAllocation, {
    sql: `SELECT app.release_allocation_once($1, 'in', $2)::text AS id`,
    params: (i) => [i.clientEventId, i.allocationId],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(supplierPaymentsReleaseAllocation, {
    sql: `SELECT app.release_allocation_once($1, 'out', $2)::text AS id`,
    params: (i) => [i.clientEventId, i.allocationId],
    guard: { permission: 'supplier_payments.record' },
    map: idOf,
  }),
  // 0075: vendor bills entered by hand (a file is optional: "sans pièce" needs the Checker).
  // 0099: with purchaseOrderId the database makes the lines from the order (received - billed); NULL = the 0075 path.
  registerOp(billsPropose, {
    sql: `SELECT app.propose_supplier_bill_with_source_once($1, $2, $3::app.payable_kind, $4::jsonb, $5::jsonb, $6::uuid, $7::uuid, $8::app.cgi_operation)::text AS id`,
    params: (i) => [
      i.clientEventId, i.fileId, i.kind, JSON.stringify(snakeKeys(i.header)), JSON.stringify(i.lines.map((l) => snakeKeys(l))), i.purchaseOrderId ?? null, i.inboxItemId ?? null,
      i.fiscalOperation ?? null,
    ],
    guard: { permission: 'purchases.draft' },
    map: idOf,
  }),
  registerOp(billsUpdate, {
    // 1608: refused (draft_changed) when the bill is no longer the one the person read
    sql: `SELECT app.save_bill_draft($5::uuid, $1, $2::jsonb, $3::jsonb, $4::jsonb, $6::text, $7::app.cgi_operation) AS revision`,
    params: (i) => [
      i.billId, JSON.stringify(snakeKeys(i.header)), i.lines === null ? null : JSON.stringify(i.lines.map((l) => snakeKeys(l))),
      i.originalLineLinks === undefined ? null : JSON.stringify(i.originalLineLinks.map((l) => snakeKeys(l))),
      i.clientEventId ?? null, i.expectedRevision ?? null, i.fiscalOperation ?? null,
    ],
    guard: { permission: 'purchases.manage' },
    map: savedDraft,
  }),
  registerOp(billsAttachFile, {
    sql: `SELECT app.attach_supplier_invoice_file($1, $2)::text AS id`,
    params: (i) => [i.billId, i.fileId],
    guard: { permission: 'purchases.manage' },
    map: idOf,
  }),
  registerOp(billsRequestCheck, {
    sql: `SELECT app.request_supplier_invoice_check($1)::text AS check_id`,
    params: (i) => [i.billId],
    guard: { permission: 'purchases.manage' },
    map: (rows) => ({ checkId: str(rows[0]?.check_id) }),
  }),

  // 0242: expenses and cash (the original functions had no op). Reads under RLS; writes one app.*_once each.
  registerOp(expensesList, {
    sql: `WITH g AS (SELECT app.require_permission('expenses.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(x.j ORDER BY x.sort_day DESC, x.id DESC)
                    FROM (SELECT json_build_object(
                           'id', e.id, 'status', e.status::text, 'checkReason', e.check_reason, 'number', e.number, 'year', e.year,
                           'expenseDate', e.expense_date::text, 'totalCentimes', e.total_centimes, 'vatCentimes', e.vat_centimes,
                           'vatRateBp', e.vat_rate_bp, 'paidFrom', e.paid_from, 'cashRegisterId', e.cash_register_id,
                           'categoryId', e.category_id, 'categoryName', c.name, 'supplierId', e.supplier_id, 'supplierName', s.name,
                           'projectId', e.project_id, 'photoPath', e.photo_path, 'cancelReason', e.cancel_reason) AS j, e.id, coalesce(e.expense_date, e.proposed_at::date) AS sort_day
                            FROM public.expenses e
                            LEFT JOIN public.expense_categories c ON c.company_id = e.company_id AND c.id = e.category_id
                            LEFT JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
                           WHERE e.company_id = app.current_company_id() AND ($1::text IS NULL OR e.status::text = $1::text)
                             AND ($3::date IS NULL OR e.expense_date >= $3::date) AND ($4::date IS NULL OR e.expense_date <= $4::date)
                           ORDER BY coalesce(e.expense_date, e.proposed_at::date) DESC, e.id DESC
                           LIMIT $2 OFFSET $5) x) AS list
            FROM g`,
    // L4: from / to inclusive on expense_date, offset pages the same order (old callers: null, null, 0).
    params: (i) => [i.status, i.limit, i.from ?? null, i.to ?? null, i.offset],
    guard: { permission: 'expenses.view' },
    map: (rows) => listOf(rows) as never,
  }),
  registerOp(expensesGet, {
    sql: `WITH g AS (SELECT app.require_permission('expenses.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', e.id, 'status', e.status::text, 'checkReason', e.check_reason, 'number', e.number, 'year', e.year,
                           'expenseDate', e.expense_date::text, 'totalCentimes', e.total_centimes, 'vatCentimes', e.vat_centimes,
                           'vatRateBp', e.vat_rate_bp, 'paidFrom', e.paid_from, 'cashRegisterId', e.cash_register_id,
                           'categoryId', e.category_id, 'categoryName', c.name, 'supplierId', e.supplier_id, 'supplierName', s.name,
                           'projectId', e.project_id, 'photoPath', e.photo_path, 'cancelReason', e.cancel_reason) AS v
                    FROM public.expenses e
                            LEFT JOIN public.expense_categories c ON c.company_id = e.company_id AND c.id = e.category_id
                            LEFT JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
           WHERE e.company_id = app.current_company_id() AND e.id = $1) AS v
            FROM g`,
    params: (i) => [i.id],
    guard: { permission: 'expenses.view' },
    map: (rows) => {
      if (!rows[0]?.v) throw new ApiError(404, 'not_found');
      return rows[0].v as never;
    },
  }),
  registerOp(expensesConfirm, {
    sql: `SELECT app.confirm_expense_once($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.expenseId, JSON.stringify(snakeKeys(i.fields))],
    guard: { permission: 'expenses.confirm' },
    map: idOf,
  }),
  registerOp(expensesReject, {
    sql: `SELECT app.reject_expense($1) AS done`,
    params: (i) => [i.expenseId],
    guard: { permission: 'expenses.confirm' },
    map: ok,
  }),
  registerOp(expensesCancel, {
    sql: `SELECT app.cancel_expense_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.expenseId, i.reason],
    guard: { permission: 'expenses.confirm' },
    map: idOf,
  }),
  // 1595: the categories of the confirm dialog (read), and a new one by its name.
  registerOp(expensesCategories, {
    sql: `SELECT app.expense_category_choices() AS v`,
    params: () => [],
    guard: { permission: 'expenses.view' },
    map: (rows) => rows[0]?.v as never,
  }),
  // 1638: what the last expenses of the same shop had (read; a proposal for the confirm dialog).
  registerOp(expensesHabit, {
    sql: `SELECT app.expense_habit($1) AS v`,
    params: (i) => [i.expenseId],
    guard: { allOf: ['expenses.view', 'expenses.confirm'] },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  registerOp(expensesCreateCategory, {
    sql: `SELECT app.create_expense_category($1)::text AS id`,
    params: (i) => [i.name],
    guard: { permission: 'expenses.confirm' },
    map: idOf,
  }),
  registerOp(cashMove, {
    sql: `SELECT app.post_cash_movement_once($1, $2, $3, $4, $5::date, $6, $7::uuid)::text AS id`,
    params: (i) => [i.clientEventId, i.registerId, i.kind, i.amountCentimes, i.occurredOn, i.note, i.bankAccountId ?? null],
    guard: { permission: 'cash.manage' },
    map: idOf,
  }),
  registerOp(cashCount, {
    sql: `SELECT app.count_cash_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.registerId, i.countedCentimes],
    guard: { permission: 'cash.manage' },
    map: idOf,
  }),
  registerOp(cashBankBalanceSet, {
    sql: `SELECT app.set_bank_balance_once($1, $2::date, $3, $4::uuid)::text AS id`,
    params: (i) => [i.clientEventId, i.asOf, i.amountCentimes, i.bankAccountId ?? null],
    guard: { permission: 'cash.manage' },
    map: idOf,
  }),
  // 1300: proposed customer payments (Mosaid IA draft tool proposer_encaissement_client). The proposal moves nothing;
  // the confirm runs app.record_customer_payment_noted inside app.confirm_customer_payment_proposal_once.
  registerOp(paymentsPropose, {
    sql: `SELECT app.propose_customer_payment_once($1, $2, $3::app.payment_method, $4, $5::date, $6::jsonb, $7::jsonb, $8)::text AS id`,
    params: (i) => [
      i.clientEventId, i.customerId, i.method, i.amountCentimes, i.paidOn, instrument(i.instrument),
      JSON.stringify(i.allocations.map((a) => ({ document_id: a.documentId, amount_centimes: a.amountCentimes }))), i.note,
    ],
    guard: { permission: 'payments.propose' },
    map: idOf,
  }),
  registerOp(paymentsProposals, {
    sql: `SELECT app.customer_payment_proposals_list($1) AS v`,
    params: (i) => [i.status],
    guard: { permission: 'payments.view' },
    map: (rows) => (rows[0]?.v ?? []) as never,
  }),
  registerOp(paymentsProposalGet, {
    sql: `SELECT app.customer_payment_proposal_get($1) AS v`,
    params: (i) => [i.proposalId],
    guard: { permission: 'payments.view' },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  registerOp(paymentsConfirmProposal, {
    sql: `SELECT app.confirm_customer_payment_proposal_once($1, $2, $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.proposalId, i.cashRegisterId, i.bankAccountId],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(paymentsRejectProposal, {
    sql: `SELECT app.reject_customer_payment_proposal($1) AS done`,
    params: (i) => [i.proposalId],
    guard: { permission: 'payments.record' },
    map: ok,
  }),
];
