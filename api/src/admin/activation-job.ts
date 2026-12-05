// The activation reminder job, a small loop inside the admin program (1380; Fable plan §5, Ali's rule "reminders at 48 h and
// 24 h before expiry, a new link each time"). Every 15 minutes it asks the database what is due (staff.activation_job_due):
//   r1       48 h before the link ends, r2 24 h before: the old link is revoked, a NEW link of the same chain with the SAME
//            end is made (the 7-day deadline is never stretched), the reminder mail carries it. A job that was down sends
//            only the later one. A reminder for a link whose first mail never left is not sent (it stays "non envoyé").
//   expired  once, after the end, the "expired" mail (no link); Ali re-sends with one click.
// Rules: never at night (21:00-08:00 Casablanca: due things wait for the morning, their windows are wider than that),
// never for a seat that is activated, re-sent by hand or answered by a sheet (the database decides), never twice (a unique
// index per chain and kind; the expired mail is claimed before it is sent), never for a test-named company. A mail that
// fails is not retried (no double mail); the link shows "non envoyé" and the screen offers "Renvoyer le lien".
// The four database functions need no staff session (as staff.begin_login): they only list what is due and make the
// replacement link of a reminder from a hash given here; the token stays in the mail.
import type { DbPool } from '../db.js';
import { isTestCompanyName } from '../lead-alert.js';
import { deliverLink, mintToken, sendMail } from './activation.js';
import type { ActivationMailer } from './activation-mail.js';
import { staffTx } from './tx.js';

export interface ActivationJobDeps {
  pool: DbPool;
  mailer: ActivationMailer;
  appUrl: string;
  now?: () => Date;
  /** Short codes only: never an address, a name or a token. */
  log?: { warn: (o: object, msg: string) => void; info: (o: object, msg: string) => void };
}

export interface JobReport {
  /** Quiet hours: nothing was looked at. */
  quiet: boolean;
  reminders: number;
  expired: number;
  failed: number;
}

/** 08:00 to 20:59 in Africa/Casablanca. */
export function inSendingHours(now: Date): boolean {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Africa/Casablanca' }).format(now));
  return h >= 8 && h < 21;
}

interface DueRow {
  link_id: string;
  kind: 'r1' | 'r2' | 'expired';
  company_name: string;
  person_name: string;
  email: string;
  lang: string;
  expires_at: Date | string;
}

export async function runActivationJob(deps: ActivationJobDeps): Promise<JobReport> {
  const now = (deps.now ?? (() => new Date()))();
  const report: JobReport = { quiet: false, reminders: 0, expired: 0, failed: 0 };
  if (!deps.mailer.live) return report;
  if (!inSendingHours(now)) return { ...report, quiet: true };
  const due = await staffTx(deps.pool, (c) => c.query<DueRow>('SELECT * FROM staff.activation_job_due()'));
  for (const d of due) {
    if (isTestCompanyName(d.company_name)) continue;
    try {
      if (d.kind === 'expired') {
        const claimed = await staffTx(deps.pool, (c) =>
          c.query<{ company_name: string; person_name: string; email: string; lang: string }>('SELECT * FROM staff.activation_job_expired($1)', [d.link_id]),
        );
        const w = claimed[0];
        if (!w) continue;
        const r = await sendMail(deps.mailer, { kind: 'expired', to: w.email, name: w.person_name, company: w.company_name, lang: w.lang === 'ar' ? 'ar' : 'fr' });
        if (r.sent) report.expired++;
        else {
          report.failed++;
          deps.log?.warn({ code: r.error, kind: 'expired' }, 'activation_job_send_failed');
        }
        continue;
      }
      const minted = mintToken();
      const made = await staffTx(deps.pool, (c) =>
        c.query<{ link_id: string; company_name: string; person_name: string; email: string; lang: string; expires_at: Date | string }>(
          'SELECT * FROM staff.activation_job_remind($1, $2, $3)',
          [d.link_id, d.kind, minted.hash],
        ),
      );
      const w = made[0];
      if (!w) continue;
      const r = await deliverLink(
        deps,
        { linkId: w.link_id, userId: '', email: w.email, name: w.person_name, company: w.company_name, lang: w.lang === 'ar' ? 'ar' : 'fr', expiresAt: new Date(w.expires_at).toISOString() },
        w.company_name,
        minted.token,
        'reminder',
      );
      if (r.sent) report.reminders++;
      else {
        report.failed++;
        deps.log?.warn({ code: r.error, kind: d.kind }, 'activation_job_send_failed');
      }
    } catch (err) {
      report.failed++;
      deps.log?.warn({ errCode: typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'unknown' }, 'activation_job_failed');
    }
  }
  if (report.reminders + report.expired + report.failed > 0) deps.log?.info({ ...report }, 'activation_job');
  return report;
}

/** Every 15 minutes (the first run a minute after the start). Returns the stop function. */
export function startActivationJob(deps: ActivationJobDeps, everyMs = 15 * 60_000): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    runActivationJob(deps)
      .catch((err: unknown) => deps.log?.warn({ errCode: typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'unknown' }, 'activation_job_failed'))
      .finally(() => {
        running = false;
      });
  };
  const first = setTimeout(tick, 60_000);
  const timer = setInterval(tick, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
