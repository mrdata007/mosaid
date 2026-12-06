// W5-3 Debt collection reminders (spec §3, migrations 1200-1203).
// Reminders only, no links, no penalty wording, zero ledger postings, zero AI calls.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok, Timestamp } from './common.js';
import { MailLanguage } from './mail.js';

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MoneyCentimes = z.number().int().min(0);

export const CollectionMode = z.enum(['prepare', 'auto_email']);
export const CollectionChannel = z.enum(['email', 'share', 'copy']);
export const CollectionPauseScope = z.enum(['customer', 'invoice']);
export const CollectionLateColour = z.enum(['green', 'orange', 'red']);

export const CollectionSteps = z
  .array(z.number().int().min(1).max(365))
  .min(1)
  .max(5)
  .refine((arr) => arr.every((v, idx) => idx === 0 || v > arr[idx - 1]!), 'steps must be strictly ascending');

export const CollectionSettings = z.strictObject({
  enabled: z.boolean(),
  mode: CollectionMode,
  steps: CollectionSteps,
  attachPdf: z.boolean(),
  warnAfterDays: z.number().int().min(1).max(365),
  isOwner: z.boolean(),
});

export const CollectionSettingsFields = z.strictObject({
  enabled: z.boolean().optional(),
  mode: CollectionMode.optional(),
  steps: CollectionSteps.optional(),
  attachPdf: z.boolean().optional(),
  warnAfterDays: z.number().int().min(1).max(365).optional(),
});

/** owner or collection.view. */
export const collectionSettingsGet = defineOp({
  name: 'collection.settings_get',
  input: z.strictObject({}),
  output: CollectionSettings,
});

/** owner only. No PIN. */
export const collectionSettingsSet = defineOp({
  name: 'collection.settings_set',
  input: z.strictObject({ fields: CollectionSettingsFields }),
  output: Ok,
});

export const CollectionQueueInvoice = z.strictObject({
  invoiceId: Id,
  number: z.string(),
  invoiceDate: IsoDate,
  dueDate: IsoDate,
  openCentimes: MoneyCentimes,
  daysLate: z.number().int().min(1),
  stepDays: z.number().int().min(0),
  kind: z.enum(['invoice', 'opening']),
  paused: z.boolean(),
  pauseId: Id.nullable(),
  pauseReason: z.string().nullable(),
  pauseUntil: IsoDate.nullable(),
  lastStepSent: z.number().int().nullable(),
});

export const CollectionQueueRow = z.strictObject({
  customerId: Id,
  customerName: z.string(),
  customerEmail: z.string().nullable(),
  customerPhone: z.string().nullable(),
  emailOptedOut: z.boolean(),
  preferredLanguage: MailLanguage,
  totalOpenCentimes: MoneyCentimes,
  unpausedOpenCentimes: MoneyCentimes,
  onAccountCentimes: MoneyCentimes,
  oldestDaysLate: z.number().int().min(1),
  invoiceCount: z.number().int().min(1),
  nextStepDays: z.number().int().min(1).nullable(),
  lastReminderAt: Timestamp.nullable(),
  lastReminderLocal: z.string().nullable(),
  lastReminderChannel: CollectionChannel.nullable(),
  paused: z.boolean(),
  pauseId: Id.nullable(),
  pauseReason: z.string().nullable(),
  pauseUntil: IsoDate.nullable(),
  invoices: z.array(CollectionQueueInvoice),
});

/** collection.view. One row per overdue customer, biggest debt first (server today only). */
export const collectionQueue = defineOp({
  name: 'collection.queue',
  input: z.strictObject({}),
  output: z.array(CollectionQueueRow),
});

export const CollectionPrepareInvoice = z.strictObject({
  invoiceId: Id,
  number: z.string(),
  invoiceDate: IsoDate,
  dueDate: IsoDate,
  openCentimes: MoneyCentimes,
  daysLate: z.number().int().min(1),
  stepDays: z.number().int().min(0),
  kind: z.enum(['invoice', 'opening']),
});

export const CollectionPrepared = z.strictObject({
  companyName: z.string(),
  replyTo: z.string().nullable(),
  customerId: Id,
  customerName: z.string(),
  customerEmail: z.string().nullable(),
  emailOptedOut: z.boolean(),
  language: MailLanguage,
  asOf: IsoDate,
  attachPdf: z.boolean(),
  paused: z.boolean(),
  onAccountCentimes: MoneyCentimes,
  totalOpenCentimes: MoneyCentimes,
  oldestDaysLate: z.number().int().min(0),
  invoices: z.array(CollectionPrepareInvoice),
});

/** collection.view. Recomputes live open amounts via app.document_open (server today only); returns structured fields only. */
export const collectionPrepare = defineOp({
  name: 'collection.prepare',
  input: z.strictObject({
    customerId: Id,
    invoiceIds: z.array(Id).min(1).max(200).nullable().optional(),
  }),
  output: CollectionPrepared,
});

/** collection.send. Logs a manual share or copy reminder (recomputes live open amounts at server today). */
export const collectionLogShare = defineOp({
  name: 'collection.log_share',
  input: z.strictObject({
    customerId: Id,
    channel: z.enum(['share', 'copy']),
    invoiceIds: z.array(Id).min(1).max(200),
  }),
  output: z.strictObject({ id: Id }),
});

/** collection.send. Pauses reminders for a customer or an invoice. */
export const collectionPause = defineOp({
  name: 'collection.pause',
  input: z.strictObject({
    scope: CollectionPauseScope,
    refId: Id,
    reason: z.string().trim().min(1).max(500),
    untilOn: IsoDate.nullable().optional(),
  }),
  output: z.strictObject({ id: Id }),
});

/** collection.send. Resumes a pause. */
export const collectionResume = defineOp({
  name: 'collection.resume',
  input: z.strictObject({ pauseId: Id }),
  output: Ok,
});

export const CustomerLateStatus = z.strictObject({
  colour: CollectionLateColour,
  oldestDaysLate: z.number().int().min(0),
  totalLateCentimes: MoneyCentimes,
  bouncedUnsettled: z.boolean(),
  warn: z.boolean(),
  warnAfterDays: z.number().int().min(1).max(365),
});

/** sales.view. Warns on late payers on sales forms (server today only); NEVER returns invoice list. */
export const customersLateStatus = defineOp({
  name: 'customers.late_status',
  input: z.strictObject({
    customerId: Id,
  }),
  output: CustomerLateStatus,
});

/** Route schema for POST /v1/collection/send-email (manual email with optional PDF attachments, server today only). */
export const CollectionSendEmailInput = z.strictObject({
  customerId: Id,
  invoiceIds: z.array(Id).min(1).max(200).nullable().optional(),
});

export const CollectionSendEmailOutput = z.strictObject({
  reminderId: Id,
  outboxId: Id,
  attachedCount: z.number().int().min(0).max(5),
  attachmentsOmittedReason: z.enum(['over_limit', 'disabled', 'none']).nullable(),
});

export const COLLECTION_OPS = [
  collectionSettingsGet,
  collectionSettingsSet,
  collectionQueue,
  collectionPrepare,
  collectionLogShare,
  collectionPause,
  collectionResume,
  customersLateStatus,
];
