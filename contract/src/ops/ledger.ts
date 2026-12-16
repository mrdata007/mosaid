// The general ledger (database 0230-0243, plan 2026-11-20-plan-ledger-cgnc.md D8 / D9, Task 14): the chart, the
// journals, entries, the accountant's reports, the checks, month locks, year close, the activation and the manual /
// setup writes. The VAT return, the relevé, its CSV, the declaration and the opening VAT are at the end (0241).
//
// Rights (all checked in the database): ledger.view reads everything; ledger.setup saves accounts, rules, settings, the
// item nature and the account of a bill line; ledger.post_manual makes / reverses a manual entry; periods.close locks a
// month and closes a year (the owner only for unlock, reopen, activation, pause, resume); payments.record records a VAT
// withholding; contracts.post releases a holdback (contracts.holdback_release, in ops/contracts.ts). None is a shop op
// and none is open to the AI connector.
//
// Posting requires a fresh PIN, saving an OD draft does not: the database does not check a PIN. Writes whose function is an `_once`
// carry clientEventId (same id + same content = the same answer, nothing done twice; other content = invalid_event);
// account / rule / settings saves and pause take none (the same input twice gives the same state).
//
// Money: integer centimes (report totals, journal entry totals and lines: exact base-10 strings). Dates: 'YYYY-MM-DD'. Errors: 409 period_locked / year_closed (a document or entry dated in a
// locked month / closed year: not worth retrying, pick another day), 409 ledger_mismatch (the body carries `detail`:
// which checks differ), 409 ledger_not_live, 409 account_in_use, 409 ledger_cli_required (the activation took more than
// the API's 15 s: nothing recorded, run `npm run ledger-activate` on the server), 400 unbalanced_entry /
// account_not_postable / control_account / rule_missing / basis_conflict, 400 invalid_event / invalid_date /
// invalid_amount, 404 not_found, 403 forbidden_role.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';
import { IsoDate } from './sales.js';

const Centimes = z.number().int();
/** Exact integer centimes serialized as a base-10 string for report totals and journal entries (never loses IEEE 754 precision beyond 2^53-1). */
const ExactCentimes = z.string().regex(/^-?\d+$/);
const Year = z.number().int().min(2000).max(2100);
const Month = z.number().int().min(1).max(12);
const Reason = z.string().trim().min(1).max(300);
const Journal = z.string().regex(/^(VT|AC|BQ([1-9][0-9]*)?|CS|ST|OD|AN)$/);
const PartnerKind = z.enum(['customer', 'supplier']);
const Limit = z.number().int().min(1).max(1000).default(200);
const Nature = z.enum(['goods', 'raw_material', 'consumable', 'packaging', 'finished']);
const ExemptionKind = z.enum(['art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope']);

// ---- reads (ledger.view) ------------------------------------------------------------------------

export const LedgerAccountRow = z.strictObject({
  id: Id,
  code: z.string(),
  name: z.string(),
  parentId: Id.nullable(),
  isGroup: z.boolean(),
  fromTemplate: z.boolean(),
  technical: z.boolean(),
  active: z.boolean(),
  partnerKind: PartnerKind.nullable(),
  /** True when debits to this account are added back for IS. */
  isNonDeductible: z.boolean(),
});
/** The company's chart (about 890 rows, in code order): the screen builds the tree from parentId. */
export const ledgerAccounts = defineOp({ name: 'ledger.accounts', input: z.strictObject({}), output: z.array(LedgerAccountRow) });

export const ledgerJournals = defineOp({
  name: 'ledger.journals',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, code: Journal, name: z.string(), bankAccountId: Id.nullable() })),
});

export const LedgerEntryRow = z.strictObject({
  cursor: z.string(),
  id: Id,
  seq: z.number().int(),
  journal: Journal,
  number: z.number().int().nullable(),
  fiscalYearStart: IsoDate.nullable(),
  entryDate: IsoDate,
  docDate: IsoDate,
  origin: z.string(),
  label: z.string(),
  totalCentimes: ExactCentimes,
  sourceType: z.string().nullable(),
  sourceId: Id.nullable(),
  sourceEvent: z.string().nullable(),
  reversesId: Id.nullable(),
  crossedYear: z.boolean(),
});
/** One journal (null = all, in legal-number order) between two dates; `after` = the last row's cursor (next page). limit 1..1000. */
export const ledgerEntries = defineOp({
  name: 'ledger.entries',
  input: z.strictObject({ journal: Journal.nullable().default(null), from: IsoDate, to: IsoDate, after: z.string().max(80).nullable().default(null), limit: Limit }),
  output: z.array(LedgerEntryRow),
});

export const LedgerEntryLine = z.strictObject({
  lineNo: z.number().int(),
  accountId: Id,
  accountCode: z.string(),
  accountName: z.string(),
  debitCentimes: ExactCentimes,
  creditCentimes: ExactCentimes,
  label: z.string().nullable(),
  customerId: Id.nullable(),
  supplierId: Id.nullable(),
  projectId: Id.nullable(),
  cashRegisterId: Id.nullable(),
  vatRateBp: z.number().int().nullable(),
  vatBaseCentimes: ExactCentimes.nullable(),
});
export const ledgerEntryGet = defineOp({
  name: 'ledger.entry_get',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({
    id: Id,
    seq: z.number().int(),
    journal: Journal,
    number: z.number().int().nullable(),
    fiscalYearStart: IsoDate.nullable(),
    entryDate: IsoDate,
    docDate: IsoDate,
    origin: z.string(),
    label: z.string(),
    totalCentimes: ExactCentimes,
    sourceType: z.string().nullable(),
    sourceId: Id.nullable(),
    /** Payment status entries may have no partner line. Use the originating payment's direction. */
    paymentDirection: z.enum(['in', 'out']).nullable().optional(),
    sourceEvent: z.string().nullable(),
    reversesId: Id.nullable(),
    crossedYear: z.boolean(),
    createdAt: z.string(),
    cashCountId: Id.nullable(),
    lines: z.array(LedgerEntryLine),
  }),
});

export const ledgerAccountLines = defineOp({
  name: 'ledger.account_lines',
  input: z.strictObject({ accountId: Id, from: IsoDate, to: IsoDate, after: z.string().max(80).nullable().default(null), limit: Limit }),
  output: z.array(
    z.strictObject({
      cursor: z.string(),
      entryId: Id,
      lineId: Id,
      lineNo: z.number().int(),
      entryDate: IsoDate,
      seq: z.number().int(),
      journal: Journal,
      number: z.number().int().nullable(),
      label: z.string().nullable(),
      debitCentimes: ExactCentimes,
      creditCentimes: ExactCentimes,
      runningCentimes: ExactCentimes,
      customerId: Id.nullable(),
      supplierId: Id.nullable(),
    }),
  ),
});

export const ledgerTrialBalance = defineOp({
  name: 'ledger.trial_balance',
  input: z.strictObject({ from: IsoDate, to: IsoDate, level: z.number().int().min(1).max(10).nullable().default(null) }),
  output: z.array(
    z.strictObject({
      accountCode: z.string(),
      accountName: z.string(),
      openingDebit: ExactCentimes,
      openingCredit: ExactCentimes,
      periodDebit: ExactCentimes,
      periodCredit: ExactCentimes,
      closingDebit: ExactCentimes,
      closingCredit: ExactCentimes,
    }),
  ),
});

export const ledgerPartnerLedger = defineOp({
  name: 'ledger.partner_ledger',
  input: z.strictObject({ kind: PartnerKind, partnerId: Id, from: IsoDate, to: IsoDate }),
  output: z.array(
    z.strictObject({
      entryId: Id,
      lineId: Id,
      lineNo: z.number().int(),
      seq: z.number().int(),
      entryDate: IsoDate,
      journal: Journal,
      number: z.number().int().nullable(),
      origin: z.string(),
      accountCode: z.string(),
      accountName: z.string(),
      label: z.string().nullable(),
      debitCentimes: ExactCentimes,
      creditCentimes: ExactCentimes,
      runningCentimes: ExactCentimes,
    }),
  ),
});

/** A line of the bilan / CPC: section, order, label, kind (line / subtotal / total ...), amount. */
export const LedgerReportLine = z.strictObject({ section: z.string(), ord: z.number().int(), label: z.string(), kind: z.string(), amountCentimes: ExactCentimes });
export const ledgerBalanceSheet = defineOp({ name: 'ledger.balance_sheet', input: z.strictObject({ asOf: IsoDate }), output: z.array(LedgerReportLine) });
export const ledgerCpc = defineOp({ name: 'ledger.cpc', input: z.strictObject({ from: IsoDate, to: IsoDate }), output: z.array(LedgerReportLine) });

export const ledgerPeriods = defineOp({
  name: 'ledger.periods',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      periodId: Id,
      fiscalYearId: Id,
      yearStart: IsoDate,
      yearEnd: IsoDate,
      yearStatus: z.enum(['open', 'closed']),
      periodNo: z.number().int(),
      startDate: IsoDate,
      endDate: IsoDate,
      status: z.enum(['open', 'locked']),
      lockedAt: z.string().nullable(),
      entries: z.number().int(),
      unnumbered: z.number().int(),
      /** A declared VAT return prevents reopening even for the owner. */
      vatDeclared: z.boolean().optional(),
      history: z.array(z.strictObject({
        id: Id,
        action: z.enum(['lock', 'unlock']),
        at: z.string(),
        actor: z.string().nullable(),
        reason: z.string().nullable(),
        numberedCount: z.number().int(),
      })).optional(),
    }),
  ),
});

/** The checks as of a day (null = today): expected (documents) against actual (ledger); `blocking` ones stop a lock / activation. */
export const ledgerChecks = defineOp({
  name: 'ledger.checks',
  input: z.strictObject({ asOf: IsoDate.nullable().default(null) }),
  output: z.array(
    z.strictObject({ code: z.string(), label: z.string(), expectedCentimes: ExactCentimes, actualCentimes: ExactCentimes, diffCentimes: ExactCentimes, blocking: z.boolean() }),
  ),
});

/** The differences per customer or supplier (drill-down of the receivables / payables check). */
export const ledgerPartnerChecks = defineOp({
  name: 'ledger.partner_checks',
  input: z.strictObject({ kind: PartnerKind, asOf: IsoDate.nullable().default(null) }),
  output: z.array(z.strictObject({ partnerId: Id, partnerName: z.string(), expectedCentimes: ExactCentimes, actualCentimes: ExactCentimes, diffCentimes: ExactCentimes })),
});

export const ledgerCloseChecklist = defineOp({
  name: 'ledger.close_checklist',
  input: z.strictObject({ fiscalYearId: Id }),
  output: z.array(z.strictObject({ code: z.string(), label: z.string(), valueCentimes: ExactCentimes, done: z.boolean() })),
});

export const LedgerRuleRow = z.strictObject({
  id: Id,
  key: z.string(),
  scopeType: z.enum(['expense_category', 'supplier', 'cash_register', 'bank_account', 'item', 'expense']).nullable(),
  scopeId: Id.nullable(),
  vatRateBp: z.number().int().nullable(),
  accountId: Id,
  accountCode: z.string(),
  vatDeductible: z.boolean(),
  fromSeed: z.boolean(),
});
export const ledgerRules = defineOp({ name: 'ledger.rules', input: z.strictObject({}), output: z.array(LedgerRuleRow) });

export const LedgerSettings = z.strictObject({
  live: z.boolean(),
  /** Activated once and switched off again (ledger.pause): only ledger.resume brings it back. */
  paused: z.boolean(),
  liveAt: z.string().nullable(),
  booksStart: IsoDate.nullable(),
  fiscalStartMonth: z.number().int(),
  stockPosting: z.enum(['monthly', 'per_move']),
  vatRegime: z.enum(['encaissement', 'debit']),
  vatPeriod: z.enum(['monthly', 'quarterly']),
  instrumentVatDate: z.enum(['cleared', 'recorded']),
  vatProrataBp: z.number().int(),
  advanceVatRateBp: z.number().int(),
  defaultExemptionKind: ExemptionKind,
  cashDeductionMode: z.enum(['excess', 'all', 'off']),
  cashDeductionDayLimitCentimes: Centimes,
  cashDeductionMonthLimitCentimes: Centimes,
  penaltyVatDue: z.boolean(),
  expenseVatNeedsSupplier: z.boolean(),
  defaultItemNature: Nature,
});
export const ledgerSettings = defineOp({ name: 'ledger.settings', input: z.strictObject({}), output: LedgerSettings });

// ---- setup writes (ledger.setup, PIN) -------------------------------------------------------------

/** Create (id null: code + name) or change (code only while the account has no lines / children, name, active) a sub-account. No clientEventId: the same input twice = the same state. */
export const ledgerAccountSave = defineOp({
  name: 'ledger.account_save',
  input: z.strictObject({
    id: Id.nullable().default(null),
    fields: z.strictObject({ code: z.string().regex(/^[0-9]{1,10}$/).optional(), name: z.string().trim().min(1).max(200).optional(), active: z.boolean().optional() }),
  }),
  output: IdAnswer,
  stepUp: true,
});

/** Map a posting rule key (optionally per expense category / supplier / cash box / item) to an account. Same input twice = the same state. */
export const ledgerRuleSave = defineOp({
  name: 'ledger.rule_save',
  input: z.strictObject({
    key: z.string().regex(/^[a-z_]{3,40}$/),
    scopeType: z.enum(['expense_category', 'supplier', 'cash_register', 'bank_account', 'item', 'expense']).nullable().default(null),
    scopeId: Id.nullable().default(null),
    vatRateBp: z.number().int().min(0).max(10000).nullable().default(null),
    accountId: Id,
    vatDeductible: z.boolean().default(true),
  }),
  output: IdAnswer,
  stepUp: true,
});

/** Only the keys sent change (VAT regime / period, prorata, cash ceilings, stock posting mode, ...). The database refuses what is frozen (invalid_transition). */
export const ledgerSettingsSave = defineOp({
  name: 'ledger.settings_save',
  input: z.strictObject({
    fields: z.strictObject({
      fiscalStartMonth: z.number().int().min(1).max(12).optional(),
      stockPosting: z.enum(['monthly', 'per_move']).optional(),
      vatRegime: z.enum(['encaissement', 'debit']).optional(),
      vatPeriod: z.enum(['monthly', 'quarterly']).optional(),
      instrumentVatDate: z.enum(['cleared', 'recorded']).optional(),
      vatProrataBp: z.number().int().min(0).max(10000).optional(),
      advanceVatRateBp: z.number().int().min(0).max(10000).optional(),
      defaultExemptionKind: ExemptionKind.optional(),
      cashDeductionMode: z.enum(['excess', 'all', 'off']).optional(),
      cashDeductionDayLimitCentimes: z.number().int().min(0).max(1_000_000_000_000).optional(),
      cashDeductionMonthLimitCentimes: z.number().int().min(0).max(1_000_000_000_000).optional(),
      penaltyVatDue: z.boolean().optional(),
      expenseVatNeedsSupplier: z.boolean().optional(),
      defaultItemNature: Nature.optional(),
    }),
  }),
  output: Ok,
  stepUp: true,
});

export const ledgerItemNatureSet = defineOp({
  name: 'ledger.item_nature_set',
  input: z.strictObject({ clientEventId: Id, itemId: Id, nature: Nature }),
  output: IdAnswer,
});

/** The account (and the VAT deduction) of a supplier bill line that has no item (ledger.setup or purchases.post). */
export const ledgerBillLineAccountSet = defineOp({
  name: 'ledger.bill_line_account_set',
  input: z.strictObject({ clientEventId: Id, lineId: Id, accountId: Id, vatDeductible: z.boolean().default(true) }),
  output: IdAnswer,
});

/**
 * The small ledger fields of a document: the reason of a credit note (invoice / supplier_invoice: credit_note_reason =
 * return | discount), the exemption kind of a 0 % invoice line (invoice_line: exemption_kind), the VAT rate of an advance
 * (payment: advance_vat_rate_bp, basis points as text). Allowed with ledger.setup OR the document's own right
 * (sales.manage, purchases.post, payments.record).
 */
export const ledgerDocumentOptionSet = defineOp({
  name: 'ledger.document_option_set',
  input: z.strictObject({
    clientEventId: Id,
    targetType: z.enum(['invoice', 'invoice_line', 'payment', 'supplier_invoice']),
    targetId: Id,
    option: z.enum(['credit_note_reason', 'exemption_kind', 'advance_vat_rate_bp']),
    value: z.string().trim().min(1).max(40),
    reference: z.string().trim().min(1).max(300).optional(),
  }),
  output: IdAnswer,
});

// ---- VAT withholding (payments.record, PIN) -------------------------------------------------------

export const ledgerVatWithholdingRecord = defineOp({
  name: 'ledger.vat_withholding_record',
  input: z.strictObject({
    clientEventId: Id,
    invoiceId: Id,
    amountCentimes: z.number().int().min(1).max(100_000_000_000_000),
    withheldOn: IsoDate,
    certificateRef: z.string().trim().min(1).max(100),
  }),
  output: IdAnswer,
  stepUp: true,
});

export const ledgerVatWithholdingCancel = defineOp({
  name: 'ledger.vat_withholding_cancel',
  input: z.strictObject({ clientEventId: Id, id: Id, reason: Reason }),
  output: IdAnswer,
  stepUp: true,
});

const odFields = {
  date: IsoDate, debitAccountId: Id, creditAccountId: Id,
  amountCentimes: z.number().int().positive().max(9_999_999_999_999),
};
export const ledgerOdDraftCreate = defineOp({
  name: 'ledger.od_draft_create',
  input: z.strictObject({ clientEventId: Id, ...odFields }),
  output: IdAnswer,
});
export const ledgerOdDrafts = defineOp({
  name: 'ledger.od_drafts',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, ...odFields })),
});

// ---- manual entries (ledger.post_manual, PIN) -----------------------------------------------------

export const LedgerManualLine = z
  .strictObject({
    account: z.string().regex(/^[0-9]{1,10}$/).optional(),
    accountId: Id.optional(),
    debit: z.number().int().min(0).max(100_000_000_000_000).optional(),
    credit: z.number().int().min(0).max(100_000_000_000_000).optional(),
    label: z.string().trim().min(1).max(200).optional(),
    customerId: Id.optional(),
    supplierId: Id.optional(),
    projectId: Id.optional(),
  })
  .refine((l) => (l.account === undefined) !== (l.accountId === undefined), { message: 'account or accountId, not both' });

/** A manual entry in OD / BQ (AN by hand = the go-live opening). 2..200 lines, debit = credit (unbalanced_entry), date not in the future. Answer = the entry id. */
export const ledgerPostManual = defineOp({
  name: 'ledger.post_manual',
  input: z.strictObject({
    clientEventId: Id,
    journal: z.string().regex(/^(OD|BQ([1-9][0-9]*)?|AN)$/),
    date: IsoDate,
    label: z.string().trim().min(1).max(200),
    ref: z.string().trim().max(100).nullable().default(null),
    /** Cash count movement source from the journal, for a supporting OD entry. */
    cashCountId: Id.nullable().default(null),
    lines: z.array(LedgerManualLine).min(2).max(200),
  }),
  output: IdAnswer,
  stepUp: true,
});

/** Reverse a manual entry (once, date not before the entry's). Answer = the reversing entry id. */
export const ledgerReverse = defineOp({
  name: 'ledger.reverse',
  input: z.strictObject({ clientEventId: Id, entryId: Id, date: IsoDate, reason: Reason }),
  output: IdAnswer,
  stepUp: true,
});

// ---- periods (periods.close, PIN; unlock / reopen / activation also owner) ---------------------------

/** Lock a month: checks first (ledger_mismatch with detail), legal numbers, month-end entries. Replay = the same log row id. */
export const ledgerPeriodLock = defineOp({
  name: 'ledger.period_lock',
  input: z.strictObject({ clientEventId: Id, year: Year, month: Month }),
  output: IdAnswer,
  stepUp: true,
});
/** Owner only. Reverses the month-end entries; refused while a later month stays locked. */
export const ledgerPeriodUnlock = defineOp({
  name: 'ledger.period_unlock',
  input: z.strictObject({ clientEventId: Id, year: Year, month: Month, reason: Reason }),
  output: IdAnswer,
  stepUp: true,
});
export const ledgerYearClose = defineOp({
  name: 'ledger.year_close',
  input: z.strictObject({ clientEventId: Id, fiscalYearId: Id }),
  output: IdAnswer,
  stepUp: true,
});
/** Owner only. */
export const ledgerYearReopen = defineOp({
  name: 'ledger.year_reopen',
  input: z.strictObject({ clientEventId: Id, fiscalYearId: Id, reason: Reason }),
  output: IdAnswer,
  stepUp: true,
});

// ---- activation (owner + periods.close, PIN) --------------------------------------------------------

export const LedgerCheckResult = z.strictObject({
  code: z.string(),
  label: z.string(),
  expected: Centimes,
  actual: Centimes,
  diff: Centimes,
  blocking: z.boolean().optional(),
});
export const LedgerActivationCheck = z.strictObject({
  ok: z.boolean(),
  dryRun: z.boolean(),
  booksStart: IsoDate,
  carryInEntries: z.number().int(),
  carryInTotals: z.array(z.strictObject({ account: z.string(), name: z.string(), debit: Centimes, credit: Centimes })),
  eventsReplayed: z.number().int(),
  checks: z.array(LedgerCheckResult),
  diffs: z.array(LedgerCheckResult),
  ms: z.number(),
});
const ActivationInput = { booksStart: IsoDate, recoversVat: z.boolean() };
/**
 * The dry run of the activation: everything is done and rolled back (a write op that never commits, so NOT offered to
 * read-only companies). Books start = the first of a month. A company too big for 15 s answers 409 ledger_cli_required.
 */
export const ledgerActivateCheck = defineOp({
  name: 'ledger.activate_check',
  input: z.strictObject({ ...ActivationInput }),
  output: LedgerActivationCheck,
});
/**
 * The real activation (owner). Answer = the activation id. A blocking difference -> 409 ledger_mismatch (detail = the
 * checks, nothing recorded). A company with history takes longer than the API's 15 s cut: 409 ledger_cli_required
 * (nothing recorded) -> `npm run ledger-activate` on the server.
 */
export const ledgerActivate = defineOp({
  name: 'ledger.activate',
  input: z.strictObject({ clientEventId: Id, ...ActivationInput }),
  output: IdAnswer,
  stepUp: true,
});
/** Owner. Switches the ledger off (documents typed afterwards are replayed at the resume). No clientEventId: pausing twice = paused. */
export const ledgerPause = defineOp({ name: 'ledger.pause', input: z.strictObject({}), output: Ok, stepUp: true });
/** Owner. Replays what was typed during the pause; ledger_mismatch (with detail) if the checks differ. Answer = the company id. */
export const ledgerResume = defineOp({ name: 'ledger.resume', input: z.strictObject({ clientEventId: Id }), output: IdAnswer, stepUp: true });

// ---- VAT (database 0241) ----------------------------------------------------------------------------

const VatPeriodKind = z.enum(['monthly', 'quarterly']);
/** period = the month (1..12) or the quarter (1..4); kind null = the company's VAT period setting. */
const VatPeriodInput = { year: Year, period: z.number().int().min(1).max(12), kind: VatPeriodKind.nullable().default(null) };

/** ledger.view. The lines of one VAT return (side collected / withheld / deductible / lost / excluded / total) with the flags the screen shows in red. */
export const ledgerVatReturn = defineOp({
  name: 'ledger.vat_return',
  input: z.strictObject(VatPeriodInput),
  output: z.array(
    z.strictObject({ side: z.string(), line: z.string(), vatRateBp: z.number().int().nullable(), baseCentimes: ExactCentimes, vatCentimes: ExactCentimes, flag: z.string().nullable() }),
  ),
});

/** ledger.view. The relevé des déductions: one row per bill payment or expense and rate; rows lacking ICE / IF / number are status 'excluded' with `missing`. */
export const ledgerVatDeductions = defineOp({
  name: 'ledger.vat_deductions',
  input: z.strictObject(VatPeriodInput),
  output: z.array(
    z.strictObject({
      orderNo: z.number().int(),
      status: z.string(),
      missing: z.string().nullable(),
      kind: z.string(),
      invoiceNo: z.string().nullable(),
      invoiceNoInternal: z.boolean(),
      description: z.string().nullable(),
      htCentimes: Centimes,
      vatCentimes: Centimes,
      lostCentimes: Centimes,
      ttcCentimes: Centimes,
      supplierIf: z.string().nullable(),
      supplierIce: z.string().nullable(),
      supplierName: z.string().nullable(),
      vatRateBp: z.number().int(),
      paymentMode: z.string().nullable(),
      paymentDate: IsoDate.nullable(),
      invoiceDate: IsoDate.nullable(),
      flag: z.string().nullable(),
    }),
  ),
});

const VatReviewPeriod = { ...VatPeriodInput, kind: VatPeriodKind };
/** An immutable return keeps its own period kind, including after a settings change. */
export const ledgerVatHistory = defineOp({
  name: 'ledger.vat_history',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ ...VatReviewPeriod, start: IsoDate, end: IsoDate })),
});
const VatRevision = z.string().regex(/^[0-9a-f]{64}$/);
/** Both existing reports in one database snapshot. The revision binds the confirmation to what was displayed. */
export const ledgerVatReview = defineOp({
  name: 'ledger.vat_review',
  input: z.strictObject(VatReviewPeriod),
  output: z.strictObject({ figures: ledgerVatReturn.output, deductions: ledgerVatDeductions.output, revision: VatRevision, filed: z.boolean() }),
});

/** ledger.view. The relevé as CSV text (';' separated, deducted rows only). A separate read op: the screen saves the text as a file. */
export const ledgerVatDeductionsCsv = defineOp({
  name: 'ledger.vat_deductions_csv',
  input: z.strictObject(VatPeriodInput),
  output: z.strictObject({ csv: z.string() }),
});

/**
 * periods.close, PIN. Declare one VAT period: freezes the figures and posts the settlement entry on its last day. Periods go in order
 * (invalid_transition), the day's month must be open (409 period_locked), blocking differences -> 409 ledger_mismatch (detail = the checks that differ, or
 * `vat_releve` when the relevé does not match the deducted VAT; the checks run before the figures and again after the entry). Replay = the same id; other content = invalid_event.
 */
export const ledgerVatDeclare = defineOp({
  name: 'ledger.vat_declare',
  input: z.strictObject({ clientEventId: Id, ...VatReviewPeriod, revision: VatRevision }),
  output: IdAnswer,
  stepUp: true,
});

/** ledger.setup, PIN once (pinGate once, 1320: the first opening op asks it, then 7 days free for that person). The VAT hidden in an opening open item (kind invoice = customer opening, supplier_invoice = supplier opening), 0 <= vat <= total. document_linked once a declared return counted it. */
export const ledgerOpeningVatSet = defineOp({
  name: 'ledger.opening_vat_set',
  input: z.strictObject({
    clientEventId: Id,
    kind: z.enum(['invoice', 'supplier_invoice']),
    documentId: Id,
    vatCentimes: z.number().int().min(0).max(100_000_000_000_000),
    rateBp: z.number().int().min(0).max(10000),
  }),
  output: IdAnswer,
  pinGate: 'once',
});

export const LedgerBankReconciliationAccount = z.strictObject({
  bankAccountId: Id.nullable(),
  bankLabel: z.string(),
  bankName: z.string().nullable(),
  ribLast4: z.string().nullable(),
  isDefault: z.boolean(),
  active: z.boolean(),
  isLegacy: z.boolean(),
  accountId: Id,
  accountCode: z.string(),
  journalCode: Journal,
  ledgerBalanceCentimes: ExactCentimes,
  legacyBalanceCentimes: ExactCentimes.nullable(),
  legacyLabel: z.string().nullable(),
  latestStatementId: Id.nullable(),
  latestStatementEnd: IsoDate.nullable(),
  statementBalanceCentimes: ExactCentimes.nullable(),
  unreconciledStatementLinesCount: z.number().int(),
  unreconciledStatementNetCentimes: ExactCentimes.nullable(),
  typedBalanceCentimes: ExactCentimes.nullable(),
  typedBalanceAsOf: IsoDate.nullable(),
  varianceCentimes: ExactCentimes.nullable(),
});

/** ledger.view. Per-bank-account ledger balances, statements, and grand totals. */
export const ledgerBankReconciliation = defineOp({
  name: 'ledger.bank_reconciliation',
  input: z.strictObject({ asOf: IsoDate.nullable().default(null) }),
  output: z.strictObject({
    asOf: IsoDate,
    live: z.boolean(),
    accounts: z.array(LedgerBankReconciliationAccount),
    total: z.strictObject({
      ledgerBalanceCentimes: ExactCentimes,
      statementBalanceCentimes: ExactCentimes.nullable(),
      unreconciledStatementLinesCount: z.number().int(),
      unreconciledStatementNetCentimes: ExactCentimes.nullable(),
      typedBalanceCentimes: ExactCentimes.nullable(),
      varianceCentimes: ExactCentimes.nullable(),
    }),
  }),
});

export const LedgerBankLineRow = z.strictObject({
  cursor: z.string(),
  entryId: Id,
  entryDate: IsoDate,
  docDate: IsoDate,
  journal: Journal,
  entryNumber: z.number().int().nullable(),
  accountId: Id,
  accountCode: z.string(),
  bankAccountId: Id.nullable(),
  bankLabel: z.string().nullable(),
  entryLabel: z.string(),
  lineLabel: z.string().nullable(),
  debitCentimes: ExactCentimes,
  creditCentimes: ExactCentimes,
  runningBalanceCentimes: ExactCentimes,
  openingBalanceCentimes: ExactCentimes,
  closingBalanceCentimes: ExactCentimes,
  sourceType: z.string().nullable(),
  sourceId: Id.nullable(),
});

/** ledger.view. Grand livre for one bank account or all 5141* bank accounts combined. */
export const ledgerBankLines = defineOp({
  name: 'ledger.bank_lines',
  input: z.strictObject({
    bankAccountId: Id.nullable().default(null),
    from: IsoDate.nullable().default(null),
    to: IsoDate.nullable().default(null),
    after: z.string().max(80).nullable().default(null),
    limit: Limit,
  }),
  output: z.array(LedgerBankLineRow),
});

export const LEDGER_OPS = [
  ledgerAccounts,
  ledgerJournals,
  ledgerEntries,
  ledgerEntryGet,
  ledgerAccountLines,
  ledgerBankReconciliation,
  ledgerBankLines,
  ledgerTrialBalance,
  ledgerPartnerLedger,
  ledgerBalanceSheet,
  ledgerCpc,
  ledgerVatReturn,
  ledgerVatHistory,
  ledgerVatReview,
  ledgerVatDeductions,
  ledgerVatDeductionsCsv,
  ledgerPeriods,
  ledgerChecks,
  ledgerPartnerChecks,
  ledgerCloseChecklist,
  ledgerRules,
  ledgerSettings,
  ledgerAccountSave,
  ledgerRuleSave,
  ledgerSettingsSave,
  ledgerItemNatureSet,
  ledgerBillLineAccountSet,
  ledgerDocumentOptionSet,
  ledgerVatWithholdingRecord,
  ledgerVatWithholdingCancel,
  ledgerOdDraftCreate,
  ledgerOdDrafts,
  ledgerPostManual,
  ledgerReverse,
  ledgerVatDeclare,
  ledgerOpeningVatSet,
  ledgerPeriodLock,
  ledgerPeriodUnlock,
  ledgerYearClose,
  ledgerYearReopen,
  ledgerActivateCheck,
  ledgerActivate,
  ledgerPause,
  ledgerResume,
] as const;
