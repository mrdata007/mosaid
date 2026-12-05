// The activation link, admin side (1380): make the token, build the address, send the mail and record the outcome.
// The token is 32 random bytes (base64url) made HERE; only its SHA-256 goes to the database (staff.create_company_once,
// staff.resend_activation_once, staff.activation_job_remind); it exists in the mail and nowhere else: not in an answer,
// a journal row, a log line or the database. The address is `<WEB_APP_URL>/activer#t=<token>`: after the `#`, so no
// server log ever sees it, and the page consumes nothing on load (mail scanners pre-open links).
// A send that fails never fails the business action: the company / the new link exists, its status says "non envoyé"
// (staff.activation_job_sent records a short code, never the address or a text) and the screen offers "Renvoyer le lien".
import { newToken, sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import type { ActivationRecipient } from './onboarding-port.js';
import type { ActivationMail, ActivationMailKind, ActivationMailer } from './activation-mail.js';
import { staffTx } from './tx.js';

export interface MintedToken {
  token: string;
  hash: string;
}

export function mintToken(): MintedToken {
  const token = newToken();
  return { token, hash: sha256hex(token) };
}

export const activationUrl = (appUrl: string, token: string): string => `${appUrl.replace(/\/+$/, '')}/activer#t=${token}`;

/** "k***@exemple.ma": where it went, never the whole address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/** The short code kept for a failed send: the provider's status or "unknown", never a body or an address. */
export function sendErrorCode(err: unknown): string {
  const m = err instanceof Error ? err.message : '';
  if (/^mail_send_status:\d{3}$/.test(m)) return m;
  if (m === 'mail_send_unknown' || m === 'mail_no_sender' || m === 'mail_off') return m;
  return 'send_failed';
}

export interface Delivery {
  sent: boolean;
  /** The short code of a failed send. */
  error: string | null;
}

/** Send one mail of the activation flow; true = the provider took it. Never throws. */
export async function sendMail(mailer: ActivationMailer, m: ActivationMail): Promise<Delivery> {
  try {
    await mailer.send(m);
    return { sent: true, error: null };
  } catch (err) {
    return { sent: false, error: sendErrorCode(err) };
  }
}

/** Record the outcome of the send of link `linkId` (a link of the last 30 minutes with no outcome yet; the database checks). */
export async function recordOutcome(pool: DbPool, linkId: string, d: Delivery): Promise<void> {
  try {
    await staffTx(pool, (c) => c.query('SELECT staff.activation_job_sent($1, $2)', [linkId, d.sent ? null : (d.error ?? 'send_failed')]));
  } catch {
    // the mail's own fate is what the caller reports; a failed note changes nothing
  }
}

export interface LinkMailDeps {
  pool: DbPool;
  mailer: ActivationMailer;
  appUrl: string;
}

/** The mail of a link just made (first or re-sent), then its outcome in the database. */
export async function deliverLink(deps: LinkMailDeps, who: ActivationRecipient, company: string, token: string, kind: ActivationMailKind = 'link'): Promise<Delivery> {
  const mail: ActivationMail = {
    kind,
    to: who.email,
    name: who.name,
    company,
    lang: who.lang,
    url: activationUrl(deps.appUrl, token),
    expiresAt: new Date(who.expiresAt),
  };
  const d = await sendMail(deps.mailer, mail);
  await recordOutcome(deps.pool, who.linkId, d);
  return d;
}
