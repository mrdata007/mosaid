// Photos (Plan 4 Task 5, D6). Not an /v1/op operation: files travel as raw bytes.
//   POST /v1/files?id=<uuid>&kind=<kind>   body = the file (JPEG / PNG / WebP; PDF for kind document),
//                                          at most 5 MB; the type is read from the bytes, never trusted
//                                          from the client. Same id + same bytes again = 200 (retry-safe).
//   GET  /v1/files/:id                     the file, if the caller may see it (else 404).
// The phone makes the id (a v4 uuid) before upload, so an offline retry never makes a second file.
// A photo column then holds `file:<id>`.
import { z } from 'zod';

// 'drive' (0064): Drive documents, up to 25 MB, more types, encrypted at rest (ops/drive.ts).
// 'face' (0106): a person's or a worker's face (images, 5 MB). Readable only by that person and by
// employees.view / users.manage holders and the company's shop / site phone (its face picker); never a
// member with catalogue rights only, never another company; served no-store.
// 'inbox' (0115): a page sent to the Boîte de réception (jpeg / png / webp / pdf, 5 MB), encrypted at
// rest like Drive; readable by its uploader and by who sees its inbox item (or the bill it became).
// 1628: 'chat' is a photo or a PDF sent in Messages, encrypted at rest; readable by the people of that chat.
// L2: 'stock_destruction' is a private PV scan uploaded by stock.post holders.
export const FILE_KINDS = ['catalog', 'material', 'document', 'drive', 'face', 'inbox', 'stock_destruction', 'chat'] as const;
export const FileKind = z.enum(FILE_KINDS);
export const FILE_MAX_BYTES = 5 * 1024 * 1024;

export const FileUploadQuery = z.strictObject({ id: z.uuid(), kind: FileKind });
export const FileUploadAnswer = z.strictObject({
  id: z.uuid(),
  mime: z.enum([
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/pdf',
    // kind drive only (0064)
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain',
  ]),
  bytes: z.number().int(),
});
export const FileParams = z.strictObject({ id: z.uuid() });

// 0101: the Checker's one photo. GET /v1/check-photos/:checkId/:which (which = id | face): the ID
// card photo or the face of the worker of a 'worker_identity' check, only with text.check and only
// while that check waits (else 404). Never cached; the ID photo opening writes one Drive log line.
export const CHECK_PHOTO_WHICH = ['id', 'face'] as const;
export const CheckPhotoParams = z.strictObject({ checkId: z.uuid(), which: z.enum(CHECK_PHOTO_WHICH) });

// ---- PDFs of sales documents (Plan 4b V9, server half) ----------------------------------------
//   POST /v1/documents/:kind/:id/pdf  -> { fileId, bytes }; then GET /v1/files/:fileId serves it
//   (document kind: purchases / sales / expenses view codes). A GET never makes a file.
// A draft (or a not-posted invoice) carries "BROUILLON — sans valeur" and no number. A posted
// invoice's PDF is made once and kept: asking again gives the same file.
// 'order' (verdict V4 §5): "Bon de commande", BC number, line-unit quantities, ANNULÉ when cancelled;
// the same content asked again gives the same file id (no duplicate file).
// 'purchase_order' / 'rfq' (A3d; purchase_orders.get: purchases.view): our company on the left, the
// supplier on the right. purchase_order = "Bon de commande", BCF number, unit price / VAT / HT per line and
// the server totals in DH, a draft carries the draft mark; rfq = "Demande de prix", quantities and the
// expected date only (no prices, as Odoo's request for quotation), never the draft mark (a request is a
// draft by nature), its BCF number once confirmed; printed in every state, as Odoo (review A3d: kept). Both: ANNULÉ when cancelled; the same content asked
// again gives the same file id.
/** 'tender' (MP1b): the bordereau des prix / détail estimatif of a tender (tenders.view). */
/** 'delivery_return' (0168): the "Bon de retour" (delivery_returns.get: sales.view), quantities only, BR number once posted. */
/** 'bank_deposit' (W4-7b): the remittance / deposit-slip PDF ("Bordereau de remise", REM-YYYY-NNNN; payments.view). */
export const PDF_DOCUMENT_KINDS = ['quote', 'delivery_note', 'invoice', 'order', 'purchase_order', 'rfq', 'tender', 'delivery_return', 'bank_deposit'] as const;
export const PdfDocumentParams = z.strictObject({ kind: z.enum(PDF_DOCUMENT_KINDS), id: z.uuid() });
/** The body of the PDF request: the language of the session asking (#444). Quotes only use it; absent = French. */
export const PdfDocumentBody = z.strictObject({ lang: z.enum(['fr', 'ar']).optional() });
export const PdfDocumentAnswer = z.strictObject({ fileId: z.uuid(), bytes: z.number().int() });
export const DRAFT_MARK = 'BROUILLON — sans valeur';
/** A cancelled quote or delivery note: same place and weight as the draft mark, number kept if it has one. */
export const CANCELLED_MARK = 'ANNULÉ';

/** The value a photo column holds for an uploaded file. */
export const filePath = (id: string): string => `file:${id}`;
