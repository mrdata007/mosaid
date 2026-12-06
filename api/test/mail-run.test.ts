// The send-notifications job (plan Task 9): runNotifications against a real test database, with a
// recording mailer (no network). Each scenario gets its own company so outbox rows never mix.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../db/src/db.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { recordingMailer } from '../src/mail/mailer.js';
import { runNotifications, type RunDeps } from '../src/mail/run.js';
import type { Mailer, OutMail } from '../src/mail/types.js';

let t: TestDb;
let today = '';
let monday = '';
const SECRET = 'k'.repeat(40);
const URL_ = 'https://mosaid.example';
type Q = Db['query'];

const admin = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q: Q) => q<R>(sql, params));
const shift = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** Noon UTC on a day: the same Casablanca day whatever the offset (UTC+0 / UTC+1). */
const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);
const deps = (mailer: Mailer, at: Date): RunDeps => ({ db: t.db, mailer, publicUrl: URL_, secret: SECRET, at });
const outbox = (company: string) =>
  admin<{ kind: string; status: string; attempts: number }>(`SELECT kind, status, attempts FROM mail_outbox WHERE company_id = $1 ORDER BY kind, period_key`, [company]);

interface Co {
  L: InvoicingCo;
  id: string;
  client: string;
  owner: string;
}
let n = 0;
async function company(o: { cap?: number; i1?: boolean; master?: boolean; customerName?: string; optout?: boolean } = {}): Promise<Co> {
  n += 1;
  const L = await seedInvoicing(t, `Société ${n}`);
  for (const back of [60, 45]) {
    const inv = await createInvoice(t, L.as('office'), L.p.customer, [serviceLine(10000)], shift(today, -back));
    await approveInvoiceText(t, L, inv);
    await postInvoice(t, L.as('office'), inv);
  }
  const client = `client${n}@exemple.ma`;
  const owner = `patron${n}@exemple.ma`;
  await admin(`UPDATE customers SET email = $2, email_optout_at = CASE WHEN $3 THEN now() END, name = coalesce($4, name) WHERE id = $1`, [
    L.p.customer,
    client,
    o.optout ?? false,
    o.customerName ?? null,
  ]);
  await admin(`UPDATE company_legal_details SET legal_name = $2, email = $3 WHERE company_id = $1`, [L.co.companyId, `Société ${n} SARL`, `contact${n}@societe.example`]);
  // Relances is on by default (1451) and silences the legacy C1: these tests are about C1, so switch it off.
  await admin(`INSERT INTO collection_settings (company_id, enabled) VALUES ($1, false) ON CONFLICT (company_id) DO UPDATE SET enabled = false`, [L.co.companyId]);
  await admin(`INSERT INTO mail_settings (company_id, master_on, c1_on, i1_on, daily_cap) VALUES ($1, $2, true, $3, $4)`, [
    L.co.companyId,
    o.master ?? true,
    o.i1 ?? true,
    o.cap ?? 200,
  ]);
  await admin(
    `INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, email_verified_at = now()`,
    [L.co.userIds.owner, owner],
  );
  await admin(`INSERT INTO mail_member_prefs (company_id, user_id, owner_summary) VALUES ($1, $2, true)`, [L.co.companyId, L.co.userIds.owner]);
  return { L, id: L.co.companyId, client, owner };
}
const to = (sent: OutMail[], addr: string) => sent.filter((m) => m.to === addr);

beforeAll(async () => {
  t = await createTestDb();
  today = (await admin<{ d: string }>(`SELECT to_char(app._casablanca_day(now()), 'YYYY-MM-DD') AS d`))[0]!.d;
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  monday = shift(today, (8 - dow) % 7);
});
afterAll(async () => {
  await t.db.close();
});

describe('send-notifications command', () => {
  it('takes --dry-run and nothing else; the public URL must be https (http on loopback only)', async () => {
    const { parseSendArgs, checkPublicUrl } = await import('../src/cli/send-notifications.js');
    expect(parseSendArgs([])).toEqual({ dryRun: false });
    expect(parseSendArgs(['--dry-run'])).toEqual({ dryRun: true });
    expect(() => parseSendArgs(['--all'])).toThrow('invalid_input');
    expect(checkPublicUrl('https://app.mosaid.ma')).toBe('https://app.mosaid.ma');
    expect(checkPublicUrl('')).toBe('');
    expect(checkPublicUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(() => checkPublicUrl('http://app.mosaid.ma')).toThrow('MAIL_PUBLIC_URL');
    expect(() => checkPublicUrl('https://app.mosaid.ma/path')).toThrow('MAIL_PUBLIC_URL');
  });
});

describe('runNotifications', () => {
  it('Monday: the reminder to the customer and the summary to the owner; a company switched off gets nothing; once only', async () => {
    const A = await company();
    const B = await company({ master: false });
    const m = recordingMailer();
    const s = await runNotifications(deps(m, noon(monday)), { dryRun: false });
    const c1 = to(m.sent, A.client);
    expect(c1).toHaveLength(1);
    expect(c1[0]!.fromName).toMatch(/^Société \d+ SARL$/);
    expect(c1[0]!.replyTo).toMatch(/^contact\d+@societe\.example$/);
    expect(c1[0]!.text).toContain(`${URL_}/v1/public/mail-unsubscribe?t=`);
    // the HTML template rides along (plain text above stays the fallback)
    expect(c1[0]!.template).toMatchObject({ name: 'client-payment-reminder', lang: 'fr', params: { LEVEL: '1', MORE_COUNT: 0 } });
    expect(c1[0]!.template!.params.COMPANY_NAME).toMatch(/^Société \d+ SARL$/);
    expect(String(c1[0]!.template!.params.UNSUB_URL)).toContain(`${URL_}/v1/public/mail-unsubscribe?t=`);
    expect((c1[0]!.template!.params.INVOICES as unknown[]).length).toBe(2);
    expect(to(m.sent, A.owner)).toHaveLength(1);
    expect(to(m.sent, B.client)).toHaveLength(0);
    expect(to(m.sent, B.owner)).toHaveLength(0);
    expect(s.sent).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(s)).not.toMatch(/@|Société/);

    const again = recordingMailer();
    await runNotifications(deps(again, noon(monday)), { dryRun: false });
    expect(to(again.sent, A.client)).toHaveLength(0);
    expect(to(again.sent, A.owner)).toHaveLength(0);
  });

  it.each(['ar', 'fr', null] as const)('uses recipient language %s across the six scheduled emails', async (language) => {
    const [schedule] = await admin<{ day: string }>(`
      SELECT to_char(day, 'YYYY-MM-DD') AS day
        FROM generate_series(date_trunc('month', $1::date) + interval '1 month',
                             date_trunc('month', $1::date) + interval '24 months', interval '1 month') AS day
       WHERE extract(isodow FROM day) = 1 AND day >= $1::date + interval '7 days'
       ORDER BY day LIMIT 1`, [today]);
    const runDay = schedule!.day;
    const C = await company();
    const isArabic = language === 'ar';
    await admin(
      'UPDATE mail_settings SET c2_on = true, c3_on = true, m1_on = true, m2_on = true WHERE company_id = $1',
      [C.id],
    );
    await admin("UPDATE customers SET preferred_language = coalesce($2, 'fr') WHERE id = $1", [C.L.p.customer, language]);
    await admin('UPDATE users SET preferred_language = $2 WHERE id = $1', [C.L.co.userIds.owner, language]);
    await admin(
      "UPDATE mail_member_prefs SET marches_digest = true, last_m1_at = '2000-01-01' WHERE company_id = $1 AND user_id = $2",
      [C.id, C.L.co.userIds.owner],
    );
    const [quote] = await t.asUser(C.L.as('owner'), (q) =>
      q<{ id: string }>('SELECT app.create_quote($1, $2::jsonb)::text AS id', [C.L.p.customer, JSON.stringify([serviceLine(50000)])]));
    await admin("UPDATE quotes SET valid_until = $2::date + 10 WHERE id = $1", [quote!.id, runDay]);
    await t.asUser(C.L.as('owner'), (q) => q('SELECT app.send_quote($1)', [quote!.id]));
    await t.asUser(C.L.as('owner'), (q) => q(
      `SELECT app.reco_alert_save_once(gen_random_uuid(), NULL, '{"label":"Voirie F1","words":["voirie"]}'::jsonb, NULL)`,
    ));
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_notice_importer');
      const [batch] = await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id');
      await q('SELECT app.notice_import_publish($1, $2::jsonb)', [batch!.id, JSON.stringify([{
        org: 'testf1', ref: String(n), reference: `F1-${n}`, procedure: 'aoo', nature: 'travaux',
        object: 'Réfection de voirie F1', buyer_name: 'Commune Test', place: 'Salé',
        estimate_centimes: 140_400_000, submission_deadline_local: runDay + 'T15:00',
      }])]);
      await q('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [batch!.id]);
    });
    await admin(
      `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, submission_deadline, created_by)
       VALUES ($1, 'F1-2', 'Commune Test', 'Chaussée test', 'travaux', 'preparation',
               ($3::date + interval '15 hours') AT TIME ZONE 'Africa/Casablanca', $2)`,
      [C.id, C.L.co.userIds.owner, runDay],
    );

    const m = recordingMailer();
    await runNotifications(deps(m, noon(runDay)), { dryRun: false });
    const customerMail = to(m.sent, C.client);
    const ownerMail = to(m.sent, C.owner);
    const customerSubjects = isArabic ? ['تذكير', 'عرض الأثمان', 'كشف الحساب'] : ['Rappel', 'Votre devis', 'Relevé de compte'];
    const ownerSubjects = isArabic
      ? ['الصفقات العمومية: 0', 'الصفقات العمومية: آخر الآجال', 'ملخص يوم']
      : ['Marchés publics : 0', 'Marchés publics : dates limites', 'Résumé du'];
    expect(customerMail.map((mail) => mail.subject)).toEqual(customerSubjects.map((prefix) => expect.stringContaining(prefix)));
    expect(ownerMail.map((mail) => mail.subject)).toEqual(ownerSubjects.map((prefix) => expect.stringContaining(prefix)));
    for (const mail of [...customerMail, ...ownerMail]) {
      if (isArabic) {
        expect(mail.text).toMatch(/\p{Script=Arabic}/u);
        expect(mail.text).toContain('&lang=ar');
      } else {
        expect(mail.text).toMatch(/Bonjour/);
        expect(mail.text).not.toContain('&lang=ar');
      }
    }
    expect(ownerMail.slice(0, 2).every((mail) => !/MAD|درهم/.test(mail.text))).toBe(true);
    // c1 and m1 carry their HTML template in the recipient's language; the others stay plain text
    const lang = isArabic ? 'ar' : 'fr';
    expect(customerMail[0]!.template).toMatchObject({ name: 'client-payment-reminder', lang });
    expect(customerMail[1]!.template).toBeUndefined();
    expect(ownerMail[0]!.template).toMatchObject({ name: 'new-tenders-digest', lang, params: { NOTICES_COUNT: 0 } });
    expect(ownerMail[1]!.template).toBeUndefined();
    await admin('UPDATE mail_settings SET master_on = false WHERE company_id = $1', [C.id]);
  });

  it('not live (no provider, or a dry run): preview rows only; a later live run the same day sends', async () => {
    const P = await company({ i1: false });
    const off = recordingMailer(false);
    const s = await runNotifications(deps(off, noon(monday)), { dryRun: false });
    expect(off.sent).toHaveLength(0);
    expect(s.preview).toBeGreaterThanOrEqual(1);
    expect(await outbox(P.id)).toEqual([{ kind: 'c1_reminder', status: 'preview', attempts: 0 }]);
    const dry = recordingMailer();
    await runNotifications(deps(dry, noon(monday)), { dryRun: true });
    expect(dry.sent).toHaveLength(0);
    const live = recordingMailer();
    await runNotifications(deps(live, noon(monday)), { dryRun: false });
    expect(to(live.sent, P.client)).toHaveLength(1);
    expect(await outbox(P.id)).toEqual([{ kind: 'c1_reminder', status: 'sent', attempts: 1 }]);
  });

  it('the daily cap holds the rest back as queued; later in the week the queued reminder still goes', async () => {
    const K = await company({ cap: 1 });
    const m = recordingMailer();
    const s = await runNotifications(deps(m, noon(monday)), { dryRun: false });
    expect(to(m.sent, K.client)).toHaveLength(1);
    expect(to(m.sent, K.owner)).toHaveLength(0);
    expect(s.capped).toBeGreaterThanOrEqual(1);
    expect((await outbox(K.id)).map((r) => `${r.kind}:${r.status}`)).toEqual(['c1_reminder:sent', 'i1_owner:queued']);

    // Catch-up: a reminder held back on Monday is sent on Tuesday of the same week, and only that one.
    const Q2 = await company({ i1: false });
    const week = (await admin<{ k: string }>(`SELECT to_char($1::date, 'IYYY-"W"IW') AS k`, [monday]))[0]!.k;
    await admin(`INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status) VALUES ($1, 'c1_reminder', 'customer', $2, $3, 'queued')`, [
      Q2.id,
      Q2.L.p.customer,
      week,
    ]);
    const R = await company({ i1: false });
    const tue = recordingMailer();
    await runNotifications(deps(tue, noon(shift(monday, 1))), { dryRun: false });
    expect(to(tue.sent, Q2.client)).toHaveLength(1);
    expect(to(tue.sent, R.client)).toHaveLength(0);
  });

  it('a refused send is retried at most 3 times; an unknown outcome is never retried; a crash mid-send is never resent', async () => {
    const F = await company({ i1: false });
    let calls = 0;
    const refusing: Mailer = {
      live: true,
      async send(x) {
        if (x.to === F.client) calls += 1;
        throw new Error('mail_send_status:502');
      },
    };
    for (let i = 0; i < 4; i += 1) await runNotifications(deps(refusing, noon(monday)), { dryRun: false });
    expect(calls).toBe(3);
    expect(await outbox(F.id)).toEqual([{ kind: 'c1_reminder', status: 'failed', attempts: 3 }]);

    const U = await company({ i1: false });
    let ucalls = 0;
    const silent: Mailer = {
      live: true,
      async send(x) {
        if (x.to === U.client) ucalls += 1;
        throw new Error('mail_send_unknown');
      },
    };
    const s = await runNotifications(deps(silent, noon(monday)), { dryRun: false });
    await runNotifications(deps(silent, noon(monday)), { dryRun: false });
    expect(ucalls).toBe(1);
    expect(s.unknown).toBeGreaterThanOrEqual(1);
    expect((await outbox(U.id))[0]!.status).toBe('unknown');

    const X = await company({ i1: false });
    const week = (await admin<{ k: string }>(`SELECT to_char($1::date, 'IYYY-"W"IW') AS k`, [monday]))[0]!.k;
    await admin(`INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status, attempts) VALUES ($1, 'c1_reminder', 'customer', $2, $3, 'sending', 1)`, [
      X.id,
      X.L.p.customer,
      week,
    ]);
    const m = recordingMailer();
    await runNotifications(deps(m, noon(monday)), { dryRun: false });
    expect(to(m.sent, X.client)).toHaveLength(0);
  });

  it('a refused reminder is retried on the next days of its week, 3 attempts in all (QA 3)', async () => {
    const G = await company({ i1: false });
    let calls = 0;
    const refusing: Mailer = {
      live: true,
      async send(x) {
        if (x.to === G.client) calls += 1;
        throw new Error('mail_send_status:503');
      },
    };
    for (let d = 0; d < 4; d += 1) await runNotifications(deps(refusing, noon(shift(monday, d))), { dryRun: false });
    expect(calls).toBe(3);
    expect(await outbox(G.id)).toEqual([{ kind: 'c1_reminder', status: 'failed', attempts: 3 }]);
  });

  it("a company that stops on an error is named by its id and an error code only; the others go on (QA 5)", async () => {
    const E = await company({ i1: false });
    const ok = await company({ i1: false });
    // No usable owner. The database guards the last owner (last_owner), so this test setup skips the
    // triggers for one statement (test superuser only).
    await t.asAdmin(async (q: Q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2`, [E.id, E.L.co.userIds.owner]);
    });
    const seen: [string, string][] = [];
    const m = recordingMailer();
    const s = await runNotifications({ ...deps(m, noon(monday)), onError: (company, code) => seen.push([company, code]) }, { dryRun: false });
    expect(seen).toEqual([[E.id, 'not_found']]);
    expect(s.errors).toBe(1);
    expect(to(m.sent, ok.client)).toHaveLength(1);
  });

  it('the day is the Casablanca day (Sunday 23:30 UTC in June 2026 = Monday)', async () => {
    const s = await runNotifications(deps(recordingMailer(false), new Date('2026-06-14T23:30:00Z')), { dryRun: true });
    expect(s.day).toBe('2026-06-15');
    expect(s.kinds).toContain('c1_reminder');
  });

  it('a name with a line break stays on one line; an opted-out customer gets nothing', async () => {
    const N = await company({ i1: false, customerName: 'Client\r\nBcc: x@y.z' });
    const O = await company({ i1: false, optout: true });
    const m = recordingMailer();
    await runNotifications(deps(m, noon(monday)), { dryRun: false });
    const mail = to(m.sent, N.client)[0]!;
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).not.toContain('\r');
    expect(to(m.sent, O.client)).toHaveLength(0);
  });
});
