// 1489 (e-mail reminders before cheque / LCN due dates): the setting, app.mail_instruments_due (what is due, per
// owner, as the job's role app_mailer) and app.mail_instruments_claim (the outbox step).
//
// Company P (test values, centimes), all dates relative to `day` unless fixed:
//   received  cheque 11111 due +7, 22222 due +3, LCN 33333 due +0, cheque 44444 due +1, +2, +8, -1 (no reminder),
//             cheque 55555 due +3 but cleared, cheque 66666 due +3 but cancelled, cheque 77777 with no due date
//   issued    supplier payment cheque 88888 due +3 (recorded); same kind 99999 due +3 then cleared;
//             paper A 12000 given due +7 (open), B 13000 given due +7 then cashed, C 14000 prepared only due +7,
//             D 15000 given due +7 then cancelled-by-outcome
// Company Q holds its own cheque due +3. `day` is the fixed Wednesday 2027-03-03. Weekend rule: a reminder day on a Saturday / Sunday is sent on the Friday
// before (fixed dates around 2027-01-02, a Saturday). Paper P1 is a payroll cheque ('salaires') due +14.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount } from './fixtures/issued-instruments.js';

let t: TestDb;
let P: InvoicingCo;
let Q: InvoicingCo;
let account: string;
let day = '';
const pinHash = 'd'.repeat(64);
type Qy = Db['query'];

const plus = (n: number, from = day) => new Date(Date.parse(from + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const admin = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q: Qy) => q<R>(sql, params));
const asMailer = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q: Qy) => {
    await q('SET LOCAL ROLE app_mailer');
    return q<R>(sql, params);
  });
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const asPin = <R = Record<string, unknown>>(c: InvoicingCo, sql: string, params: unknown[] = []) =>
  t.asUser({ ...c.as('owner'), deviceId: c.co.deviceId }, async (q) => {
    await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinHash]);
    return q<R>(sql, params);
  });

const instr = (no: string, due?: string) => ({ number: no, bank_name: 'BMCE', drawer_name: `Tireur ${no}`, ...(due ? { due_date: due } : {}) });
const payIn = (c: InvoicingCo, method: string, amount: number, no: string, due?: string) =>
  val<string>(c.as('finance'), 'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v', [
    c.p.customer, method, amount, '2026-09-01', JSON.stringify(instr(no, due)), '[]',
  ]);
const payOut = (c: InvoicingCo, amount: number, no: string, due: string) =>
  val<string>(c.as('finance'), 'SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v', [
    c.p.supplier, 'cheque', amount, '2026-09-01', JSON.stringify(instr(no, due)), '[]',
  ]);
const status = (c: InvoicingCo, id: string, s: string) =>
  t.asUser(c.as('finance'), (q) => q('SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)', [id, s, '2026-09-08']));

type Due = { user_id: string; name: string; address: string; preferred_language: string | null; items: { direction: string; kind: string; number: string; party: string; amountCentimes: string; dueDate: string; daysLeft: number }[] };
const due = (c: InvoicingCo, d: string) => asMailer<Due>('SELECT * FROM app.mail_instruments_due($1, $2::date)', [c.co.companyId, d]);
const amounts = async (c: InvoicingCo, d: string) => (await due(c, d)).flatMap((r) => r.items.map((i) => Number(i.amountCentimes))).sort((a, b) => a - b);

async function verifiedEmail(c: InvoicingCo, role: 'owner' | 'finance', email: string): Promise<void> {
  await admin(
    `INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, email_verified_at = now()`,
    [c.co.userIds[role], email],
  );
}

beforeAll(async () => {
  t = await createTestDb();
  P = await seedInvoicing(t, 'Échéances P');
  Q = await seedInvoicing(t, 'Échéances Q');
  account = await instrumentAccount(t, P);
  const realToday = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
  day = '2027-03-03'; // a Wednesday: the windows below do not depend on the date the suite runs
  for (const c of [P, Q]) await admin('INSERT INTO mail_settings (company_id, master_on) VALUES ($1, true)', [c.co.companyId]);
  await verifiedEmail(P, 'owner', 'patron-p@exemple.ma');
  await verifiedEmail(Q, 'owner', 'patron-q@exemple.ma');

  await payIn(P, 'cheque', 11111, 'R-7', plus(7));
  await payIn(P, 'cheque', 22222, 'R-3', plus(3));
  await payIn(P, 'lcn', 33333, 'R-0', plus(0));
  await payIn(P, 'cheque', 44444, 'R-1', plus(1));
  await payIn(P, 'cheque', 44445, 'R-2', plus(2));
  await payIn(P, 'cheque', 44446, 'R-8', plus(8));
  await payIn(P, 'cheque', 44447, 'R-L', plus(-1));
  await status(P, await payIn(P, 'cheque', 55555, 'R-C', plus(3)), 'cleared');
  await status(P, await payIn(P, 'cheque', 66666, 'R-X', plus(3)), 'cancelled');
  await payIn(P, 'cheque', 77777, 'R-N');
  await payOut(P, 88888, 'S-3', plus(3));
  await status(P, await payOut(P, 99999, 'S-C', plus(3)), 'cleared');
  await payIn(Q, 'cheque', 31313, 'Q-3', plus(3));

  // Issued papers (no supplier payment): the real flow of the screens.
  await admin(
    `INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at) VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`,
    [pinHash, P.co.companyId, P.co.userIds.owner, P.co.deviceId],
  );
  const book = await val<string>(P.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
    JSON.stringify({ client_event_id: randomUUID(), bank_account_id: account, kind: 'cheque', series: 'EC', first_number: '0009001', last_number: '0009010' }),
  ]);
  const paper = (amount: number, d: string, extra: object = {}) =>
    val<string>(P.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({ client_event_id: randomUUID(), book_id: book, payee_name: `Bénéficiaire ${amount}`, amount_centimes: amount, words_lang: 'fr', place: 'Rabat', issue_date: '2026-09-01', due_date: d, ...extra }),
    ]);
  const give = (id: string, no: string) => asPin(P, 'SELECT app.instrument_give($1,$2,$3,true,NULL,NULL)', [randomUUID(), id, no]);
  const a = await paper(12000, plus(7));
  const b = await paper(13000, plus(7));
  await paper(14000, plus(7));
  const d = await paper(15000, plus(7));
  await give(a, '0009001');
  await give(b, '0009002');
  await give(d, '0009004');
  const payroll = await paper(16000, plus(14), { non_supplier_category: 'salaires' });
  await give(payroll, '0009005');
  await asPin(P, `SELECT app.instrument_outcome($1,$2,'cashed',$3::date,NULL,NULL)`, [randomUUID(), b, realToday]);
  await asPin(P, `SELECT app.instrument_outcome($1,$2,'cancelled',$3::date,NULL,NULL)`, [randomUUID(), d, realToday]);
}, 300_000);
afterAll(async () => {
  await t.db.close();
});

describe('the company switch (mail_settings.instruments_on)', () => {
  it('is on by default, owner only, audited, boolean only', async () => {
    expect(await val(P.as('owner'), 'SELECT app.mail_settings_get() AS v')).toMatchObject({ instrumentsOn: true });
    await expect(t.asUser(P.as('finance'), (q) => q(`SELECT app.mail_settings_set('{"instrumentsOn":false}'::jsonb)`))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(P.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"instrumentsOn":"no"}'::jsonb)`))).rejects.toThrow('invalid_input');
    await t.asUser(P.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"instrumentsOn":false}'::jsonb)`));
    expect(await val(P.as('owner'), 'SELECT app.mail_settings_get() AS v')).toMatchObject({ instrumentsOn: false, masterOn: true });
    // another key left alone, and the other company untouched
    expect(await val(Q.as('owner'), 'SELECT app.mail_settings_get() AS v')).toMatchObject({ instrumentsOn: true });
    const acts = await admin<{ action: string }>(`SELECT action FROM audit_log WHERE table_name = 'mail_settings' AND company_id = $1 ORDER BY id`, [P.co.companyId]);
    expect(acts.map((x) => x.action)).toContain('update');
    await t.asUser(P.as('owner'), (q) => q(`SELECT app.mail_settings_set('{"instrumentsOn":true}'::jsonb)`));
  });

  it('off (or the master switch off): nothing is due and nothing can be claimed', async () => {
    await admin('UPDATE mail_settings SET instruments_on = false WHERE company_id = $1', [P.co.companyId]);
    expect(await due(P, plus(0))).toHaveLength(0);
    expect((await asMailer<{ v: string | null }>(`SELECT app.mail_instruments_claim($1, $2, 'k-off', 'sending')::text AS v`, [P.co.companyId, P.co.userIds.owner]))[0]!.v).toBeNull();
    await admin('UPDATE mail_settings SET instruments_on = true, master_on = false WHERE company_id = $1', [P.co.companyId]);
    expect(await due(P, plus(0))).toHaveLength(0);
    await admin('UPDATE mail_settings SET master_on = true WHERE company_id = $1', [P.co.companyId]);
    expect(await due(P, plus(0))).toHaveLength(1);
  });
});

describe('app.mail_instruments_due', () => {
  it('7 days: received and issued items due exactly then (the open ones only)', async () => {
    const r = await due(P, plus(0));
    expect(r).toHaveLength(1);
    const items = r[0]!.items;
    expect(items.filter((i) => i.daysLeft === 7).map((i) => Number(i.amountCentimes)).sort()).toEqual([11111, 12000]);
    expect(items.filter((i) => i.daysLeft === 3).map((i) => Number(i.amountCentimes)).sort()).toEqual([22222, 88888]);
    expect(items.filter((i) => i.daysLeft === 0).map((i) => Number(i.amountCentimes))).toEqual([33333]);
    expect(items).toHaveLength(5);
  });

  it('every item carries amount, number, party, kind, direction and due date', async () => {
    const items = (await due(P, plus(0)))[0]!.items;
    expect(items.find((i) => i.amountCentimes === '11111')).toEqual({ direction: 'in', kind: 'cheque', number: 'R-7', party: 'Tireur R-7', amountCentimes: '11111', dueDate: plus(7), daysLeft: 7 });
    expect(items.find((i) => i.amountCentimes === '33333')).toMatchObject({ direction: 'in', kind: 'lcn', number: 'R-0', dueDate: plus(0), daysLeft: 0 });
    expect(items.find((i) => i.amountCentimes === '12000')).toMatchObject({ direction: 'out', kind: 'cheque', number: '0009001', party: 'Bénéficiaire 12000', daysLeft: 7 });
    expect(items.find((i) => i.amountCentimes === '88888')).toMatchObject({ direction: 'out', number: 'S-3' });
  });

  it('weekday: only 7, 3 and 0 days before the due date remind; a Friday also carries Saturday and Sunday; the weekend sends nothing', async () => {
    expect(await amounts(P, plus(0))).toEqual([11111, 12000, 22222, 33333, 88888]); // Wednesday
    expect(await amounts(P, plus(1))).toEqual([44444, 44446]); // Thursday: due +1 (today) and +8 (7 days)
    // Friday +2 covers the reminder days Friday, Saturday (+3) and Sunday (+4): due +2 (0 days), due +3 (0 days, a Saturday),
    // and the 3-day / 7-day reminders that fall on those days (due +5..+7, +9..+11)
    expect(await amounts(P, plus(2))).toEqual([11111, 12000, 22222, 44445, 88888]);
    expect(await amounts(P, plus(3))).toEqual([]); // Saturday
    expect(await amounts(P, plus(4))).toEqual([]); // Sunday
    expect(await amounts(P, plus(5))).toEqual([44446]); // Monday: due +8 is 3 days away
    expect(await amounts(P, plus(6))).toEqual([]);
    const fri = (await due(P, plus(2)))[0]!.items;
    expect(fri.find((i) => i.amountCentimes === '22222')).toMatchObject({ daysLeft: 1, dueDate: plus(3) }); // real days left
    expect(fri.find((i) => i.amountCentimes === '11111')).toMatchObject({ daysLeft: 5 });
  });

  it('closed items are left out: cleared, cancelled, bounced states, cashed / cancelled papers, never given papers, no due date', async () => {
    const all = new Set<number>();
    for (const n of [0, 2, 7]) for (const a of await amounts(P, plus(n))) all.add(a);
    for (const gone of [55555, 66666, 99999, 13000, 14000, 15000, 77777, 44444, 44446, 44447]) expect(all.has(gone)).toBe(false);
  });

  it('weekends: a reminder day on Saturday or Sunday goes out on the Friday before, once; due Monday, Saturday, Sunday', async () => {
    // Dec 2026: 25 Fri, 26 Sat, 27 Sun, 28 Mon, 29 Tue, 30 Wed, 31 Thu; Jan 2027: 1 Fri, 2 Sat, 3 Sun, 4 Mon
    await payIn(P, 'cheque', 70100, 'W-MON', '2027-01-04');
    await payIn(P, 'cheque', 70101, 'W-SAT', '2027-01-02');
    await payIn(P, 'cheque', 70102, 'W-SUN', '2027-01-03');
    const days: [string, number[]][] = [
      ['2026-12-25', [70101, 70102]], // Friday: Sat 7-day (Dec 26) and Sun 7-day (Dec 27) reminders
      ['2026-12-26', []], // Saturday: nothing
      ['2026-12-27', []], // Sunday: nothing
      ['2026-12-28', [70100]], // Monday 7-day of the Monday cheque
      ['2026-12-30', [70101]], // Wednesday: 3 days before Saturday
      ['2026-12-31', [70102]], // Thursday: 3 days before Sunday
      ['2027-01-01', [70100, 70101, 70102]], // Friday: 3 days before Monday, and the Saturday / Sunday same-day reminders
      ['2027-01-02', []],
      ['2027-01-03', []],
      ['2027-01-04', [70100]], // Monday, same day
    ];
    for (const [d, want] of days) expect((await amounts(P, d)).filter((a) => a >= 70100 && a <= 70102), d).toEqual(want);
    // Friday 2027-01-01: each item once, with its real days left
    const fri = (await due(P, '2027-01-01'))[0]!.items.filter((i) => Number(i.amountCentimes) >= 70100 && Number(i.amountCentimes) <= 70102);
    expect(fri.map((i) => [i.amountCentimes, i.daysLeft])).toEqual([['70101', 1], ['70102', 2], ['70100', 3]]);
  });

  it('payroll cheques: shown to an owner (who may read payroll); the rule itself refuses a user without the payroll right', async () => {
    expect((await due(P, plus(7)))[0]!.items.find((i) => i.amountCentimes === '16000')).toMatchObject({ direction: 'out', daysLeft: 7 });
    // The rule is not callable by sessions: run it as the admin with the member's context set, as the job does.
    const allowed = (who: UserCtx, cat: string) =>
      t.asAdmin(async (q: Qy) => {
        await q("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', '', true)", [who.userId, who.companyId]);
        return (await q<{ v: boolean }>('SELECT app._cheque_payroll_allowed($1, false) AS v', [cat]))[0]!.v;
      });
    expect(await allowed(P.as('owner'), 'salaires')).toBe(true);
    expect(await allowed(P.as('ventes'), 'salaires')).toBe(false);
    expect(await allowed(P.as('finance'), 'salaires')).toBe(false);
    expect(await allowed(P.as('ventes'), 'tva')).toBe(true);
  });

  it('company isolation: each company sees only its own instruments, whatever the recipient', async () => {
    expect(await amounts(Q, plus(0))).toEqual([31313]);
    expect(await amounts(P, plus(0))).not.toContain(31313);
    const q = await due(Q, plus(0));
    expect(q).toHaveLength(1);
    expect(q[0]!.user_id).toBe(Q.co.userIds.owner);
  });

  it('only owners with a verified e-mail are recipients; a finance member never is', async () => {
    await verifiedEmail(P, 'finance', 'finance-p@exemple.ma');
    expect((await due(P, plus(0))).map((r) => r.user_id)).toEqual([P.co.userIds.owner]);
    await admin('UPDATE auth.credentials SET email_verified_at = NULL WHERE user_id = $1', [P.co.userIds.owner]);
    expect(await due(P, plus(0))).toHaveLength(0);
    await admin('UPDATE auth.credentials SET email_verified_at = now() WHERE user_id = $1', [P.co.userIds.owner]);
  });

  it('a company with nothing due returns no row (no empty digest)', async () => {
    expect(await due(P, plus(40))).toHaveLength(0);
  });

  it('is reserved to the job: an ordinary session cannot call it, and calling it writes nothing', async () => {
    await expect(t.asUser(P.as('owner'), (q) => q('SELECT * FROM app.mail_instruments_due($1, $2::date)', [P.co.companyId, day]))).rejects.toThrow(/permission denied/);
    await expect(t.asUser(P.as('owner'), (q) => q(`SELECT app.mail_instruments_claim($1, $2, 'x', 'sending')`, [P.co.companyId, P.co.userIds.owner]))).rejects.toThrow(/permission denied/);
    const snap = async () =>
      (await admin<{ s: string }>(
        `SELECT (SELECT count(*) FROM payments)::text || '|' || (SELECT count(*) FROM issued_instruments)::text || '|' || (SELECT count(*) FROM mail_outbox)::text || '|' ||
                (SELECT count(*) FROM audit_log)::text AS s`,
      ))[0]!.s;
    const before = await snap();
    await due(P, plus(0));
    expect(await snap()).toEqual(before);
  });
});

describe('app.mail_instruments_claim', () => {
  const claim = (c: InvoicingCo, who: string, period: string, st: string) =>
    asMailer<{ v: string | null }>('SELECT app.mail_instruments_claim($1, $2, $3, $4)::text AS v', [c.co.companyId, who, period, st]).then((r) => r[0]!.v);

  it('one row per owner per day: the second claim of the same day is refused, the next day is free', async () => {
    const id = await claim(P, P.co.userIds.owner, plus(0), 'sending');
    expect(id).not.toBeNull();
    expect(await claim(P, P.co.userIds.owner, plus(0), 'sending')).toBeNull();
    expect(await claim(P, P.co.userIds.owner, plus(1), 'sending')).not.toBeNull();
    await asMailer('SELECT app.mail_finish($1, $2, $3)', [id, 'sent', null]);
    const rows = await admin<{ kind: string; status: string; recipient_kind: string }>(
      `SELECT kind, status, recipient_kind FROM mail_outbox WHERE company_id = $1 AND kind = 'instrument_due' AND period_key = $2`, [P.co.companyId, plus(0)]);
    expect(rows).toEqual([{ kind: 'instrument_due', status: 'sent', recipient_kind: 'member' }]);
  });

  it('refuses a recipient who is not an active owner with a verified e-mail, and a bad status', async () => {
    expect(await claim(P, P.co.userIds.finance, 'k-fin', 'sending')).toBeNull();
    expect(await claim(Q, P.co.userIds.owner, 'k-cross', 'sending')).toBeNull(); // an owner of another company
    await expect(claim(P, P.co.userIds.owner, 'k-bad', 'sent')).rejects.toThrow('invalid_input');
  });
});
