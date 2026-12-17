// 1519 (follow-up of #646): the staff reads show the transfer reference an activation with an empty reference records.
// The legacy monthly case across a month boundary: the stored reference is last month's, the owner page and the activation use
// app._subscription_next_ref (this month). The staff reads must say the same, with EXACTLY their 1518 keys (an older admin API
// parses them strictly). The activation form reads the references and the recorded discount apart: staff.activation_ref_get.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
type R = Record<string, unknown>;

const hex = (n: number) => randomBytes(n).toString('hex');
const mail = (name: string) => `${name.replace(/_/g, '-')}@mosaid.test`;
const REASON = 'virement reçu sur le compte de RISMA';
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
const sql = async <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);

let adm = '';

beforeAll(async () => {
  t = await createTestDb();
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [
    mail('nr_adm'), 'Nom nr_adm', 'admin', `scrypt$1024$8$1$${hex(32)}`, hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
  adm = createHash('sha256').update(randomBytes(32)).digest('hex');
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail('nr_adm'), '10.0.0.7']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail('nr_adm'), adm, '10.0.0.7']);
  });
});

afterAll(async () => {
  await t.db.close();
});

const choose = (company: string, tier: string, period: string, ht: number | null = null, why: string | null = null) =>
  asStaff((q) => q<{ r: R }>('SELECT staff.record_plan_choice_once($1, $2, $3, $4, $5, $6::bigint, $7, $8) AS r', [adm, randomUUID(), company, tier, period, ht, why, REASON]))
    .then((r) => r[0]!.r);
const staffGet = (co: string) => asStaff((q) => q<{ r: R }>('SELECT staff.subscription_get($1, $2) AS r', [adm, co])).then((r) => r[0]!.r);
const drawer = (co: string) => asStaff((q) => q<{ r: R }>('SELECT staff.tenant_overview($1, $2) AS r', [adm, co])).then((r) => r[0]!.r);
const activationRef = (co: string, th = adm) => asStaff((q) => q<{ r: R }>('SELECT staff.activation_ref_get($1, $2) AS r', [th, co])).then((r) => r[0]!.r);
const ownerStatus = (co: SeededCompany) =>
  t.asUser({ userId: co.userIds.owner, companyId: co.companyId }, (q) => q<{ s: R }>('SELECT app.subscription_status() AS s')).then((r) => r[0]!.s);
const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;
const activate = async (co: string, tier: string, period: string, event: string) => {
  const day = await today();
  return asStaff((q) => q<{ r: R }>(
    'SELECT staff.activate_virement_once($1, $2, $3, $4, $5, $6::date, NULL, NULL, $7::jsonb, NULL) AS r',
    [adm, event, co, tier, period, day, JSON.stringify(SELLER)])).then((x) => x[0]!.r);
};
const refOfMonth = async (co: string, monthsBack: number) =>
  (await sql<{ r: string }>(`SELECT app._subscription_ref($1, to_char(app._casablanca_day(now()) - make_interval(months => $2::int), 'YYMM')) AS r`, [co, monthsBack]))[0]!.r;

/** A still-unpaid Atelier trial with a legacy monthly choice (29 900 HT, full price) recorded LAST month, with last month's reference. */
async function legacyMonthlyLastMonth(name: string): Promise<SeededCompany> {
  const seeded = await seedCompany(t, name);
  const co = seeded.companyId;
  await choose(co, 'atelier', 'semiannual');
  const old = await refOfMonth(co, 1);
  // the row as an old version wrote it: the 1518 guards are newer than it, so they are bypassed here only
  await t.asAdmin(async (q) => {
    await q(`SET LOCAL session_replication_role = replica`);
    await q(`UPDATE app.company_subscriptions SET period = 'monthly', amount_ht_centimes = 29900, list_ht_centimes = 29900, setup_ht_centimes = 0,
               discount_reason = NULL, payment_ref = $2, chosen_at = now() - interval '1 month' WHERE company_id = $1`, [co, old]);
  });
  return seeded;
}

describe('1519: staff reads show the reference the activation records', () => {
  it('legacy monthly trial across a month boundary: drawer == company page == owner page == hint == what the empty-reference activation records', async () => {
    const seeded = await legacyMonthlyLastMonth('Mensuel mois passé SARL');
    const co = seeded.companyId;
    const old = await refOfMonth(co, 1);
    const next = await refOfMonth(co, 0);
    expect(old).not.toBe(next);
    expect((await sql<{ r: string }>(`SELECT payment_ref AS r FROM app.company_subscriptions WHERE company_id = $1`, [co]))[0]!.r).toBe(old);

    const owner = await ownerStatus(seeded);
    const page = await staffGet(co);
    const o = await drawer(co);
    expect(owner.paymentRef).toBe(next);
    expect((page.subscription as R).paymentRef).toBe(next);
    expect(o.subscription).toMatchObject({ period: 'monthly', paymentRef: next });
    expect(await activationRef(co)).toEqual({ companyId: co, planTier: 'atelier', period: 'monthly', paymentRef: next, nextPaymentRef: next,
      amountHtCentimes: 29900, listHtCentimes: 29900, discountReason: null });
    expect(JSON.stringify(page)).not.toContain(old);
    expect(JSON.stringify(o)).not.toContain(old);

    // the activation of the quarter with an empty reference records exactly that reference, on replay too
    const ev = randomUUID();
    const a = await activate(co, 'atelier', 'semiannual', ev);
    expect(a).toMatchObject({ period: 'semiannual', ttcCentimes: 215280, reference: next });
    expect(await activate(co, 'atelier', 'semiannual', ev)).toMatchObject({ reference: next, invoiceNumber: a.invoiceNumber });
    expect(await sql(`SELECT reference FROM app.subscription_payments WHERE company_id = $1`, [co])).toEqual([{ reference: next }]);
  });

  it('a semiannual choice of last month keeps its stored reference in both reads (the activation with the same plan records it)', async () => {
    const seeded = await seedCompany(t, 'Semestre mois passé SARL');
    const co = seeded.companyId;
    await choose(co, 'atelier', 'semiannual');
    const old = await refOfMonth(co, 1);
    await sql(`UPDATE app.company_subscriptions SET payment_ref = $2 WHERE company_id = $1`, [co, old]);
    const next = await refOfMonth(co, 0);
    expect((await ownerStatus(seeded)).paymentRef).toBe(old);
    expect(((await staffGet(co)).subscription as R).paymentRef).toBe(old);
    // nextPaymentRef: what an activation changing the plan or the period would record (it records a new choice first)
    expect((await drawer(co)).subscription).toMatchObject({ period: 'semiannual', paymentRef: old });
    expect(await activationRef(co)).toMatchObject({ period: 'semiannual', paymentRef: old, nextPaymentRef: next });
    expect(await activate(co, 'atelier', 'semiannual', randomUUID())).toMatchObject({ reference: old });
  });

  it('activation_ref_get: the recorded discount (none at full price, list and reason when agreed); no choice yet; unknown company; no session', async () => {
    const full = await seedCompany(t, 'Plein tarif SARL');
    await choose(full.companyId, 'pro', 'semiannual');
    expect(await activationRef(full.companyId)).toMatchObject({ amountHtCentimes: 479400, listHtCentimes: 479400, discountReason: null });
    const disc = await seedCompany(t, 'Remise convenue SARL');
    await choose(disc.companyId, 'pro', 'semiannual', 120000, 'Remise de lancement');
    expect(await activationRef(disc.companyId)).toMatchObject({ amountHtCentimes: 120000, listHtCentimes: 479400, discountReason: 'Remise de lancement' });
    // no plan choice yet: an activation records one, which gets the next reference
    const bare = await seedCompany(t, 'Sans choix SARL');
    expect(await activationRef(bare.companyId)).toEqual({ companyId: bare.companyId, planTier: null, period: null, paymentRef: null,
      nextPaymentRef: await refOfMonth(bare.companyId, 0), amountHtCentimes: null, listHtCentimes: null, discountReason: null });
    expect(await codeOf(activationRef(randomUUID()))).toMatch(/not_found/);
    expect(await codeOf(activationRef(bare.companyId, 'f'.repeat(64)))).not.toBe('ok');
  });

  it('the two reads keep EXACTLY their 1518 keys (an older admin API parses them strictly: a new key answers 500 after a rollback)', async () => {
    const co = await legacyMonthlyLastMonth('Clés inchangées SARL');
    const keys = (o: unknown) => Object.keys(o as R).sort();
    const o = await drawer(co.companyId);
    expect(keys(o)).toEqual(['access', 'billing', 'city', 'createdAt', 'graceDays', 'graceUntil', 'hasIce', 'id', 'lastActivityDay', 'modules', 'name',
      'ownerEmailMasked', 'ownerName', 'paidUntil', 'payments', 'planEvents', 'planLabel', 'planState', 'planTier', 'priceGrid', 'seats', 'setupDue',
      'status', 'subscription', 'testCompany', 'trialEndsOn', 'vatBp']);
    expect(keys(o.subscription)).toEqual(['amountHtCentimes', 'amountTtcCentimes', 'monthlyClosed', 'nextOptions', 'paymentRef', 'period', 'planTier',
      'setupHtCentimes', 'status']);
    const g = await staffGet(co.companyId);
    expect(keys(g)).toEqual(['access', 'billing', 'buyerHasIce', 'companyId', 'graceUntil', 'paidUntil', 'payments', 'phase', 'planState', 'priceGrid',
      'setupDue', 'subscription', 'testCompany']);
    expect(keys(g.subscription)).toEqual(['amountHtCentimes', 'amountTtcCentimes', 'chosenAt', 'discountReason', 'listHtCentimes', 'monthlyClosed',
      'nextOptions', 'paymentRef', 'period', 'planLabel', 'planTier', 'setupHtCentimes', 'status', 'vatBp', 'vatCentimes']);
  });

  it('owner, rights and SECURITY DEFINER of the two reads are as before, and the same for the new read', async () => {
    const rows = await sql<{ name: string; owner: string; definer: boolean; pub: boolean; staff: boolean }>(
      `SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
              has_function_privilege('public', p.oid, 'EXECUTE') AS pub, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff
         FROM pg_proc p WHERE p.oid IN ('staff.subscription_get(text, uuid)'::regprocedure, 'staff.tenant_overview(text, uuid)'::regprocedure,
                                        'staff.activation_ref_get(text, uuid)'::regprocedure)
        ORDER BY 1`);
    expect(rows).toEqual([
      { name: 'activation_ref_get', owner: 'app_owner', definer: true, pub: false, staff: true },
      { name: 'subscription_get', owner: 'app_owner', definer: true, pub: false, staff: true },
      { name: 'tenant_overview', owner: 'app_owner', definer: true, pub: false, staff: true },
    ]);
  });

  it('the raw migration replays by hand and the reads still give the next reference', async () => {
    const file = readFileSync(new URL('../migrations/1519_staff_next_ref.sql', import.meta.url), 'utf8');
    await t.db.exec(file);
    await t.db.exec(file);
    const seeded = await legacyMonthlyLastMonth('Mensuel après rejeu SARL');
    const next = await refOfMonth(seeded.companyId, 0);
    expect(((await staffGet(seeded.companyId)).subscription as R).paymentRef).toBe(next);
    expect((await drawer(seeded.companyId)).subscription).toMatchObject({ paymentRef: next });
    expect(await activationRef(seeded.companyId)).toMatchObject({ paymentRef: next, nextPaymentRef: next });
  });
});
