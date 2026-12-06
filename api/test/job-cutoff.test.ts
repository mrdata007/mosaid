// 1351: scheduled jobs obey the trial cutoff (app._plan_access). A company that is read-only (day 30),
// blocked (day 60) or locked gets no automatic e-mail (mail job, customer payment reminders), no automatic
// collection reminder and no finance-agent run; a paying (active) or trial-full company still does.
// (The inbox reading queue has its own test in inbox-reader-worker.test.ts.)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { recordingMailer } from '../src/mail/mailer.js';
import { runNotifications } from '../src/mail/run.js';

let t: TestDb;
let today = '';
const SECRET = 'k'.repeat(40);

const admin = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(sql, params));
const shift = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const setPlan = (c: InvoicingCo, state: string, endOffset: number) =>
  admin(`UPDATE companies SET plan_state = $2::app.plan_state, trial_ends_on = app._casablanca_day(now()) + $3::int WHERE id = $1`, [c.co.companyId, state, endOffset]);

/** Plan situations: [label, state, trial end offset in days from today, may the jobs act?] */
const CASES = [
  ['trial, day 1', 'trial', 29, true],
  ['trial, last full day', 'trial', 1, true],
  ['paid', 'active', 0, true],
  ['read-only (day 30)', 'trial', 0, false],
  ['read-only (day 59)', 'trial', -29, false],
  ['blocked (day 60)', 'trial', -30, false],
  ['locked by the admin', 'locked', 10, false],
] as const;

let n = 0;
async function company(): Promise<{ L: InvoicingCo; client: string; owner: string }> {
  n += 1;
  const L = await seedInvoicing(t, `Coupure ${n}`);
  for (const back of [60, 45]) {
    const inv = await createInvoice(t, L.as('office'), L.p.customer, [serviceLine(10000)], shift(today, -back));
    await approveInvoiceText(t, L, inv);
    await postInvoice(t, L.as('office'), inv);
  }
  const client = `coupure-client${n}@exemple.ma`;
  const owner = `coupure-patron${n}@exemple.ma`;
  await admin(`UPDATE customers SET email = $2 WHERE id = $1`, [L.p.customer, client]);
  await admin(`UPDATE company_legal_details SET legal_name = $2, email = $3 WHERE company_id = $1`, [L.co.companyId, `Coupure ${n} SARL`, `contact${n}@societe.example`]);
  // Relances is on by default (1451) and silences the legacy C1: this test is about C1, so switch it off.
  await admin(`INSERT INTO collection_settings (company_id, enabled) VALUES ($1, false) ON CONFLICT (company_id) DO UPDATE SET enabled = false`, [L.co.companyId]);
  await admin(`INSERT INTO mail_settings (company_id, master_on, c1_on, i1_on, daily_cap) VALUES ($1, true, true, true, 200)`, [L.co.companyId]);
  await admin(
    `INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())
     ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, email_verified_at = now()`,
    [L.co.userIds.owner, owner],
  );
  await admin(`INSERT INTO mail_member_prefs (company_id, user_id, owner_summary) VALUES ($1, $2, true)`, [L.co.companyId, L.co.userIds.owner]);
  return { L, client, owner };
}

beforeAll(async () => {
  t = await createTestDb();
  today = (await admin<{ d: string }>(`SELECT to_char(app._casablanca_day(now()), 'YYYY-MM-DD') AS d`))[0]!.d;
});
afterAll(async () => {
  await t.db.close();
});

describe('automatic e-mails (mail job)', () => {
  it.each(CASES)('%s', async (_label, state, offset, acts) => {
    const c = await company();
    await setPlan(c.L, state, offset);
    // A Monday on or after today: the weekly payment reminder and owner summary are due.
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const monday = shift(today, (8 - dow) % 7);
    const mailer = recordingMailer();
    await runNotifications({ db: t.db, mailer, publicUrl: 'https://mosaid.example', secret: SECRET, at: new Date(`${monday}T12:00:00Z`) }, { dryRun: false });
    const mine = mailer.sent.filter((m) => m.to === c.client || m.to === c.owner);
    if (acts) expect(mine.map((m) => m.to).sort()).toEqual([c.client, c.owner].sort());
    else expect(mine).toEqual([]);
    const outbox = await admin<{ k: number }>(`SELECT count(*)::int AS k FROM mail_outbox WHERE company_id = $1`, [c.L.co.companyId]);
    expect(outbox[0]!.k > 0).toBe(acts);
  });
});

describe('automatic collection reminders (app.collection_due)', () => {
  it.each(CASES)('%s', async (_label, state, offset, acts) => {
    const c = await company();
    await t.asUser(c.L.as('owner'), (q) => q(`SELECT app.collection_settings_set('{"enabled":true,"mode":"auto_email"}'::jsonb)`));
    await setPlan(c.L, state, offset);
    const due = await admin<{ company_id: string }>(`SELECT company_id::text AS company_id FROM app.collection_due($1::date)`, [today]);
    expect(due.some((r) => r.company_id === c.L.co.companyId)).toBe(acts);
  });
});

describe('finance agent (already paused by finance._as_owner outside full access; pinned here)', () => {
  it.each(CASES)('%s', async (_label, state, offset, acts) => {
    const c = await company();
    await t.asUser(c.L.as('owner'), (q) => q(`SELECT app.set_company_finance_agent(true, '2026-11-27', 'on', false)`));
    await setPlan(c.L, state, offset);
    const run = await admin<{ r: { status?: string } }>(`SELECT finance.run_letter($1::uuid) AS r`, [c.L.co.companyId]);
    expect(run[0]!.r.status === 'paused').toBe(!acts);
    const letters = await admin<{ k: number }>(`SELECT count(*)::int AS k FROM public.finance_letters WHERE company_id = $1`, [c.L.co.companyId]);
    if (!acts) expect(letters[0]!.k).toBe(0);
  });
});
