// 0203 (automatic e-mails, design 2026-11-20; plan Task 7): what the send-notifications job reads for
// customers and owners, the once-only claim, and the unsubscribe step. Every call here runs as app_mailer
// (the job's role) unless the test is about who may call.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let today = '';
const inv: string[] = [];

type Q = Db['query'];
const asMailer = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q: Q) => {
    await q('SET LOCAL ROLE app_mailer');
    return q<T>(sql, params);
  });
const admin = (sql: string, params: unknown[] = []) => t.asAdmin((q: Q) => q(sql, params));
const day = async (offset: number) =>
  (await t.asAdmin((q: Q) => q<{ d: string }>(`SELECT to_char(app._casablanca_day(now()) + $1::int, 'YYYY-MM-DD') AS d`, [offset])))[0]!.d;
type C1Row = { customer_id: string; customer_name: string; address: string; level: number; invoices: { number: string; due: string; openCentimes: string; overdueDays: number }[] };
const c1 = (company: string, asOf = today) => asMailer<C1Row>('SELECT * FROM app.mail_c1_due($1, $2, $3::date)', [company, '2026-W47', asOf]);
const setCustomer = (email: string | null, optout = false) =>
  admin(`UPDATE customers SET email = $2, email_optout_at = CASE WHEN $3 THEN now() END WHERE id = $1`, [L.p.customer, email, optout]);

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Lumière');
  B = await seedInvoicing(t, 'Bâtisseur');
  today = await day(0);
  // Three invoices dated 70, 55 and 40 days ago (payment terms 30 days): 40, 25 and 10 days late.
  for (const back of [70, 55, 40]) {
    const id = await createInvoice(t, L.as('office'), L.p.customer, [serviceLine(10000)], await day(-back));
    await approveInvoiceText(t, L, id);
    await postInvoice(t, L.as('office'), id);
    inv.push(id);
  }
  // A partial payment on the oldest.
  await t.asUser(L.as('admin'), (q) =>
    q(`SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, 5000, $2::date, '{}'::jsonb, NULL, $3::jsonb, NULL, NULL)`, [
      L.p.customer,
      today,
      JSON.stringify([{ document_id: inv[0], amount_centimes: 5000 }]),
    ]),
  );
  await setCustomer('client@exemple.ma');
  // Relances is on by default (1451) and silences C1: these tests are about the legacy C1, so switch it off for L.
  await admin(`INSERT INTO public.collection_settings (company_id, enabled) VALUES ($1, false) ON CONFLICT (company_id) DO UPDATE SET enabled = false`, [L.co.companyId]);
});
afterAll(async () => {
  await t.db.close();
});

describe('C1 payment reminders (app.mail_c1_due)', () => {
  it('one row per customer with all overdue invoices, oldest first, amounts equal to app.document_open', async () => {
    const rows = await c1(L.co.companyId);
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect(r).toMatchObject({ customer_id: L.p.customer, address: 'client@exemple.ma', level: 1 });
    expect(r.invoices.map((x) => x.overdueDays)).toEqual([40, 25, 10]);
    const open = await t.asUser(L.as('owner'), (q) =>
      q<{ document_id: string; open_centimes: string }>(`SELECT document_id::text, open_centimes::text FROM app.document_open('in', $1::uuid[], $2::date)`, [inv, today]),
    );
    const want = new Map(open.map((o) => [o.document_id, o.open_centimes]));
    expect(r.invoices.map((x) => String(x.openCentimes))).toEqual(inv.map((id) => want.get(id)));
    expect(String(r.invoices[0]!.openCentimes)).toBe('5000'); // 10 000 TTC (fixture) - 5 000 paid
    expect(r.invoices.every((x) => /^FA/.test(x.number))).toBe(true);
  });

  it('no e-mail or opted out: no row, and the owner summary counts them', async () => {
    await setCustomer(null);
    expect(await c1(L.co.companyId)).toHaveLength(0);
    let i1 = (await asMailer<{ v: Record<string, unknown> }>('SELECT app.mail_i1_data($1, $2::date) AS v', [L.co.companyId, today]))[0]!.v;
    expect(i1.noEmailOwing).toBe(1);
    await setCustomer('client@exemple.ma', true);
    expect(await c1(L.co.companyId)).toHaveLength(0);
    i1 = (await asMailer<{ v: Record<string, unknown> }>('SELECT app.mail_i1_data($1, $2::date) AS v', [L.co.companyId, today]))[0]!.v;
    expect(i1.optedOutOwing).toEqual({ count: 1, openCentimes: '25000' });
    expect((i1.overdue as unknown[]).length).toBe(1);
    await setCustomer('client@exemple.ma');
  });

  it('the level counts the reminders already sent; 7 days apart; past 3 = 4 (max reached)', async () => {
    const sent = (daysAgo: number, period: string) =>
      admin(
        `INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status, sent_at)
         VALUES ($1, 'c1_reminder', 'customer', $2, $3, 'sent', now() - make_interval(days => $4))`,
        [L.co.companyId, L.p.customer, period, daysAgo],
      );
    await sent(14, 'W-a');
    expect((await c1(L.co.companyId))[0]!.level).toBe(2);
    await sent(21, 'W-b');
    await sent(28, 'W-c');
    expect((await c1(L.co.companyId))[0]!.level).toBe(4);
    await sent(3, 'W-d');
    expect(await c1(L.co.companyId)).toHaveLength(0);
    // A customer recorded at max reached shows up in the owner summary.
    await admin(`INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status) VALUES ($1, 'c1_reminder', 'customer', $2, 'W-e', 'skipped_max')`, [L.co.companyId, L.p.customer]);
    const i1 = (await asMailer<{ v: Record<string, unknown> }>('SELECT app.mail_i1_data($1, $2::date) AS v', [L.co.companyId, today]))[0]!.v;
    expect(i1.maxReached).toBe(1);
    await admin(`DELETE FROM mail_outbox WHERE company_id = $1`, [L.co.companyId]);
  });

  it("another company's call never shows L's customers", async () => {
    expect(await c1(B.co.companyId)).toHaveLength(0);
  });
});

describe('C2, C3, owners, the day', () => {
  it('C2: a sent quote 7 days later -> d7; 3 days before validity -> exp; d7 already sent -> no d7', async () => {
    const q = (await t.asUser(L.as('owner'), (x) => x<{ v: string }>(`SELECT app.create_quote($1, $2::jsonb)::text AS v`, [L.p.customer, JSON.stringify([serviceLine(50000)])])))[0]!.v;
    // A sent quote is immutable: the validity is set on the draft.
    await admin(`UPDATE quotes SET valid_until = app._casablanca_day(now()) + 12 WHERE id = $1`, [q]);
    await t.asUser(L.as('owner'), (x) => x('SELECT app.send_quote($1)', [q]));
    const due = (asOf: string) => asMailer<{ quote_id: string; step: string; quote_number: string }>('SELECT * FROM app.mail_c2_due($1, $2::date)', [L.co.companyId, asOf]);
    expect(await due(today)).toHaveLength(0);
    expect((await due(await day(7))).map((r) => r.step)).toEqual(['d7']);
    expect((await due(await day(9)))[0]!.quote_number).toMatch(/^DV-\d{4}-\d{4}$/);
    expect((await due(await day(9))).map((r) => r.step).sort()).toEqual(['d7', 'exp']);
    expect(await due(await day(13))).toEqual([expect.objectContaining({ step: 'd7' })]);
    await admin(`INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status, sent_at) VALUES ($1, 'c2_quote', 'customer', $2, $3, 'sent', now())`, [
      L.co.companyId,
      L.p.customer,
      `${q}:d7`,
    ]);
    expect((await due(await day(9))).map((r) => r.step)).toEqual(['exp']);
  });

  it('C3: the month of the payment lists it; balance = what is still owed', async () => {
    const rows = await asMailer<{ customer_id: string; payments: { amountCentimes: string }[]; invoices: unknown[]; balance_centimes: string }>(
      'SELECT * FROM app.mail_c3_due($1, $2, $3::date)',
      [L.co.companyId, today.slice(0, 7), today],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payments.map((p) => String(p.amountCentimes))).toEqual(['5000']);
    expect(rows[0]!.invoices).toHaveLength(3);
    expect(String(rows[0]!.balance_centimes)).toBe('25000');
    await expect(asMailer('SELECT * FROM app.mail_c3_due($1, $2, $3::date)', [L.co.companyId, '2026-13', today])).rejects.toThrow('invalid_input');
  });

  it('owners: only with a verified e-mail and the summary switched on', async () => {
    const owner = L.co.userIds.owner;
    const owners = () => asMailer<{ user_id: string; address: string }>('SELECT * FROM app.mail_owners($1)', [L.co.companyId]);
    await admin(
      `INSERT INTO auth.credentials (user_id, email) VALUES ($1, 'patron@exemple.ma')
       ON CONFLICT (user_id) DO UPDATE SET email = 'patron@exemple.ma', email_verified_at = NULL`,
      [owner],
    );
    await admin(`INSERT INTO mail_member_prefs (company_id, user_id, owner_summary) VALUES ($1, $2, true)`, [L.co.companyId, owner]);
    expect(await owners()).toHaveLength(0);
    await admin(`UPDATE auth.credentials SET email_verified_at = now() WHERE user_id = $1`, [owner]);
    expect(await owners()).toEqual([{ user_id: owner, name: expect.any(String), address: 'patron@exemple.ma', preferred_language: null }]);
  });

  it('the Casablanca day, not the UTC day (Sunday 14 June 2026 23:30 UTC = Monday 00:30 in Casablanca, UTC+1 then)', async () => {
    const r = await asMailer<{ iso: string; weekday: number; dom: number }>(`SELECT * FROM app.mail_day('2026-06-14T23:30:00Z')`);
    expect(r[0]).toEqual({ iso: '2026-06-15', weekday: 1, dom: 15 });
    // The tz database moved Morocco to UTC+0 on 2026-09-20 (0060): the zone, not a fixed offset, decides.
    const nov = await asMailer<{ iso: string; weekday: number }>(`SELECT * FROM app.mail_day('2026-11-16T00:30:00Z')`);
    expect(nov[0]).toMatchObject({ iso: '2026-11-16', weekday: 1 });
  });

  it('companies: only those with the master switch on, with name, reply-to and cap', async () => {
    expect(await asMailer('SELECT * FROM app.mail_companies()')).toHaveLength(0);
    await admin(`INSERT INTO mail_settings (company_id, master_on, c1_on, daily_cap) VALUES ($1, true, true, 7)`, [L.co.companyId]);
    await admin(`UPDATE company_legal_details SET email = 'contact@lumiere.example' WHERE company_id = $1`, [L.co.companyId]);
    const r = await asMailer<Record<string, unknown>>('SELECT * FROM app.mail_companies()');
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ company_id: L.co.companyId, reply_to: 'contact@lumiere.example', daily_cap: 7, c1_on: true, c2_on: false });
    expect(typeof r[0]!.legal_name).toBe('string');
  });
});

describe('claim, finish, unsubscribe', () => {
  const claim = (status: string, period = 'P1', kind = 'c1_reminder', recipient = L.p.customer, rkind = 'customer') =>
    asMailer<{ v: string | null }>('SELECT app.mail_claim($1, $2, $3, $4, $5, $6)::text AS v', [L.co.companyId, kind, rkind, recipient, period, status]).then((r) => r[0]!.v);
  const finish = (id: string, status: string, err: string | null = null) => asMailer('SELECT app.mail_finish($1, $2, $3)', [id, status, err]);
  const rowOf = async (period: string) =>
    (await admin(`SELECT status, attempts FROM mail_outbox WHERE company_id = $1 AND period_key = $2`, [L.co.companyId, period])) as unknown as { status: string; attempts: number }[];

  it('once only: a second claim of a sending or sent row gets null', async () => {
    const sentToday = () => asMailer<{ v: number }>('SELECT app.mail_sent_today($1, (SELECT iso::date FROM app.mail_day())) AS v', [L.co.companyId]).then((r) => r[0]!.v);
    const before = await sentToday();
    const id = await claim('sending', 'P1');
    expect(id).not.toBeNull();
    expect(await claim('sending', 'P1')).toBeNull();
    await finish(id!, 'sent');
    expect(await claim('sending', 'P1')).toBeNull();
    expect(await sentToday()).toBe(before + 1);
  });

  it('failed is retried until 3 attempts; unknown never; preview and queued are re-claimable', async () => {
    let id = await claim('sending', 'P2');
    await finish(id!, 'failed', 'mail_send_status:502');
    id = await claim('sending', 'P2');
    expect(id).not.toBeNull();
    await finish(id!, 'failed', 'mail_send_status:502');
    id = await claim('sending', 'P2');
    await finish(id!, 'failed', 'mail_send_status:502');
    expect(await claim('sending', 'P2')).toBeNull();
    expect(await rowOf('P2')).toEqual([{ status: 'failed', attempts: 3 }]);

    id = await claim('sending', 'P3');
    await finish(id!, 'unknown', 'mail_send_unknown');
    expect(await claim('sending', 'P3')).toBeNull();

    expect(await claim('preview', 'P4')).not.toBeNull();
    expect(await claim('sending', 'P4')).not.toBeNull();
    expect(await claim('queued', 'P5')).not.toBeNull();
    expect(await claim('sending', 'P5')).not.toBeNull();
  });

  it('a dry run (preview) never overwrites a real failure', async () => {
    const id = await claim('sending', 'P6');
    await finish(id!, 'failed', 'mail_send_status:500');
    expect(await claim('preview', 'P6')).toBeNull();
    expect(await rowOf('P6')).toEqual([{ status: 'failed', attempts: 1 }]);
  });

  it('the owner summary counts every recent failure, not only those out of attempts (QA 3)', async () => {
    const i1 = (await asMailer<{ v: Record<string, unknown> }>('SELECT app.mail_i1_data($1, $2::date) AS v', [L.co.companyId, today]))[0]!.v;
    expect(i1.failed).toBe(2); // P2 (3 attempts) and P6 (1 attempt)
  });

  it('a member whose own switch is off, or a company switched off, gets no claim (QA 4)', async () => {
    const owner = L.co.userIds.owner;
    const member = (status: string, period: string, kind: string) => claim(status, period, kind, owner, 'member');
    await admin(`UPDATE mail_member_prefs SET owner_summary = false, marches_digest = false WHERE company_id = $1 AND user_id = $2`, [L.co.companyId, owner]);
    expect(await member('sending', 'PM1', 'i1_owner')).toBeNull();
    expect(await member('sending', 'PM2', 'm1_new')).toBeNull();
    await admin(`UPDATE mail_member_prefs SET owner_summary = true WHERE company_id = $1 AND user_id = $2`, [L.co.companyId, owner]);
    expect(await member('sending', 'PM1', 'i1_owner')).not.toBeNull();
    expect(await member('sending', 'PM2', 'm1_new')).toBeNull();
    await admin(`UPDATE mail_settings SET master_on = false WHERE company_id = $1`, [L.co.companyId]);
    expect(await claim('sending', 'PM3')).toBeNull();
    await admin(`UPDATE mail_settings SET master_on = true WHERE company_id = $1`, [L.co.companyId]);
    expect(await claim('sending', 'PM3')).not.toBeNull();
  });

  it('a customer who opted out after the due list was read: skipped_optout, no claim', async () => {
    await setCustomer('client@exemple.ma', true);
    expect(await claim('sending', 'P7')).toBeNull();
    expect((await rowOf('P7'))[0]!.status).toBe('skipped_optout');
    await setCustomer('client@exemple.ma');
  });

  it("unsubscribe: works for the right company only; another company's id changes nothing", async () => {
    const unsub = (company: string, id: string) =>
      t.asAdmin(async (q: Q) => {
        await q('SET LOCAL ROLE app_auth');
        return q('SELECT auth.mail_unsubscribe($1, $2, $3)', ['customer', company, id]);
      });
    await unsub(B.co.companyId, L.p.customer);
    const opt = async () => ((await admin('SELECT email_optout_at FROM customers WHERE id = $1', [L.p.customer])) as unknown as { email_optout_at: string | null }[])[0]!.email_optout_at;
    expect(await opt()).toBeNull();
    await unsub(L.co.companyId, L.p.customer);
    expect(await opt()).not.toBeNull();
    await setCustomer('client@exemple.ma');
  });

  it('a customer who paid everything after the due list was read: no reminder claim; a quote follow-up still goes (QA 2)', async () => {
    const open = await t.asUser(L.as('owner'), (q) =>
      q<{ document_id: string; open_centimes: string }>(`SELECT document_id::text, open_centimes::text FROM app.document_open('in', $1::uuid[], $2::date) WHERE open_centimes > 0`, [inv, today]),
    );
    const total = open.reduce((s, o) => s + Number(o.open_centimes), 0);
    await t.asUser(L.as('admin'), (q) =>
      q(`SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`, [
        L.p.customer,
        total,
        today,
        JSON.stringify(open.map((o) => ({ document_id: o.document_id, amount_centimes: Number(o.open_centimes) }))),
      ]),
    );
    expect(await claim('sending', 'PAID')).toBeNull();
    expect(await rowOf('PAID')).toEqual([]);
    expect(await claim('sending', 'q:d7', 'c2_quote')).not.toBeNull();
    // The owner context is cleared after the check.
    const ctx = await asMailer<{ u: string; c: string }>(`SELECT app.mail_claim($1, 'c1_reminder', 'customer', $2, 'PAID2', 'sending') AS x, current_setting('app.user_id', true) AS u, current_setting('app.company_id', true) AS c`, [L.co.companyId, L.p.customer]);
    expect([ctx[0]!.u ?? '', ctx[0]!.c ?? '']).toEqual(['', '']);
  });

  it('nobody but the job may call these (an owner session cannot)', async () => {
    for (const sql of [
      `SELECT * FROM app.mail_c1_due($1, 'x', current_date)`,
      `SELECT * FROM app.mail_c2_due($1, current_date)`,
      `SELECT * FROM app.mail_c3_due($1, '2026-10', current_date)`,
      `SELECT * FROM app.mail_owners($1)`,
      `SELECT * FROM app.mail_companies()`,
      `SELECT app.mail_claim($1, 'c1_reminder', 'customer', gen_random_uuid(), 'x', 'sending')`,
    ]) {
      await expect(t.asUser(L.as('owner'), (q) => q(sql, sql.includes('$1') ? [L.co.companyId] : [])), sql).rejects.toThrow(/permission denied/);
    }
  });
});
