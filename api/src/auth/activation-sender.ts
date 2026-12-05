// The sender of the activation outbox, in the CUSTOMER API (1380; lead decision on #382). The admin program has no outbound
// network: it seals each link's token under a public key and writes one outbox row (migration 1380, item 9). This loop, the
// only holder of the private key and the only one with a route to the mail provider, sends the mails and records the result
// on the link, where the admin screens read "Envoyé / Non envoyé".
//   claim  (auth.activation_outbox_claim, app_auth): what is due, never a link that is no longer live, a claim left over
//          from a crash is closed as "unknown" (it may have left: NEVER sent twice).
//   open   the sealed token (activation-seal.ts), checked against the link's stored SHA-256: a row swapped for another
//          link's, or sealed for another key, is refused ("seal_mismatch" / "seal_failed"), never mailed.
//   send   activation-mail.ts (a Brevo template or the plain-text fallback), the API's own RECOVERY_EMAIL_* settings.
//   done   (auth.activation_outbox_done): sent_at on the link and the sealed token erased from the row; a provider refusal is
//          retried by the database (3 tries, 5 and 10 minutes), anything else is a short code on the link ("non envoyé").
// Nothing here logs a token, an address or a name: only counts and short codes.
import type { KeyObject } from 'node:crypto';
import { activationUrl } from '../admin/activation.js';
import type { DbConn, DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { sha256hex } from './session.js';
import { openToken } from './activation-seal.js';
import { httpActivationMailer, type ActivationMail, type ActivationMailer } from './activation-mail.js';
import type { ProviderConfig } from './recovery-http.js';

export interface ActivationSenderDeps {
  pool: DbPool;
  key: KeyObject;
  /** The e-mail provider (RECOVERY_EMAIL_* with MAIL_TEMPLATE_IDS). */
  provider: ProviderConfig;
  replyTo?: string;
  /** The customer app's address (the first of WEB_ORIGINS). */
  appUrl: string;
  /** Tests pass a recorder; default: Brevo over HTTPS. */
  mailer?: ActivationMailer;
  log?: { warn: (o: object, msg: string) => void; info: (o: object, msg: string) => void };
}

export interface SenderReport {
  sent: number;
  failed: number;
  /** Answered "retry later" (a provider refusal, the database retries it). */
  retried: number;
}

interface Claimed {
  outbox_id: string;
  kind: 'link' | 'reminder' | 'expired';
  link_id: string;
  token_hash: string;
  sealed_token: string | null;
  email: string;
  person_name: string;
  company_name: string;
  lang: string;
  expires_at: Date | string;
}

function authTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return fn(conn);
  });
}

/** The short code kept for a failed send: the provider's status or "unknown", never a body or an address. */
export function sendErrorCode(err: unknown): string {
  const m = err instanceof Error ? err.message : '';
  if (/^mail_send_status:\d{3}$/.test(m)) return m;
  if (m === 'mail_send_unknown' || m === 'mail_no_sender' || m === 'mail_off') return m;
  return 'send_failed';
}

/** One pass: claim, open, send, answer. Never throws for a single row. */
export async function runActivationSender(deps: ActivationSenderDeps): Promise<SenderReport> {
  const mailer = deps.mailer ?? httpActivationMailer({ provider: deps.provider, ...(deps.replyTo ? { replyTo: deps.replyTo } : {}) });
  const report: SenderReport = { sent: 0, failed: 0, retried: 0 };
  if (!mailer.live) return report;
  const rows = await authTx(deps.pool, (c) => c.query<Claimed>('SELECT * FROM auth.activation_outbox_claim($1)', [20]));
  for (const row of rows) {
    let error: string | null = null;
    try {
      let url: string | undefined;
      if (row.kind !== 'expired') {
        const token = row.sealed_token === null ? null : openToken(deps.key, row.sealed_token);
        if (token === null) error = 'seal_failed';
        else if (sha256hex(token) !== row.token_hash) error = 'seal_mismatch';
        else url = activationUrl(deps.appUrl, token);
      }
      if (error === null) {
        const mail: ActivationMail = {
          kind: row.kind,
          to: row.email,
          name: row.person_name,
          company: row.company_name,
          lang: row.lang === 'ar' ? 'ar' : 'fr',
          ...(url !== undefined ? { url, expiresAt: new Date(row.expires_at) } : {}),
        };
        try {
          await mailer.send(mail);
        } catch (err) {
          error = sendErrorCode(err);
        }
      }
    } catch {
      error = 'send_failed';
    }
    try {
      const done = await authTx(deps.pool, (c) =>
        c.query<{ r: string }>('SELECT auth.activation_outbox_done($1, $2) AS r', [row.outbox_id, error]),
      );
      const r = done[0]?.r;
      if (r === 'sent') report.sent++;
      else if (r === 'retry') report.retried++;
      else if (r === 'failed') {
        report.failed++;
        deps.log?.warn({ code: error, kind: row.kind }, 'activation_send_failed');
      }
    } catch (err) {
      deps.log?.warn({ errCode: typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'unknown' }, 'activation_outbox_done_failed');
    }
  }
  return report;
}

/** Every 10 seconds (a mail leaves within seconds of "Créer le compte"). Returns the stop function. */
export function startActivationSender(deps: ActivationSenderDeps, everyMs = 10_000): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runActivationSender(deps)
      .catch((err: unknown) =>
        deps.log?.warn({ errCode: typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'unknown' }, 'activation_sender_failed'),
      )
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
