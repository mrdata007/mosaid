// Local Capture contract definitions aligned strictly to Section 3.2 of CAPTURE_ARCHITECTURE.md.
// Slice 1B must not edit contract/; when S1A (1579) merges, this file becomes a thin re-export of @erp/contract.
import { defineOp, z } from '@erp/contract';

export { captureStatus, CaptureStatusOutput, type CaptureStatusData } from './status-op';

export const LOW_CONFIDENCE_THRESHOLD = 0.8;

export const CaptureMode = z.enum(['invoice', 'receipt', 'handwritten', 'stock_photo']);
export type CaptureMode = z.infer<typeof CaptureMode>;

export const CaptureTarget = z.enum(['expense', 'note', 'stock_suggestion']);
export type CaptureTarget = z.infer<typeof CaptureTarget>;

export const CaptureFilter = z.enum(['to_validate', 'waiting_hr', 'done', 'all']);
export type CaptureFilter = z.infer<typeof CaptureFilter>;

export const CaptureResultStatus = z.enum(['pending', 'approved', 'rejected']);
export type CaptureResultStatus = z.infer<typeof CaptureResultStatus>;

/** Normalize Arabic-Indic (٠-٩) and Eastern Arabic (۰-۹) digits to Western ASCII (0-9). */
export function normalizeWesternDigits(s: string): string {
  return s
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

const Confidence = z.number().min(0).max(1);
const NonNegInt = z.number().int().min(0);

const ReceiptLine = z.object({
  label: z.string(),
  qty: z.number().nullable().optional(),
  amountCentimes: NonNegInt.nullable().optional(),
  confidence: Confidence,
}).strict();

export const ReceiptReading = z.object({
  merchantName: z.string().nullable(),
  date: z.string().nullable(),
  currency: z.string().optional(),
  htCentimes: NonNegInt,
  vatCentimes: NonNegInt,
  ttcCentimes: NonNegInt,
  vatRateBp: NonNegInt.nullable().optional(),
  ice: z.string().nullable(),
  categoryHint: z.string().nullable(),
  lines: z.array(ReceiptLine),
  confidence: z.record(z.string(), Confidence).optional(),
}).strict();
export type ReceiptReading = z.infer<typeof ReceiptReading>;

const HandwrittenLine = z.object({
  text: z.string(),
  qty: z.number().nullable().optional(),
  unit: z.string().nullable().optional(),
  amountCentimes: NonNegInt.nullable().optional(),
  confidence: Confidence,
}).strict();

export const HandwrittenReading = z.object({
  title: z.string().nullable(),
  date: z.string().nullable(),
  noteText: z.string(),
  lines: z.array(HandwrittenLine),
  suggestedTarget: z.enum(['note', 'stock_suggestion']),
  confidence: z.record(z.string(), Confidence).optional(),
}).strict();
export type HandwrittenReading = z.infer<typeof HandwrittenReading>;

export const StockPhotoItem = z.object({
  label: z.string(),
  estimate: NonNegInt,
  min: NonNegInt,
  max: NonNegInt,
  unit: z.string().nullable(),
  confidence: Confidence,
}).strict().refine((it) => it.min <= it.estimate && it.estimate <= it.max, {
  message: 'range_order',
});
export type StockPhotoItem = z.infer<typeof StockPhotoItem>;

export const StockPhotoReading = z.object({
  locationHint: z.string().nullable(),
  items: z.array(StockPhotoItem),
  disclaimerCode: z.literal('visual_estimate_only'),
  confidence: z.record(z.string(), Confidence).optional(),
}).strict();
export type StockPhotoReading = z.infer<typeof StockPhotoReading>;

export const InvoiceReadingPreview = z.object({
  supplierName: z.string().nullable(),
  number: z.string().nullable(),
  date: z.string().nullable(),
  htCentimes: NonNegInt.nullable(),
  vatCentimes: NonNegInt.nullable(),
  ttcCentimes: NonNegInt.nullable(),
  ice: z.string().nullable(),
  confidence: z.record(z.string(), Confidence).optional(),
}).strict();
export type InvoiceReadingPreview = z.infer<typeof InvoiceReadingPreview>;

export const CaptureFileMeta = z.object({
  fileId: z.string().uuid(),
  mime: z.string(),
  pageNo: z.number().int().min(1),
}).strict();
export type CaptureFileMeta = z.infer<typeof CaptureFileMeta>;

export const CaptureSummary = z.object({
  id: z.string().uuid(),
  mode: CaptureMode,
  status: z.string(),
  hrGate: z.enum(['pending', 'clear', 'hr', 'unknown']),
  note: z.string().nullable(),
  channel: z.string(),
  createdAt: z.string(),
  lowCount: z.number().int().min(0),
  resultStatus: CaptureResultStatus.nullable(),
  target: CaptureTarget.nullable(),
  linkedExpenseId: z.string().uuid().nullable(),
  linkedBillId: z.string().uuid().nullable(),
  title: z.string().nullable(),
  visible: z.boolean(),
  fileCount: z.number().int().min(0),
  firstFileId: z.string().uuid().nullable(),
  firstFileMime: z.string().nullable(),
}).strict();
export type CaptureSummary = z.infer<typeof CaptureSummary>;

export const CaptureResultRecord = z.object({
  mode: z.enum(['receipt', 'handwritten', 'stock_photo']),
  reading: z.record(z.string(), z.unknown()),
  lowCount: z.number().int().min(0),
  status: CaptureResultStatus,
  target: CaptureTarget.nullable(),
  approved: z.record(z.string(), z.unknown()).nullable(),
  linkedExpenseId: z.string().uuid().nullable(),
  decidedAt: z.string().nullable(),
}).strict();

export const CaptureDetail = z.object({
  id: z.string().uuid(),
  mode: CaptureMode,
  status: z.string(),
  hrGate: z.enum(['pending', 'clear', 'hr', 'unknown']),
  note: z.string().nullable(),
  channel: z.string(),
  createdAt: z.string(),
  visible: z.boolean(),
  canProcess: z.boolean(),
  linkedBillId: z.string().uuid().nullable(),
  files: z.array(CaptureFileMeta),
  result: CaptureResultRecord.nullable(),
  invoiceReading: InvoiceReadingPreview.nullable(),
}).strict();
export type CaptureDetail = z.infer<typeof CaptureDetail>;

export const companySetCapture = defineOp({
  name: 'company.set_capture',
  input: z.object({ on: z.boolean() }).strict(),
  output: z.object({ on: z.boolean() }).strict(),
});

export const captureUpload = defineOp({
  name: 'capture.upload',
  input: z.object({
    clientEventId: z.string().uuid(),
    fileIds: z.array(z.string().uuid()).min(1).max(10),
    note: z.string().max(1000).nullable(),
    mode: CaptureMode,
  }).strict(),
  output: z.object({ id: z.string().uuid() }).strict(),
});

export const captureList = defineOp({
  name: 'capture.list',
  input: z.object({
    filter: CaptureFilter.default('to_validate'),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).default(0),
  }).strict(),
  output: z.object({
    items: z.array(CaptureSummary),
    counts: z.object({
      toValidate: z.number().int().min(0),
      waitingHr: z.number().int().min(0),
      done: z.number().int().min(0),
    }).strict(),
  }).strict(),
});

export const captureGet = defineOp({
  name: 'capture.get',
  input: z.object({ id: z.string().uuid() }).strict(),
  output: CaptureDetail,
});

export const captureApprove = defineOp({
  name: 'capture.approve',
  input: z.object({
    clientEventId: z.string().uuid(),
    id: z.string().uuid(),
    target: CaptureTarget,
    fields: z.record(z.string(), z.unknown()),
  }).strict(),
  output: z.object({
    id: z.string().uuid(),
    target: CaptureTarget,
    linkedExpenseId: z.string().uuid().nullable().optional(),
  }).strict(),
});

export const captureReject = defineOp({
  name: 'capture.reject',
  input: z.object({ id: z.string().uuid() }).strict(),
  output: z.object({ ok: z.boolean() }).strict(),
});
