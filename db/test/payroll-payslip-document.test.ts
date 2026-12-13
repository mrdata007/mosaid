// Payroll C7 (0976): the payslip to print and its 10-year keeping. Invented company and people only.
//   * app.payroll_payslip_print: a posted payslip as stored + its arrêté 346-05 mentions, frozen at the first print;
//     a missing mandatory mention is refused (payslip_incomplete, DETAIL = the missing codes) and nothing is frozen;
//     payroll.view only, refused under the AI channel, a connector and with the company switch off.
//   * Retention (loi 9-88 art. 22, CGI art. 211): payslips, payslip_lines and payslip_mentions cannot be deleted,
//     changed or truncated by any role (the migration login included); a payslip never points to a file; the nightly
//     Drive purge run eleven years later leaves every payslip row in place.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let connector: string;
let run: string;
let salma: string; // complete card
let karim: string; // no CNSS number yet (posted with the acknowledgement)
let slipSalma: string;
let slipKarim: string;

const as = (role: Role, deviceId = a.deviceId): UserCtx => ({ companyId: a.companyId, userId: a.userIds[role], deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = (ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x(sql, args);
});

const PRINT = "SELECT app.payroll_payslip_print($1, $2::date, 'v1') AS d";
const print = (ctx: UserCtx, slip: string, paidOn: string | null) => one<{ d: Json }>(ctx, PRINT, [slip, paidOn]).then((r) => r.d);
/** The error a call raises: its message and DETAIL. */
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { message?: string; detail?: string }) => ({ message: e.message, detail: e.detail ?? null }));

async function employee(name: string, cnss: string | null, trade: string, hiredOn: string | null): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, trade)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, CASE WHEN $3::text IS NULL THEN 'a_immatriculer' ELSE 'immatricule' END, $4, $5)
     RETURNING id::text AS id`, [a.companyId, name, cnss, hiredOn, trade]);
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Bulletin fictif A');
  await q(as('owner'), 'SELECT app.set_payroll_enabled(true)');
  const [device] = await admin<{ id: string }>(
    `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
     VALUES ($1, 'Connecteur de test', $2, $2, 'connector') RETURNING id::text AS id`, [a.companyId, a.userIds.owner]);
  connector = device!.id;
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  salma = await employee('Salma Fictive', 'TSLIP0001', 'Menuisière', '2019-02-01');
  karim = await employee('Karim Fictif', null, 'Manœuvre', '2020-06-15');
  for (const emp of [salma, karim]) {
    await q(as('rh'), 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)', [randomUUID(), emp, '2026-01-01', 'mois', 500000, 'manual', null, false, 'cdi']);
    await q(as('rh'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)', [randomUUID(), emp, '2026-01-01', 0, 'marie', null, 'virement']);
  }
  // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
  await payrollNoEarlierPay(t, as('owner'), 2026);
  run = (await one<{ id: string }>(as('rh'), 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, 3])).id;
  // Karim has no CNSS number yet: RH acknowledges it so the run can be posted (0970 no_cnss_number).
  await q(as('rh'), 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), run, karim, JSON.stringify({ cnss_missing_ack: true })]);
  await q(as('rh'), 'SELECT app.payroll_run_compute($1)', [run]);
  await q(as('owner'), 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), run]);
  await q(as('owner'), 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), run]);
  const slips = await admin<{ id: string; employee_id: string }>('SELECT id::text, employee_id::text FROM payslips WHERE run_id = $1', [run]);
  slipSalma = slips.find((s) => s.employee_id === salma)!.id;
  slipKarim = slips.find((s) => s.employee_id === karim)!.id;
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('payslip_mentions: the table', () => {
  it('forced RLS, owner app_owner, nothing granted to app_user, a payroll.view policy with the AI term', async () => {
    await expect(q(as('owner'), 'SELECT count(*) FROM public.payslip_mentions')).rejects.toMatchObject({ code: '42501' });
    expect(await admin(`SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
                          FROM pg_class c WHERE c.oid = 'public.payslip_mentions'::regclass`))
      .toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
    const [pol] = await admin<{ expr: string; roles: string }>(
      `SELECT coalesce(qual, '') || ' ' || coalesce(with_check, '') AS expr, roles::text AS roles
         FROM pg_policies WHERE schemaname = 'public' AND tablename = 'payslip_mentions'`);
    expect(pol!.roles).toBe('{app_owner}');
    expect(pol!.expr).toMatch(/payroll\.view/);
    expect(pol!.expr).toMatch(/_payroll_ai_channel/);
  });
});

describe('app.payroll_payslip_print', () => {
  it('can reapply the payslip settlement migration to an already migrated database', async () => {
    const sql = readFileSync(new URL('../migrations/1509_payslip_settlement.sql', import.meta.url), 'utf8');
    await t.db.exec(sql);
    expect(await admin(`SELECT to_regprocedure('app.payroll_payslip_statement(uuid,date,text)') IS NOT NULL AS present`))
      .toEqual([{ present: true }]);
  });

  it('refuses a payslip with a mandatory mention missing, naming each missing field, and freezes nothing', async () => {
    // The company's legal card has no address and no CNSS affiliation yet; no payment date is given.
    expect(await refusal(print(as('rh'), slipSalma, null)))
      .toEqual({ message: 'payslip_incomplete', detail: 'employer_address,employer_cnss,paid_on' });
    await admin(`INSERT INTO company_legal_details (company_id, legal_name, address, city, cnss_number, ice, tax_id)
                 VALUES ($1, 'Atelier Fictif SARL', '12 rue des Essais', 'Casablanca', '7654321', '001122334000055', '40404040')
                 ON CONFLICT (company_id) DO UPDATE SET legal_name = EXCLUDED.legal_name, address = EXCLUDED.address,
                   city = EXCLUDED.city, cnss_number = EXCLUDED.cnss_number, ice = EXCLUDED.ice, tax_id = EXCLUDED.tax_id`, [a.companyId]);
    expect(await refusal(print(as('rh'), slipSalma, null))).toEqual({ message: 'payslip_incomplete', detail: 'paid_on' });
    // No CNSS number for Karim (posted with the acknowledgement): never a half-empty payslip.
    expect(await refusal(print(as('rh'), slipKarim, '2026-03-31'))).toEqual({ message: 'payslip_incomplete', detail: 'employee_cnss' });
    expect(await admin('SELECT count(*)::int AS n FROM payslip_mentions')).toEqual([{ n: 0 }]);
  });

  it('a payment date before the pay month or in the future is refused', async () => {
    expect((await refusal(print(as('rh'), slipSalma, '2026-02-28')))?.message).toBe('invalid_input');
    expect((await refusal(print(as('rh'), slipSalma, '2999-01-01')))?.message).toBe('invalid_input');
  });

  it('the first print freezes the mentions; later prints answer them even after the cards change', async () => {
    const d = await print(as('rh'), slipSalma, '2026-03-31');
    expect(d.mentions).toMatchObject({
      employer_name: 'Atelier Fictif SARL', employer_address: '12 rue des Essais, Casablanca', employer_cnss: '7654321',
      employer_ice: '001122334000055', employer_tax_id: '40404040', employee_name: 'Salma Fictive', employee_cnss: 'TSLIP0001',
      employee_job: 'Menuisière', employee_hired_on: '2019-02-01', paid_on: '2026-03-31', layout_version: 'v1',
    });
    expect(d).toMatchObject({ number: 'BP-2026-0002', status: 'valide', run_number: 'PAIE-2026-0001', month: 3, year: 2026, pay_basis: 'mois',
      pay_method: 'virement', days_declared: 26 });
    // The figures are the stored ones (C6), line by line.
    const stored = await admin<{ n: number }>('SELECT count(*)::int AS n FROM payslip_lines WHERE payslip_id = $1', [slipSalma]);
    expect(d.lines).toHaveLength(stored[0]!.n);
    expect(d.totals.gross_centimes).toBe(500000);
    expect(d.lines.find((l: Json) => l.rubric === 'cnss')).toMatchObject({ label_fr: 'Cotisation CNSS', rate_bp: 448, deduction_centimes: 22400 });

    await admin(`UPDATE employees SET trade = 'Cheffe d''atelier' WHERE id = $1`, [salma]);
    await admin(`UPDATE company_legal_details SET address = '99 avenue Nouvelle' WHERE company_id = $1`, [a.companyId]);
    const again = await print(as('owner'), slipSalma, '2026-04-05');
    expect(again.mentions).toEqual(d.mentions);
    // A later layout never changes a payslip already printed: the frozen version is answered.
    const later = await one<{ d: Json }>(as('rh'), "SELECT app.payroll_payslip_print($1, NULL, 'v2') AS d", [slipSalma]);
    expect(later.d.mentions.layout_version).toBe('v1');
    const statement = await one<{ d: Json }>(as('rh'), "SELECT app.payroll_payslip_statement($1, NULL, 'v2') AS d", [slipSalma]);
    expect(statement.d.mentions).toEqual(d.mentions);
    expect(statement.d.settlement).toEqual({ state: 'unpaid', dates: [] });
    expect((await refusal(one(as('rh'), "SELECT app.payroll_payslip_print($1, NULL, 'latest') AS d", [slipSalma])))?.message).toBe('invalid_input');
    expect(await admin('SELECT count(*)::int AS n FROM payslip_mentions')).toEqual([{ n: 1 }]);
  });

  it('payroll.view only; refused under the AI channel, on a connector, and with the company switch off', async () => {
    expect((await refusal(print(as('admin'), slipSalma, null)))?.message).toBe('forbidden_role');
    expect((await refusal(ai(as('owner'), PRINT, [slipSalma, null])))?.message).toBe('forbidden_role');
    expect((await refusal(q(as('owner', connector), PRINT, [slipSalma, null])))?.message).toBe('forbidden_role');
    await q(as('owner'), 'SELECT app.set_payroll_enabled(false)');
    try {
      expect((await refusal(print(as('owner'), slipSalma, null)))?.message).toBe('forbidden_role');
    } finally {
      await q(as('owner'), 'SELECT app.set_payroll_enabled(true)');
    }
    expect((await refusal(print(as('rh'), randomUUID(), null)))?.message).toBe('not_found');
  });
});

describe('retention: at least 10 years, no purge', () => {
  it('payslips, their lines and their mentions cannot be deleted, changed or truncated, even by the migration login', async () => {
    for (const table of ['payslips', 'payslip_lines', 'payslip_mentions']) {
      const col = table === 'payslips' ? 'id' : 'payslip_id';
      await expect(admin(`DELETE FROM ${table} WHERE ${col} = $1`, [slipSalma]), table).rejects.toThrow('immutable_row');
      await expect(admin(`TRUNCATE ${table} CASCADE`), table).rejects.toThrow();
    }
    await expect(admin(`UPDATE payslip_mentions SET employee_job = 'Autre' WHERE payslip_id = $1`, [slipSalma])).rejects.toThrow('immutable_row');
    expect(await admin('SELECT count(*)::int AS n FROM payslips WHERE run_id = $1', [run])).toEqual([{ n: 2 }]);
  });

  it('a payslip never points to a file (0976): nothing a file purge could remove', async () => {
    await expect(admin('UPDATE payslips SET file_id = $2 WHERE id = $1', [slipSalma, randomUUID()])).rejects.toThrow('immutable_row');
    expect(await admin('SELECT count(*)::int AS n FROM payslips WHERE file_id IS NOT NULL')).toEqual([{ n: 0 }]);
  });

  it('the nightly Drive purge, run eleven years later, leaves every payslip row in place', async () => {
    const count = () => admin<{ slips: number; lines: number; mentions: number }>(
      `SELECT (SELECT count(*) FROM payslips)::int AS slips, (SELECT count(*) FROM payslip_lines)::int AS lines,
              (SELECT count(*) FROM payslip_mentions)::int AS mentions`);
    const before = await count();
    expect(before[0]!.mentions).toBe(1);
    await admin(`SELECT * FROM app.purge_drive(false, now() + interval '11 years')`);
    expect(await count()).toEqual(before);
  });
});

it('a reversed run reprints as cancelled without replacing its original mentions', async () => {
  const before = await print(as('rh'), slipSalma, '2026-03-31');
  await q(as('owner'), 'SELECT app.payroll_run_reverse_once($1, $2, $3)', [randomUUID(), run, 'Erreur de saisie fictive']);
  const { d } = await one<{ d: Json }>(as('rh'), "SELECT app.payroll_payslip_statement($1, NULL, 'v2') AS d", [slipSalma]);
  expect(d.mentions).toEqual(before.mentions);
  expect(d.status).toBe('annule');
  expect(d.settlement).toEqual({ state: 'cancelled', dates: [] });
});

describe('P1-17 (1173): the employee CNSS number is mandatory only on a payslip that carries CNSS', () => {
  // Its own invented company: a gérant outside the CNSS and a gérant subject to it, neither with a CNSS number.
  let b: SeededCompany;
  let slipOut: string;
  let slipIn: string;
  const bs = (role: Role): UserCtx => ({ companyId: b.companyId, userId: b.userIds[role], deviceId: b.deviceId });
  const TERMS11 = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)';

  beforeAll(async () => {
    b = await seedCompany(t, 'Bulletin gérant fictif');
    await q(bs('owner'), 'SELECT app.set_payroll_enabled(true)');
    await admin(`INSERT INTO company_legal_details (company_id, legal_name, address, city, cnss_number)
                 VALUES ($1, 'Gérance Fictive SARL', '3 rue des Essais', 'Rabat', '7000001')`, [b.companyId]);
    const add = async (name: string) => (await admin<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, trade)
       VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', NULL, 'a_immatriculer', '2015-01-01', 'Gérant') RETURNING id::text AS id`,
      [b.companyId, name]))[0]!.id;
    const out = await add('Gérant hors CNSS fictif');
    const inn = await add('Gérant assujetti fictif');
    await q(bs('owner'), TERMS11, [randomUUID(), out, '2026-01-01', 'mois', 2_000_000, 'manual', null, false, 'cdi', 'gerant', false]);
    await q(bs('owner'), TERMS11, [randomUUID(), inn, '2026-01-01', 'mois', 2_000_000, 'manual', null, false, 'cdi', 'gerant', true]);
    for (const emp of [out, inn]) {
      await q(bs('owner'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)', [randomUUID(), emp, '2026-01-01', 0, 'marie', null, 'virement']);
    }
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, bs('owner'), 2026);
    const r = (await one<{ id: string }>(bs('owner'), 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, 3])).id;
    // The gérant subject to the CNSS has no number yet: acknowledged so the run posts (0970 no_cnss_number). The gérant
    // outside the CNSS never gets that warning (1020).
    await q(bs('owner'), 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), r, inn, JSON.stringify({ cnss_missing_ack: true })]);
    await q(bs('owner'), 'SELECT app.payroll_run_compute($1)', [r]);
    await q(bs('owner'), 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), r]);
    await q(bs('owner'), 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), r]);
    const slips = await admin<{ id: string; employee_id: string }>('SELECT id::text, employee_id::text FROM payslips WHERE run_id = $1', [r]);
    slipOut = slips.find((s) => s.employee_id === out)!.id;
    slipIn = slips.find((s) => s.employee_id === inn)!.id;
  }, 300_000);

  it('a second payroll reader cannot reprint another company’s wage history', async () => {
    const statement = "SELECT app.payroll_payslip_statement($1, NULL, 'v2') AS d";
    await expect(q(bs('rh'), statement, [slipSalma])).rejects.toThrow('not_found');
    await expect(q(as('owner'), statement, [slipOut])).rejects.toThrow('not_found');
  });

  it('a gérant outside the CNSS (frozen marker, no CNSS line): printed, employee_cnss frozen NULL, the employer CNSS kept', async () => {
    const d = await print(bs('owner'), slipOut, '2026-03-31');
    expect(d.totals.cnss_subject).toBe(0);
    expect(d.mentions).toMatchObject({ employee_name: 'Gérant hors CNSS fictif', employee_cnss: null, employer_cnss: '7000001', layout_version: 'v1' });
    expect(await admin('SELECT employee_cnss FROM payslip_mentions WHERE payslip_id = $1', [slipOut])).toEqual([{ employee_cnss: null }]);
    // A CNSS number added to the card later never changes the frozen mention.
    await admin(`UPDATE employees SET cnss_number = 'TGER0001', cnss_state = 'immatricule' WHERE company_id = $1 AND display_name = 'Gérant hors CNSS fictif'`, [b.companyId]);
    expect((await print(bs('rh'), slipOut, null)).mentions.employee_cnss).toBeNull();
  });

  it('a gérant subject to the CNSS without a number: still refused payslip_incomplete employee_cnss, nothing frozen', async () => {
    expect(await refusal(print(bs('owner'), slipIn, '2026-03-31'))).toEqual({ message: 'payslip_incomplete', detail: 'employee_cnss' });
    expect(await admin('SELECT count(*)::int AS n FROM payslip_mentions WHERE payslip_id = $1', [slipIn])).toEqual([{ n: 0 }]);
  });

  it('the column takes NULL; a non-null CNSS number keeps its 1..40 length check', async () => {
    expect(await admin(`SELECT is_nullable FROM information_schema.columns
                         WHERE table_schema = 'public' AND table_name = 'payslip_mentions' AND column_name = 'employee_cnss'`))
      .toEqual([{ is_nullable: 'YES' }]);
    const [chk] = await admin<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
                                                 WHERE conrelid = 'public.payslip_mentions'::regclass AND conname = 'payslip_mentions_employee_cnss_check'`);
    expect(chk!.def).toMatch(/employee_cnss IS NULL/);
    expect(chk!.def).toMatch(/BETWEEN 1 AND 40|>= 1\).*<= 40/);
  });
});
