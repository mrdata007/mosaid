import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok, Timestamp } from './common.js';
import { PaymentAllocation, SettlementEvidence } from './money.js';
import { InstrumentRejectionReasonCode } from './portfolio.js';
import { IsoDate } from './sales.js';

export const CHEQUE_NON_SUPPLIER_CATEGORY_CODES = [
  'salaires',
  'cnss',
  'ir',
  'cimr',
  'avance_personnel',
  'tva',
  'impot_societes',
  'impots_taxes',
  'compte_associe',
  'loyer',
  'assurances',
  'autre_tiers',
] as const;

export const ChequeNonSupplierCategoryCode = z.enum(CHEQUE_NON_SUPPLIER_CATEGORY_CODES);

export const NonSupplierCategoryRow = z.strictObject({
  code: ChequeNonSupplierCategoryCode,
  accountCode: z.string(),
  isPayroll: z.boolean(),
  labelFr: z.string(),
  labelAr: z.string(),
});

/** Guided CGNC categories for cheques to non-suppliers (payroll categories only for owner / payroll.pay). */
export const issuedNonSupplierCategories = defineOp({
  name: 'issued.non_supplier_categories',
  input: z.strictObject({}),
  output: z.array(NonSupplierCategoryRow),
});

const Kind = z.enum(['cheque', 'lcn']);
const Digits = z.string().regex(/^[0-9]+$/);
const Language = z.enum(['fr', 'ar']);
const Amount = PaymentAllocation.shape.amountCentimes;
const ById = z.strictObject({ id: Id });
const Text = z.string().trim().min(1);

const Book = z.strictObject({
  id: Id, kind: Kind, bankAccountId: Id, series: z.string(), firstNumber: Digits, lastNumber: Digits,
  receivedOn: IsoDate, status: z.enum(['active', 'finished', 'closed']), note: z.string().nullable(),
});
const Leaf = z.strictObject({
  id: Id, number: Digits, state: z.enum(['free', 'reserved', 'printing', 'printed', 'used', 'spoiled', 'lost', 'recovery_blocked']),
  issuedInstrumentId: Id.nullable(), spoiledReason: z.string().nullable(), spoiledBy: Id.nullable(),
  spoiledAt: Timestamp.nullable(), photoFileId: Id.nullable(),
});

/** Active accounts that can receive a book. Returns the bank and account labels only. */
export const instrumentBookAccounts = defineOp({
  name: 'instrument_books.accounts', input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, label: z.string(), bankName: z.string() })),
});
export const instrumentBooksCreate = defineOp({
  name: 'instrument_books.create',
  input: z.strictObject({
    clientEventId: Id, kind: Kind, bankAccountId: Id, series: z.string().trim().max(40).optional(),
    firstNumber: Digits, lastNumber: Digits, receivedOn: IsoDate.optional(), note: Text.max(500).optional(),
  }).refine((book) => book.firstNumber.length === book.lastNumber.length
    && (book.kind !== 'cheque' || book.firstNumber.length === 7), { path: ['lastNumber'] }),
  output: IdAnswer,
});
export const instrumentBooksList = defineOp({ name: 'instrument_books.list', input: z.strictObject({}), output: z.array(Book) });
export const instrumentBooksGet = defineOp({
  name: 'instrument_books.get', input: ById, output: Book.extend({ createdBy: Id, createdAt: Timestamp, leaves: z.array(Leaf) }),
});

const BankLinkDetail = z.strictObject({
  linkId: Id,
  lineId: Id,
  statementId: Id,
  bankAccountId: Id,
  effectiveDebitDate: IsoDate,
  bankMatchId: Id.nullable(),
  ledgerEntryId: Id.nullable(),
  clearedOnLink: z.boolean(),
});

const Issued = z.strictObject({
  id: Id, kind: Kind, bookId: Id, leafId: Id.nullable(), leafNumber: Digits.nullable(), bankAccountId: Id,
  supplierId: Id.nullable(), expenseId: Id.nullable(),
  nonSupplierCategory: ChequeNonSupplierCategoryCode.nullable().optional(),
  accountCode: z.string().nullable().optional(),
  payeeName: z.string(), amountCentimes: Amount,
  wordsLang: Language, place: z.string(), issueDate: IsoDate, dueDate: IsoDate.nullable(),
  state: z.enum(['prepared', 'printed', 'given', 'cancelled']), handwritten: z.boolean(),
  outcome: z.enum(['cashed', 'rejected', 'cancelled']).nullable(), outcomeOn: IsoDate.nullable(),
  rejectReasonCode: InstrumentRejectionReasonCode.nullable().optional(),
  bankLineId: Id.nullable().optional(), bankDebitDate: IsoDate.nullable().optional(),
});
/** Full draft on create or edit. An allocation uses exactly the existing supplier payment evidence shape. */
export const issuedSave = defineOp({
  name: 'issued.save',
  input: z.strictObject({
    clientEventId: Id, id: Id.optional(), bookId: Id, supplierId: Id.optional(), expenseId: Id.optional(),
    nonSupplierCategory: ChequeNonSupplierCategoryCode.optional(),
    payeeName: Text.max(200).optional(), amountCentimes: Amount, wordsLang: Language.default('fr'), place: Text.max(120), issueDate: IsoDate,
    dueDate: IsoDate.optional(), cause: Text.max(250).optional(), drawerName: Text.max(200).optional(), drawerAddress: Text.max(500).optional(),
    reserveLeaf: z.boolean().default(true), allocations: z.array(PaymentAllocation).max(100).default([]),
  }).refine((draft) => !(draft.supplierId && draft.expenseId)
    && (!draft.allocations.length || !!draft.supplierId)
    && (!draft.nonSupplierCategory || (!draft.supplierId && !draft.expenseId)), { path: ['supplierId'] })
    .refine((draft) => !!(draft.supplierId || draft.payeeName), { path: ['payeeName'] }),
  output: IdAnswer,
});
export const issuedGet = defineOp({
  name: 'issued.get', input: ById,
  output: Issued.extend({
    cause: z.string().nullable(), drawerName: z.string().nullable(), drawerAddress: z.string().nullable(),
    wordsText: z.string().nullable(), paymentId: Id.nullable(), ledgerEntryId: Id.nullable().optional(),
    givenTo: z.string().nullable().optional(), rejectReason: z.string().nullable().optional(), noticeReceivedOn: IsoDate.nullable().optional(),
    bankLink: BankLinkDetail.nullable().optional(),
    preparedBy: Id, preparedAt: Timestamp, cancelledBy: Id.nullable(), cancelledAt: Timestamp.nullable(), cancelReason: z.string().nullable(),
    allocations: z.array(PaymentAllocation.extend({ grossCentimes: Amount, fiscal: SettlementEvidence })),
  }),
});
export const issuedList = defineOp({ name: 'issued.list', input: z.strictObject({}), output: z.array(Issued) });
export const issuedCancel = defineOp({
  name: 'issued.cancel', input: z.strictObject({ id: Id, reason: Text.max(500).optional() }), output: Ok,
});
export const leavesVoid = defineOp({
  name: 'leaves.void',
  input: z.strictObject({ leafId: Id, state: z.enum(['spoiled', 'lost']), reason: Text.max(500), photoFileId: Id.optional() }),
  output: Ok, stepUp: true,
});
/** Gross centimes reserved by live papers for a confirmed supplier bill or opening. */
export const issuedDocumentReserved = defineOp({
  name: 'issued.document_reserved', input: z.strictObject({ documentId: Id }),
  output: z.strictObject({ reservedCentimes: z.number().int().nonnegative() }),
});
/** Balanced bank statement debit lines matching a handed-over issued cheque/LCN (bank.view + supplier_payments.view). */
export const issuedBankLineCandidates = defineOp({
  name: 'issued.bank_line_candidates',
  input: ById,
  output: z.array(z.strictObject({
    lineId: Id,
    statementId: Id,
    date: IsoDate,
    label: z.string(),
    amount: z.string().regex(/^-?[1-9]\d{0,18}$/),
    referenceHit: z.boolean(),
    daysApart: z.int().nonnegative(),
  })),
});
/** Link a handed-over issued cheque/LCN to its bank statement debit line (clears 51419/4415 -> paying bank 5141x). */
export const issuedLinkBankLine = defineOp({
  name: 'issued.link_bank_line',
  stepUp: true,
  input: z.strictObject({ clientEventId: Id, paperId: Id, lineId: Id }),
  output: IdAnswer,
});
/** Safely unlink an issued cheque/LCN from its bank statement line and reverse any clearing ledger entry via _ledger_reverse_entry. */
export const issuedUnlinkBankLine = defineOp({
  name: 'issued.unlink_bank_line',
  stepUp: true,
  input: z.strictObject({ clientEventId: Id, paperId: Id, reason: Text.max(500) }),
  output: IdAnswer,
});

export const ISSUED_INSTRUMENT_OPS = [
  instrumentBookAccounts, instrumentBooksCreate, instrumentBooksList, instrumentBooksGet,
  issuedSave, issuedGet, issuedList, issuedCancel, leavesVoid, issuedDocumentReserved,
  issuedNonSupplierCategories,
  issuedBankLineCandidates, issuedLinkBankLine, issuedUnlinkBankLine,
] as const;
