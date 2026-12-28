// The billing e-mails job (1455): trial ends in 7 days / in 1 day / reached read-only, renewal reminders (10 and 3 days
// before paid_until), payment overdue (3 days after), the last warning before read-only (the end of the 10 days of grace).
// One run per day (deploy/systemd/mosaid-billing-mails.timer): the due list comes from the database
// (app.billing_mail_due, migration 1455: test companies, wrong plan state and
// owners without a verified e-mail are left out THERE), then for every row: claim its log row FIRST (the database checks
// the company again and refuses a row already sent, claimed or unknown), send, close the row. So a second run on the same
// day, or a crash between the claim and the answer, can never send an e-mail twice.
//   - dry run, or no provider: nothing is claimed or sent; the rows are counted ("preview").
//   - no Brevo template id for the row's template and language: skipped, nothing claimed (it goes out once the id is added,
//     for as long as the row is still due).
//   - a refused send (mail_send_status:<n>) -> failed, tried again by a later run (3 attempts in all); no answer -> unknown,
//     never tried again (it may have left).
// Amounts are TTC (VAT 20 %) as the main figure, HT and VAT next to it, all taken from the database (the e-mail never
// computes money). Dates are dd/mm/yyyy, digits Western in French and Arabic alike. Nothing is logged but counts and codes.
import type { Db } from '../../../db/src/db.js';
import type { MailLang, TemplateMailer } from './template-send.js';

export const BILLING_KINDS = ['trial_7d', 'trial_1d', 'trial_readonly', 'trial_lock_7d', 'trial_off_1d', 'trial_off', 'renewal_10', 'renewal_3', 'overdue_3', 'grace_end'] as const;
export type BillingKind = (typeof BILLING_KINDS)[number];

/** The Brevo template (file name without .html) of each kind. */
export const BILLING_TEMPLATE: Record<BillingKind, string> = {
  trial_7d: 'trial-ends-7d',
  trial_1d: 'trial-ends-1d',
  trial_readonly: 'trial-readonly',
  // 1457: not sent by this job's mailer: queued as a lifecycle event (n8n picks this template), see lifecycleOn
  trial_lock_7d: 'trial-lock-7d',
  // 1632: the trials that lock at their end (no read-only days): the last full day, then the day it is locked
  trial_off_1d: 'trial-off-1d',
  trial_off: 'trial-off',
  renewal_10: 'renewal-reminder',
  renewal_3: 'renewal-reminder',
  overdue_3: 'payment-overdue',
  grace_end: 'payment-overdue',
};

/** One row of app.billing_mail_due (dates as yyyy-mm-dd text, amounts in centimes). */
export interface DueRow {
  company_id: string;
  kind: BillingKind;
  anchor: string;
  company_name: string;
  owner_name: string;
  owner_email: string;
  lang: string;
  plan_label: string | null;
  trial_ends_on: string | null;
  paid_until: string | null;
  grace_until: string | null;
  ht_centimes: string | number | null;
  vat_centimes: string | number | null;
  ttc_centimes: string | number | null;
  payment_ref: string | null;
  rib: string | null;
  holder: string | null;
  bank: string | null;
  /** Review C of #646: the period the amount is for (a legacy transfer row: 'semiannual', the amount staff can record). */
  period?: string | null;
  /** The company is still on an old monthly choice: the two available transfer periods; the amount is the semester, the yearly_* the year. */
  monthly_closed?: boolean | null;
  yearly_ht_centimes?: string | number | null;
  yearly_vat_centimes?: string | number | null;
  yearly_ttc_centimes?: string | number | null;
}

/**
 * Review C of #646: the sentence of a company still on an old monthly choice. Monthly payment has ended; the next payment is
 * semiannual or yearly, both amounts TTC from the database (the figures staff can record). Western digits in both languages.
 */
export function monthlyEndedText(lang: string, semesterTtc: number, yearTtc: number): string {
  return lang === 'ar'
    ? `دفعتكم القادمة نصف سنوية (${madText(semesterTtc)} شاملة للضريبة) أو سنوية (${madText(yearTtc)} شاملة للضريبة)، عن طريق تحويل بنكي.`
    : `Votre prochain règlement est semestriel (${madText(semesterTtc)} TTC) ou annuel (${madText(yearTtc)} TTC), par virement bancaire.`;
}

export interface BillingSummary {
  day: string;
  live: boolean;
  due: number;
  sent: number;
  /** Dry run or no provider: would have been sent. */
  preview: number;
  failed: number;
  unknown: number;
  /** No Brevo template id for it: nothing claimed. */
  noTemplate: number;
  /** Not claimed: the database checked again and it was no longer due (switch off, paid in between, already taken). */
  skipped: number;
  byKind: Partial<Record<BillingKind, number>>;
  /** Rows claimed more than a day ago and never closed (a crash between the claim and the answer): an operator should look. */
  stuck: number;
}

export interface BillingDeps {
  /** A connection that may SET ROLE app_mailer (the migration login, or the mailer login). */
  db: Db;
  mailer: TemplateMailer;
  /** 1457: the lifecycle sender is configured (N8N_LIFECYCLE_URL + key). Without it a trial_lock_7d row is not claimed (counted noTemplate); it is due only on days 23 and 24 of the read-only window, so if it is still off on both days that e-mail is skipped for good. */
  lifecycleOn?: boolean;
  /** A run for another day (preview only: refused unless dryRun). Default: today, from the database. */
  day?: string;
}

async function call<T>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec('BEGIN');
  try {
    await db.exec('SET LOCAL ROLE app_mailer');
    const rows = await db.query<T>(sql, params);
    await db.exec('COMMIT');
    return rows;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

const num = (v: string | number | null): number => Number(v ?? 0);

/** 'yyyy-mm-dd' -> 'dd/mm/yyyy'. */
export const frDay = (iso: string): string => iso.split('-').reverse().join('/');

/** yyyy-mm-dd plus n days, in UTC (no time zone can move a calendar day). */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + n)).toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). */
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** 176400 -> '1 764,00 MAD' (non-breaking spaces, Western digits). */
export function madText(centimes: number): string {
  const abs = Math.abs(centimes);
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${centimes < 0 ? '-' : ''}${whole},${String(abs % 100).padStart(2, '0')} MAD`;
}

/** A 24-digit RIB in groups of 3 / 3 / 16 / 2. Anything else is shown as it is. */
export function ribText(rib: string): string {
  return /^[0-9]{24}$/.test(rib) ? `${rib.slice(0, 3)} ${rib.slice(3, 6)} ${rib.slice(6, 22)} ${rib.slice(22)}` : rib;
}

/** The params of the row's template. The amounts come from the database (TTC first); RIB and bank only when set. */
export function billingParams(row: DueRow, day: string): Record<string, string | number> {
  const base: Record<string, string | number> = { NOM: row.owner_name, ENTREPRISE: row.company_name };
  const tend = row.trial_ends_on ?? row.anchor;
  switch (row.kind) {
    case 'trial_7d':
      return { ...base, LAST_FULL_DAY: frDay(addDays(tend, -1)), READONLY_FROM: frDay(tend) };
    case 'trial_1d':
      return { ...base, READONLY_FROM: frDay(tend) };
    case 'trial_off_1d':
    case 'trial_off':
      return { ...base, LOCK_DATE: frDay(tend) };
    case 'trial_readonly':
    case 'trial_lock_7d':
      return { ...base, READONLY_LAST_DAY: frDay(addDays(tend, 29)), LOCK_DATE: frDay(addDays(tend, 30)) };
    default: {
      const money: Record<string, string | number> = {
        PLAN: row.plan_label ?? '',
        PAID_UNTIL: frDay(row.paid_until ?? row.anchor),
        MONTANT_TTC: madText(num(row.ttc_centimes)),
        MONTANT_HT: madText(num(row.ht_centimes)),
        MONTANT_TVA: madText(num(row.vat_centimes)),
        PAYMENT_REF: row.payment_ref ?? '',
        BENEFICIAIRE: row.holder ?? 'RISMA Technologies SASU',
        ...(row.rib ? { RIB: ribText(row.rib) } : {}),
        ...(row.rib && row.bank ? { BANQUE: row.bank } : {}),
        // review C: an old monthly row is never asked for its monthly amount: MONTANT_* above is the semester of its tier, the
        // year beside it, and the sentence that says monthly payment has ended (the templates show FORMULE when they have it)
        ...(row.monthly_closed === true
          ? {
              PERIODE: row.lang === 'ar' ? 'نصف سنوية (6 أشهر)' : 'Semestrielle (6 mois)',
              MONTANT_ANNUEL_TTC: madText(num(row.yearly_ttc_centimes ?? null)),
              MONTANT_ANNUEL_HT: madText(num(row.yearly_ht_centimes ?? null)),
              MONTANT_ANNUEL_TVA: madText(num(row.yearly_vat_centimes ?? null)),
              FORMULE: monthlyEndedText(row.lang, num(row.ttc_centimes), num(row.yearly_ttc_centimes ?? null)),
            }
          : {}),
      };
      if (row.kind === 'renewal_10' || row.kind === 'renewal_3') {
        return { ...base, ...money, DAYS_LEFT: Math.max(0, daysBetween(day, row.paid_until ?? row.anchor)) };
      }
      return { ...base, ...money, GRACE_END: frDay(row.grace_until ?? row.anchor) };
    }
  }
}

export async function runBillingMails(deps: BillingDeps, opts: { dryRun: boolean }): Promise<BillingSummary> {
  const { db, mailer } = deps;
  if (deps.day !== undefined && !opts.dryRun) throw new Error('invalid_input');
  if (deps.day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(deps.day)) throw new Error('invalid_input');
  const today = (await call<{ iso: string }>(db, 'SELECT iso FROM app.mail_day(now())'))[0]!.iso;
  const day = deps.day ?? today;
  const live = mailer.live && !opts.dryRun;
  const s: BillingSummary = { day, live, due: 0, sent: 0, preview: 0, failed: 0, unknown: 0, noTemplate: 0, skipped: 0, byKind: {}, stuck: 0 };
  s.stuck = Number((await call<{ n: string }>(db, 'SELECT app.billing_mail_stuck() AS n'))[0]?.n ?? 0);
  const rows = await call<DueRow>(db, `SELECT company_id, kind, anchor::text AS anchor, company_name, owner_name, owner_email, lang, plan_label,
            trial_ends_on::text AS trial_ends_on, paid_until::text AS paid_until, grace_until::text AS grace_until,
            ht_centimes, vat_centimes, ttc_centimes, payment_ref, rib, holder, bank,
            period, monthly_closed, yearly_ht_centimes, yearly_vat_centimes, yearly_ttc_centimes
       FROM app.billing_mail_due($1::date)`, [day]);
  for (const row of rows) {
    s.due += 1;
    s.byKind[row.kind] = (s.byKind[row.kind] ?? 0) + 1;
    const lang: MailLang = row.lang === 'ar' ? 'ar' : 'fr';
    const template = BILLING_TEMPLATE[row.kind];
    // trial_lock_7d leaves through the lifecycle outbox (n8n), not through this job's mailer
    const viaOutbox = row.kind === 'trial_lock_7d';
    if (viaOutbox ? opts.dryRun : !live) {
      s.preview += 1;
      continue;
    }
    if (viaOutbox ? deps.lifecycleOn !== true : !mailer.hasTemplate(template, lang)) {
      s.noTemplate += 1;
      continue;
    }
    const claimed = (await call<{ ok: boolean }>(db, 'SELECT app.billing_mail_claim($1, $2, $3::date, $4::date) AS ok', [row.company_id, row.kind, row.anchor, day]))[0]?.ok === true;
    if (!claimed) {
      s.skipped += 1;
      continue;
    }
    let state: 'sent' | 'failed' | 'unknown' = 'sent';
    let error: string | null = null;
    if (viaOutbox) {
      // a database error here queued nothing: 'failed' (tried again by a later run), never 'unknown'
      try {
        const q = await call<{ ok: boolean }>(db, 'SELECT app.lifecycle_enqueue_billing($1, $2, $3::date, $4::jsonb) AS ok', [row.company_id, row.kind, row.anchor, JSON.stringify(billingParams(row, day))]);
        if (q[0]?.ok !== true) {
          state = 'failed';
          error = 'not_queued';
        }
      } catch {
        state = 'failed';
        error = 'enqueue_failed';
      }
    } else {
      try {
        const r = await mailer.send({ to: row.owner_email, name: row.owner_name, template, lang, params: billingParams(row, day) });
        if (r === 'no_template') {
          state = 'failed';
          error = 'no_template';
        }
      } catch (err) {
        const m = err instanceof Error ? err.message : '';
        if (/^mail_send_status:\d{3}$/.test(m)) {
          state = 'failed';
          error = m;
        } else {
          state = 'unknown';
          error = m === 'mail_send_unknown' ? m : 'send_failed';
        }
      }
    }
    await call(db, 'SELECT app.billing_mail_finish($1, $2, $3::date, $4, $5)', [row.company_id, row.kind, row.anchor, state, error]);
    s[state] += 1;
  }
  return s;
}
