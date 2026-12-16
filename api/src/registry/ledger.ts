// The general ledger ops (Task 14, plan 2026-11-20-plan-ledger-cgnc.md D8 / D9; database 0230-0243). Reads: fixed SELECTs on the
// ledger tables (row security: ledger.view) or on the database's own report functions (each runs app.require_permission
// itself); the tables are read behind a MATERIALIZED require_permission CTE so a role without ledger.view gets
// forbidden_role, not an empty answer. NO read writes. Writes: one app.* call each; manual posting requires stepUp in the contract (the
// database does not check a PIN); the `_once` ones carry clientEventId. Every figure comes from the database, nothing is
// computed here. The VAT return / relevé / declaration and the opening VAT credit wait for Task 13's functions.
import {
  ledgerAccountLines,
  ledgerAccounts,
  ledgerAccountSave,
  ledgerActivate,
  ledgerActivateCheck,
  ledgerBalanceSheet,
  ledgerBankLines,
  ledgerBankReconciliation,
  ledgerBillLineAccountSet,
  ledgerChecks,
  ledgerCloseChecklist,
  ledgerCpc,
  ledgerDocumentOptionSet,
  ledgerEntries,
  ledgerEntryGet,
  ledgerItemNatureSet,
  ledgerJournals,
  ledgerPartnerChecks,
  ledgerPartnerLedger,
  ledgerPause,
  ledgerPeriodLock,
  ledgerPeriods,
  ledgerPeriodUnlock,
  ledgerOdDraftCreate,
  ledgerOdDrafts,
  ledgerPostManual,
  ledgerResume,
  ledgerReverse,
  ledgerRuleSave,
  ledgerRules,
  ledgerSettings,
  ledgerSettingsSave,
  ledgerTrialBalance,
  ledgerVatDeclare,
  ledgerVatDeductions,
  ledgerVatDeductionsCsv,
  ledgerVatReturn,
  ledgerVatHistory,
  ledgerVatReview,
  ledgerOpeningVatSet,
  ledgerVatWithholdingCancel,
  ledgerVatWithholdingRecord,
  ledgerYearClose,
  ledgerYearReopen,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { idOf, ok, snakeKeys } from '../rows.js';

/** snake_case keys (any depth) -> camelCase, for the answers the database builds as json. */
const camelKeys = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(camelKeys);
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()), camelKeys(x)]));
  }
  return v;
};
/** One json column named `rows` (an array; [] when empty). */
const rowsOf = (rows: Record<string, unknown>[]): never => camelKeys(Array.isArray(rows[0]?.rows) ? rows[0]!.rows : []) as never;
const fieldsJson = (fields: Record<string, unknown>): string => JSON.stringify(snakeKeys(fields));

export const LEDGER_ENTRIES = [
  // ---- reads (ledger.view) ------------------------------------------------------------------------
  registerOp(ledgerAccounts, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('ledger.view') AS ok)
          SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name, 'parent_id', a.parent_id, 'is_group', a.is_group,
                                                       'from_template', a.from_template, 'technical', a.technical, 'active', a.active,
                                                       'partner_kind', a.partner_kind, 'is_non_deductible', a.is_non_deductible) ORDER BY a.code), '[]'::jsonb) AS rows
            FROM public.ledger_accounts a
           WHERE a.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)`,
    params: () => [],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerJournals, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('ledger.view') AS ok)
          SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'code', j.code, 'name', j.name, 'bankAccountId', j.bank_account_id)
                 ORDER BY CASE WHEN j.code LIKE 'BQ%' THEN 3
                               ELSE array_position(ARRAY['VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN'], j.code) END,
                          coalesce(nullif(substring(j.code FROM '^BQ([0-9]+)$'), '')::integer, 0),
                          j.code), '[]'::jsonb) AS rows
            FROM public.ledger_journals j
           WHERE j.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)`,
    params: () => [],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  // $1 journal (null = all), $2 from, $3 to, $4 after (cursor), $5 limit
  registerOp(ledgerEntries, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('cursor', x.row_cursor, 'id', x.entry_id, 'seq', x.seq, 'journal', x.journal, 'number', x.number,
                                                       'fiscal_year_start', x.fiscal_year_start, 'entry_date', x.entry_date, 'doc_date', x.doc_date,
                                                       'origin', x.origin, 'label', x.label, 'total_centimes', x.total_centimes::text, 'source_type', x.source_type,
                                                       'source_id', x.source_id, 'source_event', x.source_event, 'reverses_id', x.reverses_id,
                                                       'crossed_year', x.crossed_year)), '[]'::jsonb) AS rows
            FROM app.ledger_entries_list($1::text, $2::date, $3::date, $4::text, $5::integer) x`,
    params: (i) => [i.journal, i.from, i.to, i.after, i.limit],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerEntryGet, {
    // Money as exact base-10 strings (jsonb keeps the numeric exact; ->> gives its text): a merged line can exceed 2^53.
    sql: `SELECT CASE WHEN e IS NULL THEN NULL ELSE e || jsonb_build_object(
                   'total_centimes', e ->> 'total_centimes',
                   'payment_direction', CASE WHEN e ->> 'source_type' = 'payment' THEN (
                     SELECT p.direction FROM public.payments p
                      WHERE p.company_id = app.current_company_id() AND p.id = (e ->> 'source_id')::uuid
                   ) END,
                   'lines', (SELECT coalesce(jsonb_agg(l || jsonb_build_object('debit_centimes', l ->> 'debit_centimes', 'credit_centimes', l ->> 'credit_centimes',
                                                                                'vat_base_centimes', l ->> 'vat_base_centimes') ORDER BY o), '[]'::jsonb)
                               FROM jsonb_array_elements(e -> 'lines') WITH ORDINALITY AS t(l, o))) END AS entry
            FROM (SELECT app.ledger_entry($1::uuid) AS e) x`,
    params: (i) => [i.id],
    guard: { permission: 'ledger.view' },
    map: (rows) => {
      if (!rows[0]?.entry) throw new ApiError(404, 'not_found');
      return camelKeys(rows[0].entry) as never;
    },
  }),
  // $1 account, $2 from, $3 to, $4 after, $5 limit
  registerOp(ledgerAccountLines, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('cursor', x.row_cursor, 'entry_id', x.entry_id, 'line_id', x.line_id, 'line_no', x.line_no,
                                                       'entry_date', x.entry_date, 'seq', x.seq, 'journal', x.journal, 'number', x.number, 'label', x.label,
                                                       'debit_centimes', x.debit_centimes::text, 'credit_centimes', x.credit_centimes::text,
                                                       'running_centimes', x.running_centimes::text, 'customer_id', x.customer_id, 'supplier_id', x.supplier_id)), '[]'::jsonb) AS rows
            FROM app.ledger_account_lines($1::uuid, $2::date, $3::date, $4::text, $5::integer) x`,
    params: (i) => [i.accountId, i.from, i.to, i.after, i.limit],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerBankReconciliation, {
    sql: `SELECT app.ledger_bank_reconciliation($1::date) AS r`,
    params: (i) => [i.asOf],
    guard: { permission: 'ledger.view' },
    map: (rows) => {
      const r = rows[0]?.r as Record<string, unknown>;
      const accounts = Array.isArray(r?.accounts)
        ? (r.accounts as Record<string, unknown>[]).map((a) => ({
            ...a,
            ledgerBalanceCentimes: String(a.ledgerBalanceCentimes ?? 0),
            legacyBalanceCentimes: a.legacyBalanceCentimes === null || a.legacyBalanceCentimes === undefined ? null : String(a.legacyBalanceCentimes),
            legacyLabel: a.legacyLabel === null || a.legacyLabel === undefined ? null : String(a.legacyLabel),
            statementBalanceCentimes: a.statementBalanceCentimes === null || a.statementBalanceCentimes === undefined ? null : String(a.statementBalanceCentimes),
            unreconciledStatementNetCentimes: a.unreconciledStatementNetCentimes === null || a.unreconciledStatementNetCentimes === undefined ? null : String(a.unreconciledStatementNetCentimes),
            typedBalanceCentimes: a.typedBalanceCentimes === null || a.typedBalanceCentimes === undefined ? null : String(a.typedBalanceCentimes),
            varianceCentimes: a.varianceCentimes === null || a.varianceCentimes === undefined ? null : String(a.varianceCentimes),
          }))
        : [];
      const t = (r?.total ?? {}) as Record<string, unknown>;
      return {
        asOf: r?.asOf,
        live: Boolean(r?.live),
        accounts,
        total: {
          ledgerBalanceCentimes: String(t.ledgerBalanceCentimes ?? 0),
          statementBalanceCentimes: t.statementBalanceCentimes === null || t.statementBalanceCentimes === undefined ? null : String(t.statementBalanceCentimes),
          unreconciledStatementLinesCount: Number(t.unreconciledStatementLinesCount ?? 0),
          unreconciledStatementNetCentimes: t.unreconciledStatementNetCentimes === null || t.unreconciledStatementNetCentimes === undefined ? null : String(t.unreconciledStatementNetCentimes),
          typedBalanceCentimes: t.typedBalanceCentimes === null || t.typedBalanceCentimes === undefined ? null : String(t.typedBalanceCentimes),
          varianceCentimes: t.varianceCentimes === null || t.varianceCentimes === undefined ? null : String(t.varianceCentimes),
        },
      } as never;
    },
  }),
  registerOp(ledgerBankLines, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('cursor', x.row_cursor, 'entry_id', x.entry_id, 'entry_date', x.entry_date, 'doc_date', x.doc_date,
                                                       'journal', x.journal, 'entry_number', x.entry_number, 'account_id', x.account_id,
                                                       'account_code', x.account_code, 'bank_account_id', x.bank_account_id, 'bank_label', x.bank_label,
                                                       'entry_label', x.entry_label, 'line_label', x.line_label,
                                                       'debit_centimes', x.debit_centimes::text, 'credit_centimes', x.credit_centimes::text,
                                                       'running_balance_centimes', x.running_balance_centimes::text,
                                                       'opening_balance_centimes', x.opening_balance_centimes::text,
                                                       'closing_balance_centimes', x.closing_balance_centimes::text,
                                                       'source_type', x.source_type, 'source_id', x.source_id)), '[]'::jsonb) AS rows
            FROM app.ledger_bank_lines($1::uuid, $2::date, $3::date, $4::text, $5::integer) x`,
    params: (i) => [i.bankAccountId, i.from, i.to, i.after, i.limit],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerTrialBalance, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('account_code', x.account_code, 'account_name', x.account_name,
                                                       'opening_debit', x.opening_debit::text, 'opening_credit', x.opening_credit::text,
                                                       'period_debit', x.period_debit::text, 'period_credit', x.period_credit::text,
                                                       'closing_debit', x.closing_debit::text, 'closing_credit', x.closing_credit::text)), '[]'::jsonb) AS rows
            FROM app.ledger_trial_balance($1::date, $2::date, $3::integer) x`,
    params: (i) => [i.from, i.to, i.level],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerPartnerLedger, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('entry_id', x.entry_id, 'line_id', x.line_id, 'line_no', x.line_no, 'seq', x.seq,
                                                       'entry_date', x.entry_date, 'journal', x.journal, 'number', x.number, 'origin', x.origin,
                                                       'account_code', x.account_code, 'account_name', x.account_name, 'label', x.label,
                                                       'debit_centimes', x.debit_centimes::text, 'credit_centimes', x.credit_centimes::text,
                                                       'running_centimes', x.running_centimes::text)), '[]'::jsonb) AS rows
            FROM app.ledger_partner_lines($1::text, $2::uuid, $3::date, $4::date) x`,
    params: (i) => [i.kind, i.partnerId, i.from, i.to],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerBalanceSheet, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('section', x.section, 'ord', x.ord, 'label', x.label, 'kind', x.kind, 'amount_centimes', x.amount::text)), '[]'::jsonb) AS rows
            FROM app.ledger_balance_sheet($1::date) x`,
    params: (i) => [i.asOf],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerCpc, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('section', x.section, 'ord', x.ord, 'label', x.label, 'kind', x.kind, 'amount_centimes', x.amount::text)), '[]'::jsonb) AS rows
            FROM app.ledger_cpc($1::date, $2::date) x`,
    params: (i) => [i.from, i.to],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerVatReturn, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('side', x.side, 'line', x.line, 'vat_rate_bp', x.vat_rate_bp,
                                                       'base_centimes', x.base_centimes::text, 'vat_centimes', x.vat_centimes::text, 'flag', x.flag)), '[]'::jsonb) AS rows
            FROM app.ledger_vat_return($1::integer, $2::integer, $3::text) x`,
    params: (i) => [i.year, i.period, i.kind],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerVatHistory, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('ledger.view') AS ok)
          SELECT coalesce(jsonb_agg(jsonb_build_object('year', r.year, 'period', r.period_no, 'kind', r.period_kind,
                                                       'start', r.period_start, 'end', r.period_end) ORDER BY r.period_start), '[]'::jsonb) AS rows
            FROM public.vat_returns r
           WHERE r.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)`,
    params: () => [],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerVatReview, {
    sql: `SELECT app.ledger_vat_review($1::integer, $2::integer, $3::text) AS review`,
    params: (i) => [i.year, i.period, i.kind],
    guard: { permission: 'ledger.view' },
    map: (rows) => camelKeys(rows[0]!.review) as never,
  }),
  registerOp(ledgerVatDeductions, {
    sql: `SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.order_no), '[]'::jsonb) AS rows FROM app.ledger_vat_deductions($1::integer, $2::integer, $3::text) x`,
    params: (i) => [i.year, i.period, i.kind],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerVatDeductionsCsv, {
    sql: `SELECT app.ledger_vat_deductions_csv($1::integer, $2::integer, $3::text) AS csv`,
    params: (i) => [i.year, i.period, i.kind],
    guard: { permission: 'ledger.view' },
    map: (rows) => ({ csv: String(rows[0]?.csv ?? '') }),
  }),
  registerOp(ledgerPeriods, {
    sql: `SELECT coalesce(jsonb_agg(to_jsonb(x) || jsonb_build_object(
                   'vat_declared', app._ledger_period_declared(x.period_id),
                   'history', coalesce((SELECT jsonb_agg(jsonb_build_object(
                      'id', e.id, 'action', e.action, 'at', e.at, 'actor', u.display_name,
                      'reason', e.reason, 'numbered_count', e.numbered_count) ORDER BY e.at DESC, e.id)
                    FROM public.ledger_period_events e
                    LEFT JOIN public.users u ON u.id = e."by"
                   WHERE e.company_id = app.current_company_id() AND e.period_id = x.period_id), '[]'::jsonb)
                 ) ORDER BY x.start_date), '[]'::jsonb) AS rows FROM app.ledger_periods() x`,
    params: () => [],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerChecks, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('code', x.code, 'label', x.label,
                                                       'expected_centimes', x.expected_centimes::text, 'actual_centimes', x.actual_centimes::text,
                                                       'diff_centimes', x.diff_centimes::text, 'blocking', x.blocking) ORDER BY x.code), '[]'::jsonb) AS rows
            FROM app.ledger_checks($1::date) x`,
    params: (i) => [i.asOf],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerPartnerChecks, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('partner_id', x.partner_id, 'partner_name', x.partner_name,
                                                       'expected_centimes', x.expected_centimes::text, 'actual_centimes', x.actual_centimes::text,
                                                       'diff_centimes', x.diff_centimes::text)), '[]'::jsonb) AS rows
            FROM app.ledger_checks_by_partner($1::text, $2::date) x`,
    params: (i) => [i.kind, i.asOf],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerCloseChecklist, {
    sql: `SELECT coalesce(jsonb_agg(jsonb_build_object('code', x.code, 'label', x.label,
                                                       'value_centimes', x.value_centimes::text, 'done', x.done)), '[]'::jsonb) AS rows
            FROM app.ledger_close_checklist($1::uuid) x`,
    params: (i) => [i.fiscalYearId],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerRules, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('ledger.view') AS ok)
          SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'key', r.key, 'scope_type', r.scope_type, 'scope_id', r.scope_id, 'vat_rate_bp', r.vat_rate_bp,
                                                       'account_id', r.account_id, 'account_code', a.code, 'vat_deductible', r.vat_deductible,
                                                       'from_seed', r.from_seed) ORDER BY r.key, r.scope_type NULLS FIRST, r.scope_id NULLS FIRST, r.vat_rate_bp NULLS FIRST), '[]'::jsonb) AS rows
            FROM public.ledger_account_rules r
            JOIN public.ledger_accounts a ON a.company_id = r.company_id AND a.id = r.account_id
           WHERE r.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)`,
    params: () => [],
    guard: { permission: 'ledger.view' },
    map: rowsOf,
  }),
  registerOp(ledgerSettings, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('ledger.view') AS ok)
          SELECT jsonb_build_object('live', s.live,
                                    'paused', (NOT s.live AND EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = s.company_id)),
                                    'live_at', s.live_at, 'books_start', s.books_start, 'fiscal_start_month', s.fiscal_start_month,
                                    'stock_posting', s.stock_posting, 'vat_regime', s.vat_regime, 'vat_period', s.vat_period,
                                    'instrument_vat_date', s.instrument_vat_date, 'vat_prorata_bp', s.vat_prorata_bp,
                                    'advance_vat_rate_bp', s.advance_vat_rate_bp, 'default_exemption_kind', s.default_exemption_kind,
                                    'cash_deduction_mode', s.cash_deduction_mode,
                                    'cash_deduction_day_limit_centimes', s.cash_deduction_day_limit_centimes,
                                    'cash_deduction_month_limit_centimes', s.cash_deduction_month_limit_centimes,
                                    'penalty_vat_due', s.penalty_vat_due, 'expense_vat_needs_supplier', s.expense_vat_needs_supplier,
                                    'default_item_nature', s.default_item_nature) AS settings
            FROM public.ledger_settings s
           WHERE s.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)`,
    params: () => [],
    guard: { permission: 'ledger.view' },
    map: (rows) => {
      if (!rows[0]?.settings) throw new ApiError(404, 'not_found');
      return camelKeys(rows[0].settings) as never;
    },
  }),

  // ---- setup writes (ledger.setup) -----------------------------------------------------------------
  registerOp(ledgerAccountSave, {
    sql: `SELECT app.save_ledger_account($1::uuid, $2::jsonb)::text AS id`,
    params: (i) => [i.id, fieldsJson(i.fields)],
    guard: { permission: 'ledger.setup' },
    map: idOf,
  }),
  registerOp(ledgerRuleSave, {
    sql: `SELECT app.save_ledger_rule($1, $2, $3::uuid, $4::integer, $5::uuid, $6::boolean)::text AS id`,
    params: (i) => [i.key, i.scopeType, i.scopeId, i.vatRateBp, i.accountId, i.vatDeductible],
    guard: { permission: 'ledger.setup' },
    map: idOf,
  }),
  registerOp(ledgerSettingsSave, {
    sql: `SELECT app.save_ledger_settings($1::jsonb) AS done`,
    params: (i) => [fieldsJson(i.fields)],
    guard: { permission: 'ledger.setup' },
    map: ok,
  }),
  registerOp(ledgerItemNatureSet, {
    sql: `SELECT app.set_item_ledger_nature_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.itemId, i.nature],
    guard: { permission: 'ledger.setup' },
    map: idOf,
  }),
  registerOp(ledgerBillLineAccountSet, {
    sql: `SELECT app.set_bill_line_account_once($1, $2, $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.lineId, i.accountId, i.vatDeductible],
    // ledger.setup, or purchases.post (the bill's own right)
    guard: { anyOf: ['ledger.setup', 'purchases.post'] },
    map: idOf,
  }),
  // ledger.setup, or the document's own right, chosen by the target type: invoice / invoice_line -> sales.manage, supplier_invoice ->
  // purchases.post, payment -> payments.record. The guard names the first two (what the matrix test's invoice sample needs).
  registerOp(ledgerDocumentOptionSet, {
    sql: `SELECT app.set_ledger_document_option_once($1, $2, $3, $4, $5, $6)::text AS id`,
    params: (i) => [i.clientEventId, i.targetType, i.targetId, i.option, i.value, i.reference ?? null],
    guard: { anyOf: ['ledger.setup', 'sales.manage'] },
    map: idOf,
  }),

  // ---- VAT withholding (payments.record) -----------------------------------------------------------
  registerOp(ledgerVatWithholdingRecord, {
    sql: `SELECT app.record_vat_withholding_once($1, $2, $3, $4::date, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.invoiceId, i.amountCentimes, i.withheldOn, i.certificateRef],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),
  registerOp(ledgerVatWithholdingCancel, {
    sql: `SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.id, i.reason],
    guard: { permission: 'payments.record' },
    map: idOf,
  }),

  registerOp(ledgerOdDraftCreate, {
    sql: `SELECT app.ledger_od_draft_once($1, $2::date, $3, $4, $5::bigint)::text AS id`,
    params: i => [i.clientEventId, i.date, i.debitAccountId, i.creditAccountId, i.amountCentimes],
    guard: { permission: 'ledger.post_manual' },
    map: idOf,
  }),
  registerOp(ledgerOdDrafts, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('ledger.view'), app.require_permission('ledger.post_manual'))
          SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id', d.id, 'date', d.entry_date, 'debit_account_id', d.debit_account_id,
            'credit_account_id', d.credit_account_id, 'amount_centimes', d.amount_centimes
          ) ORDER BY d.created_at DESC, d.id), '[]'::jsonb)
          FROM (
            SELECT x.* FROM public.ledger_od_drafts x
            WHERE x.company_id = app.current_company_id() AND NOT EXISTS (
              SELECT 1 FROM public.ledger_entries e WHERE e.company_id = x.company_id
                AND e.source_type = 'ledger_manual' AND e.source_id = x.id)
            ORDER BY x.created_at DESC, x.id LIMIT 50
          ) d) AS rows FROM g`,
    params: () => [],
    guard: { permission: 'ledger.post_manual' },
    map: rowsOf,
  }),

  // ---- manual entries (ledger.post_manual) ---------------------------------------------------------
  registerOp(ledgerPostManual, {
    sql: `SELECT app.post_ledger_entry_once($1, $2, $3::date, $4, $5, $6::jsonb, $7::uuid)::text AS id`,
    params: (i) => [i.clientEventId, i.journal, i.date, i.label, i.ref, JSON.stringify(i.lines.map((l) => snakeKeys(l))), i.cashCountId],
    guard: { permission: 'ledger.post_manual' },
    map: idOf,
  }),
  registerOp(ledgerReverse, {
    sql: `SELECT app.reverse_ledger_entry_once($1, $2, $3::date, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.entryId, i.date, i.reason],
    guard: { permission: 'ledger.post_manual' },
    map: idOf,
  }),

  // ---- periods (periods.close; the owner too for unlock / reopen / activation) ---------------------
  registerOp(ledgerVatDeclare, {
    sql: `SELECT app.declare_reviewed_vat_return_once($1, $2::integer, $3::integer, $4::text, $5::text)::text AS id`,
    params: (i) => [i.clientEventId, i.year, i.period, i.kind, i.revision],
    guard: { permission: 'periods.close' },
    map: idOf,
  }),
  registerOp(ledgerOpeningVatSet, {
    sql: `SELECT app.set_opening_vat_once($1, $2, $3, $4, $5::integer)::text AS id`,
    params: (i) => [i.clientEventId, i.kind, i.documentId, i.vatCentimes, i.rateBp],
    guard: { permission: 'ledger.setup' },
    map: idOf,
  }),
  registerOp(ledgerPeriodLock, {
    sql: `SELECT app.lock_period_once($1, $2::integer, $3::integer)::text AS id`,
    params: (i) => [i.clientEventId, i.year, i.month],
    guard: { permission: 'periods.close' },
    map: idOf,
  }),
  registerOp(ledgerPeriodUnlock, {
    sql: `SELECT app.unlock_period_once($1, $2::integer, $3::integer, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.year, i.month, i.reason],
    guard: { permission: 'periods.close' },
    map: idOf,
  }),
  registerOp(ledgerYearClose, {
    sql: `SELECT app.close_fiscal_year_once($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.fiscalYearId],
    guard: { permission: 'periods.close' },
    map: idOf,
  }),
  registerOp(ledgerYearReopen, {
    sql: `SELECT app.reopen_fiscal_year_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.fiscalYearId, i.reason],
    guard: { permission: 'periods.close' },
    map: idOf,
  }),

  // ---- activation (a dry run is a WRITE op that never commits: read-only companies are refused) -----
  registerOp(ledgerActivateCheck, {
    sql: `SELECT app.ledger_activate($1::date, $2::boolean, true) AS result`,
    params: (i) => [i.booksStart, i.recoversVat],
    guard: { permission: 'periods.close' },
    map: (rows) => camelKeys(rows[0]?.result) as never,
  }),
  registerOp(ledgerActivate, {
    sql: `SELECT app.ledger_activate_once($1, $2::date, $3::boolean)::text AS id`,
    params: (i) => [i.clientEventId, i.booksStart, i.recoversVat],
    guard: { permission: 'periods.close' },
    map: idOf,
  }),
  registerOp(ledgerPause, {
    sql: `SELECT app.ledger_pause() AS done`,
    params: () => [],
    guard: { permission: 'periods.close' },
    map: ok,
  }),
  registerOp(ledgerResume, {
    sql: `SELECT app.ledger_resume_once($1)::text AS id`,
    params: (i) => [i.clientEventId],
    guard: { permission: 'periods.close' },
    map: idOf,
  }),
];
