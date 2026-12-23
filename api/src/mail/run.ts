// The send-notifications job (design docs/superpowers/specs/2026-11-20-email-notifications-design.md §5).
// One run: today's Casablanca day (from the database) -> the kinds due -> for every company whose master
// switch is on, every due e-mail: claim its outbox row FIRST, then send, then close the row.
//   - Not live (no provider, no unsubscribe secret / public URL, or --dry-run): rows become 'preview',
//     nothing is sent, nothing else moves (the M1 cursor stays).
//   - Daily cap reached: the row becomes 'queued'. Weekly / monthly kinds catch up on the next days of
//     the same period (only the queued ones).
//   - A refused send ('mail_send_status:<n>') -> failed (retried by a later run, 3 attempts in all); no
//     answer ('mail_send_unknown' or anything else) -> unknown (never retried: it may have left).
//   - One company's error never stops the next one.
// All I/O goes through `db` (as app_mailer) and `mailer`: no address, name or text is ever logged; the
// summary holds counts only.
import type { Db } from '../../../db/src/db.js';
import type { FileStore } from '../files/store.js';
import { readLetterhead } from '../pdf/letterhead-load.js';
import { buildCollectionAttachments, type CollectionPdfSource } from '../collection/attachments.js';
import { MAIL_UNSUB_ROUTE } from '../public/mail-unsubscribe.js';
import { c1Template, collectionTemplate, m1Template } from './template-params.js';
import { casaDayFromIso, dueKinds, isoWeekKey, monthKey } from './schedule.js';
import {
  normalizeMailLang,
  renderC1,
  renderC2,
  renderC3,
  renderCollectionReminder,
  renderI1,
  renderInstrumentDue,
  renderM1,
  renderM2,
  type I1Input,
  type InstrumentDueItem,
  type MailLang,
  type Rendered,
} from './templates.js';
import { MAIL_KINDS, type CasaDay, type MailKind, type Mailer } from './types.js';
import { MIN_SECRET_LENGTH, unsubscribeUrl, type UnsubTarget } from './unsub.js';

export interface RunDeps {
  db: Db;
  mailer: Mailer;
  /** Public origin of the API, for the unsubscribe links (MAIL_PUBLIC_URL). */
  publicUrl: string;
  /** MAIL_UNSUBSCRIBE_SECRET. */
  secret: string;
  /** Public origin of the web app (WEB_APP_URL), for the link in the cheque / LCN reminders. No link line when empty. */
  appUrl?: string;
  /** 1605: where the company's letterhead picture is, for an attached invoice PDF. None: the plain page. */
  files?: FileStore | null;
  /** The run's moment (tests); default now. */
  at?: Date;
  /** A company's run stopped: its id (a uuid, not personal data) and an error code only (QA 5). */
  onError?: (companyId: string, code: string) => void;
}

/** A short code for a failure: the database's error code word, the SQLSTATE, or 'error'. Never a message text. */
export function errorCode(err: unknown): string {
  const e = err as { message?: unknown; code?: unknown };
  if (typeof e.message === 'string' && /^[a-z_]{1,40}$/.test(e.message)) return e.message;
  if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return `sqlstate_${e.code}`;
  return 'error';
}

export interface RunSummary {
  day: string;
  kinds: MailKind[];
  live: boolean;
  companies: number;
  sent: number;
  preview: number;
  failed: number;
  unknown: number;
  capped: number;
  /** Not sent on purpose: already done this period, max reminders reached, opted out at the last second. */
  skipped: number;
  /** Companies whose run stopped on an error (the others went on). */
  errors: number;
}

interface CompanyRow {
  company_id: string;
  legal_name: string;
  reply_to: string | null;
  daily_cap: number;
  c1_on: boolean;
  c2_on: boolean;
  c3_on: boolean;
  i1_on: boolean;
  m1_on: boolean;
  m2_on: boolean;
}

/** One statement in its own transaction, as the job's role. */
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

/** null = no switch in mail_companies: the kind's own function reads its setting (instruments_on) and returns nothing when off. */
const SWITCH: Record<MailKind, keyof CompanyRow | null> = {
  c1_reminder: 'c1_on',
  c2_quote: 'c2_on',
  c3_statement: 'c3_on',
  m1_new: 'm1_on',
  m2_deadlines: 'm2_on',
  instrument_due: null,
  i1_owner: 'i1_on',
};

/** Weekly / monthly kinds that, outside their day, still send what the cap held back in their period. */
function catchUpKinds(day: CasaDay): Set<MailKind> {
  const s = new Set<MailKind>();
  if (day.weekday !== 1) ['c1_reminder', 'c2_quote', 'm2_deadlines'].forEach((k) => s.add(k as MailKind));
  if (day.dom !== 1) s.add('c3_statement');
  return s;
}

export async function runNotifications(deps: RunDeps, opts: { dryRun: boolean }): Promise<RunSummary> {
  const { db } = deps;
  const at = deps.at ?? new Date();
  const d = (await call<{ iso: string }>(db, 'SELECT iso FROM app.mail_day($1::timestamptz)', [at.toISOString()]))[0]!;
  const day = casaDayFromIso(d.iso);
  const kinds = dueKinds(day);
  const live = deps.mailer.live && !opts.dryRun && deps.secret.length >= MIN_SECRET_LENGTH && /^https?:\/\//.test(deps.publicUrl);
  const s: RunSummary = { day: day.iso, kinds, live, companies: 0, sent: 0, preview: 0, failed: 0, unknown: 0, capped: 0, skipped: 0, errors: 0 };
  const companies = await call<CompanyRow>(db, 'SELECT * FROM app.mail_companies()');
  for (const co of companies) {
    s.companies += 1;
    try {
      await runCompany(deps, co, day, at, live, s);
    } catch (err) {
      s.errors += 1;
      deps.onError?.(co.company_id, errorCode(err));
    }
  }
  await runCollectionAuto(deps, day, at, live, s);
  if (!opts.dryRun) await call(db, 'SELECT app.mail_purge(false)');
  return s;
}

interface CollectionDueRow {
  company_id: string;
  legal_name: string;
  reply_to: string | null;
  daily_cap: number;
  attach_pdf: boolean;
  customer_id: string;
  customer_name: string;
  address: string;
  preferred_language: string | null;
  total_open_centimes: string;
  invoices: {
    invoiceId: string;
    number: string;
    invoiceDate: string;
    dueDate: string;
    openCentimes: number;
    daysLate: number;
    stepDays: number;
    kind: 'invoice' | 'opening';
  }[];
}

interface AutoClaimResult {
  outboxId: string;
  language: MailLang;
  totalOpenCentimes: number;
  invoices: CollectionDueRow['invoices'];
}

/** W5-3e: automatic debt-collection reminders (enabled + mode='auto_email'), sharing mail_settings daily_cap. */
export async function runCollectionAuto(
  deps: RunDeps,
  day: CasaDay,
  at: Date,
  live: boolean,
  s: RunSummary,
): Promise<void> {
  const { db } = deps;
  const dueRows = await call<CollectionDueRow>(
    db,
    `SELECT company_id::text, legal_name, reply_to, daily_cap, attach_pdf,
            customer_id::text, customer_name, address, preferred_language,
            total_open_centimes::text, invoices
       FROM app.collection_due($1::date)`,
    [day.iso],
  );
  if (dueRows.length === 0) return;

  const sentByCompany = new Map<string, number>();
  for (const row of dueRows) {
    try {
      let sentToday = sentByCompany.get(row.company_id);
      if (sentToday === undefined) {
        sentToday = Number(
          (await call<{ v: number }>(db, 'SELECT app.mail_sent_today($1::uuid, $2::date) AS v', [row.company_id, day.iso]))[0]!.v,
        );
        sentByCompany.set(row.company_id, sentToday);
      }

      const invoiceIds = row.invoices.map((i) => i.invoiceId);
      if (invoiceIds.length === 0) continue;

      if (!live) {
        const claimed = (
          await call<{ v: AutoClaimResult | null }>(
            db,
            'SELECT app.collection_auto_claim($1::uuid, $2::uuid, $3::date, $4::uuid[], $5) AS v',
            [row.company_id, row.customer_id, day.iso, invoiceIds, 'preview'],
          )
        )[0]?.v;
        if (claimed) s.preview += 1;
        else s.skipped += 1;
        continue;
      }

      if (sentToday >= row.daily_cap) {
        const claimed = (
          await call<{ v: AutoClaimResult | null }>(
            db,
            'SELECT app.collection_auto_claim($1::uuid, $2::uuid, $3::date, $4::uuid[], $5) AS v',
            [row.company_id, row.customer_id, day.iso, invoiceIds, 'queued'],
          )
        )[0]?.v;
        if (claimed) s.capped += 1;
        else s.skipped += 1;
        continue;
      }

      const claimed = (
        await call<{ v: AutoClaimResult | null }>(
          db,
          'SELECT app.collection_auto_claim($1::uuid, $2::uuid, $3::date, $4::uuid[], $5) AS v',
          [row.company_id, row.customer_id, day.iso, invoiceIds, 'sending'],
        )
      )[0]?.v;
      if (!claimed || claimed.invoices.length === 0) {
        s.skipped += 1;
        continue;
      }

      sentToday += 1;
      sentByCompany.set(row.company_id, sentToday);

      const lang: MailLang = normalizeMailLang(claimed.language) ?? 'fr';
      const mail = renderCollectionReminder({
        companyName: row.legal_name,
        customerName: row.customer_name,
        invoices: claimed.invoices,
        language: lang,
      });

      const built = await buildCollectionAttachments({
        attachPdf: row.attach_pdf,
        customerId: row.customer_id,
        invoices: claimed.invoices,
        now: at,
        letterhead: async () =>
          deps.files
            ? readLetterhead(deps.files, (await call<{ v: Parameters<typeof readLetterhead>[1] }>(db, 'SELECT app.collection_letterhead($1::uuid) AS v', [row.company_id]))[0]?.v)
            : null,
        loadSource: async (invoiceId) => {
          const src = (
            await call<{ v: CollectionPdfSource | null }>(
              db,
              'SELECT app.collection_invoice_pdf_source($1::uuid, $2::uuid, $3::uuid) AS v',
              [row.company_id, row.customer_id, invoiceId],
            )
          )[0]?.v;
          return src ?? null;
        },
      });

      const headers: Record<string, string> = {};
      if (deps.secret.length >= MIN_SECRET_LENGTH && /^https?:\/\//.test(deps.publicUrl)) {
        const base = unsubscribeUrl(
          deps.publicUrl,
          MAIL_UNSUB_ROUTE,
          { kind: 'customer', company: row.company_id, id: row.customer_id },
          deps.secret,
        );
        const url = lang === 'ar' ? `${base}&lang=ar` : base;
        headers['List-Unsubscribe'] = `<${url}>`;
      }

      try {
        await deps.mailer.send({
          to: row.address,
          subject: mail.subject,
          text: mail.text,
          template: collectionTemplate({
            companyName: row.legal_name,
            customerName: row.customer_name,
            invoices: claimed.invoices,
            lang,
            attached: built.attachments.length > 0,
          }),
          fromName: row.legal_name,
          ...(row.reply_to ? { replyTo: row.reply_to } : {}),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...(built.attachments.length > 0 ? { attachments: built.attachments } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/^mail_send_status:\d{3}$/.test(msg)) {
          await call(
            db,
            'SELECT app.collection_auto_finish($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, $6, $7)',
            [row.company_id, claimed.outboxId, row.customer_id, lang, JSON.stringify(claimed.invoices), 'failed', msg],
          );
          s.failed += 1;
        } else {
          await call(
            db,
            'SELECT app.collection_auto_finish($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, $6, $7)',
            [row.company_id, claimed.outboxId, row.customer_id, lang, JSON.stringify(claimed.invoices), 'unknown', 'mail_send_unknown'],
          );
          s.unknown += 1;
        }
        continue;
      }

      await call(
        db,
        'SELECT app.collection_auto_finish($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, $6, $7)',
        [row.company_id, claimed.outboxId, row.customer_id, lang, JSON.stringify(claimed.invoices), 'sent', null],
      );
      s.sent += 1;
    } catch (err) {
      s.errors += 1;
      deps.onError?.(row.company_id, errorCode(err));
    }
  }
}

async function runCompany(deps: RunDeps, co: CompanyRow, day: CasaDay, at: Date, live: boolean, s: RunSummary): Promise<void> {
  const { db } = deps;
  const company = co.company_id;
  const due = new Set(dueKinds(day));
  const catchUp = catchUpKinds(day);
  let sentToday = Number((await call<{ v: number }>(db, 'SELECT app.mail_sent_today($1, $2::date) AS v', [company, day.iso]))[0]!.v);
  let capped = false;
  const link = (t: Omit<UnsubTarget, 'company'>, lang: MailLang = 'fr') => {
    const base = unsubscribeUrl(deps.publicUrl, MAIL_UNSUB_ROUTE, { ...t, company }, deps.secret);
    return lang === 'ar' ? `${base}&lang=ar` : base;
  };
  const claim = async (kind: MailKind, rkind: 'customer' | 'member', rid: string, period: string, status: string): Promise<string | null> =>
    kind === 'instrument_due'
      ? (await call<{ v: string | null }>(db, 'SELECT app.mail_instruments_claim($1, $2, $3, $4)::text AS v', [company, rid, period, status]))[0]!.v
      : (await call<{ v: string | null }>(db, 'SELECT app.mail_claim($1, $2, $3, $4, $5, $6)::text AS v', [company, kind, rkind, rid, period, status]))[0]!.v;
  const finish = (id: string, status: 'sent' | 'failed' | 'unknown', error: string | null) =>
    call(db, 'SELECT app.mail_finish($1, $2, $3)', [id, status, error]);

  /** Claim first, then send, then close the row. true = sent. */
  async function deliver(kind: MailKind, rkind: 'customer' | 'member', rid: string, period: string, to: string, render: () => Rendered, customer: boolean): Promise<boolean> {
    if (!live) {
      if (await claim(kind, rkind, rid, period, 'preview')) s.preview += 1;
      else s.skipped += 1;
      return false;
    }
    const mail = render();
    if (sentToday >= co.daily_cap) {
      if (await claim(kind, rkind, rid, period, 'queued')) {
        s.capped += 1;
        capped = true;
      }
      return false;
    }
    const id = await claim(kind, rkind, rid, period, 'sending');
    if (!id) {
      s.skipped += 1;
      return false;
    }
    sentToday += 1;
    try {
      await deps.mailer.send({ to, subject: mail.subject, text: mail.text, ...(mail.template ? { template: mail.template } : {}), ...(customer ? { fromName: co.legal_name, ...(co.reply_to ? { replyTo: co.reply_to } : {}) } : {}) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/^mail_send_status:\d{3}$/.test(msg)) {
        await finish(id, 'failed', msg);
        s.failed += 1;
      } else {
        await finish(id, 'unknown', 'mail_send_unknown');
        s.unknown += 1;
      }
      return false;
    }
    await finish(id, 'sent', null);
    s.sent += 1;
    return true;
  }

  for (const kind of MAIL_KINDS) {
    const sw = SWITCH[kind];
    if (sw !== null && !co[sw]) continue;
    const onlyQueued = !due.has(kind);
    if (onlyQueued && !catchUp.has(kind)) continue;
    let queued: Set<string> | null = null;
    if (onlyQueued) {
      const rows = await call<{ recipient_id: string; period_key: string }>(db, 'SELECT * FROM app.mail_queued($1, $2)', [company, kind]);
      if (rows.length === 0) continue;
      queued = new Set(rows.map((r) => `${r.recipient_id}|${r.period_key}`));
    }
    const wanted = (rid: string, period: string) => queued === null || queued.has(`${rid}|${period}`);

    if (kind === 'c1_reminder') {
      const period = isoWeekKey(day.iso);
      const rows = await call<{ customer_id: string; customer_name: string; address: string; level: number; invoices: { number: string; due: string; openCentimes: string; overdueDays: number }[]; preferred_language: string | null }>(
        db,
        'SELECT customer_id::text, customer_name, address, level, invoices, preferred_language FROM app.mail_c1_due($1, $2, $3::date)',
        [company, period, day.iso],
      );
      for (const r of rows) {
        if (!wanted(r.customer_id, period)) continue;
        if (r.level > 3) {
          if (await claim(kind, 'customer', r.customer_id, period, 'skipped_max')) s.skipped += 1;
          continue;
        }
        const level = r.level as 1 | 2 | 3;
        const lang = normalizeMailLang(r.preferred_language) ?? 'fr';
        await deliver(kind, 'customer', r.customer_id, period, r.address, () => {
          const input = { company: co.legal_name, customer: r.customer_name, level, invoices: r.invoices, unsubUrl: link({ kind: 'customer', id: r.customer_id }, lang), lang };
          return { ...renderC1(input), template: c1Template(input) };
        }, true);
      }
    } else if (kind === 'c2_quote') {
      const rows = await call<{ customer_id: string; customer_name: string; address: string; quote_id: string; step: 'd7' | 'exp'; quote_number: string; quote_date: string; valid_until: string | null; total: string; preferred_language: string | null }>(
        db,
        `SELECT customer_id::text, customer_name, address, quote_id::text, step, quote_number, quote_date::text AS quote_date,
                valid_until::text AS valid_until, total_ttc_centimes::text AS total, preferred_language FROM app.mail_c2_due($1, $2::date)`,
        [company, day.iso],
      );
      for (const r of rows) {
        const period = `${r.quote_id}:${r.step}`;
        if (!wanted(r.customer_id, period)) continue;
        const lang = normalizeMailLang(r.preferred_language) ?? 'fr';
        await deliver(kind, 'customer', r.customer_id, period, r.address, () =>
          renderC2({ company: co.legal_name, customer: r.customer_name, step: r.step, quoteNumber: r.quote_number, quoteDate: r.quote_date, validUntil: r.valid_until, totalCentimes: r.total, unsubUrl: link({ kind: 'customer', id: r.customer_id }, lang), lang }), true);
      }
    } else if (kind === 'c3_statement') {
      const period = monthKey(day.iso);
      const rows = await call<{ customer_id: string; customer_name: string; address: string; invoices: never[]; payments: never[]; balance: string; preferred_language: string | null }>(
        db,
        'SELECT customer_id::text, customer_name, address, invoices, payments, balance_centimes::text AS balance, preferred_language FROM app.mail_c3_due($1, $2, $3::date)',
        [company, period, day.iso],
      );
      for (const r of rows) {
        if (!wanted(r.customer_id, period)) continue;
        const lang = normalizeMailLang(r.preferred_language) ?? 'fr';
        await deliver(kind, 'customer', r.customer_id, period, r.address, () =>
          renderC3({ company: co.legal_name, customer: r.customer_name, month: period, invoices: r.invoices, payments: r.payments, balanceCentimes: r.balance, unsubUrl: link({ kind: 'customer', id: r.customer_id }, lang), lang }), true);
      }
    } else if (kind === 'm1_new' || kind === 'm2_deadlines') {
      const members = await call<{ user_id: string; name: string; address: string; last_m1_at: string | null; preferred_language: string | null }>(
        db,
        'SELECT user_id::text, name, address, last_m1_at::text AS last_m1_at, preferred_language FROM app.mail_members($1)',
        [company],
      );
      for (const m of members) {
        const lang = normalizeMailLang(m.preferred_language) ?? 'fr';
        const unsubUrl = live ? link({ kind: 'member', id: m.user_id }, lang) : '';
        if (kind === 'm1_new') {
          const since = m.last_m1_at ?? new Date(at.getTime() - 86_400_000).toISOString();
          const v = (await call<{ v: { notices: never[]; alerts: { label: string; newCount: number }[] } }>(db, 'SELECT app.mail_m1_data($1, $2, $3::timestamptz, 10) AS v', [company, m.user_id, since]))[0]!.v;
          if (v.notices.length === 0 && !v.alerts.some((a) => a.newCount > 0)) continue;
          const sent = await deliver(kind, 'member', m.user_id, day.iso, m.address, () => {
            const input = { company: co.legal_name, person: m.name, notices: v.notices, alerts: v.alerts, unsubUrl, lang };
            return { ...renderM1(input), template: m1Template(input) };
          }, false);
          if (sent) await call(db, 'SELECT app.mail_set_m1_cursor($1, $2, $3::timestamptz)', [company, m.user_id, at.toISOString()]);
        } else {
          const period = isoWeekKey(day.iso);
          if (!wanted(m.user_id, period)) continue;
          const v = (await call<{ v: { items: never[] } }>(db, 'SELECT app.mail_m2_data($1, $2, $3::date) AS v', [company, m.user_id, day.iso]))[0]!.v;
          if (v.items.length === 0) continue;
          await deliver(kind, 'member', m.user_id, period, m.address, () => renderM2({ company: co.legal_name, person: m.name, items: v.items, unsubUrl, lang }), false);
        }
      }
    } else if (kind === 'instrument_due') {
      // One digest per owner per day (period = the day): every item due in 7 / 3 / 0 days, in a single e-mail.
      const owners = await call<{ user_id: string; name: string; address: string; preferred_language: string | null; items: InstrumentDueItem[] }>(
        db,
        'SELECT user_id::text, name, address, preferred_language, items FROM app.mail_instruments_due($1, $2::date)',
        [company, day.iso],
      );
      const appBase = (deps.appUrl ?? '').replace(/\/+$/, '');
      const screen = /^https?:\/\//.test(appBase) ? `${appBase}/a/comptabilite/portefeuille` : '';
      for (const o of owners) {
        if (o.items.length === 0) continue;
        const lang = normalizeMailLang(o.preferred_language) ?? 'fr';
        await deliver(kind, 'member', o.user_id, day.iso, o.address, () => renderInstrumentDue({ company: co.legal_name, person: o.name, items: o.items, link: screen, lang }), false);
      }
    } else if (kind === 'i1_owner') {
      const owners = await call<{ user_id: string; address: string; preferred_language: string | null }>(db, 'SELECT user_id::text, address, preferred_language FROM app.mail_owners($1)', [company]);
      if (owners.length === 0) continue;
      const data = (await call<{ v: Omit<I1Input, 'company' | 'day' | 'capped' | 'unsubUrl' | 'lang'> }>(db, 'SELECT app.mail_i1_data($1, $2::date) AS v', [company, day.iso]))[0]!.v;
      const somethingToSay =
        data.overdue.length > 0 || data.failed > 0 || data.unknown > 0 || data.queued > 0 || data.maxReached > 0 || capped || Object.values(data.sentYesterday).some((x) => x > 0);
      if (!somethingToSay) continue;
      for (const o of owners) {
        const lang = normalizeMailLang(o.preferred_language) ?? 'fr';
        await deliver(kind, 'member', o.user_id, day.iso, o.address, () =>
          renderI1({ ...data, company: co.legal_name, day: day.iso, capped, unsubUrl: link({ kind: 'member', id: o.user_id }, lang), lang }), false);
      }
    }
  }
}
