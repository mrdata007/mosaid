// 1455: the billing e-mails' due list, the log (at most one e-mail per company and event), the exclusions, the TTC amounts, and
// the owner's own views (price grid, RISMA invoices): rights.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const asMailer = async <T extends object>(text: string, params: unknown[] = []): Promise<T[]> => {
  await t.db.exec('BEGIN');
  try {
    await t.db.exec('SET LOCAL ROLE app_mailer');
    const rows = await t.db.query<T>(text, params);
    await t.db.exec('COMMIT');
    return rows;
  } catch (e) {
    await t.db.exec('ROLLBACK');
    throw e;
  }
};
const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;
const plus = async (d: string, n: number) => (await sql<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [d, n]))[0]!.d;

interface Opts {
  state?: 'trial' | 'active' | 'locked';
  trialEnd?: string;
  /** paid_until (the grace is paid_until + 10 unless `graceUntil`) */
  paidUntil?: string;
  graceUntil?: string;
  createdDaysAgo?: number;
  mail?: boolean;
  email?: string | null;
  verified?: boolean;
  test?: boolean;
  tier?: string;
  period?: 'semiannual' | 'yearly';
  subscription?: boolean;
}

let seq = 0;
/** One company in the wanted state, with a verified owner e-mail and the mail switch on (unless said otherwise). */
async function company(o: Opts): Promise<string> {
  const co = await seedCompany(t, `Billing ${++seq} SARL`);
  const id = co.companyId;
  const state = o.state ?? 'trial';
  await sql(`UPDATE public.companies SET plan_state = $2::app.plan_state, trial_ends_on = $3::date, created_at = now() - make_interval(days => $4::int) WHERE id = $1`, [
    id,
    state,
    o.trialEnd ?? (await plus(await today(), 30)),
    o.createdDaysAgo ?? 23,
  ]);
  if (o.paidUntil) {
    const grace = o.graceUntil ?? (await plus(o.paidUntil, 10));
    await sql(`UPDATE public.companies SET paid_until = $2::date, grace_until = $3::date WHERE id = $1`, [id, o.paidUntil, grace]);
  }
  // `mail: false` = the company's own mail master switch is off: billing e-mails are service mail and ignore it
  if (o.mail === false) await sql(`INSERT INTO public.mail_settings (company_id, master_on) VALUES ($1, false)`, [id]);
  if (o.email !== null) {
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, $3)`, [
      co.userIds.owner,
      o.email ?? `owner${seq}@mosaid.test`,
      (o.verified ?? true) ? new Date().toISOString() : null,
    ]);
  }
  if (o.test) await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [id]);
  if (o.subscription ?? state === 'active') {
    const tier = o.tier ?? 'pro';
    const period = o.period ?? 'semiannual';
    const ht = (await sql<{ v: string }>(`SELECT app._subscription_price_centimes($1, $2)::text AS v`, [tier, period]))[0]!.v;
    await sql(
      `INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status)
       VALUES ($1, $2, $3, $4::bigint, $4::bigint, $5, 'active')`,
      [id, tier, period, ht, `MOS-${id.replaceAll('-', '').slice(0, 4)}-2612`],
    );
  }
  return id;
}

interface Due {
  company_id: string;
  kind: string;
  anchor: string;
  owner_email: string;
  ht_centimes: string | null;
  vat_centimes: string | null;
  ttc_centimes: string | null;
  payment_ref: string | null;
  lang: string;
}
const due = async (day: string): Promise<Due[]> =>
  asMailer<Due>(`SELECT company_id, kind, anchor::text AS anchor, owner_email, ht_centimes::text, vat_centimes::text, ttc_centimes::text, payment_ref, lang FROM app.billing_mail_due($1::date)`, [day]);

/** 1632: the first trial end that is locked without read-only days. The migration fixes it (today + 8); a test moves it. */
const lockFrom = (day: string) =>
  t.db.query(`CREATE OR REPLACE FUNCTION app._trial_lock_from() RETURNS date LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT '${day}'::date $$`);
const kindsOf = async (id: string, day: string) => (await due(day)).filter((r) => r.company_id === id).map((r) => r.kind).sort();
const claim = async (id: string, kind: string, anchor: string, day: string) =>
  (await asMailer<{ ok: boolean }>(`SELECT app.billing_mail_claim($1, $2, $3::date, $4::date) AS ok`, [id, kind, anchor, day]))[0]!.ok;
const finish = (id: string, kind: string, anchor: string, state: string, error: string | null = null) =>
  asMailer(`SELECT app.billing_mail_finish($1, $2, $3::date, $4, $5)`, [id, kind, anchor, state, error]);

beforeAll(async () => {
  t = await createTestDb();
  await lockFrom('infinity'); // the trials from before 1632 (30 read-only days); the new ones have their own test
}, 240_000);
afterAll(async () => {
  await t.db.close();
});

describe('each trigger day', () => {
  it('trial: 7 days (and one catch-up day), 1 day, read-only reached (and one catch-up day)', async () => {
    const d = await today();
    const E = await plus(d, 20); // trial ends in 20 days; created 23 days ago (a 43-day trial: not short)
    const id = await company({ trialEnd: E });
    const at = async (n: number) => kindsOf(id, await plus(E, n));
    expect(await at(-8)).toEqual([]);
    expect(await at(-7)).toEqual(['trial_7d']);
    expect(await at(-6)).toEqual(['trial_7d']); // catch-up
    expect(await at(-5)).toEqual([]);
    expect(await at(-2)).toEqual([]);
    expect(await at(-1)).toEqual(['trial_1d']);
    expect(await at(0)).toEqual(['trial_readonly']); // first read-only day: not trial_1d
    expect(await at(1)).toEqual(['trial_readonly']); // catch-up
    expect(await at(2)).toEqual([]);
    expect(await at(29)).toEqual([]);
    expect(await at(30)).toEqual([]); // blocked: nothing more is said
    expect((await due(await plus(E, -7))).find((r) => r.company_id === id)!.anchor).toBe(E);
  });

  it('1632: a trial that locks at its end gets trial_off_1d on its last day and trial_off when locked (one catch-up day), nothing about read-only days', async () => {
    const d = await today();
    const E = await plus(d, 20); // 43 days long: an old trial like this gets trial_7d
    const id = await company({ trialEnd: E });
    await lockFrom(E);
    try {
      const got: Record<number, string[]> = {};
      for (let n = -8; n <= 31; n++) {
        const k = await kindsOf(id, await plus(E, n));
        if (k.length > 0) got[n] = k;
      }
      expect(got).toEqual({ [-1]: ['trial_off_1d'], 0: ['trial_off'], 1: ['trial_off'] });
      expect(await claim(id, 'trial_off', E, E)).toBe(true);
      expect(await claim(id, 'trial_off', E, E)).toBe(false); // at most once
      // paid before the e-mail left: nothing is due any more
      const paid = await company({ state: 'active', trialEnd: E });
      expect(await kindsOf(paid, E)).toEqual([]);
    } finally {
      await lockFrom('infinity');
    }
  });

  it('a trial that lasts 7 days or less gets no 7-day warning', async () => {
    const d = await today();
    const id = await company({ trialEnd: await plus(d, 7), createdDaysAgo: 0 }); // a 7-day trial
    expect(await kindsOf(id, d)).toEqual([]);
    // 1578: this was ['trial_7d'] (the rule was "more than 7 days"); now a trial needs 14 days or more for it
    const id2 = await company({ trialEnd: await plus(d, 7), createdDaysAgo: 1 }); // an 8-day trial
    expect(await kindsOf(id2, d)).toEqual([]);
  });

  // 1578: the trial is 7 days since 1560/1574. Its whole life, day by day (day 0 = sign-up, trial_ends_on = day 7).
  it('1578: a 7-day sign-up trial never gets trial_7d; trial_1d on day 6, read-only on day 7 (+1), lock warning on day 30 (+1)', async () => {
    const d = await today();
    const id = await company({ trialEnd: await plus(d, 7), createdDaysAgo: 0 });
    const day = async (n: number) => kindsOf(id, await plus(d, n));
    for (let n = 0; n <= 5; n++) expect(await day(n), `day ${n}`).toEqual([]);
    expect(await day(6)).toEqual(['trial_1d']);
    expect(await day(7)).toEqual(['trial_readonly']);
    expect(await day(8)).toEqual(['trial_readonly']); // catch-up
    for (const n of [9, 29, 32]) expect(await day(n), `day ${n}`).toEqual([]);
    expect(await day(30)).toEqual(['trial_lock_7d']); // trial_ends_on + 23
    expect(await day(31)).toEqual(['trial_lock_7d']); // catch-up
    expect(await day(37)).toEqual([]); // blocked
  });

  it('1578: a 30-day trial from sign-up still gets trial_7d on trial_ends_on - 7 and - 6, as before', async () => {
    const d = await today();
    const E = await plus(d, 30);
    const id = await company({ trialEnd: E, createdDaysAgo: 0 });
    const at = async (n: number) => kindsOf(id, await plus(E, n));
    expect(await at(-8)).toEqual([]);
    expect(await at(-7)).toEqual(['trial_7d']);
    expect(await at(-6)).toEqual(['trial_7d']);
    expect(await at(-5)).toEqual([]);
    expect(await at(-1)).toEqual(['trial_1d']);
  });

  it('1578: a trial set by staff counts from the day staff set it, not from the company creation', async () => {
    const d = await today();
    const setTrial = (id: string, days: number) => sql(`SELECT app.admin_set_plan($1, 'trial', $2, 'test')`, [id, days]);
    // a company made 20 days ago, put on a 7-day trial today (PR #820's default): no « 7 jours » e-mail today or tomorrow
    const short = await company({ createdDaysAgo: 20 });
    await setTrial(short, 7);
    expect(await kindsOf(short, d)).toEqual([]);
    expect(await kindsOf(short, await plus(d, 1))).toEqual([]);
    expect(await kindsOf(short, await plus(d, 6))).toEqual(['trial_1d']);
    // 13 days: still short; 14 days: long enough
    const c13 = await company({ createdDaysAgo: 20 });
    await setTrial(c13, 13);
    expect(await kindsOf(c13, await plus(d, 6))).toEqual([]);
    expect(await kindsOf(c13, await plus(d, 7))).toEqual([]);
    const c14 = await company({ createdDaysAgo: 20 });
    await setTrial(c14, 14);
    expect(await kindsOf(c14, await plus(d, 7))).toEqual(['trial_7d']);
    expect(await kindsOf(c14, await plus(d, 8))).toEqual(['trial_7d']);
    // a 30-day pilot set by staff: day 23 (and 24)
    const pilot = await company({ createdDaysAgo: 20 });
    await setTrial(pilot, 30);
    expect(await kindsOf(pilot, await plus(d, 22))).toEqual([]);
    expect(await kindsOf(pilot, await plus(d, 23))).toEqual(['trial_7d']);
    expect(await kindsOf(pilot, await plus(d, 24))).toEqual(['trial_7d']);
    // a 7-day sign-up trial that staff extend to 30 days from today: the new end is a long trial
    const ext = await company({ trialEnd: await plus(d, 7), createdDaysAgo: 0 });
    await setTrial(ext, 30);
    expect(await kindsOf(ext, await plus(d, 23))).toEqual(['trial_7d']);
  });

  it('1578: a trial end changed outside admin_set_plan falls back to the creation day', async () => {
    const d = await today();
    const id = await company({ createdDaysAgo: 20 });
    await sql(`SELECT app.admin_set_plan($1, 'trial', 7, 'test')`, [id]);
    // the end moved by hand afterwards (not by admin_set_plan): the plan event no longer describes the current trial
    await sql(`UPDATE public.companies SET trial_ends_on = $2::date WHERE id = $1`, [id, await plus(d, 10)]);
    expect(await kindsOf(id, await plus(d, 3))).toEqual(['trial_7d']); // 10 + 20 = a 30-day trial counted from creation
  });

  it('renewal: 10 days and 3 days before paid_until (each with one catch-up day)', async () => {
    const d = await today();
    const P = await plus(d, 40);
    const id = await company({ state: 'active', paidUntil: P });
    const at = async (n: number) => kindsOf(id, await plus(P, n));
    expect(await at(-11)).toEqual([]);
    expect(await at(-10)).toEqual(['renewal_10']);
    expect(await at(-9)).toEqual(['renewal_10']);
    expect(await at(-8)).toEqual([]);
    expect(await at(-4)).toEqual([]);
    expect(await at(-3)).toEqual(['renewal_3']);
    expect(await at(-2)).toEqual(['renewal_3']);
    expect(await at(-1)).toEqual([]);
    expect(await at(0)).toEqual([]);
  });

  it('overdue: 3 days after paid_until; the last warning on the day before the end of the grace; nothing once read-only', async () => {
    const d = await today();
    const P = await plus(d, 40);
    const id = await company({ state: 'active', paidUntil: P }); // grace_until = P + 10
    const at = async (n: number) => kindsOf(id, await plus(P, n));
    expect(await at(1)).toEqual([]);
    expect(await at(2)).toEqual([]);
    expect(await at(3)).toEqual(['overdue_3']);
    expect(await at(4)).toEqual(['overdue_3']);
    expect(await at(5)).toEqual([]);
    expect(await at(8)).toEqual([]);
    expect(await at(9)).toEqual(['grace_end']);
    expect(await at(10)).toEqual(['grace_end']);
    expect((await due(await plus(P, 9))).find((r) => r.company_id === id)!.anchor).toBe(await plus(P, 10));
    expect(await at(11)).toEqual([]); // read-only from here: no template yet, nothing is sent
    expect(await at(40)).toEqual([]);
  });

  it('a grace that staff pushed later moves the last warning with it', async () => {
    const d = await today();
    const P = await plus(d, 40);
    const id = await company({ state: 'active', paidUntil: P, graceUntil: await plus(P, 20) });
    expect(await kindsOf(id, await plus(P, 9))).toEqual([]);
    expect(await kindsOf(id, await plus(P, 19))).toEqual(['grace_end']);
    expect(await kindsOf(id, await plus(P, 20))).toEqual(['grace_end']);
  });
});

describe('amounts: TTC first, VAT 20 %, to the centime', () => {
  it.each([
    ['atelier', 'semiannual', 179400, 35880, 215280],
    ['pro', 'semiannual', 479400, 95880, 575280],
    ['marches', 'yearly', 1600000, 320000, 1920000],
  ] as const)('%s %s: HT %i, VAT %i, TTC %i centimes, with the reference of the plan choice', async (tier, period, ht, vat, ttc) => {
    const d = await today();
    const P = await plus(d, 10);
    const id = await company({ state: 'active', paidUntil: P, tier, period });
    const row = (await due(d)).find((r) => r.company_id === id)!;
    expect(row.kind).toBe('renewal_10');
    expect([Number(row.ht_centimes), Number(row.vat_centimes), Number(row.ttc_centimes)]).toEqual([ht, vat, ttc]);
    expect(row.payment_ref).toBe(`MOS-${id.replaceAll('-', '').slice(0, 4)}-2612`);
  });

  it('1518: a trial e-mail with a first semiannual choice and a renewal both have zero setup fee', async () => {
    const d = await today();
    const trial = await company({ trialEnd: await plus(d, 7) });
    // the snapshot a plan choice takes for a trial company: Atelier quarter 897,00 + setup 990,00 HT
    await sql(
      `INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status, setup_ht_centimes)
       VALUES ($1, 'atelier', 'semiannual', 179400, 179400, $2, 'pending', 0)`,
      [trial, `MOS-${trial.replaceAll('-', '').slice(0, 4)}-2612`],
    );
    const row = (await due(d)).find((r) => r.company_id === trial)!;
    expect(row.kind).toBe('trial_7d');
    expect([Number(row.ht_centimes), Number(row.vat_centimes), Number(row.ttc_centimes)]).toEqual([179400, 35880, 215280]);
    // a paid company (a payment exists): a fee left on the row by mistake is never stated
    const P = await plus(d, 10);
    const paid = await company({ state: 'active', paidUntil: P, tier: 'atelier', period: 'semiannual' });
    await sql(`UPDATE app.company_subscriptions SET setup_ht_centimes = 99000 WHERE company_id = $1`, [paid]);
    await sql(
      `INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                                              list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
       VALUES ($1, $2, $3::date, 'VIR-OLD-1', 'atelier', 'Atelier', 'quarterly', $3::date, $3::date + 30, 89700, 89700, 2000, 17940, 107640, $4, $3::date, '{}', '{}')`,
      [paid, randomUUID(), d, `FAC-1999-${String(seq).padStart(4, '0')}`],
    );
    const renew = (await due(d)).find((r) => r.company_id === paid)!;
    expect(renew.kind).toBe('renewal_10');
    expect([Number(renew.ht_centimes), Number(renew.ttc_centimes)]).toEqual([179400, 215280]);
  });

  it('review C of #646: a legacy monthly company is never asked for a monthly amount in any paid e-mail (renewal_10, renewal_3, overdue_3, grace_end)', async () => {
    const d = await today();
    const P = await plus(d, 40);
    const id = await company({ state: 'active', paidUntil: P, tier: 'atelier', period: 'semiannual' });
    const oldRef = `MOS-${id.replaceAll('-', '').slice(0, 4)}-2612`;
    // the row and its payment as a version before 1392 wrote them (the 1518 guards are newer: bypassed here only)
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE app.company_subscriptions SET period = 'monthly', amount_ht_centimes = 29900, list_ht_centimes = 29900 WHERE company_id = $1`, [id]);
      await q(
        `INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                                                list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
         VALUES ($1, $2, $3::date, $4, 'atelier', 'Atelier', 'monthly', $3::date, $3::date + 29, 29900, 29900, 2000, 5980, 35880, $5, $3::date, '{}', '{}')`,
        [id, randomUUID(), d, oldRef, `FAC-1997-${String(seq).padStart(4, '0')}`],
      );
    });
    const next = (await sql<{ r: string }>(`SELECT app._subscription_next_ref($1) AS r`, [id]))[0]!.r;
    for (const [kind, day] of [['renewal_10', await plus(P, -10)], ['renewal_3', await plus(P, -3)], ['overdue_3', await plus(P, 3)], ['grace_end', await plus(P, 9)]] as const) {
      const rows = await asMailer<Due & { period: string; monthly_closed: boolean; yearly_ht_centimes: string; yearly_vat_centimes: string; yearly_ttc_centimes: string }>(
        `SELECT company_id, kind, ht_centimes::text, vat_centimes::text, ttc_centimes::text, payment_ref, period, monthly_closed,
                yearly_ht_centimes::text, yearly_vat_centimes::text, yearly_ttc_centimes::text
           FROM app.billing_mail_due($1::date) WHERE company_id = $2`, [day, id]);
      expect(rows.map((r) => r.kind), kind).toEqual([kind]);
      const r = rows[0]!;
      // six months of its tier, no setup fee (it already paid), and the year as the other choice: never 299,00 / 358,80 monthly
      expect([r.period, r.monthly_closed, Number(r.ht_centimes), Number(r.vat_centimes), Number(r.ttc_centimes)], kind).toEqual(['semiannual', true, 179400, 35880, 215280]);
      expect([Number(r.yearly_ht_centimes), Number(r.yearly_vat_centimes), Number(r.yearly_ttc_centimes)], kind).toEqual([299000, 59800, 358800]);
      // the reference a semiannual / yearly choice recorded now gets
      expect(r.payment_ref, kind).toBe(next);
    }
    // an ordinary semiannual company: the period it pays, not closed, no yearly alternative
    const q = await company({ state: 'active', paidUntil: P, tier: 'atelier', period: 'semiannual' });
    const qr = (await asMailer<{ period: string; monthly_closed: boolean; yearly_ttc_centimes: string | null; ttc_centimes: string }>(
      `SELECT period, monthly_closed, yearly_ttc_centimes::text, ttc_centimes::text FROM app.billing_mail_due($1::date) WHERE company_id = $2`, [await plus(P, -10), q]))[0]!;
    expect(qr).toEqual({ period: 'semiannual', monthly_closed: false, yearly_ttc_centimes: null, ttc_centimes: '215280' });
  });

  it('a trial e-mail states no amount; a paid one needs a plan choice (no choice, no e-mail)', async () => {
    const d = await today();
    const trial = await company({ trialEnd: await plus(d, 7) });
    const row = (await due(d)).find((r) => r.company_id === trial)!;
    expect(row.ttc_centimes).toBeNull();
    const noChoice = await company({ state: 'active', paidUntil: await plus(d, 10), subscription: false });
    expect(await kindsOf(noChoice, d)).toEqual([]);
  });
});

describe('who is left out', () => {
  it('test companies, no verified owner e-mail, locked, free accounts without dates, a non-owner address', async () => {
    const d = await today();
    const E = await plus(d, 7);
    const ok = await company({ trialEnd: E });
    const test = await company({ trialEnd: E, test: true });
    const off = await company({ trialEnd: E, mail: false }); // own mail switch off: still gets the service e-mail
    const none = await company({ trialEnd: E, email: null });
    const unverified = await company({ trialEnd: E, verified: false });
    const locked = await company({ state: 'locked', trialEnd: E });
    const free = await company({ state: 'active', subscription: false }); // active by hand, no dates: nothing to remind
    const rows = (await due(d)).map((r) => r.company_id);
    expect(rows).toContain(ok);
    expect(rows, 'mail switch off').toContain(off);
    for (const [name, id] of Object.entries({ test, none, unverified, locked, free })) expect(rows, name).not.toContain(id);
    // the e-mail goes to the owner's address, never to another member's
    const other = await company({ trialEnd: E });
    const admin = (await sql<{ id: string }>(`SELECT m.user_id AS id FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id WHERE m.company_id = $1 AND NOT r.is_owner LIMIT 1`, [other]))[0]!.id;
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, 'someone-else@mosaid.test', now())`, [admin]);
    const row = (await due(d)).find((r) => r.company_id === other)!;
    expect(row.owner_email).toBe(`owner${seq}@mosaid.test`);
  });

  it('the language is the owner\'s own (French by default)', async () => {
    const d = await today();
    const id = await company({ trialEnd: await plus(d, 7) });
    expect((await due(d)).find((r) => r.company_id === id)!.lang).toBe('fr');
    const owner = (await sql<{ id: string }>(`SELECT m.user_id AS id FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id WHERE m.company_id = $1 AND r.is_owner`, [id]))[0]!.id;
    await sql(`UPDATE public.users SET preferred_language = 'ar' WHERE id = $1`, [owner]);
    expect((await due(d)).find((r) => r.company_id === id)!.lang).toBe('ar');
  });
});

describe('the log: at most one e-mail per company and event', () => {
  it('claim, then nothing: not again the same day, not on the catch-up day, not after a second run', async () => {
    const d = await today();
    const E = await plus(d, 7);
    const id = await company({ trialEnd: E });
    expect(await claim(id, 'trial_7d', E, d)).toBe(true);
    expect(await claim(id, 'trial_7d', E, d)).toBe(false); // a second run at the same moment
    expect(await kindsOf(id, d)).toEqual([]); // claimed rows are not due
    await finish(id, 'trial_7d', E, 'sent');
    expect(await claim(id, 'trial_7d', E, d)).toBe(false);
    expect(await kindsOf(id, await plus(d, 1))).toEqual([]); // the catch-up day
    // another event of the same company is still due
    expect(await kindsOf(id, await plus(E, -1))).toEqual(['trial_1d']);
  });

  it('a refused send is tried again, three attempts in all; no answer is never tried again', async () => {
    const d = await today();
    const P = await plus(d, 10);
    const id = await company({ state: 'active', paidUntil: P });
    for (let n = 1; n <= 3; n++) {
      expect(await kindsOf(id, d), `attempt ${n} is due`).toEqual(['renewal_10']);
      expect(await claim(id, 'renewal_10', P, d)).toBe(true);
      await finish(id, 'renewal_10', P, 'failed', 'mail_send_status:500');
    }
    expect(await kindsOf(id, d)).toEqual([]);
    expect(await claim(id, 'renewal_10', P, d)).toBe(false);
    const row = (await sql<{ state: string; attempts: number; error: string }>(`SELECT state, attempts, error FROM app.billing_mail_log WHERE company_id = $1`, [id]))[0]!;
    expect(row).toEqual({ state: 'failed', attempts: 3, error: 'mail_send_status:500' });

    const P2 = await plus(d, 3);
    const id2 = await company({ state: 'active', paidUntil: P2 });
    expect(await claim(id2, 'renewal_3', P2, d)).toBe(true);
    await finish(id2, 'renewal_3', P2, 'unknown', 'mail_send_unknown');
    expect(await kindsOf(id2, d)).toEqual([]);
    expect(await claim(id2, 'renewal_3', P2, d)).toBe(false);
  });

  it('a new paid_until (a payment) is a new event: the next period gets its own reminders', async () => {
    const d = await today();
    const P = await plus(d, 10);
    const id = await company({ state: 'active', paidUntil: P });
    expect(await claim(id, 'renewal_10', P, d)).toBe(true);
    await finish(id, 'renewal_10', P, 'sent');
    const P2 = await plus(P, 90);
    await sql(`UPDATE public.companies SET paid_until = $2::date, grace_until = $2::date + 10 WHERE id = $1`, [id, P2]);
    expect(await kindsOf(id, await plus(P2, -10))).toEqual(['renewal_10']);
  });

  it('the claim checks the company again: a test company, or paid in the meantime = false', async () => {
    const d = await today();
    const E = await plus(d, 7);
    const a = await company({ trialEnd: E, mail: false });
    expect(await claim(a, 'trial_7d', E, d), 'own mail switch off does not stop it').toBe(true);
    await finish(a, 'trial_7d', E, 'sent');
    const b = await company({ trialEnd: E });
    await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [b]);
    expect(await claim(b, 'trial_7d', E, d)).toBe(false);
    const c = await company({ trialEnd: E });
    await sql(`UPDATE public.companies SET plan_state = 'active' WHERE id = $1`, [c]);
    expect(await claim(c, 'trial_7d', E, d)).toBe(false);
    expect(await claim(c, 'trial_7d', await plus(E, 1), d)).toBe(false); // an anchor that is not the company's
    expect((await sql(`SELECT 1 FROM app.billing_mail_log WHERE company_id = ANY($1::uuid[])`, [[b, c]])).length).toBe(0);
  });

  it('only app_mailer may call the three functions and nobody may touch the log table', async () => {
    const id = await company({ trialEnd: await plus(await today(), 7) });
    for (const role of ['app_user', 'app_staff', 'app_auth']) {
      await t.db.exec('BEGIN');
      await t.db.exec(`SET LOCAL ROLE ${role}`);
      await expect(t.db.query(`SELECT * FROM app.billing_mail_due(NULL)`), role).rejects.toThrow(/permission denied/);
      await t.db.exec('ROLLBACK');
    }
    await t.db.exec('BEGIN');
    await t.db.exec('SET LOCAL ROLE app_mailer');
    await expect(t.db.query(`SELECT * FROM app.billing_mail_log`)).rejects.toThrow(/permission denied/);
    await t.db.exec('ROLLBACK');
    expect(id).toBeTruthy();
  });
});

describe('the owner\'s views: price grid and RISMA invoices', () => {
  it('plan_offers: the grid\'s names, TTC and HT per quarter and per year; any member sees it', async () => {
    const co = await seedCompany(t, 'Offres SARL');
    for (const who of ['owner', 'worker'] as const) {
      const r = await t.asUser({ userId: co.userIds[who], companyId: co.companyId }, (q) => q<{ v: { vatBp: number; tiers: Record<string, unknown>[] } }>('SELECT app.plan_offers() AS v'));
      const v = r[0]!.v;
      expect(v.vatBp).toBe(2000);
      expect(v.tiers.map((x) => [x.tier, x.label, x.quarterlyHtCentimes, x.quarterlyTtcCentimes, x.yearlyHtCentimes, x.yearlyTtcCentimes])).toEqual([
        ['atelier', 'Atelier', 89700, 107640, 299000, 358800],
        ['pro', 'Pro', 239700, 287640, 799000, 958800],
        ['marches', 'Marchés', 480000, 576000, 1600000, 1920000],
      ]);
    }
  });

  async function pay(companyId: string, n: number): Promise<string> {
    const id = randomUUID();
    const d = await today();
    await sql(
      `INSERT INTO app.subscription_payments (id, company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
          list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
       VALUES ($1, $2, $3, $4::date, $5, 'pro', 'Pro', 'quarterly', $4::date, $4::date + 89, 239700, 239700, 2000, 47940, 287640, $6, $4::date, $7::jsonb, $8::jsonb)`,
      [id, companyId, randomUUID(), d, `MOS-REF-${n}`, `FAC-2026-${String(9000 + n + seq)}`, JSON.stringify({ company_name: 'Acheteur SARL' }), JSON.stringify({ legal_name: 'RISMA Technologies' })],
    );
    return id;
  }

  it('the owner lists and reads his invoices; another member gets nothing; nobody reads another company\'s', async () => {
    const a = await seedCompany(t, 'Factures A SARL');
    const b = await seedCompany(t, 'Factures B SARL');
    const pa = await pay(a.companyId, 1);
    const pb = await pay(b.companyId, 2);
    const asA = (who: 'owner' | 'admin' | 'worker') => ({ userId: a.userIds[who], companyId: a.companyId });
    const list = await t.asUser(asA('owner'), (q) => q<{ v: { id: string; ttcCentimes: number }[] }>('SELECT app.subscription_invoices() AS v'));
    expect(list[0]!.v.map((x) => [x.id, x.ttcCentimes])).toEqual([[pa, 287640]]);
    for (const who of ['admin', 'worker'] as const) {
      const l = await t.asUser(asA(who), (q) => q<{ v: unknown[] }>('SELECT app.subscription_invoices() AS v'));
      expect(l[0]!.v, who).toEqual([]);
      await expect(t.asUser(asA(who), (q) => q('SELECT app.subscription_invoice($1) AS v', [pa])), who).rejects.toThrow('forbidden_role');
    }
    const mine = await t.asUser(asA('owner'), (q) => q<{ v: { invoiceNumber: string; ttcCentimes: number; buyer: object } | null }>('SELECT app.subscription_invoice($1) AS v', [pa]));
    expect(mine[0]!.v).toMatchObject({ ttcCentimes: 287640, buyer: { company_name: 'Acheteur SARL' } });
    const theirs = await t.asUser(asA('owner'), (q) => q<{ v: unknown }>('SELECT app.subscription_invoice($1) AS v', [pb]));
    expect(theirs[0]!.v).toBeNull();
  });
});
