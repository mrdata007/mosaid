// 1390 / 1391: paid subscriptions. The access timeline (paid -> grace days 1..10 -> read-only -> blocked), the trial rule
// unchanged, the payment extending paid_until per period (yearly = 10 months paid for 12), the RISMA invoice to the
// centime at 20 % VAT, rights (admin only), the journal, replay, and the owner's own view.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

const hex = (n: number) => randomBytes(n).toString('hex');
const fakeHash = () => `scrypt$1024$8$1$${hex(32)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const mail = (name: string) => `${name.replace(/_/g, '-')}@mosaid.test`;
const REASON = 'virement reçu sur le compte de RISMA';

const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};

async function createStaff(login: string, role: 'lecture' | 'exploitation' | 'admin'): Promise<void> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(login), `Nom ${login}`, role, fakeHash(), hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
}

async function login(name: string): Promise<string> {
  const th = tokenHash();
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.7']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.7']);
  });
  return th;
}

type R = Record<string, unknown>;
/** RISMA's identity as the admin program sends it (all four identifiers set). */
const SELLER = {
  legal_name: 'RISMA Technologies',
  legal_form: 'SASU',
  capital_text: '100 000 DH',
  address: 'Boulevard Moulouya, Oulfa',
  city: 'Casablanca',
  trade_register: '123456',
  rc_city: 'Casablanca',
  ice: '003456789000012',
  tax_id: '54321098',
  email: 'contact@mosaid.ma',
};
const choose = (th: string, company: string, tier: string, period: string, event = randomUUID(), reason: string | null = REASON, ht: number | null = null, why: string | null = null) =>
  asStaff((q) => q<{ r: R }>('SELECT staff.record_plan_choice_once($1, $2, $3, $4, $5, $6::bigint, $7, $8) AS r', [th, event, company, tier, period, ht, why, reason])).then((r) => r[0]!.r);
const pay = (th: string, company: string, receivedOn: string, ttc: number, reference: string | null = null, event = randomUUID(), reason: string | null = REASON, seller: object | null = SELLER) =>
  asStaff((q) =>
    q<{ r: R }>('SELECT staff.record_payment_once($1, $2, $3, $4::date, $5::bigint, $6, $7::jsonb, $8) AS r', [th, event, company, receivedOn, ttc, reference, seller === null ? null : JSON.stringify(seller), reason]),
  ).then((r) => r[0]!.r);
const fixPaidUntil = (th: string, company: string, date: string, event = randomUUID(), reason: string | null = REASON) =>
  asStaff((q) => q<{ r: R }>('SELECT staff.set_paid_until_once($1, $2, $3, $4::date, $5) AS r', [th, event, company, date, reason])).then((r) => r[0]!.r);
const grace = (th: string, company: string, days: number, event = randomUUID()) =>
  asStaff((q) => q<{ r: R }>('SELECT staff.extend_grace_once($1, $2, $3, $4, $5) AS r', [th, event, company, days, REASON])).then((r) => r[0]!.r);
const get = (th: string, company: string) => asStaff((q) => q<{ r: R }>('SELECT staff.subscription_get($1, $2) AS r', [th, company])).then((r) => r[0]!.r);

const sql = async <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;
const addDays = async (d: string, n: number) => (await sql<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [d, n]))[0]!.d;
/** start + N months - 1 day, as the database counts it. */
const periodEnd = async (start: string, months: number) => (await sql<{ d: string }>(`SELECT (($1::date + make_interval(months => $2::int))::date - 1)::text AS d`, [start, months]))[0]!.d;
const access = (state: string, trial: string | null, day: string, graceUntil: string | null) =>
  sql<{ a: string }>(`SELECT app._plan_access($1::app.plan_state, $2::date, $3::date, $4::date) AS a`, [state, trial, day, graceUntil]).then((r) => r[0]!.a);

const newCompany = async (name: string): Promise<string> => (await seedCompany(t, name)).companyId;

// 1518 (owner's terms of 2026-12-13/14): the FIRST paid period of a trial company, when quarterly, carries the one-time setup fee
// (Atelier 990, Pro 1 990, Marches 3 990 DH HT); a yearly first period, a renewal and a plan change do not. VAT 20 % on the whole
// invoice. These replace the plain quarterly amount wherever a test records a company's first payment.
const Q1_ATELIER = 226440; // (897,00 + 990,00) HT + 377,40 TVA
const Q1_PRO = 526440; // (2 397,00 + 1 990,00) HT + 877,40 TVA

let adm = '';
let expl = '';
let lect = '';

beforeAll(async () => {
  t = await createTestDb();
  await createStaff('ps_adm', 'admin');
  await createStaff('ps_expl', 'exploitation');
  await createStaff('ps_lect', 'lecture');
  adm = await login('ps_adm');
  expl = await login('ps_expl');
  lect = await login('ps_lect');
});

afterAll(async () => {
  await t.db.close();
});

describe('access timeline: paid -> grace 1..10 -> read-only -> blocked', () => {
  const D = '2027-03-31'; // last day paid
  const G = '2027-04-10'; // paid_until + 10 days of grace

  it('paid_until day, then ten days of grace are full; day 11 to day 40 read-only; day 41 blocked', async () => {
    expect(await access('active', null, '2027-03-01', G)).toBe('full'); // well inside the period
    expect(await access('active', null, D, G)).toBe('full'); // last paid day
    for (let n = 1; n <= 10; n++) expect(await access('active', null, await addDays(D, n), G), `grace day ${n}`).toBe('full');
    expect(await access('active', null, await addDays(D, 11), G), 'day 11').toBe('read_only');
    expect(await access('active', null, await addDays(D, 40), G), 'day 40').toBe('read_only');
    expect(await access('active', null, await addDays(D, 41), G), 'day 41').toBe('blocked');
    expect(await access('active', null, await addDays(D, 400), G)).toBe('blocked');
  });

  it('read-only and blocked are the same windows as a trial that ended (30 days)', async () => {
    // a trial whose end date is E: E is the first read-only day, E + 29 the last, E + 30 blocked (1350)
    const E = '2027-04-11';
    for (const n of [0, 1, 29]) expect(await access('trial', E, await addDays(E, n), null)).toBe('read_only');
    expect(await access('trial', E, await addDays(E, 30), null)).toBe('blocked');
    // the paid company: first read-only day G + 1, last G + 30, blocked G + 31 -> the same shape
    expect(await access('active', null, await addDays(G, 1), G)).toBe('read_only');
    expect(await access('active', null, await addDays(G, 30), G)).toBe('read_only');
    expect(await access('active', null, await addDays(G, 31), G)).toBe('blocked');
  });

  it('trial rule unchanged; active without subscription dates stays full for ever; locked is blocked', async () => {
    expect(await access('trial', '2026-12-18', '2026-12-17', null)).toBe('full');
    expect(await access('trial', '2026-12-18', '2026-12-18', null)).toBe('read_only');
    expect(await access('trial', '2026-12-18', '2027-01-17', null)).toBe('blocked');
    expect(await access('trial', null, '2026-01-01', null)).toBe('blocked');
    expect(await access('active', null, '2099-01-01', null)).toBe('full');
    expect(await access('active', '2000-01-01', '2099-01-01', null)).toBe('full');
    expect(await access('locked', null, '2026-01-01', '2099-01-01')).toBe('blocked');
    // a trial company with a stale paid date is judged by the trial rule only
    expect(await access('trial', '2026-12-18', '2026-12-17', '2020-01-01')).toBe('full');
  });

  it('the database refuses one of the two dates alone, or a grace that ends before the paid day', async () => {
    const co = await newCompany('Dates SARL');
    for (const set of ["paid_until = '2027-01-31'", "grace_until = '2027-02-10'", "paid_until = '2027-03-01', grace_until = '2027-02-01'"]) {
      await expect(t.db.query(`UPDATE public.companies SET ${set} WHERE id = $1`, [co]), set).rejects.toThrow(/companies_paid_dates/);
    }
  });

  it('plan.status of a real company follows its dates (grace = full, past grace = read-only, then blocked)', async () => {
    const co = await seedCompany(t, 'Statut SARL');
    const day = await today();
    const states: [number, number, string][] = [
      [5, 15, 'full'], // paid until in 5 days
      [-3, 7, 'full'], // paid_until passed 3 days ago, grace left
      [-12, -2, 'read_only'],
      [-45, -35, 'blocked'],
    ];
    for (const [pu, gr, expected] of states) {
      await t.db.query(`UPDATE public.companies SET paid_until = $2::date + $3::int, grace_until = $2::date + $4::int, plan_state = 'active' WHERE id = $1`, [co.companyId, day, pu, gr]);
      const r = await t.asUser({ userId: co.userIds.owner, companyId: co.companyId }, (q) => q<{ access: string; state: string }>('SELECT state, access FROM app.plan_status()'));
      expect(r[0], `paid_until ${pu} grace_until ${gr}`).toEqual({ state: 'active', access: expected });
    }
  });
});

describe('plan choice: amounts from the grid, reference MOS-<4 hex>-<YYMM>', () => {
  // 1518: a trial company's first quarterly choice carries the setup fee (VAT on the total); yearly never does
  it.each([
    ['atelier', 'quarterly', 89700, 99000],
    ['atelier', 'yearly', 299000, 0],
    ['pro', 'quarterly', 239700, 199000],
    ['pro', 'yearly', 799000, 0],
    ['marches', 'quarterly', 449700, 399000],
    ['marches', 'yearly', 1499000, 0],
  ])('%s %s: %i centimes HT + setup %i, VAT 20 %% to the centime', async (tier, period, ht, setup) => {
    const co = await newCompany(`Grille ${tier} ${period}`);
    const r = await choose(adm, co, tier, period);
    const vat = Math.round((ht + setup) * 0.2);
    expect(r).toMatchObject({ companyId: co, planTier: tier, period, amountHtCentimes: ht, setupHtCentimes: setup, vatCentimes: vat, amountTtcCentimes: ht + setup + vat });
    const ref = String(r.paymentRef);
    const yymm = (await today()).slice(2, 4) + (await today()).slice(5, 7);
    expect(ref).toBe(`MOS-${co.replaceAll('-', '').slice(0, 4)}-${yymm}`);
  });

  it('yearly costs 10 months of the monthly price (the grid says 10 for 12)', async () => {
    const rows = await sql<{ code: string; m: number; y: number }>(`SELECT code, price_month_dh AS m, price_year_dh AS y FROM public.plan_tiers ORDER BY sort_order`);
    expect(rows.map((x) => [x.code, x.y / x.m])).toEqual([['atelier', 10], ['pro', 10], ['marches', 10]]);
  });

  it('records a change of mind (same row, new amount), keeps the reference of the month, refuses bad input', async () => {
    const co = await newCompany('Changement SARL');
    const a = await choose(adm, co, 'atelier', 'quarterly');
    const b = await choose(adm, co, 'pro', 'yearly');
    expect(b.paymentRef).toBe(a.paymentRef);
    expect(b).toMatchObject({ planTier: 'pro', period: 'yearly', amountHtCentimes: 799000 });
    expect(await sql(`SELECT 1 FROM app.company_subscriptions WHERE company_id = $1`, [co])).toHaveLength(1);
    expect(await codeOf(choose(adm, co, 'gold', 'yearly'))).toBe('invalid_input');
    expect(await codeOf(choose(adm, co, 'pro', 'weekly'))).toBe('invalid_input');
    expect(await codeOf(choose(adm, randomUUID(), 'pro', 'yearly'))).toBe('not_found');
  });

  it('two companies whose ids start the same get different references', async () => {
    const a = randomUUID().replace(/^..../, 'abcd');
    const b = randomUUID().replace(/^..../, 'abcd');
    for (const id of [a, b]) await t.db.query(`INSERT INTO public.companies (id, name) VALUES ($1, $2)`, [id, `Même début ${id.slice(-4)}`]);
    const ra = await choose(adm, a, 'atelier', 'quarterly');
    const rb = await choose(adm, b, 'atelier', 'quarterly');
    expect(ra.paymentRef).not.toBe(rb.paymentRef);
    expect(String(ra.paymentRef)).toMatch(/^MOS-abcd-\d{4}$/);
    expect(String(rb.paymentRef)).toMatch(/^MOS-[0-9a-f]{4}-\d{4}$/);
  });
});

describe('« Paiement reçu »: extends paid_until by the period, journaled, with the invoice', () => {
  it('a trial company pays a quarter: active at once, the period starts at the END of the trial, grace +10, the chosen tier, invoice FAC-<year>-<n> at 20 %', async () => {
    const co = await newCompany('Premier paiement SARL');
    const day = await today();
    const trialEnd = (await sql<{ d: string }>(`SELECT trial_ends_on::text AS d FROM public.companies WHERE id = $1`, [co]))[0]!.d;
    expect(trialEnd > day).toBe(true);
    const c = await choose(adm, co, 'atelier', 'quarterly');
    expect(c.amountTtcCentimes).toBe(Q1_ATELIER); // (897,00 + 990,00 setup) HT + 377,40 TVA
    const p = await pay(adm, co, day, Q1_ATELIER);
    const end = await periodEnd(trialEnd, 3);
    expect(p).toMatchObject({ companyId: co, planTier: 'atelier', period: 'quarterly', periodStart: trialEnd, paidUntil: end, graceUntil: await addDays(end, 10),
                              htCentimes: 188700, setupHtCentimes: 99000, vatCentimes: 37740, ttcCentimes: Q1_ATELIER, reference: c.paymentRef });
    expect(String(p.invoiceNumber)).toMatch(new RegExp(`^FAC-${day.slice(0, 4)}-\\d{4}$`));
    const row = (await sql<{ plan_state: string; plan_tier: string; paid_until: string; grace_until: string }>(
      `SELECT plan_state::text, plan_tier, paid_until::text, grace_until::text FROM public.companies WHERE id = $1`, [co]))[0]!;
    expect(row).toEqual({ plan_state: 'active', plan_tier: 'atelier', paid_until: end, grace_until: await addDays(end, 10) });
    // the next reference is for the month after the period
    const next = await get(adm, co);
    expect((next.subscription as R).status).toBe('active');
    expect(next).toMatchObject({ phase: 'paid', paidUntil: end });
    expect(String((next.subscription as R).paymentRef)).toMatch(/^MOS-[0-9a-f]{4}-\d{4}$/);
    // the trial -> active move left its trace in the plan history
    const ev = await sql<{ to_state: string; note: string }>(`SELECT to_state::text, note FROM public.company_plan_events WHERE company_id = $1 ORDER BY at, id`, [co]);
    expect(ev.at(-1)).toEqual({ to_state: 'active', note: `Paiement ${String(p.invoiceNumber)}` });
  });

  it('a second payment before the end continues right after paid_until (no day lost, no day given)', async () => {
    const co = await newCompany('Renouvellement SARL');
    const day = await today();
    await choose(adm, co, 'pro', 'quarterly');
    const p1 = await pay(adm, co, day, Q1_PRO); // (2397,00 + 1990,00) HT + 877,40: the first period
    expect(p1.setupHtCentimes).toBe(199000);
    await choose(adm, co, 'pro', 'quarterly');
    const p2 = await pay(adm, co, day, 287640, 'VIR 2e trimestre'); // a renewal: 2397,00 HT + 479,40, no setup fee
    expect(p2.setupHtCentimes).toBe(0);
    expect(p2.periodStart).toBe(await addDays(String(p1.paidUntil), 1));
    expect(p2.paidUntil).toBe(await periodEnd(String(p2.periodStart), 3));
    expect(p2.reference).toBe('VIR 2e trimestre');
    expect(Number(String(p2.invoiceNumber).slice(-4))).toBe(Number(String(p1.invoiceNumber).slice(-4)) + 1);
  });

  it('a payment during the grace continues too; after the grace it starts on the day the money arrived', async () => {
    const co = await newCompany('Retard SARL');
    const day = await today();
    await choose(adm, co, 'atelier', 'quarterly');
    // paid until 3 days ago, grace still running
    await t.db.query(`UPDATE public.companies SET plan_state = 'active', paid_until = $2::date - 3, grace_until = $2::date + 7 WHERE id = $1`, [co, day]);
    const p1 = await pay(adm, co, day, 107640); // review B of #646: 'active' with no payment = activated by hand, no setup fee
    expect(p1.periodStart).toBe(await addDays(day, -2));
    // now lapsed beyond the grace: read-only
    await t.db.query(`UPDATE public.companies SET paid_until = $2::date - 30, grace_until = $2::date - 20 WHERE id = $1`, [co, day]);
    await choose(adm, co, 'atelier', 'quarterly');
    const p2 = await pay(adm, co, day, 107640, 'VIR RETARD');
    expect(p2.periodStart).toBe(day);
    expect(p2.paidUntil).toBe(await periodEnd(day, 3));
    const a = await sql<{ access: string }>(`SELECT app._plan_access(plan_state, trial_ends_on, app._casablanca_day(now()), grace_until) AS access FROM public.companies WHERE id = $1`, [co]);
    expect(a[0]!.access).toBe('full');
  });

  it('yearly: 12 months covered for 10 months of price, invoice at 20 % to the centime', async () => {
    const co = await newCompany('Annuel SARL');
    const day = await today();
    const trialEnd = (await sql<{ d: string }>(`SELECT trial_ends_on::text AS d FROM public.companies WHERE id = $1`, [co]))[0]!.d;
    const c = await choose(adm, co, 'marches', 'yearly');
    expect(c).toMatchObject({ amountHtCentimes: 1499000, vatCentimes: 299800, amountTtcCentimes: 1798800 });
    const p = await pay(adm, co, day, 1798800);
    expect(p.paidUntil).toBe(await periodEnd(trialEnd, 12)); // the period starts at the trial end
    expect(p).toMatchObject({ htCentimes: 1499000, vatCentimes: 299800, ttcCentimes: 1798800 });
    expect((await get(adm, co)).payments).toHaveLength(1);
  });

  it('refuses a wrong amount, no plan choice, a future date, a locked company, a bad reference, a double entry', async () => {
    const co = await newCompany('Refus SARL');
    const day = await today();
    expect(await codeOf(pay(adm, co, day, Q1_ATELIER))).toBe('no_plan_choice');
    await choose(adm, co, 'atelier', 'quarterly');
    expect(await codeOf(pay(adm, co, day, 89700))).toBe('amount_mismatch'); // HT instead of TTC
    expect(await codeOf(pay(adm, co, day, 89641))).toBe('amount_mismatch');
    expect(await codeOf(pay(adm, co, day, 107640))).toBe('amount_mismatch'); // 1518: the first quarter without its setup fee
    expect(await codeOf(pay(adm, co, await addDays(day, 1), Q1_ATELIER))).toBe('invalid_input');
    expect(await codeOf(pay(adm, co, await addDays(day, -400), Q1_ATELIER))).toBe('invalid_input');
    expect(await codeOf(pay(adm, co, day, Q1_ATELIER, 'x'))).toBe('invalid_input');
    expect(await codeOf(pay(adm, co, day, 0))).toBe('invalid_input');
    expect(await codeOf(pay(adm, randomUUID(), day, Q1_ATELIER))).toBe('not_found');
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(0);
    expect((await sql<{ paid_until: string | null }>(`SELECT paid_until::text FROM public.companies WHERE id = $1`, [co]))[0]!.paid_until).toBeNull();
    await pay(adm, co, day, Q1_ATELIER, 'VIR-001');
    await choose(adm, co, 'atelier', 'quarterly');
    expect(await codeOf(pay(adm, co, day, 107640, 'VIR-001'))).toBe('duplicate_payment');
    await t.db.query(`UPDATE public.companies SET plan_state = 'locked' WHERE id = $1`, [co]);
    expect(await codeOf(pay(adm, co, day, 107640, 'VIR-002'))).toBe('company_locked');
    expect(await codeOf(choose(adm, co, 'pro', 'quarterly'))).toBe('company_locked');
  });

  it('a payment and its invoice are final: no update, no delete', async () => {
    const co = await newCompany('Final SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    await pay(adm, co, await today(), Q1_ATELIER);
    await expect(t.db.query(`UPDATE app.subscription_payments SET reference = 'AUTRE' WHERE company_id = $1`, [co])).rejects.toThrow(/subscription_payment_is_final/);
    await expect(t.db.query(`DELETE FROM app.subscription_payments WHERE company_id = $1`, [co])).rejects.toThrow(/subscription_payment_is_final/);
  });

  it('invoices are numbered without a gap per year, and a refused payment leaves no hole', async () => {
    const nums: number[] = [];
    for (let i = 0; i < 3; i++) {
      const co = await newCompany(`Numéro ${i}`);
      await choose(adm, co, 'atelier', 'quarterly');
      if (i === 1) expect(await codeOf(pay(adm, co, await today(), 1))).toBe('amount_mismatch');
      const p = await pay(adm, co, await today(), Q1_ATELIER);
      nums.push(Number(String(p.invoiceNumber).slice(-4)));
    }
    expect(nums[1]! - nums[0]!).toBe(1);
    expect(nums[2]! - nums[1]!).toBe(1);
  });
});

describe('invoice totals: 20 % VAT to the centime', () => {
  it('app._vat_centimes rounds half up for any HT amount; TTC = HT + VAT', async () => {
    const cases: [number, number][] = [[29900, 5980], [89700, 17940], [299000, 59800], [100, 20], [1, 0], [3, 1], [5, 1], [7, 1], [12, 2], [12345, 2469], [89999, 18000]];
    for (const [ht, vat] of cases) {
      const r = await sql<{ v: string }>(`SELECT app._vat_centimes($1::bigint, app._platform_vat_bp())::text AS v`, [ht]);
      expect(Number(r[0]!.v), `${ht}`).toBe(vat);
    }
  });

  it('the stored invoice of each tier and period adds up, and the invoice data reads back for the PDF', async () => {
    const co = await newCompany('Totaux SARL');
    await t.db.query(`INSERT INTO public.company_legal_details (company_id, legal_name, ice, address, city) VALUES ($1, 'Totaux Industrie SARL', '001234567000089', '12 rue des Lilas', 'Casablanca')`, [co]);
    await choose(adm, co, 'pro', 'quarterly');
    const p = await pay(adm, co, await today(), Q1_PRO); // (2397,00 + 1990,00 setup) + 877,40
    const inv = await asStaff((q) => q<{ r: R }>('SELECT staff.payment_invoice($1, $2, $3) AS r', [adm, co, p.paymentId])).then((r) => r[0]!.r);
    expect(inv).toMatchObject({ invoiceNumber: p.invoiceNumber, htCentimes: 438700, listHtCentimes: 438700, setupHtCentimes: 199000, discountReason: null, vatBp: 2000, vatCentimes: 87740, ttcCentimes: Q1_PRO, planLabel: 'Pro', period: 'quarterly' });
    expect(inv.seller).toMatchObject({ legal_name: 'RISMA Technologies', ice: '003456789000012', tax_id: '54321098', trade_register: '123456' });
    expect(inv.buyer).toMatchObject({ legal_name: 'Totaux Industrie SARL', ice: '001234567000089', city: 'Casablanca', company_name: 'Totaux SARL' });
    const bad = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM app.subscription_payments WHERE ttc_centimes <> ht_centimes + vat_centimes OR vat_centimes <> (ht_centimes * vat_bp + 5000) / 10000`);
    expect(bad[0]!.n).toBe(0);
  });
});

describe('rights: only admin staff write; any staff reads', () => {
  it('lecture and exploitation are refused on the plan choice, the payment, the grace and the invoice; admin may', async () => {
    const co = await newCompany('Droits SARL');
    const day = await today();
    for (const th of [lect, expl]) {
      expect(await codeOf(choose(th, co, 'atelier', 'quarterly')), 'choice').toBe('forbidden_role');
      expect(await codeOf(pay(th, co, day, 107640)), 'payment').toBe('forbidden_role');
      expect(await codeOf(grace(th, co, 5)), 'grace').toBe('forbidden_role');
      expect(await codeOf(asStaff((q) => q('SELECT staff.payment_invoice($1, $2, $3)', [th, co, randomUUID()]))), 'invoice').toBe('forbidden_role');
    }
    await choose(adm, co, 'atelier', 'quarterly');
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(0);
    expect(await get(lect, co)).toMatchObject({ companyId: co, phase: 'pending' });
    expect(await get(expl, co)).toMatchObject({ phase: 'pending' });
  });

  it('no session, no answer; no app role can touch the tables or call the helpers', async () => {
    const co = await newCompany('Mur SARL');
    expect(await codeOf(choose(tokenHash(), co, 'atelier', 'quarterly'))).toBe('no_session');
    expect(await codeOf(pay('nope', co, await today(), 1))).toBe('no_session');
    const r = await sql<{ who: string; t: boolean; f: boolean }>(
      `SELECT w.who,
              bool_or(has_table_privilege(w.who, x.tbl, 'SELECT') OR has_table_privilege(w.who, x.tbl, 'INSERT') OR has_table_privilege(w.who, x.tbl, 'UPDATE') OR has_table_privilege(w.who, x.tbl, 'DELETE')) AS t,
              bool_or(has_function_privilege(w.who, 'app._subscription_ref(uuid,text)', 'EXECUTE') OR has_function_privilege(w.who, 'app._vat_centimes(bigint,integer)', 'EXECUTE')) AS f
         FROM (VALUES ('app_user'), ('app_auth'), ('app_staff'), ('app_mailer')) w(who),
              (VALUES ('app.company_subscriptions'), ('app.subscription_payments'), ('app.platform_invoice_counters')) x(tbl)
        GROUP BY w.who`,
    );
    expect(r.filter((x) => x.t || x.f)).toEqual([]);
    // the owner's own view is the only subscription function an app user may run
    const u = await sql<{ ok: boolean; bad: boolean }>(
      `SELECT has_function_privilege('app_user', 'app.subscription_status()', 'EXECUTE') AS ok,
              has_function_privilege('app_user', 'staff.record_payment_once(text,uuid,uuid,date,bigint,text,jsonb,text)', 'EXECUTE') AS bad`,
    );
    expect(u[0]).toEqual({ ok: true, bad: false });
  });
});

describe('journal and replay', () => {
  it('each write leaves one journal row with the reason; the same event twice does nothing twice', async () => {
    const co = await newCompany('Journal SARL');
    const day = await today();
    const evChoice = randomUUID();
    const evPay = randomUUID();
    const evGrace = randomUUID();
    const c = await choose(adm, co, 'atelier', 'quarterly', evChoice);
    expect(await choose(adm, co, 'atelier', 'quarterly', evChoice)).toEqual(c);
    const p = await pay(adm, co, day, Q1_ATELIER, null, evPay);
    expect(await pay(adm, co, day, Q1_ATELIER, null, evPay)).toEqual(p);
    const g = await grace(adm, co, 5, evGrace);
    expect(await grace(adm, co, 5, evGrace)).toEqual(g);
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(1);
    const rows = await sql<{ action: string; reason: string; staff_id: string; company_id: string; target: string | null; after: R }>(
      `SELECT action, reason, staff_id::text, company_id::text, target, after FROM staff.audit_log WHERE client_event_id = ANY($1) ORDER BY id`, [[evChoice, evPay, evGrace]]);
    expect(rows.map((r) => r.action)).toEqual(['company.record_plan_choice', 'company.record_payment', 'company.extend_grace']);
    for (const r of rows) {
      expect(r.reason).toBe(REASON);
      expect(r.company_id).toBe(co);
    }
    expect(rows[1]!.target).toBe(p.invoiceNumber);
    expect(rows[1]!.after).toMatchObject({ planState: 'active', paidUntil: p.paidUntil, ttcCentimes: Q1_ATELIER, receivedOn: day, setupHtCentimes: 99000 });
    // another content with the same event id is refused
    expect(await codeOf(pay(adm, co, day, Q1_ATELIER, null, evPay, REASON + ' bis'))).toBe('invalid_event');
  });

  it('a reason under 10 characters is refused and nothing changes (journal first)', async () => {
    const co = await newCompany('Motif SARL');
    expect(await codeOf(choose(adm, co, 'atelier', 'quarterly', randomUUID(), 'ok'))).toBe('invalid_input');
    expect(await sql(`SELECT 1 FROM app.company_subscriptions WHERE company_id = $1`, [co])).toHaveLength(0);
  });
});

describe('« Prolonger la grâce »', () => {
  it('moves the last day of full access, counted from today once the grace is over, and never beyond 60 days', async () => {
    const co = await newCompany('Grâce SARL');
    const day = await today();
    expect(await codeOf(grace(adm, co, 5))).toBe('invalid_input'); // not a paid company
    await choose(adm, co, 'atelier', 'quarterly');
    const p = await pay(adm, co, day, Q1_ATELIER);
    const g1 = await grace(adm, co, 5);
    expect(g1.graceUntil).toBe(await addDays(String(p.paidUntil), 15));
    // the grace ended long ago: counted from today
    await t.db.query(`UPDATE public.companies SET paid_until = $2::date - 40, grace_until = $2::date - 30 WHERE id = $1`, [co, day]);
    const g2 = await grace(adm, co, 7);
    expect(g2.graceUntil).toBe(await addDays(day, 7));
    expect(await codeOf(grace(adm, co, 31))).toBe('invalid_input');
    expect(await codeOf(grace(adm, co, 0))).toBe('invalid_input');
    // beyond 60 days after paid_until: refused
    await t.db.query(`UPDATE public.companies SET paid_until = $2::date - 3, grace_until = $2::date + 7 WHERE id = $1`, [co, day]);
    expect(await codeOf(grace(adm, co, 30))).toBe('ok'); // last full day: today + 37 (paid_until + 40)
    expect(await codeOf(grace(adm, co, 30))).toBe('invalid_input'); // would be paid_until + 70 > paid_until + 60
  });
});

describe('billing flags, the companies list and the owner view', () => {
  it('the list shows paid_until / billing and filters overdue and due_soon; the status follows the access', async () => {
    const day = await today();
    const mk = async (name: string, pu: number, gr: number) => {
      const co = await newCompany(name);
      await t.db.query(`UPDATE public.companies SET plan_state = 'active', paid_until = $2::date + $3::int, grace_until = $2::date + $4::int WHERE id = $1`, [co, day, pu, gr]);
      return co;
    };
    const fine = await mk('LB Payé', 60, 70);
    const soon = await mk('LB Bientôt', 4, 14);
    const late = await mk('LB Retard', -4, 6);
    const ro = await mk('LB Lecture', -15, -5);
    const rows = (status: string | null) =>
      asStaff((q) => q<{ id: string; status: string; billing: string | null; paid_until: string | null }>(
        `SELECT id::text, status, billing, paid_until::text FROM staff.companies_list($1, 'LB ', $2, 1)`, [lect, status])).then((r) => new Map(r.map((x) => [x.id, x])));
    const all = await rows(null);
    expect(all.get(fine)).toMatchObject({ status: 'active', billing: null });
    expect(all.get(soon)).toMatchObject({ status: 'active', billing: 'due_soon' });
    expect(all.get(late)).toMatchObject({ status: 'active', billing: 'overdue' });
    expect(all.get(ro)).toMatchObject({ status: 'read_only', billing: 'overdue' });
    expect([...(await rows('overdue')).keys()].sort()).toEqual([late, ro].sort());
    expect([...(await rows('due_soon')).keys()]).toEqual([soon]);
    expect([...(await rows('read_only')).keys()]).toEqual([ro]);
    const one = await asStaff((q) => q<{ r: R }>('SELECT staff.company_get($1, $2) AS r', [lect, late])).then((r) => r[0]!.r);
    expect(one).toMatchObject({ billing: 'overdue', access: 'full', status: 'active' });
    expect(one.paidUntil).toBe(await addDays(day, -4));
  });

  it('the owner sees dates, phase, amount and reference; another member, and a company with no choice, see nothing', async () => {
    const co = await seedCompany(t, 'Vue patron SARL');
    const own = { userId: co.userIds.owner, companyId: co.companyId };
    const view = (u: { userId: string; companyId: string }) => t.asUser(u, (q) => q<{ s: R | null }>('SELECT app.subscription_status() AS s')).then((r) => r[0]!.s);
    expect(await view(own)).toBeNull();
    await choose(adm, co.companyId, 'atelier', 'quarterly');
    expect(await view(own)).toMatchObject({ phase: 'pending', planTier: 'atelier', period: 'quarterly', amountHtCentimes: 89700, setupHtCentimes: 99000, amountTtcCentimes: Q1_ATELIER, paidUntil: null });
    const day = await today();
    const p = await pay(adm, co.companyId, day, Q1_ATELIER);
    expect(await view(own)).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 107640 }); // the next transfer: the quarter only
    expect(await view(own)).toMatchObject({ phase: 'paid', paidUntil: p.paidUntil, graceUntil: p.graceUntil, daysToPaidUntil: expect.any(Number) });
    expect(await view({ userId: co.userIds.worker, companyId: co.companyId })).toBeNull();
    // overdue: 3 days past paid_until -> grace
    await t.db.query(`UPDATE public.companies SET paid_until = $2::date - 3, grace_until = $2::date + 7 WHERE id = $1`, [co.companyId, day]);
    expect(await view(own)).toMatchObject({ phase: 'grace', daysToPaidUntil: -3 });
    await t.db.query(`UPDATE public.companies SET paid_until = $2::date - 20, grace_until = $2::date - 10 WHERE id = $1`, [co.companyId, day]);
    expect(await view(own)).toMatchObject({ phase: 'read_only' });
    await t.db.query(`UPDATE public.companies SET paid_until = $2::date - 60, grace_until = $2::date - 50 WHERE id = $1`, [co.companyId, day]);
    expect(await view(own)).toMatchObject({ phase: 'blocked' });
  });

  it('a company staff suspended shows as blocked, whatever its dates', async () => {
    const co = await newCompany('Suspendue SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    await sql(`UPDATE public.companies SET plan_state = 'locked' WHERE id = $1`, [co]);
    expect(await get(lect, co)).toMatchObject({ phase: 'blocked', access: 'blocked', planState: 'locked' });
  });

  it('scheduled jobs and the portal obey the same access: a company past its grace is skipped', async () => {
    const co = await newCompany('Jobs SARL');
    const day = await today();
    const ok = () => sql<{ ok: boolean }>(`SELECT app._job_access_ok($1) AS ok`, [co]).then((r) => r[0]!.ok);
    await t.db.query(`UPDATE public.companies SET plan_state = 'active', paid_until = $2::date - 3, grace_until = $2::date + 7 WHERE id = $1`, [co, day]);
    expect(await ok()).toBe(true);
    await t.db.query(`UPDATE public.companies SET paid_until = $2::date - 20, grace_until = $2::date - 10 WHERE id = $1`, [co, day]);
    expect(await ok()).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Review of PR #380 (Fable) and the decisions of 2026-12-05: F1, F2, F3, discount, test companies, corrections
// ---------------------------------------------------------------------------------------------

describe('F1: the same transfer is never recorded twice', () => {
  it('a second entry with an empty reference and a new event id is refused (one invoice); two real transfers of the day need their own references', async () => {
    const co = await newCompany('Double clic SARL');
    const day = await today();
    await choose(adm, co, 'atelier', 'quarterly');
    await pay(adm, co, day, Q1_ATELIER);
    await choose(adm, co, 'atelier', 'quarterly');
    expect(await codeOf(pay(adm, co, day, 107640))).toBe('duplicate_payment');
    expect(await codeOf(pay(adm, co, day, 107640, null, randomUUID()))).toBe('duplicate_payment');
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(1);
    // a genuinely second transfer the same day: its own, different reference
    const p2 = await pay(adm, co, day, 107640, 'VIR SECOND 1');
    expect(p2.reference).toBe('VIR SECOND 1');
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(2);
    // the same explicit reference again is a duplicate too
    await choose(adm, co, 'atelier', 'quarterly');
    expect(await codeOf(pay(adm, co, day, 107640, 'VIR SECOND 1'))).toBe('duplicate_payment');
    // another day, empty reference: a new payment (next period) is fine
    expect(await codeOf(pay(adm, co, await addDays(day, -1), 107640))).toBe('ok');
  });
});

describe('F2: the received date cannot produce an ended period', () => {
  it('at most 31 days back; older dates refused with nothing written; 31 days back works for a lapsed company', async () => {
    const co = await newCompany('Vieille date SARL');
    const day = await today();
    await choose(adm, co, 'atelier', 'quarterly');
    for (const back of [32, 100, 400]) expect(await codeOf(pay(adm, co, await addDays(day, -back), 107640)), `${back} days`).toBe('invalid_input');
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(0);
    expect((await sql<{ paid_until: string | null }>(`SELECT paid_until::text FROM public.companies WHERE id = $1`, [co]))[0]!.paid_until).toBeNull();
    // a company lapsed beyond its grace: the period starts on the received day, still running today
    await sql(`UPDATE public.companies SET plan_state = 'active', paid_until = $2::date - 90, grace_until = $2::date - 80 WHERE id = $1`, [co, day]);
    const back = await addDays(day, -31);
    const p = await pay(adm, co, back, 107640); // review B of #646: 'active' with no payment = activated by hand, no setup fee
    expect(p.periodStart).toBe(back);
    expect(String(p.paidUntil) >= day).toBe(true);
  });
});

describe('F3: the seller is frozen on the payment; no payment while RISMA is incomplete', () => {
  it.each([
    ['null', null],
    ['empty object', {}],
    ['no ICE', { ...SELLER, ice: '' }],
    ['no IF', { ...SELLER, tax_id: undefined }],
    ['no RC', { ...SELLER, trade_register: '  ' }],
    ['no name', { ...SELLER, legal_name: '' }],
    ['not an object', [] as unknown as object],
  ])('%s: seller_identity_incomplete, nothing written, no invoice number used', async (_label, seller) => {
    const co = await newCompany('Vendeur incomplet SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    const before = await sql<{ n: string }>(`SELECT coalesce(max(last_number), 0)::text AS n FROM app.platform_invoice_counters`);
    expect(await codeOf(pay(adm, co, await today(), 107640, null, randomUUID(), REASON, seller))).toBe('seller_identity_incomplete');
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(0);
    const after = await sql<{ n: string }>(`SELECT coalesce(max(last_number), 0)::text AS n FROM app.platform_invoice_counters`);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('the seller sent with the payment is stored as it was and read back with the invoice; the optional patente and CNSS travel with it', async () => {
    const co = await newCompany('Vendeur figé SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    const seller = { ...SELLER, patente: '12345678', cnss: '7654321' };
    const p = await pay(adm, co, await today(), Q1_ATELIER, null, randomUUID(), REASON, seller);
    const inv = await asStaff((q) => q<{ r: R }>('SELECT staff.payment_invoice($1, $2, $3) AS r', [adm, co, p.paymentId])).then((r) => r[0]!.r);
    expect(inv.seller).toEqual(seller);
  });
});

describe('plan choice: quarterly or yearly only; a price below the grid is a discount with its reason', () => {
  it('monthly is refused', async () => {
    const co = await newCompany('Mensuel SARL');
    expect(await codeOf(choose(adm, co, 'atelier', 'monthly'))).toBe('invalid_input');
    expect(await sql(`SELECT 1 FROM app.company_subscriptions WHERE company_id = $1`, [co])).toHaveLength(0);
  });

  it('a discount keeps the list price, needs a reason, never goes above the grid; the payment must match the discounted TTC; the invoice row carries both', async () => {
    const co = await newCompany('Remise SARL');
    const day = await today();
    // 1 200,00 HT instead of 2 397,00
    expect(await codeOf(choose(adm, co, 'pro', 'quarterly', randomUUID(), REASON, 120000, null))).toBe('invalid_input'); // no reason
    expect(await codeOf(choose(adm, co, 'pro', 'quarterly', randomUUID(), REASON, 120000, 'ab'))).toBe('invalid_input'); // too short
    expect(await codeOf(choose(adm, co, 'pro', 'quarterly', randomUUID(), REASON, 239701, 'plus cher'))).toBe('invalid_input'); // above the grid
    expect(await codeOf(choose(adm, co, 'pro', 'quarterly', randomUUID(), REASON, 0, 'gratuit'))).toBe('invalid_input');
    const c = await choose(adm, co, 'pro', 'quarterly', randomUUID(), REASON, 120000, 'Remise de lancement');
    // 1518: the discount is on the subscription only; the setup fee of the first quarter is added in full
    expect(c).toMatchObject({ amountHtCentimes: 120000, listHtCentimes: 239700, setupHtCentimes: 199000, discountReason: 'Remise de lancement', vatCentimes: 63800, amountTtcCentimes: 382800 });
    expect(await codeOf(pay(adm, co, day, Q1_PRO))).toBe('amount_mismatch'); // the grid price is no longer due
    expect(await codeOf(pay(adm, co, day, 144000))).toBe('amount_mismatch'); // nor the discounted price without the fee
    const p = await pay(adm, co, day, 382800);
    expect(p).toMatchObject({ htCentimes: 319000, setupHtCentimes: 199000, vatCentimes: 63800, ttcCentimes: 382800 });
    const inv = await asStaff((q) => q<{ r: R }>('SELECT staff.payment_invoice($1, $2, $3) AS r', [adm, co, p.paymentId])).then((r) => r[0]!.r);
    // the invoice's list price = the subscription's list price + the fee (the discount line is list - charged, unchanged)
    expect(inv).toMatchObject({ listHtCentimes: 438700, htCentimes: 319000, setupHtCentimes: 199000, discountReason: 'Remise de lancement' });
    // the journal says it
    const j = await sql<{ before: R | null; after: R }>(`SELECT before, after FROM staff.audit_log WHERE action = 'company.record_plan_choice' AND company_id = $1 ORDER BY id DESC LIMIT 1`, [co]);
    expect(j[0]!.after).toMatchObject({ discountReason: 'Remise de lancement', listHtCentimes: 239700 });
    // an amount equal to the grid is no discount (a reason given with it is ignored); a new choice without amount goes back to the grid
    const same = await choose(adm, co, 'pro', 'quarterly', randomUUID(), REASON, 239700, 'inutile');
    expect(same).toMatchObject({ amountHtCentimes: 239700, discountReason: null });
    const back = await choose(adm, co, 'pro', 'quarterly');
    expect(back).toMatchObject({ amountHtCentimes: 239700, discountReason: null });
  });
});

describe('B4: no payment on a test company', () => {
  it('refused with test_company; the invoice counter is untouched', async () => {
    const co = await newCompany('Copie de test SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [co]);
    const before = await sql<{ n: string }>(`SELECT coalesce(max(last_number), 0)::text AS n FROM app.platform_invoice_counters`);
    expect(await codeOf(pay(adm, co, await today(), 107640))).toBe('test_company');
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1`, [co])).toHaveLength(0);
    expect((await sql<{ n: string }>(`SELECT coalesce(max(last_number), 0)::text AS n FROM app.platform_invoice_counters`))[0]!.n).toBe(before[0]!.n);
    expect(await get(lect, co)).toMatchObject({ testCompany: true });
  });
});

describe("« Corriger la date payé jusqu'au »", () => {
  it('admin only, active company, grace restarts at +10, journaled; bounds and states refused', async () => {
    const co = await newCompany('Correction SARL');
    const day = await today();
    const ev = randomUUID();
    for (const th of [lect, expl]) expect(await codeOf(fixPaidUntil(th, co, await addDays(day, 30))), 'role').toBe('forbidden_role');
    expect(await codeOf(fixPaidUntil(adm, co, await addDays(day, 30)))).toBe('invalid_input'); // still a trial: not active
    await sql(`UPDATE public.companies SET plan_state = 'active' WHERE id = $1`, [co]);
    // 1393: active by hand with no payment yet (a pilot, a free account): no dates by accident
    expect(await codeOf(fixPaidUntil(adm, co, await addDays(day, 30)))).toBe('no_payment_yet');
    expect((await sql<{ p: string | null }>(`SELECT paid_until::text AS p FROM public.companies WHERE id = $1`, [co]))[0]!.p).toBeNull();
    await sql(`UPDATE public.companies SET paid_until = $2::date + 10, grace_until = $2::date + 20 WHERE id = $1`, [co, day]);
    const target = await addDays(day, 45);
    const r = await fixPaidUntil(adm, co, target, ev);
    expect(r).toEqual({ companyId: co, paidUntil: target, graceUntil: await addDays(target, 10) });
    expect(await fixPaidUntil(adm, co, target, ev)).toEqual(r); // replay
    const row = (await sql<{ p: string; g: string }>(`SELECT paid_until::text AS p, grace_until::text AS g FROM public.companies WHERE id = $1`, [co]))[0]!;
    expect(row).toEqual({ p: target, g: await addDays(target, 10) });
    const j = await sql<{ action: string; reason: string; before: R; after: R }>(`SELECT action, reason, before, after FROM staff.audit_log WHERE client_event_id = $1`, [ev]);
    expect(j).toHaveLength(1);
    expect(j[0]).toMatchObject({ action: 'company.set_paid_until', reason: REASON, after: { paidUntil: target } });
    // bounds: 60 days back, 800 days ahead
    expect(await codeOf(fixPaidUntil(adm, co, await addDays(day, -61)))).toBe('invalid_input');
    expect(await codeOf(fixPaidUntil(adm, co, await addDays(day, 801)))).toBe('invalid_input');
    expect(await codeOf(fixPaidUntil(adm, co, await addDays(day, -60)))).toBe('ok');
    await sql(`UPDATE public.companies SET plan_state = 'locked' WHERE id = $1`, [co]);
    expect(await codeOf(fixPaidUntil(adm, co, target))).toBe('company_locked');
  });
});

describe('numbering, references, immutability: smaller review points', () => {
  it('a refusal AFTER the counter was taken (reason too short) leaves no hole in the numbers', async () => {
    const a = await newCompany('Trou A');
    const b = await newCompany('Trou B');
    const c = await newCompany('Trou C');
    for (const co of [a, b, c]) await choose(adm, co, 'atelier', 'quarterly');
    const n = (p: R) => Number(String(p.invoiceNumber).slice(-4));
    const p1 = await pay(adm, a, await today(), Q1_ATELIER);
    expect(await codeOf(pay(adm, b, await today(), Q1_ATELIER, null, randomUUID(), 'ok'))).toBe('invalid_input'); // _audit refuses after the number was taken
    const p2 = await pay(adm, c, await today(), Q1_ATELIER);
    expect(n(p2)).toBe(n(p1) + 1);
  });

  it('the payments cannot be truncated', async () => {
    await expect(t.db.query(`TRUNCATE app.subscription_payments`)).rejects.toThrow(/subscription_payment_is_final/);
  });

  it('a company already paid ahead gets the reference of the month after its paid_until', async () => {
    const co = await newCompany('Référence suivante SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    const p = await pay(adm, co, await today(), Q1_ATELIER);
    const again = await choose(adm, co, 'atelier', 'quarterly');
    const next = (await sql<{ d: string }>(`SELECT ($1::date + 1)::text AS d`, [p.paidUntil]))[0]!.d;
    expect(String(again.paymentRef).slice(-4)).toBe(next.slice(2, 4) + next.slice(5, 7));
  });

  it("a reference used on another company's payment is never handed out", async () => {
    const day = await today();
    const yymm = day.slice(2, 4) + day.slice(5, 7);
    const a = await newCompany('Réf utilisée A');
    await choose(adm, a, 'atelier', 'quarterly');
    await pay(adm, a, day, Q1_ATELIER, `MOS-beef-${yymm}`);
    const bid = randomUUID().replace(/^..../, 'beef');
    await t.db.query(`INSERT INTO public.companies (id, name) VALUES ($1, 'Réf utilisée B')`, [bid]);
    const rb = await choose(adm, bid, 'atelier', 'quarterly');
    expect(rb.paymentRef).not.toBe(`MOS-beef-${yymm}`);
    expect(String(rb.paymentRef)).toMatch(/^MOS-[0-9a-f]{4}-\d{4}$/);
  });

  it('the buyer without an ICE is flagged to the admin screen; the price grid is sent', async () => {
    const co = await newCompany('Sans ICE SARL');
    expect(await get(lect, co)).toMatchObject({ buyerHasIce: false });
    await t.db.query(`INSERT INTO public.company_legal_details (company_id, legal_name, ice) VALUES ($1, 'Sans ICE SARL', '001122334000055')`, [co]);
    expect(await get(lect, co)).toMatchObject({ buyerHasIce: true });
    expect((await get(lect, co)).priceGrid).toEqual([
      { planTier: 'atelier', quarterlyHtCentimes: 89700, yearlyHtCentimes: 299000, setupHtCentimes: 99000 },
      { planTier: 'pro', quarterlyHtCentimes: 239700, yearlyHtCentimes: 799000, setupHtCentimes: 199000 },
      { planTier: 'marches', quarterlyHtCentimes: 449700, yearlyHtCentimes: 1499000, setupHtCentimes: 399000 },
    ]);
  });
});

describe('moving a trial to active by hand needs the admin (it means "free for ever")', () => {
  const plan = (th: string, co: string, state: string) =>
    asStaff((q) => q<{ r: R }>('SELECT staff.set_plan_once($1, $2, $3, $4, NULL, $5) AS r', [th, randomUUID(), co, state, REASON])).then((r) => r[0]!.r);
  it('exploitation is refused trial -> active; admin may; exploitation can still extend a trial', async () => {
    const co = await newCompany('Gratuit à vie SARL');
    expect(await codeOf(plan(expl, co, 'active'))).toBe('forbidden_role');
    expect((await sql<{ s: string }>(`SELECT plan_state::text AS s FROM public.companies WHERE id = $1`, [co]))[0]!.s).toBe('trial');
    expect(await codeOf(plan(adm, co, 'active'))).toBe('ok');
    const co2 = await newCompany('Essai prolongé SARL');
    expect(await codeOf(asStaff((q) => q('SELECT staff.set_plan_once($1, $2, $3, $4, $5, $6)', [expl, randomUUID(), co2, 'trial', 20, REASON])))).toBe('ok');
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('two payments at the same time keep the invoice numbers gapless (real Postgres, two connections)', () => {
  it('both commit, the numbers are consecutive, five rounds', async () => {
    await createStaff('ps_adm2', 'admin');
    const adm2 = await login('ps_adm2');
    const url = t.url as string;
    const c1 = await openPg(url);
    const c2 = await openPg(url);
    const run = async (c: Db, th: string, co: string, day: string) => {
      await c.exec('BEGIN');
      try {
        await c.exec('SET LOCAL ROLE app_staff');
        const r = await c.query<{ r: R }>('SELECT staff.record_payment_once($1, $2, $3, $4::date, $5::bigint, NULL, $6::jsonb, $7) AS r', [th, randomUUID(), co, day, Q1_ATELIER, JSON.stringify(SELLER), REASON]);
        await c.exec('COMMIT');
        return Number(String(r[0]!.r.invoiceNumber).slice(-4));
      } catch (e) {
        await c.exec('ROLLBACK');
        throw e;
      }
    };
    try {
      for (let i = 0; i < 5; i++) {
        const a = await newCompany(`Course A ${i}`);
        const b = await newCompany(`Course B ${i}`);
        for (const co of [a, b]) await choose(adm, co, 'atelier', 'quarterly');
        const day = await today();
        const [n1, n2] = await Promise.all([run(c1, adm, a, day), run(c2, adm2, b, day)]);
        expect(Math.abs(n1 - n2), `round ${i}`).toBe(1);
      }
    } finally {
      await c1.close();
      await c2.close();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 1518: the mandatory setup fee (owner's terms of 2026-12-13/14). Once, on the first paid period of a trial company; 0 when that
// period is yearly; never on a renewal or a plan change; never for a company that already paid or that staff made active by hand.
// ---------------------------------------------------------------------------------------------

describe('1518: setup fee on the first invoice only', () => {
  // review B S4: the row is read by its id AND the company it must belong to (another company's payment id finds nothing)
  const payRow = (id: unknown, company: string) =>
    sql<{ ht: string; setup: string; list: string; vat: string; ttc: string }>(
      `SELECT ht_centimes::text AS ht, setup_ht_centimes::text AS setup, list_ht_centimes::text AS list, vat_centimes::text AS vat, ttc_centimes::text AS ttc
         FROM app.subscription_payments WHERE id = $1 AND company_id = $2`, [id, company]).then((r) => Object.fromEntries(Object.entries(r[0]!).map(([k, v]) => [k, Number(v)])));

  it('the fee per tier lives in plan_tiers: 990 / 1 990 / 3 990 DH HT', async () => {
    const rows = await sql<{ code: string; fee: number }>(`SELECT code, setup_fee_dh AS fee FROM public.plan_tiers ORDER BY sort_order`);
    expect(rows).toEqual([{ code: 'atelier', fee: 990 }, { code: 'pro', fee: 1990 }, { code: 'marches', fee: 3990 }]);
  });

  it.each([
    // tier, first quarter HT, fee HT, VAT, TTC (to the centime)
    ['atelier', 89700, 99000, 37740, 226440],
    ['pro', 239700, 199000, 87740, 526440],
    ['marches', 449700, 399000, 169740, 1018440],
  ])('first quarterly period of a %s trial: quarter %i + fee %i HT, VAT %i, TTC %i; stored as its own amount on the payment', async (tier, q, fee, vat, ttc) => {
    const co = await newCompany(`Frais ${tier} SARL`);
    const c = await choose(adm, co, tier, 'quarterly');
    expect(c).toMatchObject({ amountHtCentimes: q, setupHtCentimes: fee, vatCentimes: vat, amountTtcCentimes: ttc });
    expect(await codeOf(pay(adm, co, await today(), q + Math.round(q * 0.2)))).toBe('amount_mismatch'); // the quarter alone is not enough
    const p = await pay(adm, co, await today(), ttc);
    expect(p).toMatchObject({ htCentimes: q + fee, setupHtCentimes: fee, vatCentimes: vat, ttcCentimes: ttc });
    expect(await payRow(p.paymentId, co)).toEqual({ ht: q + fee, setup: fee, list: q + fee, vat, ttc });
    // the snapshot is spent: the next transfer is the quarter only
    const after = await get(adm, co);
    expect(after.subscription).toMatchObject({ amountHtCentimes: q, setupHtCentimes: 0, amountTtcCentimes: q + Math.round(q * 0.2) });
    expect(after.setupDue).toBe(false);
  });

  it('first period yearly: no fee (waived with the annual plan), to the centime', async () => {
    const co = await newCompany('Frais annuel SARL');
    expect((await get(adm, co)).setupDue).toBe(true); // a trial with no payment: a first quarter would carry it
    const c = await choose(adm, co, 'atelier', 'yearly');
    expect(c).toMatchObject({ amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 });
    const p = await pay(adm, co, await today(), 358800);
    expect(await payRow(p.paymentId, co)).toEqual({ ht: 299000, setup: 0, list: 299000, vat: 59800, ttc: 358800 });
  });

  it('a change of mind before paying: quarterly (fee) then yearly (no fee) then quarterly again (fee)', async () => {
    const co = await newCompany('Frais hésitant SARL');
    expect(await choose(adm, co, 'pro', 'quarterly')).toMatchObject({ setupHtCentimes: 199000, amountTtcCentimes: Q1_PRO });
    expect(await choose(adm, co, 'pro', 'yearly')).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 958800 });
    expect(await choose(adm, co, 'atelier', 'quarterly')).toMatchObject({ setupHtCentimes: 99000, amountTtcCentimes: Q1_ATELIER });
  });

  it('renewal: the second quarter carries no fee', async () => {
    const co = await newCompany('Frais renouvellement SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    const p1 = await pay(adm, co, await today(), Q1_ATELIER);
    const c2 = await choose(adm, co, 'atelier', 'quarterly');
    expect(c2).toMatchObject({ setupHtCentimes: 0, vatCentimes: 17940, amountTtcCentimes: 107640 });
    expect(await codeOf(pay(adm, co, await today(), Q1_ATELIER, 'VIR RENOUV 2'))).toBe('amount_mismatch'); // the fee is never asked twice
    const p2 = await pay(adm, co, await today(), 107640, 'VIR RENOUV 2');
    expect(p2.periodStart).toBe(await addDays(String(p1.paidUntil), 1));
    expect(await payRow(p2.paymentId, co)).toEqual({ ht: 89700, setup: 0, list: 89700, vat: 17940, ttc: 107640 });
  });

  it('plan change after a payment: upgrade to Pro quarterly carries no fee; started yearly then quarterly carries none either', async () => {
    const co = await newCompany('Frais changement SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    await pay(adm, co, await today(), Q1_ATELIER);
    const up = await choose(adm, co, 'pro', 'quarterly');
    expect(up).toMatchObject({ planTier: 'pro', setupHtCentimes: 0, amountTtcCentimes: 287640 });
    const p = await pay(adm, co, await today(), 287640, 'VIR PRO 1');
    expect(p).toMatchObject({ planTier: 'pro', setupHtCentimes: 0, ttcCentimes: 287640 });

    const yearly = await newCompany('Frais annuel puis trimestre SARL');
    await choose(adm, yearly, 'atelier', 'yearly');
    await pay(adm, yearly, await today(), 358800);
    expect(await choose(adm, yearly, 'atelier', 'quarterly')).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 107640 });
  });

  it('existing subscribers are never charged: a company that already paid, one staff made active without a payment, a choice recorded before 1518', async () => {
    // already paid (a payment exists)
    const paid = await newCompany('Frais déjà client SARL');
    await choose(adm, paid, 'atelier', 'yearly');
    await pay(adm, paid, await today(), 358800);
    expect(await choose(adm, paid, 'marches', 'quarterly')).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 539640 });
    // active by hand, no payment (a pilot): not a trial any more
    const pilot = await newCompany('Frais pilote SARL');
    await sql(`UPDATE public.companies SET plan_state = 'active' WHERE id = $1`, [pilot]);
    expect((await get(adm, pilot)).setupDue).toBe(false);
    expect(await choose(adm, pilot, 'atelier', 'quarterly')).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 107640 });
    expect(await pay(adm, pilot, await today(), 107640)).toMatchObject({ setupHtCentimes: 0, ttcCentimes: 107640 });
    // a pending choice made before 1518 has the column default (0): it is paid at the amount it was quoted
    const old = await newCompany('Frais ancien choix SARL');
    await choose(adm, old, 'atelier', 'quarterly');
    await sql(`UPDATE app.company_subscriptions SET setup_ht_centimes = 0 WHERE company_id = $1`, [old]);
    expect((await get(adm, old)).subscription).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 107640 });
    expect(await pay(adm, old, await today(), 107640)).toMatchObject({ setupHtCentimes: 0, ttcCentimes: 107640 });
  });

  it('the stored fee can never exceed the invoice (database check)', async () => {
    const def = await sql<{ d: string }>(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'subscription_payments_setup'`);
    expect(def[0]!.d).toMatch(/setup_ht_centimes <= ht_centimes/);
    expect(def[0]!.d).toMatch(/setup_ht_centimes >= 0/);
  });

  it('the owner view, the plan offers and the activation by transfer use the same amount', async () => {
    const co = await seedCompany(t, 'Frais vue patron SARL');
    const own = { userId: co.userIds.owner, companyId: co.companyId };
    const offers = await t.asUser(own, (q) => q<{ o: R }>('SELECT app.plan_offers() AS o')).then((r) => r[0]!.o);
    expect(offers.setupDue).toBe(true);
    expect((offers.tiers as R[]).map((x) => [x.tier, x.setupHtCentimes, x.setupTtcCentimes])).toEqual([
      ['atelier', 99000, 118800], ['pro', 199000, 238800], ['marches', 399000, 478800]]);
    // activation by transfer without a typed amount: the database's own due amount (quarter + fee)
    const day = await today();
    const r = await asStaff((q) => q<{ r: R }>('SELECT staff.activate_virement_once($1, $2, $3, $4, $5, $6::date, NULL, NULL, $7::jsonb, NULL) AS r',
      [adm, randomUUID(), co.companyId, 'pro', 'quarterly', day, JSON.stringify(SELLER)])).then((x) => x[0]!.r);
    expect(r).toMatchObject({ ttcCentimes: Q1_PRO, setupHtCentimes: 199000 });
    const after = await t.asUser(own, (q) => q<{ o: R }>('SELECT app.plan_offers() AS o')).then((x) => x[0]!.o);
    expect(after.setupDue).toBe(false);
  });

  it('MRR leaves the fee out (a quarter counts 897,00 / 3 per month, the fee nothing)', async () => {
    const co = await newCompany('Frais MRR SARL');
    const day = await today();
    await sql(`UPDATE public.companies SET trial_ends_on = $2::date WHERE id = $1`, [co, day]); // the period starts today
    const mrr = () => sql<{ m: string }>(`SELECT mrr::text AS m FROM staff._mrr_at($1::date)`, [day]).then((x) => Number(x[0]!.m));
    const before = await mrr();
    await choose(adm, co, 'atelier', 'quarterly');
    await pay(adm, co, day, Q1_ATELIER);
    expect((await mrr()) - before).toBe(29900);
  });
});

// ---------------------------------------------------------------------------------------------
// 1518, review B of PR #646: a pilot (made active by hand) never pays the setup fee, in either order; a legacy monthly row can
// never produce a new period, payment or invoice; the raw file replays.
// ---------------------------------------------------------------------------------------------

describe('1518 review B: pilots and companies activated by hand never pay the setup fee', () => {
  const setPlan = (co: string, state: string) =>
    asStaff((q) => q<{ r: R }>('SELECT staff.set_plan_once($1, $2, $3, $4, NULL, $5) AS r', [adm, randomUUID(), co, state, REASON])).then((r) => r[0]!.r);
  const dueHt = (co: string) => sql<{ v: string | null }>(`SELECT app._subscription_due_ht($1)::text AS v`, [co]).then((r) => (r[0]!.v === null ? null : Number(r[0]!.v)));

  it.each([
    // period, plain TTC of the period (no fee), TTC with the fee (must be refused)
    ['quarterly', 107640, Q1_ATELIER],
    ['yearly', 358800, 358800 + 118800],
  ])('plan chosen (%s), THEN the pilot is activated by hand: every read and the payment drop the fee', async (period, plain, withFee) => {
    const co = await newCompany(`Pilote après choix ${period} SARL`);
    await choose(adm, co, 'atelier', period);
    await setPlan(co, 'active');
    const g = await get(adm, co);
    expect(g.setupDue).toBe(false);
    expect(g.subscription).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: plain });
    expect(await dueHt(co)).toBe(Math.round(plain / 1.2));
    expect(await codeOf(pay(adm, co, await today(), withFee))).toBe('amount_mismatch');
    const p = await pay(adm, co, await today(), plain);
    expect(p).toMatchObject({ setupHtCentimes: 0, ttcCentimes: plain });
    const row = await sql<{ setup: string; ttc: string }>(`SELECT setup_ht_centimes::text AS setup, ttc_centimes::text AS ttc FROM app.subscription_payments WHERE id = $1 AND company_id = $2`, [p.paymentId, co]);
    expect(row).toEqual([{ setup: '0', ttc: String(plain) }]);
  });

  it.each([['quarterly', 107640], ['yearly', 358800]])('pilot activated by hand, THEN the plan is chosen (%s): no fee', async (period, plain) => {
    const co = await newCompany(`Pilote avant choix ${period} SARL`);
    await setPlan(co, 'active');
    expect((await get(adm, co)).setupDue).toBe(false);
    expect(await choose(adm, co, 'atelier', period)).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: plain });
    expect(await pay(adm, co, await today(), plain)).toMatchObject({ setupHtCentimes: 0, ttcCentimes: plain });
  });

  it('a pilot staff put back on trial stays a pilot: no fee on its first quarter, in either order', async () => {
    const a = await newCompany('Pilote remis en essai A SARL');
    await setPlan(a, 'active');
    await setPlan(a, 'trial');
    expect((await get(adm, a)).setupDue).toBe(false);
    expect(await choose(adm, a, 'atelier', 'quarterly')).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 107640 });
    expect(await pay(adm, a, await today(), 107640)).toMatchObject({ setupHtCentimes: 0 });

    const b = await newCompany('Pilote remis en essai B SARL');
    await choose(adm, b, 'pro', 'quarterly'); // still a real trial: the fee is quoted
    await setPlan(b, 'active');
    await setPlan(b, 'trial');
    expect((await get(adm, b)).subscription).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 287640 });
    expect(await codeOf(pay(adm, b, await today(), Q1_PRO))).toBe('amount_mismatch');
  });

  it('the activation by transfer of a pilot whose plan was chosen during its trial: default amount without the fee', async () => {
    const co = await newCompany('Pilote activation virement SARL');
    await choose(adm, co, 'pro', 'quarterly');
    await setPlan(co, 'active');
    const day = await today();
    const r = await asStaff((q) => q<{ r: R }>('SELECT staff.activate_virement_once($1, $2, $3, $4, $5, $6::date, NULL, NULL, $7::jsonb, NULL) AS r',
      [adm, randomUUID(), co, 'pro', 'quarterly', day, JSON.stringify(SELLER)])).then((x) => x[0]!.r);
    expect(r).toMatchObject({ setupHtCentimes: 0, ttcCentimes: 287640 });
  });

  it('the owner view follows the same rule (no fee once the pilot is active by hand)', async () => {
    const co = await seedCompany(t, 'Pilote vue patron SARL');
    const own = { userId: co.userIds.owner, companyId: co.companyId };
    await choose(adm, co.companyId, 'atelier', 'quarterly');
    const status = () => t.asUser(own, (q) => q<{ s: R }>('SELECT app.subscription_status() AS s')).then((r) => r[0]!.s);
    expect(await status()).toMatchObject({ setupHtCentimes: 99000, amountTtcCentimes: Q1_ATELIER });
    await setPlan(co.companyId, 'active');
    expect(await status()).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 107640 });
    const offers = await t.asUser(own, (q) => q<{ o: R }>('SELECT app.plan_offers() AS o')).then((r) => r[0]!.o);
    expect(offers.setupDue).toBe(false);
  });

  it('a real trial still pays the fee exactly once (replay of the same event, a second transfer, two choices in a row)', async () => {
    const co = await newCompany('Frais une seule fois SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    await choose(adm, co, 'atelier', 'quarterly'); // the choice recorded twice: one fee, not two
    expect((await get(adm, co)).subscription).toMatchObject({ setupHtCentimes: 99000, amountTtcCentimes: Q1_ATELIER });
    const ev = randomUUID();
    const p1 = await pay(adm, co, await today(), Q1_ATELIER, 'VIR UNE FOIS 1', ev);
    expect(await pay(adm, co, await today(), Q1_ATELIER, 'VIR UNE FOIS 1', ev)).toEqual(p1); // the same click again
    expect(await codeOf(pay(adm, co, await today(), Q1_ATELIER, 'VIR UNE FOIS 2'))).toBe('amount_mismatch');
    const fees = await sql<{ n: string }>(`SELECT sum(setup_ht_centimes)::text AS n FROM app.subscription_payments WHERE company_id = $1`, [co]);
    expect(fees).toEqual([{ n: '99000' }]);
  });
});

describe('1518 review B: the old monthly formula is closed for any new period', () => {
  let legacyN = 0;
  /** A synthetic legacy Atelier monthly row (29 900 HT, no fee), as written before 1392; optionally with a monthly payment. */
  async function legacyMonthly(name: string, paid: boolean): Promise<string> {
    return (await legacyMonthlySeeded(name, paid)).companyId;
  }
  /** The same, with its seeded users (the owner reads his own subscription page). */
  async function legacyMonthlySeeded(name: string, paid: boolean): Promise<SeededCompany> {
    const seeded = await seedCompany(t, name);
    const co = seeded.companyId;
    await choose(adm, co, 'atelier', 'quarterly');
    // the rows as an old version wrote them: the 1518 guards are newer than them, so they are bypassed here only
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE app.company_subscriptions SET period = 'monthly', amount_ht_centimes = 29900, list_ht_centimes = 29900, setup_ht_centimes = 0
                WHERE company_id = $1`, [co]);
    });
    if (paid) {
      const day = await today();
      legacyN += 1;
      await t.asAdmin(async (q) => {
        await q(`SET LOCAL session_replication_role = replica`);
        await q(`UPDATE public.companies SET plan_state = 'active', paid_until = $2::date + 20, grace_until = $2::date + 30 WHERE id = $1`, [co, day]);
        await q(`INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                   list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
                 VALUES ($1, gen_random_uuid(), $2::date - 10, 'VIR ANCIEN MENSUEL', 'atelier', 'Atelier', 'monthly', $2::date - 10, $2::date + 20,
                   29900, 29900, 2000, 5980, 35880, $3, $2::date - 10, '{}'::jsonb, '{}'::jsonb)`, [co, day, `FAC-1999-${String(legacyN).padStart(4, '0')}`]);
      });
    }
    return seeded;
  }
  const counter = () => sql<{ n: string | null }>(`SELECT max(last_number)::text AS n FROM app.platform_invoice_counters`).then((r) => r[0]!.n);
  const paidUntilOf = async (co: string) => (await sql<{ d: string }>(`SELECT paid_until::text AS d FROM public.companies WHERE id = $1`, [co]))[0]!.d;

  it('« Paiement reçu » on a legacy monthly row is refused with monthly_closed; nothing is written', async () => {
    const co = await legacyMonthly('Ancien mensuel payé SARL', true);
    const before = { counter: await counter(), paidUntil: await paidUntilOf(co) };
    expect(await codeOf(pay(adm, co, await today(), 35880, 'VIR MENSUEL 2'))).toBe('monthly_closed');
    expect(await counter()).toBe(before.counter);
    expect(await paidUntilOf(co)).toBe(before.paidUntil);
    expect(await sql<{ n: number }>(`SELECT count(*)::int AS n FROM app.subscription_payments WHERE company_id = $1`, [co])).toEqual([{ n: 1 }]);
    // a legacy monthly trial that never paid is refused too
    const trial = await legacyMonthly('Ancien mensuel essai SARL', false);
    expect(await codeOf(pay(adm, trial, await today(), 35880))).toBe('monthly_closed');
  });

  it('no route around it: the tables themselves refuse a new monthly payment row and a new monthly choice', async () => {
    const co = await newCompany('Mensuel direct SARL');
    await choose(adm, co, 'atelier', 'quarterly');
    expect(await codeOf(sql(`UPDATE app.company_subscriptions SET period = 'monthly' WHERE company_id = $1`, [co]))).toMatch(/monthly_closed/);
    const day = await today();
    expect(await codeOf(sql(`INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                   list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
                 VALUES ($1, gen_random_uuid(), $2::date, 'VIR DIRECT', 'atelier', 'Atelier', 'monthly', $2::date, $2::date + 29,
                   29900, 29900, 2000, 5980, 35880, 'FAC-1998-0001', $2::date, '{}'::jsonb, '{}'::jsonb)`, [co, day]))).toMatch(/monthly_closed/);
  });

  it('the old monthly invoice stays readable; staff move the company to quarterly or yearly and it pays no setup fee (it already paid)', async () => {
    const co = await legacyMonthly('Ancien mensuel converti SARL', true);
    const g = await get(adm, co);
    expect(g.subscription).toMatchObject({ period: 'monthly' });
    const old = (g.payments as R[])[0]!;
    expect(old).toMatchObject({ period: 'monthly', ttcCentimes: 35880 });
    const inv = await asStaff((q) => q<{ r: R }>('SELECT staff.payment_invoice($1, $2, $3) AS r', [adm, co, old.id])).then((r) => r[0]!.r);
    expect(inv).toMatchObject({ period: 'monthly', ttcCentimes: 35880, setupHtCentimes: 0 });
    // the conversion: a quarterly choice at its next renewal, no fee
    expect(await choose(adm, co, 'atelier', 'quarterly')).toMatchObject({ period: 'quarterly', setupHtCentimes: 0, amountTtcCentimes: 107640 });
    const paidUntil = await paidUntilOf(co);
    const p = await pay(adm, co, await today(), 107640, 'VIR TRIMESTRE 1');
    expect(p).toMatchObject({ period: 'quarterly', setupHtCentimes: 0, periodStart: await addDays(paidUntil, 1) });
    // or yearly, the same
    const y = await legacyMonthly('Ancien mensuel annuel SARL', true);
    expect(await choose(adm, y, 'atelier', 'yearly')).toMatchObject({ setupHtCentimes: 0, amountTtcCentimes: 358800 });
    expect(await pay(adm, y, await today(), 358800, 'VIR ANNUEL 1')).toMatchObject({ period: 'yearly', setupHtCentimes: 0 });
  });

  it('the activation by transfer of a legacy monthly company re-records a quarterly / yearly choice first; monthly is refused', async () => {
    const co = await legacyMonthly('Ancien mensuel activation SARL', true);
    const day = await today();
    const r = await asStaff((q) => q<{ r: R }>('SELECT staff.activate_virement_once($1, $2, $3, $4, $5, $6::date, NULL, NULL, $7::jsonb, NULL) AS r',
      [adm, randomUUID(), co, 'atelier', 'quarterly', day, JSON.stringify(SELLER)])).then((x) => x[0]!.r);
    expect(r).toMatchObject({ period: 'quarterly', setupHtCentimes: 0, ttcCentimes: 107640 });
    expect(await codeOf(asStaff((q) => q('SELECT staff.activate_virement_once($1, $2, $3, $4, $5, $6::date, NULL, NULL, $7::jsonb, NULL)',
      [adm, randomUUID(), co, 'atelier', 'monthly', day, JSON.stringify(SELLER)])))).toBe('invalid_input');
  });

  // ---- review C of #646: what a legacy monthly company is ASKED to pay is always something staff can record ----
  const QUARTER = { period: 'quarterly', amountHtCentimes: 89700, setupHtCentimes: 0, vatCentimes: 17940, amountTtcCentimes: 107640 };
  const QUARTER_FIRST = { period: 'quarterly', amountHtCentimes: 89700, setupHtCentimes: 99000, vatCentimes: 37740, amountTtcCentimes: 226440 };
  const YEAR = { period: 'yearly', amountHtCentimes: 299000, setupHtCentimes: 0, vatCentimes: 59800, amountTtcCentimes: 358800 };
  const ownerStatus = (co: SeededCompany) =>
    t.asUser({ userId: co.userIds.owner, companyId: co.companyId }, (q) => q<{ s: R }>('SELECT app.subscription_status() AS s')).then((r) => r[0]!.s);
  const renewalRow = async (co: string) =>
    (await asStaff((q) => q<R>('SELECT id, period, monthly_closed, amount_ttc_centimes::text AS ttc, yearly_ttc_centimes::text AS yttc FROM staff.renewals_list($1, 90)', [adm])))
      .find((r) => r.id === co);

  it('owner page of a legacy monthly company that already paid: no monthly amount; monthly ended, next payment quarterly or yearly, no setup fee', async () => {
    const co = await legacyMonthlySeeded('Mensuel page patron payé SARL', true);
    const s = await ownerStatus(co);
    expect(s).toMatchObject({ period: 'monthly', monthlyClosed: true, amountHtCentimes: null, setupHtCentimes: null, amountTtcCentimes: null });
    expect(s.nextOptions).toEqual([QUARTER, YEAR]);
    expect(JSON.stringify(s)).not.toMatch(/\b(35880|29900|5980)\b/); // the monthly HT, VAT and TTC appear nowhere
    expect(s.paymentRef).toMatch(/^MOS-/);
  });

  it('owner page of a legacy monthly company still on trial that never paid: the normal first-invoice rule (quarter + fee; yearly without)', async () => {
    const co = await legacyMonthlySeeded('Mensuel page patron essai SARL', false);
    const s = await ownerStatus(co);
    expect(s).toMatchObject({ period: 'monthly', monthlyClosed: true, amountHtCentimes: null, amountTtcCentimes: null });
    expect(s.nextOptions).toEqual([QUARTER_FIRST, YEAR]);
  });

  it('a quarterly or yearly company has no nextOptions and its amounts as before', async () => {
    const co = await seedCompany(t, 'Trimestre normal page SARL');
    await choose(adm, co.companyId, 'atelier', 'quarterly');
    const s = await ownerStatus(co);
    expect(s).toMatchObject({ period: 'quarterly', monthlyClosed: false, amountHtCentimes: 89700, setupHtCentimes: 99000, amountTtcCentimes: Q1_ATELIER, nextOptions: null });
  });

  it('staff reads (company page, tenant drawer) show the next options, not a monthly amount due', async () => {
    const co = await legacyMonthly('Mensuel lecture staff SARL', true);
    const g = await get(adm, co);
    expect(g.subscription).toMatchObject({ period: 'monthly', monthlyClosed: true, nextOptions: [QUARTER, YEAR] });
    const o = await asStaff((q) => q<{ r: R }>('SELECT staff.tenant_overview($1, $2) AS r', [adm, co])).then((r) => r[0]!.r);
    expect(o.subscription).toMatchObject({ period: 'monthly', monthlyClosed: true, nextOptions: [QUARTER, YEAR] });
  });

  it('renewals list: a legacy monthly row states the quarterly and yearly amounts, never 358,80 monthly', async () => {
    const paid = await legacyMonthly('Mensuel échéance payé SARL', true);
    expect(await renewalRow(paid)).toMatchObject({ period: 'monthly', monthly_closed: true, ttc: '107640', yttc: '358800' });
    const trial = await legacyMonthly('Mensuel échéance essai SARL', false);
    await sql(`UPDATE public.companies SET trial_ends_on = app._casablanca_day(now()) + 5 WHERE id = $1`, [trial]);
    expect(await renewalRow(trial)).toMatchObject({ period: 'monthly', monthly_closed: true, ttc: '226440', yttc: '358800' });
    // an ordinary quarterly row is unchanged
    const q = await newCompany('Trimestre échéance SARL');
    await choose(adm, q, 'atelier', 'quarterly');
    await sql(`UPDATE public.companies SET trial_ends_on = app._casablanca_day(now()) + 5 WHERE id = $1`, [q]);
    expect(await renewalRow(q)).toMatchObject({ period: 'quarterly', monthly_closed: false, ttc: String(Q1_ATELIER), yttc: null });
  });

  it('end to end: the amount the owner is shown is exactly what staff can record (quarterly, yearly, and a trial that never paid)', async () => {
    // already paid, quarterly: plan choice then « Paiement reçu » with the owner's figure and reference
    const a = await legacyMonthlySeeded('Mensuel bout en bout A SARL', true);
    const sa = await ownerStatus(a);
    const qa = (sa.nextOptions as R[])[0]!;
    const ca = await choose(adm, a.companyId, 'atelier', String(qa.period));
    expect(ca).toMatchObject({ amountTtcCentimes: qa.amountTtcCentimes, paymentRef: sa.paymentRef });
    expect(await pay(adm, a.companyId, await today(), Number(qa.amountTtcCentimes))).toMatchObject({ period: 'quarterly', ttcCentimes: qa.amountTtcCentimes });
    expect(await ownerStatus(a)).toMatchObject({ period: 'quarterly', monthlyClosed: false, amountTtcCentimes: 107640, nextOptions: null });
    // already paid, yearly: one-click activation by transfer with the owner's yearly figure
    const b = await legacyMonthlySeeded('Mensuel bout en bout B SARL', true);
    const yb = ((await ownerStatus(b)).nextOptions as R[])[1]!;
    const day = await today();
    const r = await asStaff((q) => q<{ r: R }>('SELECT staff.activate_virement_once($1, $2, $3, $4, $5, $6::date, $7::bigint, NULL, $8::jsonb, NULL) AS r',
      [adm, randomUUID(), b.companyId, 'atelier', yb.period, day, yb.amountTtcCentimes, JSON.stringify(SELLER)])).then((x) => x[0]!.r);
    expect(r).toMatchObject({ period: 'yearly', ttcCentimes: yb.amountTtcCentimes });
    // still on trial, never paid: the first quarter with the fee
    const c = await legacyMonthlySeeded('Mensuel bout en bout C SARL', false);
    const qc = ((await ownerStatus(c)).nextOptions as R[])[0]!;
    await choose(adm, c.companyId, 'atelier', 'quarterly');
    expect(await pay(adm, c.companyId, await today(), Number(qc.amountTtcCentimes))).toMatchObject({ setupHtCentimes: 99000, ttcCentimes: 226440 });
  });
});

describe('1518 review B: the raw migration replays', () => {
  it('running 1518 again by hand after the runner changes nothing and does not fail', async () => {
    const file = readFileSync(new URL('../migrations/1518_setup_fee_first_invoice.sql', import.meta.url), 'utf8');
    await t.db.exec(file);
    await t.db.exec(file);
    expect(await sql(`SELECT code, setup_fee_dh AS fee FROM public.plan_tiers ORDER BY sort_order`)).toEqual([
      { code: 'atelier', fee: 990 }, { code: 'pro', fee: 1990 }, { code: 'marches', fee: 3990 }]);
    expect(await sql<{ n: number }>(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'subscription_payments_setup'`)).toEqual([{ n: 1 }]);
    expect(await sql<{ n: number }>(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'subscription_payments_no_monthly'`)).toEqual([{ n: 1 }]);
    // and the rule still works after the replay
    const co = await newCompany('Frais après rejeu SARL');
    expect(await choose(adm, co, 'atelier', 'quarterly')).toMatchObject({ setupHtCentimes: 99000, amountTtcCentimes: Q1_ATELIER });
  });
});
