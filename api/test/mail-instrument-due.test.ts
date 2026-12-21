// The cheque / LCN due-date reminders in the send job (1489): runNotifications against a real test database
// with a recording mailer (no network). One digest per owner per day, nothing twice, the setting off = no mail,
// one company never sees another's instruments. Each scenario has its own company so outbox rows never mix.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../db/src/db.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { recordingMailer } from '../src/mail/mailer.js';
import { runNotifications, type RunDeps } from '../src/mail/run.js';
import type { Mailer, OutMail } from '../src/mail/types.js';

let t: TestDb;
let today = ''; // the run day of the scenarios
const SECRET = 'k'.repeat(40);
const URL_ = 'https://mosaid.example';
const APP = 'https://app.mosaid.example';
type Q = Db['query'];

const admin = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q: Q) => q<R>(sql, params));
const shift = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Noon UTC on a day: the same Casablanca day whatever the offset (UTC+0 / UTC+1). */
const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);
const deps = (mailer: Mailer, at: Date, extra: Partial<RunDeps> = {}): RunDeps => ({ db: t.db, mailer, publicUrl: URL_, secret: SECRET, appUrl: APP, at, ...extra });
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const outbox = (company: string) =>
  admin<{ kind: string; status: string; period_key: string }>(`SELECT kind, status, period_key FROM mail_outbox WHERE company_id = $1 ORDER BY kind, period_key`, [company]);

let n = 0;
interface Co {
  L: InvoicingCo;
  id: string;
  owner: string;
  name: string;
}
async function company(o: { master?: boolean; instruments?: boolean; lang?: string } = {}): Promise<Co> {
  n += 1;
  const L = await seedInvoicing(t, `Échéances ${n}`);
  const owner = `patron-ech${n}@exemple.ma`;
  const name = `Société ${n} SARL`;
  await admin(`UPDATE company_legal_details SET legal_name = $2 WHERE company_id = $1`, [L.co.companyId, name]);
  // Everything else off: only the instrument reminders can leave (the owner summary and the Marchés e-mails are off).
  await admin(`INSERT INTO mail_settings (company_id, master_on, instruments_on) VALUES ($1, $2, $3)`, [L.co.companyId, o.master ?? true, o.instruments ?? true]);
  await admin(
    `INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, email_verified_at = now()`,
    [L.co.userIds.owner, owner],
  );
  if (o.lang) await admin('UPDATE users SET preferred_language = $2 WHERE id = $1', [L.co.userIds.owner, o.lang]);
  return { L, id: L.co.companyId, owner, name };
}
const payIn = (c: InvoicingCo, method: string, amount: number, no: string, due: string) =>
  val<string>(c.as('finance'), 'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v', [
    c.p.customer, method, amount, '2026-09-01', JSON.stringify({ number: no, bank_name: 'BMCE', drawer_name: `Tireur ${no}`, due_date: due }), '[]',
  ]);
const payOut = (c: InvoicingCo, amount: number, no: string, due: string) =>
  val<string>(c.as('finance'), 'SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v', [
    c.p.supplier, 'cheque', amount, '2026-09-01', JSON.stringify({ number: no, bank_name: 'CIH', due_date: due }), '[]',
  ]);
const to = (sent: OutMail[], addr: string) => sent.filter((m) => m.to === addr);

beforeAll(async () => {
  t = await createTestDb();
  today = '2027-03-03'; // a Wednesday: the reminder windows do not depend on the day the suite runs
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('runNotifications: cheque / LCN due dates', () => {
  it('one digest per owner per day for every item due in 7, 3 and 0 days; never twice the same day', async () => {
    const A = await company();
    await payIn(A.L, 'cheque', 120000, 'RC-1', shift(today, 7));
    await payIn(A.L, 'lcn', 250000, 'LC-1', shift(today, 3));
    await payOut(A.L, 380000, 'EC-1', shift(today, 0));
    await payIn(A.L, 'cheque', 99900, 'RC-FAR', shift(today, 5)); // 5 days: no reminder day
    const m = recordingMailer();
    const s = await runNotifications(deps(m, noon(today)), { dryRun: false });
    const mine = to(m.sent, A.owner);
    expect(mine).toHaveLength(1); // ONE mail for three items, not one per instrument
    const mail = mine[0]!;
    expect(mail.subject).toContain('3');
    expect(mail.subject).toContain(A.name);
    expect(mail.text).toContain('RC-1');
    expect(mail.text).toContain('LC-1');
    expect(mail.text).toContain('EC-1');
    expect(mail.text).not.toContain('RC-FAR');
    expect(mail.text).toContain('1 200,00 MAD');
    expect(mail.text).toContain(`${APP}/a/comptabilite/portefeuille`);
    expect(mail.text).toContain("Aujourd'hui");
    expect(mail.fromName).toBeUndefined(); // from Mosaid, like the owner summary
    expect(JSON.stringify(s)).not.toMatch(/@|Société/);
    expect(await outbox(A.id)).toEqual([{ kind: 'instrument_due', status: 'sent', period_key: today }]);

    const again = recordingMailer();
    await runNotifications(deps(again, noon(today)), { dryRun: false });
    expect(to(again.sent, A.owner)).toHaveLength(0); // same day: nothing twice
    expect(await outbox(A.id)).toHaveLength(1);
  });

  it('the next day sends a new digest for that day only (period key = the day), without yesterday items', async () => {
    const A = await company();
    await payIn(A.L, 'cheque', 111100, 'D-A', shift(today, 3));
    await payIn(A.L, 'cheque', 222200, 'D-B', shift(today, 4));
    const day1 = recordingMailer();
    await runNotifications(deps(day1, noon(today)), { dryRun: false });
    expect(to(day1.sent, A.owner)).toHaveLength(1);
    expect(to(day1.sent, A.owner)[0]!.text).toContain('D-A');
    expect(to(day1.sent, A.owner)[0]!.text).not.toContain('D-B');
    const day2 = recordingMailer();
    await runNotifications(deps(day2, noon(shift(today, 1))), { dryRun: false });
    const second = to(day2.sent, A.owner);
    expect(second).toHaveLength(1);
    expect(second[0]!.text).toContain('D-B'); // due in 3 days from tomorrow
    expect(second[0]!.text).not.toContain('D-A'); // D-A was due in 3 days yesterday, due in 2 days today
    expect((await outbox(A.id)).map((r) => r.period_key)).toEqual([today, shift(today, 1)]);
  });

  it('the setting off, or the master switch off: no mail and no outbox row', async () => {
    const off = await company({ instruments: false });
    const master = await company({ master: false });
    for (const c of [off, master]) await payIn(c.L, 'cheque', 55500, 'OFF-1', shift(today, 3));
    const m = recordingMailer();
    await runNotifications(deps(m, noon(today)), { dryRun: false });
    expect(to(m.sent, off.owner)).toHaveLength(0);
    expect(to(m.sent, master.owner)).toHaveLength(0);
    expect(await outbox(off.id)).toHaveLength(0);
    expect(await outbox(master.id)).toHaveLength(0);
  });

  it('company isolation: each owner gets only their own company items', async () => {
    const A = await company();
    const B = await company();
    await payIn(A.L, 'cheque', 17171, 'ISO-A', shift(today, 3));
    await payIn(B.L, 'cheque', 28282, 'ISO-B', shift(today, 3));
    const m = recordingMailer();
    await runNotifications(deps(m, noon(today)), { dryRun: false });
    const a = to(m.sent, A.owner);
    const b = to(m.sent, B.owner);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]!.text).toContain('ISO-A');
    expect(a[0]!.text).not.toContain('ISO-B');
    expect(b[0]!.text).toContain('ISO-B');
    expect(b[0]!.text).not.toContain('ISO-A');
  });

  it('closed items (cleared / cancelled) send nothing; a company with nothing due gets no empty digest', async () => {
    const A = await company();
    const cleared = await payIn(A.L, 'cheque', 61000, 'CL-1', shift(today, 3));
    const cancelled = await payIn(A.L, 'cheque', 62000, 'CA-1', shift(today, 0));
    await t.asUser(A.L.as('finance'), (q) => q("SELECT app.set_payment_status($1, 'cleared'::app.payment_status, '2026-09-08'::date)", [cleared]));
    await t.asUser(A.L.as('finance'), (q) => q("SELECT app.set_payment_status($1, 'cancelled'::app.payment_status, '2026-09-08'::date)", [cancelled]));
    const empty = await company();
    const m = recordingMailer();
    await runNotifications(deps(m, noon(today)), { dryRun: false });
    expect(to(m.sent, A.owner)).toHaveLength(0);
    expect(to(m.sent, empty.owner)).toHaveLength(0);
  });

  it('dry run / no provider: the row is a preview, nothing leaves, and a later live run still sends', async () => {
    const A = await company();
    await payIn(A.L, 'cheque', 73000, 'PV-1', shift(today, 7));
    const dry = recordingMailer(false);
    const s = await runNotifications(deps(dry, noon(today)), { dryRun: true });
    expect(dry.sent).toHaveLength(0);
    expect(s.live).toBe(false);
    expect(await outbox(A.id)).toEqual([{ kind: 'instrument_due', status: 'preview', period_key: today }]);
    const live = recordingMailer();
    await runNotifications(deps(live, noon(today)), { dryRun: false });
    expect(to(live.sent, A.owner)).toHaveLength(1);
    expect(await outbox(A.id)).toEqual([{ kind: 'instrument_due', status: 'sent', period_key: today }]);
  });

  it('a refused send is a failed row (retried by a later run of the same day); an unknown answer is never retried', async () => {
    const A = await company();
    await payIn(A.L, 'cheque', 84000, 'FL-1', shift(today, 3));
    const refusing: Mailer = { live: true, send: () => Promise.reject(new Error('mail_send_status:503')) };
    const s = await runNotifications(deps(refusing, noon(today)), { dryRun: false });
    expect(s.failed).toBeGreaterThanOrEqual(1);
    expect(await outbox(A.id)).toEqual([{ kind: 'instrument_due', status: 'failed', period_key: today }]);
    const retry = recordingMailer();
    await runNotifications(deps(retry, noon(today)), { dryRun: false });
    expect(to(retry.sent, A.owner)).toHaveLength(1);

    const B = await company();
    await payIn(B.L, 'cheque', 85000, 'UK-1', shift(today, 3));
    const silent: Mailer = { live: true, send: () => Promise.reject(new Error('timeout')) };
    expect((await runNotifications(deps(silent, noon(today)), { dryRun: false })).unknown).toBeGreaterThanOrEqual(1);
    const after = recordingMailer();
    await runNotifications(deps(after, noon(today)), { dryRun: false });
    expect(to(after.sent, B.owner)).toHaveLength(0);
  });

  it('weekend: a Saturday or Sunday reminder goes out on the Friday, once; Saturday and Sunday runs send nothing', async () => {
    const A = await company();
    const friday = shift(today, 2);
    await payIn(A.L, 'cheque', 91000, 'WE-SAT', shift(friday, 1));
    await payIn(A.L, 'cheque', 92000, 'WE-SUN', shift(friday, 2));
    await payIn(A.L, 'cheque', 93000, 'WE-MON', shift(friday, 3)); // Monday: reminded on Friday (3 days) and again on Monday (the day)
    const fri = recordingMailer();
    await runNotifications(deps(fri, noon(friday)), { dryRun: false });
    const mail = to(fri.sent, A.owner);
    expect(mail).toHaveLength(1);
    expect(mail[0]!.text.match(/n° WE-SAT/g)).toHaveLength(1);
    expect(mail[0]!.text.match(/n° WE-SUN/g)).toHaveLength(1);
    expect(mail[0]!.text).toContain('n° WE-MON'); // due Monday: its 3-day reminder is this Friday
    expect(mail[0]!.text).toContain('Dans 3 jours');
    expect(mail[0]!.text).toContain('Demain');
    expect(mail[0]!.text).toContain('Dans 2 jours');
    for (const d of [shift(friday, 1), shift(friday, 2)]) {
      const wk = recordingMailer();
      await runNotifications(deps(wk, noon(d)), { dryRun: false });
      expect(to(wk.sent, A.owner)).toHaveLength(0);
    }
    const mon = recordingMailer();
    await runNotifications(deps(mon, noon(shift(friday, 3))), { dryRun: false });
    expect(to(mon.sent, A.owner)[0]!.text).toContain('WE-MON');
    expect((await outbox(A.id)).map((r) => r.period_key)).toEqual([friday, shift(friday, 3)]);
  });

  it('Arabic owner: Arabic subject and text, Western digits; no link line without a web app origin', async () => {
    const A = await company({ lang: 'ar' });
    await payOut(A.L, 450000, 'AR-1', shift(today, 3));
    const m = recordingMailer();
    await runNotifications(deps(m, noon(today), { appUrl: '' }), { dryRun: false });
    const mail = to(m.sent, A.owner)[0]!;
    expect(mail.subject).toMatch(/استحقاقات/);
    expect(mail.text).toContain('AR-1');
    expect(mail.text).toContain('4 500,00 درهم');
    expect(mail.text).not.toMatch(/[\u0660-\u0669]/);
    expect(mail.text).not.toContain('/a/comptabilite');
  });
});
