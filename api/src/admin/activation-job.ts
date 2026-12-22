// The activation reminder job, a small loop inside the admin program (1380; Fable plan §5, Ali's rule "reminders at 48 h and
// 24 h before expiry, a new link each time"). Every 15 minutes it asks the database what is due (staff.activation_job_due):
//   r1       48 h before the link ends, r2 24 h before: the old link is revoked, a NEW link of the same chain with the SAME
//            end is made (the 7-day deadline is never stretched) and its sealed token goes to the outbox. A job that was
//            down makes only the later one. A reminder for a link whose first mail never left is not made.
//   expired  once, after the end, the "expired" mail (no link) goes to the outbox.
// The job never sends: the admin program has no outbound network. The customer API's sender mails the outbox rows
// (auth/activation-sender.ts) and records the result on the link.
// Rules: never at night (21:00-08:00 Casablanca: due things wait for the morning, their windows are wider than that),
// never for a seat that is activated, re-sent by hand or answered by a sheet (the database decides), never twice (a unique
// index per chain and kind; the expired mail is claimed in the same transaction as its outbox row), never for a
// test-named company. A mail that fails is not retried by the job (no double mail).
// The three database functions need no staff session (as staff.begin_login): they only list what is due and make the
// replacement link of a reminder from a hash and a sealed token given here. Anyone holding the erp_admin database login
// can call them (documented risk): they cannot read a token (sealed) and are bounded by the unique indexes.
import type { KeyObject } from 'node:crypto';
import { moroccoFormat } from '@erp/contract';
import type { DbPool } from '../db.js';
import { isTestCompanyName } from '../lead-alert.js';
import { mintSealedToken } from './activation.js';
import { staffTx } from './tx.js';

export interface ActivationJobDeps {
  pool: DbPool;
  /** The outbox public key; null = the link mode is off, nothing is done. */
  sealKey: KeyObject | null;
  now?: () => Date;
  /** Short codes only: never an address, a name or a token. */
  log?: { warn: (o: object, msg: string) => void; info: (o: object, msg: string) => void };
}

export interface JobReport {
  /** Quiet hours: nothing was looked at. */
  quiet: boolean;
  /** Reminder links made (and written to the outbox). */
  reminders: number;
  /** "Expired" mails written to the outbox. */
  expired: number;
  failed: number;
}

const moroccoHour = moroccoFormat('en-GB', { hour: '2-digit', hour12: false });

/** 08:00 to 20:59 in Africa/Casablanca. */
export function inSendingHours(now: Date): boolean {
  const h = Number(moroccoHour(now));
  return h >= 8 && h < 21;
}

interface DueRow {
  link_id: string;
  kind: 'r1' | 'r2' | 'expired';
  company_name: string;
}

export async function runActivationJob(deps: ActivationJobDeps): Promise<JobReport> {
  const now = (deps.now ?? (() => new Date()))();
  const report: JobReport = { quiet: false, reminders: 0, expired: 0, failed: 0 };
  if (!deps.sealKey) return report;
  if (!inSendingHours(now)) return { ...report, quiet: true };
  const due = await staffTx(deps.pool, (c) => c.query<DueRow>('SELECT link_id, kind, company_name FROM staff.activation_job_due()'));
  for (const d of due) {
    if (isTestCompanyName(d.company_name)) continue;
    try {
      if (d.kind === 'expired') {
        const made = await staffTx(deps.pool, (c) => c.query<{ link_id: string }>('SELECT link_id FROM staff.activation_job_expired($1)', [d.link_id]));
        if (made[0]) report.expired++;
        continue;
      }
      const minted = mintSealedToken(deps.sealKey);
      const made = await staffTx(deps.pool, (c) =>
        c.query<{ link_id: string }>('SELECT link_id FROM staff.activation_job_remind($1, $2, $3, $4)', [d.link_id, d.kind, minted.hash, minted.sealed]),
      );
      if (made[0]) report.reminders++;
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
