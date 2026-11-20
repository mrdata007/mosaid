// Automatic e-mails (design docs/superpowers/specs/2026-11-20-email-notifications-design.md).

/** The six automatic e-mails, in send order inside one run (the owner summary last: it reports the run). */
export const MAIL_KINDS = ['c1_reminder', 'c2_quote', 'c3_statement', 'm1_new', 'm2_deadlines', 'i1_owner'] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

/**
 * One outbox row's state. Re-claimable by a later run: queued, preview, failed (fewer than 3 attempts).
 * Never retried on their own: sending (a crash mid-send) and unknown (a timeout: it may have left).
 */
export type OutboxStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'unknown' | 'skipped_optout' | 'skipped_max' | 'preview';

export interface OutMail {
  to: string;
  subject: string;
  text: string;
  /** Display name of the sender (the company's legal name); 'Mosaid' when absent. */
  fromName?: string;
  /** Where a reply goes (the company's own address); the sender address when absent. */
  replyTo?: string;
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
