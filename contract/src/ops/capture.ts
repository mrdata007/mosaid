// Mosaid Capture (1579, docs/launch/CAPTURE_ARCHITECTURE.md, Slice 1A).
// An employee photographs or uploads a business paper, picks what it is, and Mosaid IA extracts
// structured, editable fields. Nothing is booked, posted, issued, or moved in stock without an
// explicit human approval.
//
// Western digits (0-9) everywhere: normalizeWesternDigits converts Arabic-Indic (٠-٩) and Eastern
// Arabic (۰-۹) digits to ASCII 0-9.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';
import { INBOX_HR_GATES, INBOX_MAX_PAGES, INBOX_NOTE_MAX, INBOX_STATUSES } from './inbox.js';

export const CAPTURE_MODES = ['invoice', 'receipt', 'handwritten', 'stock_photo'] as const;
export const CaptureMode = z.enum(CAPTURE_MODES);
export type CaptureMode = z.infer<typeof CaptureMode>;

export const CAPTURE_RESULT_MODES = ['receipt', 'handwritten', 'stock_photo'] as const;
export const CaptureResultMode = z.enum(CAPTURE_RESULT_MODES);
export type CaptureResultMode = z.infer<typeof CaptureResultMode>;

export const CAPTURE_TARGETS = ['expense', 'note', 'stock_suggestion'] as const;
export const CaptureTarget = z.enum(CAPTURE_TARGETS);
export type CaptureTarget = z.infer<typeof CaptureTarget>;

export const CAPTURE_FILTERS = ['to_validate', 'waiting_hr', 'done', 'all'] as const;
export const CaptureFilter = z.enum(CAPTURE_FILTERS);
export type CaptureFilter = z.infer<typeof CaptureFilter>;

export const CAPTURE_REVIEWS = ['waiting_hr', 'hr_check', 'reading', 'waiting', 'approved', 'drafted', 'rejected', 'not_read'] as const;
export const CaptureReview = z.enum(CAPTURE_REVIEWS);

export const LOW_CONFIDENCE_THRESHOLD = 0.8;

/** Maps Arabic-Indic (\u0660-\u0669) and Eastern Arabic (\u06F0-\u06F9) digits to ASCII 0-9. */
export function normalizeWesternDigits(s: string): string {
  return s.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

const LocalMinute = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Centimes = z.number().int().min(0).max(9_999_999_999_999);
const NonNegInt = z.number().int().min(0).max(1_000_000_000);
const Confidence = z.number().min(0).max(1);
const Ice = z.string().regex(/^\d{15}$/);

// ---- Reading schemas (strict, per-field confidence 0..1) -------------------------------------

export const ReceiptLine = z.strictObject({
  description: z.string().min(1).max(200),
  qty: z.number().positive().max(1_000_000_000).nullable().default(null),
  unitPriceCentimes: Centimes.nullable().default(null),
  totalCentimes: Centimes.nullable().default(null),
  confidence: Confidence,
});

export const ReceiptReading = z.strictObject({
  mode: z.literal('receipt'),
  merchantName: z.string().max(200).nullable().default(null),
  date: Day.nullable().default(null),
  currency: z.literal('MAD').default('MAD'),
  htCentimes: Centimes.nullable().default(null),
  vatCentimes: Centimes.nullable().default(null),
  ttcCentimes: Centimes.nullable().default(null),
  vatRateBp: z.number().int().min(0).max(10000).nullable().default(null),
  ice: Ice.nullable().default(null),
  categoryHint: z.string().max(120).nullable().default(null),
  lines: z.array(ReceiptLine).max(200).default([]),
  confidence: z
    .strictObject({
      merchantName: Confidence.optional(),
      date: Confidence.optional(),
      htCentimes: Confidence.optional(),
      vatCentimes: Confidence.optional(),
      ttcCentimes: Confidence.optional(),
      vatRateBp: Confidence.optional(),
      ice: Confidence.optional(),
      categoryHint: Confidence.optional(),
    })
    .default({}),
});
export type ReceiptReading = z.infer<typeof ReceiptReading>;

export const HandwrittenLine = z.strictObject({
  text: z.string().min(1).max(200),
  qty: z.number().min(0).max(1_000_000_000).nullable().default(null),
  unit: z.string().max(40).nullable().default(null),
  amountCentimes: Centimes.nullable().default(null),
  confidence: Confidence,
});

export const HandwrittenReading = z.strictObject({
  mode: z.literal('handwritten'),
  title: z.string().max(200).nullable().default(null),
  date: Day.nullable().default(null),
  noteText: z.string().max(4000).nullable().default(null),
  lines: z.array(HandwrittenLine).max(200).default([]),
  suggestedTarget: z.enum(['note', 'stock_suggestion']).default('note'),
  confidence: z
    .strictObject({
      title: Confidence.optional(),
      date: Confidence.optional(),
      noteText: Confidence.optional(),
    })
    .default({}),
});
export type HandwrittenReading = z.infer<typeof HandwrittenReading>;

export const StockPhotoItem = z
  .strictObject({
    label: z.string().min(1).max(200),
    estimate: NonNegInt,
    min: NonNegInt,
    max: NonNegInt,
    unit: z.string().max(40).nullable().default(null),
    confidence: Confidence,
  })
  .refine((i) => i.min <= i.estimate && i.estimate <= i.max, {
    message: 'invalid_stock_range',
  });
export type StockPhotoItem = z.infer<typeof StockPhotoItem>;

export const StockPhotoReading = z.strictObject({
  mode: z.literal('stock_photo'),
  locationHint: z.string().max(200).nullable().default(null),
  items: z.array(StockPhotoItem).max(200).default([]),
  disclaimerCode: z.literal('visual_estimate_only').default('visual_estimate_only'),
  confidence: z
    .strictObject({
      locationHint: Confidence.optional(),
    })
    .default({}),
});
export type StockPhotoReading = z.infer<typeof StockPhotoReading>;

export const CaptureReading = z.discriminatedUnion('mode', [ReceiptReading, HandwrittenReading, StockPhotoReading]);
export type CaptureReading = z.infer<typeof CaptureReading>;

// ---- Approved fields schemas (strict) --------------------------------------------------------

export const CaptureApproveExpenseFields = z.strictObject({
  total_centimes: z.number().int().positive().max(9_999_999_999_999),
  vat_centimes: Centimes.nullable().optional(),
  vat_rate_bp: z.number().int().min(0).max(10000).nullable().optional(),
  expense_date: Day.nullable().optional(),
  supplier_id: Id.nullable().optional(),
  paid_from: z.enum(['cash', 'bank']).nullable().optional(),
  category_id: Id.nullable().optional(),
  cash_register_id: Id.nullable().optional(),
  project_id: Id.nullable().optional(),
});

export const CaptureApproveHandwrittenFields = z.strictObject({
  title: z.string().max(200).nullable().optional(),
  date: Day.nullable().optional(),
  note_text: z.string().max(4000).nullable().optional(),
  location_id: Id.nullable().optional(),
  lines: z
    .array(
      z
        .strictObject({
          text: z.string().min(1).max(200),
          qty: z.number().min(0).max(1_000_000_000).nullable().optional(),
          min: NonNegInt.nullable().optional(),
          max: NonNegInt.nullable().optional(),
          unit: z.string().max(40).nullable().optional(),
          amount_centimes: Centimes.nullable().optional(),
          item_id: Id.nullable().optional(),
        })
        .refine(
          (l) =>
            (l.min == null && l.max == null) ||
            (l.min != null && l.max != null && l.qty != null && l.min <= l.qty && l.qty <= l.max),
          { message: 'invalid_stock_range' },
        ),
    )
    .max(200)
    .optional(),
});

export const CaptureApproveStockPhotoFields = z.strictObject({
  location_id: Id.nullable().optional(),
  location_hint: z.string().max(200).nullable().optional(),
  items: z
    .array(
      z
        .strictObject({
          label: z.string().min(1).max(200),
          estimate: NonNegInt,
          min: NonNegInt,
          max: NonNegInt,
          unit: z.string().max(40).nullable().optional(),
          item_id: Id.nullable().optional(),
        })
        .refine((i) => i.min <= i.estimate && i.estimate <= i.max, {
          message: 'invalid_stock_range',
        }),
    )
    .min(1)
    .max(200),
});

export const CaptureApproveFields = z.union([
  CaptureApproveExpenseFields,
  CaptureApproveStockPhotoFields,
  CaptureApproveHandwrittenFields,
]);

// ---- Row / detail DTOs -----------------------------------------------------------------------

export const CaptureFileMeta = z.strictObject({
  fileId: Id,
  pageNo: z.number().int().min(1).max(INBOX_MAX_PAGES),
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
});

export const CaptureRow = z.strictObject({
  id: Id,
  mode: CaptureMode,
  review: CaptureReview,
  status: z.enum(INBOX_STATUSES),
  checkReason: z.string().nullable(),
  hrGate: z.enum(INBOX_HR_GATES),
  class: z.string().nullable(),
  senderName: z.string().nullable(),
  mine: z.boolean(),
  receivedAtLocal: LocalMinute,
  note: z.string().nullable(),
  pages: z.number().int().min(0).max(INBOX_MAX_PAGES),
  firstFileId: Id.nullable(),
  full: z.boolean(),
  lowCount: z.number().int().min(0).nullable(),
  target: CaptureTarget.nullable(),
  linkedExpenseId: Id.nullable(),
  linkedType: z.enum(['supplier_invoice', 'receipt']).nullable(),
  linkedId: Id.nullable(),
  decidedAtLocal: LocalMinute.nullable(),
  reading: CaptureReading.nullable(),
  approved: z.record(z.string(), z.unknown()).nullable(),
  files: z.array(CaptureFileMeta).max(INBOX_MAX_PAGES).nullable(),
});
export type CaptureRow = z.infer<typeof CaptureRow>;

// ---- Operations ------------------------------------------------------------------------------

/** Any member: reports whether Capture is on for the company and the caller's capture rights. */
export const captureStatus = defineOp({
  name: 'capture.status',
  input: z.strictObject({}),
  output: z.strictObject({
    on: z.boolean(),
    isOwner: z.boolean(),
    canSubmit: z.boolean(),
    canProcess: z.boolean(),
  }),
});

/** Owner only: toggles companies.capture_on. */
export const companySetCapture = defineOp({
  name: 'company.set_capture',
  input: z.strictObject({ on: z.boolean() }),
  output: z.strictObject({ on: z.boolean() }),
});

/** inbox.submit: uploads a new capture (replay-safe on clientEventId; 30/hr/user & 300/day/company). */
export const captureUpload = defineOp({
  name: 'capture.upload',
  input: z.strictObject({
    clientEventId: Id,
    fileIds: z.array(Id).min(1).max(INBOX_MAX_PAGES),
    note: z.string().trim().max(INBOX_NOTE_MAX).nullable().default(null),
    mode: CaptureMode,
  }),
  output: IdAnswer,
  shop: true,
});

/** inbox.submit (own items) or inbox.view. */
export const captureList = defineOp({
  name: 'capture.list',
  input: z.strictObject({
    filter: CaptureFilter.default('to_validate'),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).max(1_000_000).default(0),
  }),
  output: z.array(CaptureRow),
  shop: true,
});

/** inbox.submit (own items) or inbox.view; unreadable/other company -> not_found. */
export const captureGet = defineOp({
  name: 'capture.get',
  input: z.strictObject({ id: Id }),
  output: CaptureRow,
  shop: true,
});

/** inbox.process: human approval creating draft/proposal/suggestion only. */
export const captureApprove = defineOp({
  name: 'capture.approve',
  input: z.strictObject({
    clientEventId: Id,
    id: Id,
    target: CaptureTarget,
    fields: CaptureApproveFields,
  }),
  output: IdAnswer,
});

/** inbox.process: rejects a pending capture item. */
export const captureReject = defineOp({
  name: 'capture.reject',
  input: z.strictObject({ id: Id }),
  output: Ok,
});

export const CaptureAccuracyBucket = z.strictObject({
  approvedUnchanged: z.number().int().min(0),
  approvedEdited: z.number().int().min(0),
  rejected: z.number().int().min(0),
  pendingDraft: z.number().int().min(0),
  totalDecided: z.number().int().min(0),
  unchangedPct: z.number().int().min(0).max(100).nullable(),
});
export type CaptureAccuracyBucket = z.infer<typeof CaptureAccuracyBucket>;

export const CaptureAccuracyStats = z.strictObject({
  windowDays: z.number().int().min(1).max(3650).nullable(),
  supplierInvoices: CaptureAccuracyBucket,
  byMode: z.strictObject({
    invoice: CaptureAccuracyBucket,
    receipt: CaptureAccuracyBucket,
    handwritten: CaptureAccuracyBucket,
    stock_photo: CaptureAccuracyBucket,
  }),
  total: CaptureAccuracyBucket,
});
export type CaptureAccuracyStats = z.infer<typeof CaptureAccuracyStats>;

/** inbox.view (or owner): per-company accuracy counters (approved unchanged / edited / rejected / pendingDraft). */
export const captureAccuracy = defineOp({
  name: 'capture.accuracy',
  input: z.strictObject({
    days: z.number().int().min(1).max(3650).nullable().optional(),
  }),
  output: CaptureAccuracyStats,
});

export const CAPTURE_OPS = [
  captureStatus,
  companySetCapture,
  captureUpload,
  captureList,
  captureGet,
  captureApprove,
  captureReject,
  captureAccuracy,
] as const;
