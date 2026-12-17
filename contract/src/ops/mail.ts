// Automatic e-mails (design docs/superpowers/specs/2026-11-20-email-notifications-design.md).
//   0201: a customer's e-mail, language and opt-out.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok, Timestamp } from './common.js';

export const MailLanguage = z.enum(['fr', 'ar']);

/** partners.edit. One call sets the three; optedOut true = no automatic e-mail to this customer. */
export const customersSetMail = defineOp({
  name: 'customers.set_mail',
  input: z.strictObject({ customerId: Id, email: z.string().trim().max(254).nullable(), language: MailLanguage, optedOut: z.boolean() }),
  output: Ok,
});

/** partners.view. */
export const customersGetMail = defineOp({
  name: 'customers.get_mail',
  input: z.strictObject({ customerId: Id }),
  output: z.strictObject({ email: z.string().nullable(), language: MailLanguage, optedOut: z.boolean() }),
});

//   0202: the company's switches (owner), a member's own digests, the outbox log (owner).
export const MailSettings = z.strictObject({
  masterOn: z.boolean(),
  c1On: z.boolean(),
  c2On: z.boolean(),
  c3On: z.boolean(),
  i1On: z.boolean(),
  m1On: z.boolean(),
  m2On: z.boolean(),
  /** 1489: e-mail reminders 7 days, 3 days and the day a cheque / LCN falls due. On by default (the master switch is not). */
  instrumentsOn: z.boolean(),
  dailyCap: z.number().int().min(1).max(5000),
});

/** owner. Everything off by default, cap 200. */
export const mailSettingsGet = defineOp({ name: 'mail.settings_get', input: z.strictObject({}), output: MailSettings });

/** owner. A key absent = unchanged. Turning masterOn on makes e-mails leave automatically. */
export const mailSettingsSet = defineOp({ name: 'mail.settings_set', input: z.strictObject({ fields: MailSettings.partial() }), output: Ok });

/** any member: their own digests; canMarches = holds tenders.view; isOwner = may take the daily summary. */
export const mailPrefsGet = defineOp({
  name: 'mail.prefs_get',
  input: z.strictObject({}),
  output: z.strictObject({ marchesDigest: z.boolean(), ownerSummary: z.boolean(), canMarches: z.boolean(), isOwner: z.boolean() }),
});

/** any member, for themselves. marchesDigest needs tenders.view; ownerSummary needs the owner role. */
export const mailPrefsSet = defineOp({
  name: 'mail.prefs_set',
  input: z.strictObject({ fields: z.strictObject({ marchesDigest: z.boolean().optional(), ownerSummary: z.boolean().optional() }) }),
  output: Ok,
});

export const MailOutboxStatus = z.enum(['queued', 'sending', 'sent', 'failed', 'unknown', 'skipped_optout', 'skipped_max', 'preview']);

/** owner. Newest first, at most 200; never an e-mail address. */
export const mailOutboxList = defineOp({
  name: 'mail.outbox_list',
  input: z.strictObject({ limit: z.number().int().min(1).max(200) }),
  output: z.array(
    z.strictObject({
      id: Id,
      createdAt: Timestamp,
      kind: z.enum(['c1_reminder', 'c2_quote', 'c3_statement', 'i1_owner', 'm1_new', 'm2_deadlines', 'collection_reminder', 'document_send', 'instrument_due']),
      recipientKind: z.enum(['customer', 'member', 'supplier']),
      recipientName: z.string().nullable(),
      periodKey: z.string(),
      status: MailOutboxStatus,
      attempts: z.number().int(),
      errorCode: z.string().nullable(),
      sentAt: Timestamp.nullable(),
      /** Casablanca local time 'YYYY-MM-DDTHH:MM' (the web shows it as is). */
      createdLocal: z.string(),
      sentLocal: z.string().nullable(),
    }),
  ),
});

export const MAIL_OPS = [customersSetMail, customersGetMail, mailSettingsGet, mailSettingsSet, mailPrefsGet, mailPrefsSet, mailOutboxList];
