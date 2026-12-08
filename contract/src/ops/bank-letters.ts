// 1483 Bank letters: « Ordre de virement » (OV-YYYY-NNNN) and « Demande de chéquier / carnet d'effets » (DC-YYYY-NNNN).
// These are POST routes (the PDF bytes come back), not registry ops: /v1/bank-letters/*. The shapes the screens and the
// API share live here. Permissions: supplier_payments.record (transfer order, supplier RIB) / cheques.issue (book
// request); supplier_payments.view reads the lists. No PIN, no money moves, no payment status changes.
import { z } from 'zod';
import { Rib } from '../rib.js';
import { Id } from './common.js';
import { IsoDate } from './sales.js';

export const BANK_LETTER_LOW_LEAVES = 5;

const City = z.string().trim().min(1).max(120);
const Agency = z.string().trim().max(160).optional();

/** POST /v1/bank-letters/transfer-candidates: the supplier transfers an order can be made from. */
export const TransferCandidate = z.strictObject({
  paymentId: Id,
  number: z.string(),
  paidOn: IsoDate,
  supplierId: Id,
  supplierName: z.string(),
  amountCentimes: z.number().int(),
  bankAccountId: Id.nullable(),
  bankAccountLabel: z.string().nullable(),
  ribOk: z.boolean(),
  letterNumber: z.string().nullable(),
  letterId: Id.nullable(),
});
export const TransferCandidates = z.array(TransferCandidate);

export const TransferPaymentIds = z.array(Id).min(1).max(200);
/** POST /v1/bank-letters/transfer-order/preview */
export const TransferPreviewBody = z.strictObject({ paymentIds: TransferPaymentIds });
export const TransferPreviewLine = z.strictObject({
  paymentId: Id,
  supplierId: Id,
  beneficiary: z.string(),
  bankName: z.string().nullable(),
  rib: z.string().nullable(),
  ribLast4: z.string().nullable(),
  ribOk: z.boolean(),
  amountCentimes: z.number().int(),
  paymentNumber: z.string(),
  reference: z.string(),
});
export const TransferPreview = z.strictObject({
  debit: z.strictObject({ id: Id, label: z.string(), bankName: z.string(), ribLast4: z.string() }),
  lines: z.array(TransferPreviewLine),
  totalCentimes: z.number().int(),
  totalWordsFr: z.string(),
  defaultCity: z.string().nullable(),
});

/** POST /v1/bank-letters/supplier-rib: a supplier's RIB (24 digits, spaces allowed when typed, MOD 97 key checked). */
export const SupplierRibBody = z.strictObject({
  supplierId: Id,
  rib: Rib,
  bankName: z.string().trim().max(120).optional(),
});

/** POST /v1/bank-letters/transfer-order: makes the letter (number given now) and answers the PDF. */
export const TransferOrderBody = z.strictObject({
  clientEventId: Id,
  paymentIds: TransferPaymentIds,
  city: City,
  letterDate: IsoDate.optional(),
  agency: Agency,
});

/** POST /v1/bank-letters/books: books with their free leaves; suggest = active with BANK_LETTER_LOW_LEAVES or fewer. */
export const BookOverview = z.strictObject({
  id: Id,
  kind: z.enum(['cheque', 'lcn']),
  series: z.string(),
  firstNumber: z.string(),
  lastNumber: z.string(),
  status: z.enum(['active', 'finished', 'closed']),
  bankName: z.string(),
  accountLabel: z.string(),
  freeLeaves: z.number().int(),
  suggest: z.boolean(),
});
export const BookOverviews = z.array(BookOverview);

/** POST /v1/bank-letters/book-request/preview and /book-request */
export const BookPreviewBody = z.strictObject({ bookId: Id });
export const BookPreview = z.strictObject({
  debit: z.strictObject({ id: Id, label: z.string(), bankName: z.string(), ribLast4: z.string() }),
  book: z.strictObject({ id: Id, kind: z.enum(['cheque', 'lcn']), series: z.string(), firstNumber: z.string(), lastNumber: z.string(), status: z.string() }),
  freeLeaves: z.number().int(),
  defaultCity: z.string().nullable(),
});
export const BookRequestBody = z.strictObject({
  clientEventId: Id,
  bookId: Id,
  quantity: z.number().int().min(1).max(1000),
  city: City,
  letterDate: IsoDate.optional(),
  agency: Agency,
});

/** POST /v1/bank-letters/list { kind } */
export const BankLetterKind = z.enum(['transfer_order', 'book_request']);
export const BankLettersListBody = z.strictObject({ kind: BankLetterKind });
export const BankLetterRow = z.strictObject({
  id: Id,
  kind: BankLetterKind,
  displayNumber: z.string(),
  createdAtLocal: z.string(),
  letterDate: IsoDate,
  bankName: z.string(),
  accountLabel: z.string(),
  ribLast4: z.string(),
  totalCentimes: z.number().int().nullable(),
  lineCount: z.number().int().nullable(),
  quantity: z.number().int().nullable(),
  printCount: z.number().int(),
});
export const BankLetterRows = z.array(BankLetterRow);

/** POST /v1/bank-letters/:id/reprint: the SAME number, again; a reason is asked (3 to 300 characters). */
export const BankLetterReprintBody = z.strictObject({ reason: z.string().trim().min(3).max(300) });
export const BankLetterParams = z.strictObject({ id: z.uuid() });
export const BankLetterOk = z.strictObject({ ok: z.literal(true) });
