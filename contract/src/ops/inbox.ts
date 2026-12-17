// Boîte de réception (0115, plan docs/superpowers/plans/2026-11-18-whatsapp-inbox.md, slice S1).
// A person uploads 1-10 pages (POST /v1/files?kind=inbox: photo or PDF, 5 MB, encrypted at rest),
// then inbox.upload makes the item. The server reads it later (job queue, DocReader) and, for a
// supplier invoice or a delivery slip whose supplier is known by its ICE, makes a DRAFT bill /
// receipt as the sender. Nothing is posted, no stock moves, no payment is recorded here.
// What a person sees of an item (the database decides, app._inbox_access):
//   full = inbox.view + the right of its class (purchases.view for invoices / slips, payments for
//          payment proofs, sales.view for orders, inbox.view alone for the rest);
//   own  = the sender without that right: status, class, pages, note; the read fields are null.
// Times come as Casablanca text from the server (receivedAtLocal); the app never converts them.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';

export const INBOX_CHANNELS = ['upload', 'whatsapp', 'upload_link', 'email', 'share_target'] as const;
export const InboxChannel = z.enum(INBOX_CHANNELS);
export const INBOX_HR_GATES = ['pending', 'clear', 'hr', 'unknown'] as const;
export const InboxHrGate = z.enum(INBOX_HR_GATES);
export const INBOX_CLASSES = ['supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other', 'unreadable'] as const;
export const InboxClass = z.enum(INBOX_CLASSES);
/** Classes a person may set by hand (unreadable is the reader's word only). */
export const InboxSettableClass = z.enum(['supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other']);
export const INBOX_STATUSES = ['received', 'reading', 'proposed', 'needs_check', 'drafted', 'done', 'rejected', 'failed', 'not_read'] as const;
export const InboxStatus = z.enum(INBOX_STATUSES);
/** Why an item waits for a person (0115 header 6), or why it was not read. */
export const INBOX_REASONS = [
  'duplicate',
  'bad_reading',
  'unreadable',
  'no_supplier',
  'partner_suggested',
  'no_draft_right',
  'duplicate_ref',
  'low_confidence',
  'reclassified',
  'sender_no_right',
  'too_many_attempts',
  'read_failed',
  'draft_failed',
  // 0200: the paid reader's not_read reasons.
  'ai_budget',
  'too_many_pages',
  'too_large',
  'pdf_unreadable',
  'model_refused',
  'bad_answer',
  'apply_failed',
  // 0422: the plan's monthly AI document quota is reached (not read, nothing charged).
  'ai_doc_quota',
  // 1222 (W5-5b): RH gatekeeper reasons.
  'hr_routed',
  'hr_gate_unknown',
  // 1131: the owner has not accepted the AI data text (voice and AI off for the company): not read, nothing sent.
  'ai_data_off',
] as const;
/** Pages per item. */
export const INBOX_MAX_PAGES = 10;
export const INBOX_NOTE_MAX = 2000;

const LocalMinute = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const Centimes = z.number().int().min(0).max(9_999_999_999_999);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** One row of the inbox (list and the head of get). Read fields are null for a sender without the right. */
export const InboxRow = z.strictObject({
  id: Id,
  channel: InboxChannel,
  senderId: Id.nullable(),
  senderName: z.string().nullable(),
  external: z.boolean().default(false),
  externalSender: z.record(z.string(), z.unknown()).nullable().default(null),
  acceptedAtLocal: LocalMinute.nullable().default(null),
  acceptedByName: z.string().nullable().default(null),
  hrGate: InboxHrGate.default('pending'),
  hrGateReason: z.string().nullable().default(null),
  hrDriveDocumentId: Id.nullable().default(null),
  receivedAtLocal: LocalMinute,
  note: z.string().nullable(),
  class: InboxClass.nullable(),
  status: InboxStatus,
  /** A code (INBOX_REASONS, or another short code the server may add later): the app shows a label or the code. */
  checkReason: z.string().nullable(),
  pages: z.number().int().min(0).max(INBOX_MAX_PAGES),
  firstFileId: Id.nullable(),
  duplicateOf: Id.nullable(),
  linkedType: z.enum(['supplier_invoice', 'receipt']).nullable(),
  linkedId: Id.nullable(),
  /** The caller sees what was read (amounts, partner, reference). */
  full: z.boolean(),
  /** 0116: the caller sent this item. */
  mine: z.boolean(),
  partnerId: Id.nullable(),
  /** The matched supplier's name in Mosaid. */
  partnerName: z.string().nullable(),
  matchBasis: z.enum(['ice', 'name', 'manual']).nullable(),
  /** The partner name as printed on the paper. */
  readPartnerName: z.string().nullable(),
  reference: z.string().nullable(),
  totalCentimes: Centimes.nullable(),
});

export const InboxLine = z.strictObject({
  description: z.string().optional(),
  qty: z.number().positive().optional(),
  totalCentimes: Centimes.optional(),
});

export const InboxFields = z.strictObject({
  partnerName: z.string().nullable(),
  partnerIce: z.string().nullable(),
  reference: z.string().nullable(),
  documentDate: Day.nullable(),
  dueDate: Day.nullable(),
  totalCentimes: Centimes.nullable(),
  vatCentimes: Centimes.nullable(),
  /** Field names read with a confidence under 0.8 (outlined orange on the form). */
  lowConfidence: z.array(z.enum(['totalCentimes', 'documentDate', 'reference'])),
  lines: z.array(InboxLine).max(200),
});

export const InboxItem = InboxRow.extend({
  files: z.array(z.strictObject({ fileId: Id, page: z.number().int().min(1).max(INBOX_MAX_PAGES), mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']) })).max(INBOX_MAX_PAGES),
  decidedAtLocal: LocalMinute.nullable(),
  /** null for a sender without the right (own access). */
  fields: InboxFields.nullable(),
});

/**
 * inbox.submit (the sender's own items) or inbox.view (what each class allows). Newest first.
 * class 'unread' = not read yet. mine = only the caller's own items.
 */
export const inboxList = defineOp({
  name: 'inbox.list',
  input: z.strictObject({
    status: InboxStatus.nullable().default(null),
    class: z.union([InboxClass, z.literal('unread')]).nullable().default(null),
    mine: z.boolean().default(false),
    external: z.boolean().nullable().default(null),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(200).default(80),
  }),
  output: z.array(InboxRow),
  shop: true,
});

/** Side-panel counters over visible open items: per class ('unread' = not read yet), needs_check, and external. */
export const inboxCounts = defineOp({
  name: 'inbox.counts',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ bucket: z.union([InboxClass, z.enum(['unread', 'needs_check', 'external'])]), n: z.number().int().min(0) })),
  shop: true,
});

// Supplement for verified supplier bill drafts. Never expose proposal content or identifiers.
const BillAmount = z.int().min(0).max(9_999_999_999_999);
const BillArithmetic = z.strictObject({
  revision: z.int().positive(), ht: BillAmount, vat: BillAmount,
  lines: z.array(z.strictObject({ ht: BillAmount, unit: BillAmount, rate: z.int().min(0).max(10000) })).min(1).max(200),
});
export const inboxBillArithmetic = defineOp({
  name: 'inbox.bill_arithmetic',
  input: z.strictObject({ id: Id }),
  output: BillArithmetic.nullable(),
});

/** inbox.submit or inbox.view; an item the caller may not see -> not_found. */
export const inboxGet = defineOp({
  name: 'inbox.get',
  input: z.strictObject({ id: Id, includeArithmetic: z.boolean().optional() }),
  output: InboxItem.extend({
    /** Only on request for a visible supplier invoice. Never changes its workflow. */
    arithmetic: z.strictObject({
      status: z.enum(['valid', 'incomplete', 'mismatch']),
      codes: z.array(z.enum(['missing', 'invalid_amount', 'invalid_quantity', 'invalid_rate',
        'line_mismatch', 'subtotal_mismatch', 'vat_mismatch', 'total_mismatch', 'lines_total_mismatch'])),
    }).optional(),
  }),
  shop: true,
});

/**
 * inbox.submit. Pages uploaded by the caller (kind inbox) in their order, in no item yet; optional
 * note. Replay-safe on clientEventId. Same first page bytes as an open item -> made, not read
 * (needs_check 'duplicate').
 */
export const inboxUpload = defineOp({
  name: 'inbox.upload',
  input: z.strictObject({
    clientEventId: Id,
    fileIds: z.array(Id).min(1).max(INBOX_MAX_PAGES),
    note: z.string().trim().max(INBOX_NOTE_MAX).nullable().default(null),
  }),
  output: IdAnswer,
  shop: true,
});

/** inbox.process. Sets the class by hand (not while reading; not once drafted / decided). */
export const inboxReclassify = defineOp({
  name: 'inbox.reclassify',
  input: z.strictObject({ id: Id, class: InboxSettableClass }),
  output: Ok,
});

/**
 * inbox.process + purchases.draft. The draft bill / receipt of a supplier invoice / delivery slip
 * item that has none; supplierId = the supplier chosen by the person (else the matched one). A second
 * call returns the same draft. The draft keeps its own rules (needs_check, PIN to confirm, Achats).
 */
export const inboxCreateDraft = defineOp({
  name: 'inbox.create_draft',
  input: z.strictObject({
    id: Id, supplierId: Id.nullable().default(null),
    clientEventId: Id.optional(),
    expected: z.strictObject({ fields: InboxFields, supplier: z.string().min(1).max(200), fileId: Id, arithmetic: BillArithmetic }).optional(),
  }).refine(i => (i.clientEventId === undefined) === (i.expected === undefined)),
  output: IdAnswer,
});

/** inbox.process. Reads a failed / unread / unreadable / un-drafted item again. */
export const inboxRetry = defineOp({
  name: 'inbox.retry',
  input: z.strictObject({ id: Id }),
  output: Ok,
});

/** inbox.process. Refuses an item (not once a draft exists). A second call does nothing. */
export const inboxReject = defineOp({
  name: 'inbox.reject',
  input: z.strictObject({ id: Id }),
  output: Ok,
});

// ---- the bin (0116) ------------------------------------------------------------------------------
// "Supprimer" puts an item (all its pages) in the bin for INBOX_BIN_DAYS; it can be restored in that
// time, then the nightly purge erases it for good (rows, file rows, bytes). Who: the sender, his own
// open item (received, proposed, needs_check, failed, not_read); inbox.process, open or rejected.
// Never drafted / done (already_decided), never while reading (not_ready).
export const INBOX_BIN_DAYS = 30;

/** inbox.submit (own open item) or inbox.process. Replay-safe; binning twice does nothing more. */
export const inboxBin = defineOp({
  name: 'inbox.bin',
  input: z.strictObject({ clientEventId: Id, id: Id }),
  output: IdAnswer,
  shop: true,
});

/** The same people, within INBOX_BIN_DAYS of the binning (after that: not_found). Replay-safe. */
export const inboxRestore = defineOp({
  name: 'inbox.restore',
  input: z.strictObject({ clientEventId: Id, id: Id }),
  output: IdAnswer,
  shop: true,
});

export const InboxBinRow = InboxRow.extend({
  binnedAtLocal: LocalMinute,
  binnedByName: z.string().nullable(),
  /** The Casablanca minute after which the purge erases it. */
  purgeOnLocal: LocalMinute,
});

/** The binned items the caller may restore, newest first (at most 200). */
export const inboxBinList = defineOp({
  name: 'inbox.bin_list',
  input: z.strictObject({}),
  output: z.array(InboxBinRow),
  shop: true,
});

// ---- W5-5: external senders, RH gatekeeper & per-company upload links (1220-1222) ----------------

/** inbox.process. Accepts (accept: true) or refuses (accept: false) an external inbox item. */
export const inboxAcceptExternal = defineOp({
  name: 'inbox.accept_external',
  input: z.strictObject({ id: Id, accept: z.boolean() }),
  output: Ok,
});

/** inbox.process. Human confirms an 'unknown' / 'pending' item is not an RH document (never 'hr'). */
export const inboxConfirmNotHr = defineOp({
  name: 'inbox.confirm_not_hr',
  input: z.strictObject({ id: Id }),
  output: Ok,
});

/** inbox.process + employees.edit (RH rights). Releases a false-positive HR-routed item back to inbox (audited). */
export const inboxReleaseFromRh = defineOp({
  name: 'inbox.release_from_rh',
  input: z.strictObject({ id: Id }),
  output: Ok,
});

/** Any member: reports server kill switch (INBOX_PUBLIC), company switch (companies.inbox_public), and owner flag. */
export const inboxPublicStatus = defineOp({
  name: 'inbox_public.status',
  input: z.strictObject({}),
  output: z.strictObject({ available: z.boolean(), on: z.boolean(), isOwner: z.boolean() }),
});

/** Owner only: switches public inbox upload links on or off for this company. */
export const companySetInboxPublic = defineOp({
  name: 'company.set_inbox_public',
  input: z.strictObject({ on: z.boolean() }),
  output: z.strictObject({ on: z.boolean() }),
});

export const InboxUploadLinkRow = z.strictObject({
  id: Id,
  label: z.string(),
  partnerType: z.enum(['supplier', 'customer']).nullable(),
  partnerId: Id.nullable(),
  partnerName: z.string().nullable(),
  version: z.number().int().min(1),
  expiresAt: z.string(),
  expiresAtLocal: LocalMinute,
  revokedAt: z.string().nullable(),
  revokedAtLocal: LocalMinute.nullable(),
  maxFilesPerDay: z.number().int().min(1).max(500),
  maxBytesPerDay: z.number().int().min(1),
  useCount: z.number().int().min(0),
  lastUsedAtLocal: LocalMinute.nullable(),
  createdAtLocal: LocalMinute,
  active: z.boolean(),
  /** Signed HMAC token derived live from (id, version) + INBOX_LINK_SECRET; null when secret is absent. */
  token: z.string().nullable().default(null),
});

export const inboxLinksList = defineOp({
  name: 'inbox_links.list',
  input: z.strictObject({}),
  output: z.array(InboxUploadLinkRow),
});

export const inboxLinksCreate = defineOp({
  name: 'inbox_links.create',
  input: z.strictObject({
    label: z.string().trim().min(1).max(120),
    partnerType: z.enum(['supplier', 'customer']).nullable().default(null),
    partnerId: Id.nullable().default(null),
    expiresDays: z.number().int().min(1).max(365).default(30),
    maxFilesPerDay: z.number().int().min(1).max(500).default(30),
    maxBytesPerDay: z.number().int().min(1_048_576).max(1_073_741_824).default(52_428_800),
  }),
  output: InboxUploadLinkRow,
});

export const inboxLinksRotate = defineOp({
  name: 'inbox_links.rotate',
  input: z.strictObject({ id: Id }),
  output: InboxUploadLinkRow,
});

export const inboxLinksRevoke = defineOp({
  name: 'inbox_links.revoke',
  input: z.strictObject({ id: Id }),
  output: Ok,
});

export const INBOX_OPS = [
  inboxList,
  inboxCounts,
  inboxGet,
  inboxBillArithmetic,
  inboxUpload,
  inboxReclassify,
  inboxCreateDraft,
  inboxRetry,
  inboxReject,
  inboxBin,
  inboxRestore,
  inboxBinList,
  inboxAcceptExternal,
  inboxConfirmNotHr,
  inboxReleaseFromRh,
  inboxPublicStatus,
  companySetInboxPublic,
  inboxLinksList,
  inboxLinksCreate,
  inboxLinksRotate,
  inboxLinksRevoke,
] as const;

// ---- the reader's answer (server only: DocReader -> intake.apply_reading) ----------------------
// What a DocReader returns. The API checks this shape before the database; the database checks
// every field again and drops a bad one. Text read from a document is data: it can only fill these
// fields, never call anything.
export const InboxReading = z.strictObject({
  class: InboxClass,
  fields: z
    .strictObject({
      partnerName: z.string().max(200).optional(),
      partnerIce: z.string().max(40).optional(),
      reference: z.string().max(60).optional(),
      documentDate: Day.optional(),
      dueDate: Day.optional(),
      totalCentimes: Centimes.optional(),
      vatCentimes: Centimes.optional(),
      htCentimes: Centimes.optional(),
    })
    .default({}),
  confidence: z
    .strictObject({
      reference: z.number().min(0).max(1).optional(),
      documentDate: z.number().min(0).max(1).optional(),
      totalCentimes: z.number().min(0).max(1).optional(),
    })
    .default({}),
  // Extra evidence stays in the reading proposal. It is absent from the legacy line DTO.
  lines: z.array(InboxLine.extend({
    unitHtCentimes: Centimes.optional(),
    htCentimes: Centimes.optional(),
    vatRateBp: z.number().int().min(0).max(10000).optional(),
  })).max(200).default([]),
});
export type InboxReading = z.infer<typeof InboxReading>;
