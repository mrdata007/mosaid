// Automatic e-mails (design docs/superpowers/specs/2026-11-20-email-notifications-design.md).
import type { MailTemplate } from './brevo.js';

/** The automatic e-mails, in send order inside one run (the owner summary last: it reports the run). */
export const MAIL_KINDS = ['c1_reminder', 'c2_quote', 'c3_statement', 'm1_new', 'm2_deadlines', 'instrument_due', 'i1_owner'] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

/**
 * One outbox row's state. Re-claimable by a later run: queued, preview, failed (fewer than 3 attempts).
 * Never retried on their own: sending (a crash mid-send) and unknown (a timeout: it may have left).
 */
export type OutboxStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'unknown' | 'skipped_optout' | 'skipped_max' | 'preview';

export interface MailAttachment {
  /** Safe filename (no CR/LF or path separators, e.g. 'FA-2026-0001.pdf'). */
  name: string;
  /** Base64-encoded file bytes (Brevo `attachment: [{ name, content }]`). */
  content: string;
}

export interface OutMail {
  to: string;
  subject: string;
  text: string;
  /**
   * Optional HTML template (Brevo): when MAIL_TEMPLATE_IDS has an id for it, Brevo gets templateId + params
   * instead of `text`; otherwise (or when Brevo refuses the template) `text` goes out as plain text.
   */
  template?: MailTemplate;
  /** Display name of the sender (the company's legal name); 'Mosaid' when absent. */
  fromName?: string;
  /** Where a reply goes (the company's own address); the sender address when absent. */
  replyTo?: string;
  /** Optional extra headers (e.g. List-Unsubscribe). Never placed in the plain-text body. */
  headers?: Record<string, string>;
  /** Optional attachments (e.g. posted invoice PDFs, capped at 5 files / 5 MB total). */
  attachments?: MailAttachment[];
}

export interface Mailer {
  /** false = nothing can leave (no provider configured, or a recording mailer in preview). */
  readonly live: boolean;
  send(m: OutMail): Promise<void>;
}

/** A day in Africa/Casablanca, as the database gives it (app._casablanca_day). */
export interface CasaDay {
  iso: string;
  /** ISO weekday, Monday = 1 … Sunday = 7. */
  weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  dom: number;
}
