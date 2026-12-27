// One table from database error to { status, code }. Business functions raise their code as the
// message (RAISE EXCEPTION 'forbidden_role', SQLSTATE P0001). Anything not in the table is a bug:
// 500 internal, logged with the request id only.
import { DB_CODES, type ApiErrorCode } from '@erp/contract';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    readonly detail?: string,
  ) {
    super(code);
  }
}

type DbCode = (typeof DB_CODES)[number];

// plan_upgrade_required (0972): the company's plan does not include the thing asked for (payroll on Atelier).
const FORBIDDEN: readonly DbCode[] = ['forbidden_role', 'not_member', 'other_company', 'self_decision', 'plan_upgrade_required'];
const NOT_FOUND: readonly DbCode[] = ['not_found'];
// State codes: the request was well formed but the thing is not in a state that allows it.
const CONFLICT: readonly DbCode[] = [
  'not_ready',
  'ai_budget_exceeded',
  // 1130-1131: the AI data text not accepted by the owner; a text that is no longer the latest
  'ai_data_not_accepted',
  'terms_outdated',
  'ai_busy',
  'ai_disabled',
  'test_company_ledger_disabled',
  'test_company_delivery_disabled',
  'test_company_connectors_disabled',
  'capture_off',
  'already_decided',
  'already_verified',
  'already_reversed',
  'backdated',
  'basis_locked',
  'ledger_live_basis',
  'budget_frozen',
  'check_required',
  'first_count_costs_unchecked',
  'first_count_costs_basis_changed',
  'stock_count_overlap',
  // 0186: customer on manual credit hold (confirm / deliver)
  'credit_hold',
  'code_taken',
  'customer_required',
  'cash_default_required',
  'employee_already_active',
  'deadline_passed',
  'connectors_off',
  'cumulative_decrease',
  'document_linked',
  // 1570: a deposit a draft deducts was credited or taken by another invoice since the draft (re-save the draft)
  'deposit_changed',
  'drafts_off',
  'duplicate_document',
  'duplicate_id_number',
  'duplicate_partner',
  'duplicate_rule',
  'duplicate_unit',
  // 0653: Taxes "Nouveau" on a rate already in the list
  'vat_rate_exists',
  'email_taken',
  'email_unverified',
  'phone_missing',
  'expired_only',
  'file_in_use',
  'format_locked',
  'immutable_row',
  // 0230 ledger: a locked month / a closed year (the user picks another day)
  'period_locked',
  'recovery_numbering_hold',
  'year_closed',
  // 0238: a blocking check differs at a lock / close; the ledger is not switched on (409)
  'ledger_mismatch',
  'vat_review_changed',
  'ledger_not_live',
  'account_in_use',
  // 1606: a product already used does not become a service, nor the reverse
  'item_type_in_use',
  // 1601 customer refunds: the credit, or what rests on it, is not (or no longer) in a state that allows it
  'refund_above_credit',
  'refund_linked',
  'refund_matched',
  // 1607: a payment or an expense still matched to a bank statement line
  'bank_matched',
  // Task 14: the activation did not finish inside the 15 s cut: run it from the server (npm run ledger-activate)
  'ledger_cli_required',
  'import_busy',
  'import_column_pruned',
  'insufficient_cash',
  'insufficient_stock',
  'instrument_unavailable',
  'instrument_bounced',
  'number_taken',
  'invalid_transition',
  'price_basis_changed',
  'last_owner',
  'mentions_unverified',
  'negative_instalment',
  'no_default_location',
  'not_live',
  'notice_unreadable',
  'owner_role_locked',
  'owner_role_not_assignable',
  'owner_transfer_pending',
  'owner_transfer_expired',
  'nominee_no_pin',
  'nominee_pin_reset',
  'nominee_no_recovery',
  'owner_shop_account',
  'phone_taken',
  'project_closed',
  'project_not_closable',
  'proposal_pending',
  'quota_exceeded',
  'return_invoiced',
  'reversal_not_possible',
  'role_in_use',
  'role_inactive',
  'role_name_taken',
  'run_closed',
  // W2-E 0680 / 0682
  'run_has_usage',
  'batch_expiry_conflict',
  'run_not_closable',
  // G11 0931
  'run_no_cost',
  'stale',
  'stock_moved_after',
  'tender_not_ready',
  'too_many',
  'terms_incomplete',
  // 0663
  'revision_rate_missing',
  'value_changed',
  // 1608: a draft saved by someone else since it was opened
  'draft_changed',
  'worker_busy',
  // 0225 Parler à Said
  'voice_chat_off',
  'voice_chat_busy',
  'voice_minutes_reached',
  // 0850 Mosaid IA text chat
  'text_chat_off',
  // 1628 Messages
  'team_chat_off',
  'team_chat_person_gone',
  // sage-task-1
  'parameter_missing',
  'rate_unverified',
  // plans
  'login_limit_reached',
  // Ledger Step 0
  'supplier_return_link_required',
  'supplier_return_link_invalid',
  'supplier_return_posting_unavailable',
  // Ledger L2 purchases and expenses
  'supplier_discount_original_required',
  'supplier_discount_account_unavailable',
  'expense_category_account_required',
  'supplier_discount_stock_return',
  'supplier_discount_activation_blocked',
  // L2 sales activation preflight
  'vat_exemption_activation_required',
  'vat_exemption_activation_out_of_scope',
  // 0732 (GA-03): an over-receipt posted without the person's yes (confirmOver)
  'over_receipt_unconfirmed',
  // 0706-0710 Finance agent V1
  'finance_agent_off',
  // Payroll C4 (0956-0958)
  'run_exists',
  'run_blocked',
  'parameter_invalid',
  // Payroll C6 (0959-0961)
  'run_empty',
  'advances_unsupported',
  'later_regularisation_posted',
  // Payroll C7 (0976)
  'payslip_incomplete',
  // 1177: the opening year to date of a person whose year has a posted payslip
  'opening_ytd_locked',
  // Payroll C8 (1000-1003, 1037)
  'advance_exceeded',
  'payments_exist',
  'rib_missing',
  'rib_invalid',
  'rib_length',
  'rib_unreadable',
  'transfer_already_paid',
  'transfer_exists',
  // 1171 (P1-12)
  'wages_in_transfer_file',
  // W4-4 (1030)
  'occasional_cheque_unsupported',
  // 1120 CNSS e-BDS
  'cnss_preetabli_other_month',
  'cnss_preetabli_other_affiliate',
  'cnss_company_number_missing',
  // 1170 (P0-2)
  'issued_paper_managed',
  // W5-5b (1222)
  'hr_gate_blocked',
  // 1250-1255 (W5-7 customer portal)
  'portal_disabled',
  // 1401-1404 Calculateur de devis
  'calc_frozen',
  'calc_linked',
  'calc_lines_to_fix',
  'calc_costs_missing',
  'calc_nothing_to_show',
  'calc_too_many_lines',
  'calc_margin_low',
  'calc_basis_ttc',
  'calc_list_vat_missing',
  'calc_customer_changed',
  'calc_budget_not_empty',
  'calc_group_sections',
  'calc_project_required',
  'calc_purchase_incomplete',
  'calc_unit_unknown',
  'calc_unallocated_cost',
  // 1483 (bank letters)
  'mixed_debit_accounts',
  'not_a_transfer',
  'debit_account_missing',
  'already_in_letter',
  'rib_changed',
];
const UNAVAILABLE: readonly DbCode[] = ['portal_unavailable'];

function statusOf(code: DbCode): number {
  if (FORBIDDEN.includes(code)) return 403;
  if (NOT_FOUND.includes(code)) return 404;
  if (CONFLICT.includes(code)) return 409;
  if (UNAVAILABLE.includes(code)) return 503;
  return 400; // input / business rule codes (invalid_*, over_*, draft_only_role, ...)
}

export const DB_ERRORS: Readonly<Record<string, { status: number; code: ApiErrorCode }>> = Object.freeze(
  Object.fromEntries(DB_CODES.map((c) => [c, { status: statusOf(c), code: c }])),
);

/** Codes whose database DETAIL contains only check names, record identifiers, or (stock_count_overlap) a same-company
 *  count label: area, note start, or starter name + time, shown only to stock.post users of that company. */
const DETAIL_CODES: readonly string[] = [
  'ledger_mismatch',
  'stock_count_overlap',
  // Ledger L2 activation preflight
  'supplier_discount_activation_blocked',
  'expense_category_account_required',
  'vat_exemption_activation_required',
  'vat_exemption_activation_out_of_scope',
  // Payroll C7 (0976): the missing mention codes only (PAYSLIP_MENTION_CODES), never a value.
  'payslip_incomplete',
  // Payroll C8 (1003, 1037): names the person/account with missing/invalid RIB, or last batch date|total on transfer_exists
  'rib_missing',
  'rib_invalid',
  'rib_length',
  'rib_unreadable',
  'transfer_exists',
  // 1483: the number of the ordre de virement a payment is already in
  'already_in_letter',
  'rib_changed',
  // 1120: the line number of a refused préétabli ('line N'), nothing else.
  'cnss_preetabli_invalid',
  // 1443: the price number of the bordereau line that has no printed quantity (cost_from_calc), nothing else.
  'invalid_quantity',
];
const DETAIL_MAX = 500;
const CHEQUE_DATE_ERROR = {
  fr: 'Un chèque est payable à vue : sa date ne peut pas être dans le futur. Pour payer plus tard, choisissez une LCN avec une échéance.',
  ar: 'الشيك مستحق الأداء عند الاطلاع: لا يمكن أن يكون تاريخه في المستقبل. للأداء لاحقاً، اختر كمبيالة (LCN) بتاريخ استحقاق.',
};

/** L4 exports (2026-11-25): the HTTP status of the two API-only export codes (thrown as `new ApiError(status, code)` by api/src/export/**). */
export const EXPORT_ERROR_STATUS = { export_too_large: 413, export_unavailable: 503 } as const satisfies Partial<Record<ApiErrorCode, number>>;

/** Maps an error thrown by a query. null = unknown (answer 500 internal). `detail` only for DETAIL_CODES. */
export function mapDbError(err: unknown, language = 'fr'): { status: number; code: ApiErrorCode; detail?: string } | null {
  if (err instanceof ApiError) return err.detail ? { status: err.status, code: err.code, detail: err.detail } : { status: err.status, code: err.code };
  const e = err as { code?: unknown; message?: unknown; detail?: unknown };
  const sqlstate = typeof e.code === 'string' ? e.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (sqlstate === 'P0001' && message === 'pin_required') return { status: 401, code: 'pin_required' };
  if (sqlstate === 'P0001' && message === 'no_session') return { status: 401, code: 'no_session' };
  if (sqlstate === 'P0001' && Object.prototype.hasOwnProperty.call(DB_ERRORS, message)) {
    const mapped = DB_ERRORS[message] ?? null;
    if (mapped && message === 'cheque_future_date') {
      return { ...mapped, detail: /^ar(?:-|,|;|$)/i.test(language) ? CHEQUE_DATE_ERROR.ar : CHEQUE_DATE_ERROR.fr };
    }
    // 0991 identifies the paper covering this bill or expense by UUID and, when reserved, its leaf number.
    if (mapped && message === 'over_allocated' && typeof e.detail === 'string'
      && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?: [0-9]+)?$/.test(e.detail)) {
      return { ...mapped, detail: e.detail.slice(0, DETAIL_MAX) };
    }
    // W4-3 for W4-2 (#252): posting refused because a payslip's CNSS disagrees with the person's "assujetti CNSS"
    // switch (DETAIL 'cnss_subject:<…>'): the reason only, never who (payroll stays walled), so the screen can say it.
    if (mapped && message === 'run_blocked' && typeof e.detail === 'string' && e.detail.startsWith('cnss_subject:')) {
      return { ...mapped, detail: 'cnss_subject' };
    }
    if (mapped && DETAIL_CODES.includes(message) && typeof e.detail === 'string' && e.detail.trim() !== '') {
      return { ...mapped, detail: e.detail.slice(0, DETAIL_MAX) };
    }
    return mapped;
  }
  // 0225: a paid AI begin function checks the plan itself (no spending on an unpaid account) and
  // raises the plan gate's own codes. 0406 raises pack_off. F2 record writes can raise plan_module_locked.
  if (sqlstate === 'P0001' && (message === 'account_read_only' || message === 'account_blocked' || message === 'pack_off' || message === 'plan_module_locked')) {
    return { status: 403, code: message };
  }
  // read_only_sql_transaction: the company's trial is over (0060); runOp made the transaction READ ONLY.
  if (sqlstate === '25006') return { status: 403, code: 'account_read_only' };
  // insufficient_privilege: a grant or a row-level policy said no.
  if (sqlstate === '42501') return { status: 403, code: 'forbidden_role' };
  // Bad text for a type (e.g. not a uuid) that passed the input schema.
  if (sqlstate === '22P02') return { status: 400, code: 'invalid_input' };
  // numeric_value_out_of_range: a number too big for its column that passed the input schema.
  if (sqlstate === '22003') return { status: 400, code: 'invalid_input' };
  // deadlock_detected / lock_not_available: nothing was written, the caller can simply try again (0238 locks).
  if (sqlstate === '40P01' || sqlstate === '55P03') return { status: 409, code: 'busy' };
  return null;
}
