// Payroll: the opening year to date (1177-1179, Ali 2026-12-02, Fable's design). A company that starts Mosaid payroll in
// July enters, per employee, what the earlier payroll paid and withheld from January to June; the run adds it to the
// year to date (cumulative IR, frais pro cap N / 12 with N counting the opening months, December regularised to the
// annual cap) and the état 9421 declares the whole year. Invented companies and people only.
//   * equivalence: company B pays a person from January in Mosaid; company A pays his twin from July with an opening
//     row equal to B's January-June payslips: A's July-December payslips are B's, to the centime;
//   * a capped earner who starts in Mosaid in July ends the year on exactly 35 000,00 of frais professionnels;
//   * the guard (opening_ytd_missing: anyone employed before the run month, hired this year or in an earlier one), "no
//     earlier pay this year" one by one or for everyone listed at once, too many months (opening_ytd_months_over);
//   * versions (append-only), the lock once a payslip of the year is posted, the payroll / AI wall;
//   * the 9421 includes the opening amounts (a person paid only before Mosaid too) and still reconciles.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
// Company A (starts in July): the twin with an opening row, people for the guard, a leaver paid only before Mosaid.
let nadia: string;
let youssef: string;
let hiba: string;
let samir: string;
let karim: string;
let omar: string;
// Company B (Mosaid from January): the reference.
let twin: string;
let julyA: string;

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
const q = <T = Json>(c: UserCtx, sql: string, args: unknown[] = []) => t.asUser(c, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(c: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(c, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = (c: UserCtx, sql: string, args: unknown[] = []) => t.asUser(c, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x(sql, args);
});

const SET = 'SELECT app.payroll_opening_ytd_set_once($1, $2, $3, $4::jsonb)::text AS id';
const NONE = 'SELECT app.payroll_opening_ytd_none_once($1, $2, $3, $4)::text AS id';
const NONE_ALL = 'SELECT app.payroll_opening_ytd_none_all_once($1, $2, $3::uuid[], $4)::text AS id';
const LIST = 'SELECT app.payroll_opening_ytd_list($1) AS l';
// A monthly salary well above the frais pro cap: 20 000,00 DH, 25 % of it is 5 000,00 > 2 916,66.
const BASE = 2_000_000;

async function employee(c: SeededCompany, name: string, hired: string, left: string | null = null, dependents = 2): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, left_on, trade)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, 'immatricule', $4, $5, 'Ouvrier') RETURNING id::text AS id`,
    [c.companyId, name, 'TOY' + randomUUID().slice(0, 6).toUpperCase(), hired, left]);
  await q(ctx(c, 'rh'), 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)',
    [randomUUID(), row!.id, '2026-01-01', 'mois', BASE, 'manual', null, false, 'cdi']);
  await q(ctx(c, 'rh'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)',
    [randomUUID(), row!.id, '2026-01-01', dependents, 'marie', '1 rue Fictive, Casablanca', 'virement']);
  return row!.id;
}

async function open(c: SeededCompany, month: number): Promise<string> {
  return (await one<{ id: string }>(ctx(c, 'rh'), 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, month])).id;
}
async function compute(c: SeededCompany, run: string): Promise<void> {
  await q(ctx(c, 'rh'), 'SELECT app.payroll_run_compute($1)', [run]);
}
async function post(c: SeededCompany, run: string): Promise<void> {
  await q(ctx(c, 'owner'), 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), run]);
  await q(ctx(c, 'owner'), 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), run]);
}
async function postMonth(c: SeededCompany, month: number): Promise<string> {
  const run = await open(c, month);
  await compute(c, run);
  await post(c, run);
  return run;
}
async function runWarnings(run: string, emp: string): Promise<Json[]> {
  return (await admin<{ w: Json[] }>('SELECT warnings AS w FROM pay_run_employees WHERE run_id = $1 AND employee_id = $2', [run, emp]))[0]!.w;
}
async function slips(c: SeededCompany, emp: string): Promise<Json[]> {
  return admin(
    `SELECT month, gross_centimes::bigint AS gross, (totals ->> 'gross_taxable_centimes')::bigint AS gross_taxable,
            (totals ->> 'frais_pro_centimes')::bigint AS frais_pro, net_taxable_centimes::bigint AS net_taxable,
            ir_centimes::bigint AS ir, days_declared AS days, (totals ->> 'family_reduction_annual_centimes')::numeric AS family,
            (totals ->> 'cnss_employee_centimes')::bigint AS cnss, (totals ->> 'amo_employee_centimes')::bigint AS amo
       FROM payslips WHERE company_id = $1 AND employee_id = $2 AND status = 'valide' ORDER BY month`, [c.companyId, emp]);
}
const n = (v: unknown) => Number(v);
const sum = (rows: Json[], k: string) => rows.reduce((s, r) => s + n(r[k]), 0);

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Reprise fictive A');
  b = await seedCompany(t, 'Reprise fictive B');
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01' AND verified_at IS NULL`);
  for (const c of [a, b]) await q(ctx(c, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  // One dependent: the family reduction deducted January-June is 300,00 (600,00 a year in 2026, 0951, x 6 / 12).
  twin = await employee(b, 'Jumeau Fictif', '2020-03-01', null, 1);
  // B: January to June in Mosaid.
  for (let m = 1; m <= 6; m++) await postMonth(b, m);
  nadia = await employee(a, 'Nadia Fictive', '2020-03-01', null, 1);
  youssef = await employee(a, 'Youssef Fictif', '2026-02-01');
  hiba = await employee(a, 'Hiba Fictive', '2026-07-01');
  samir = await employee(a, 'Samir Fictif', '2026-03-01');
  // Hired in an earlier year, no row: refused by the first run like anyone employed before the month (lead, #305).
  karim = await employee(a, 'Karim Fictif', '2019-05-01');
  // Paid by the earlier payroll from January to May, left before Mosaid: no Mosaid payslip, declared on the 9421.
  omar = await employee(a, 'Omar Fictif', '2018-01-01', '2026-05-31');
}, 600_000);

afterAll(async () => { await t?.db.close(); });

describe('the table', () => {
  it('walled like the pay tables: forced RLS, owner policy with payroll.view and the AI channel; append-only', async () => {
    await expect(q(ctx(a, 'owner'), 'SELECT count(*) FROM public.payroll_opening_ytd')).rejects.toMatchObject({ code: '42501' });
    expect(await admin(`SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
                          FROM pg_class c WHERE c.oid = 'public.payroll_opening_ytd'::regclass`))
      .toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
    const [pol] = await admin<{ expr: string; roles: string }>(
      `SELECT string_agg(coalesce(qual, '') || ' ' || coalesce(with_check, ''), ' ') AS expr, string_agg(roles::text, ',') AS roles
         FROM pg_policies WHERE schemaname = 'public' AND tablename = 'payroll_opening_ytd'`);
    expect(pol!.roles).toBe('{app_owner}');
    expect(pol!.expr).toMatch(/payroll\.view/);
    expect(pol!.expr).toMatch(/payroll\.prepare/);
    expect(pol!.expr).toMatch(/_payroll_ai_channel/);
  });

  it('no AI channel may read or write it, the owner included; a role without payroll rights is refused', async () => {
    await expect(ai(ctx(a, 'owner'), LIST, [2026])).rejects.toThrow('forbidden_role');
    await expect(ai(ctx(a, 'rh'), NONE, [randomUUID(), youssef, 2026, null])).rejects.toThrow('forbidden_role');
    await expect(q(ctx(a, 'achats'), LIST, [2026])).rejects.toThrow('forbidden_role');
    await expect(q(ctx(a, 'achats'), NONE, [randomUUID(), youssef, 2026, null])).rejects.toThrow('forbidden_role');
  });
});

describe('entering the opening year to date', () => {
  it('lists who is missing before the first run; versions are append-only and signed', async () => {
    // A row for Nadia: first a wrong one (version 1), then the right one, B's January-June (version 2).
    const ref = (await slips(b, twin)).filter((s) => s.month <= 6);
    expect(ref).toHaveLength(6);
    const wrong = await one<{ id: string }>(ctx(a, 'rh'), SET, [randomUUID(), nadia, 2026, JSON.stringify({
      months_paid: 6, gross_centimes: 1, gross_taxable_centimes: 1, frais_pro_centimes: 0, net_taxable_centimes: 1, ir_centimes: 0,
      days_declared: 156, family_deducted_centimes: 0, cnss_employee_centimes: 0, amo_employee_centimes: 0, cimr_employee_centimes: 0,
      insurance_employee_centimes: 0 })]);
    const values = {
      months_paid: 6, gross_centimes: sum(ref, 'gross'), gross_taxable_centimes: sum(ref, 'gross_taxable'),
      frais_pro_centimes: sum(ref, 'frais_pro'), net_taxable_centimes: sum(ref, 'net_taxable'), ir_centimes: sum(ref, 'ir'),
      days_declared: sum(ref, 'days'), family_deducted_centimes: 30_000, cnss_employee_centimes: sum(ref, 'cnss'),
      amo_employee_centimes: sum(ref, 'amo'), cimr_employee_centimes: 0, insurance_employee_centimes: 0, exempt: {},
      note: 'Bulletins janvier-juin du cabinet fictif',
    };
    expect(values.frais_pro_centimes).toBe(6 * 291_666);
    // Ali's review (2026-12-03): RH types the family reductions deducted since January (300,00 for 1 person, 6 months
    // with the 2026 row of 600,00 a person); B's six payslips carried one annual reduction (600,00) each = 12 x 300,00.
    expect(sum(ref, 'family')).toBe(12 * 30_000);
    const event = randomUUID();
    const right = await one<{ id: string }>(ctx(a, 'rh'), SET, [event, nadia, 2026, JSON.stringify(values)]);
    // A retried event gives the same row.
    expect(await one<{ id: string }>(ctx(a, 'rh'), SET, [event, nadia, 2026, JSON.stringify(values)])).toEqual(right);
    expect(right.id).not.toBe(wrong.id);
    await expect(admin('UPDATE payroll_opening_ytd SET ir_centimes = 0 WHERE id = $1', [right.id])).rejects.toThrow('immutable_row');
    await expect(admin('DELETE FROM payroll_opening_ytd WHERE id = $1', [wrong.id])).rejects.toThrow('immutable_row');
    await expect(admin('TRUNCATE payroll_opening_ytd')).rejects.toThrow('immutable_row');

    const list = (await one<{ l: Json[] }>(ctx(a, 'rh'), LIST, [2026])).l;
    const byId = new Map(list.map((r) => [r.employee_id, r]));
    expect(byId.get(nadia)).toMatchObject({ state: 'entered', locked: false,
      opening: { id: right.id, version: 2, kind: 'amounts', months_paid: 6, ir_centimes: values.ir_centimes,
        note: 'Bulletins janvier-juin du cabinet fictif', entered_by_name: expect.any(String) } });
    expect(byId.get(youssef)).toMatchObject({ state: 'missing', opening: null });
    expect(byId.get(samir)).toMatchObject({ state: 'missing', opening: null });
    expect(byId.get(omar)).toMatchObject({ state: 'missing', opening: null });
    expect(byId.get(karim)).toMatchObject({ state: 'missing', opening: null });
  });

  it('checks the figures: whole centimes, exempt within the gross outside the taxable gross, at most 11 months', async () => {
    const base = { months_paid: 5, gross_centimes: 1_000_000, gross_taxable_centimes: 900_000, frais_pro_centimes: 100_000,
      net_taxable_centimes: 700_000, ir_centimes: 50_000, days_declared: 130, family_deducted_centimes: 0, cnss_employee_centimes: 60_000,
      amo_employee_centimes: 40_000, cimr_employee_centimes: 0, insurance_employee_centimes: 0 };
    const bad = (v: Json) => q(ctx(a, 'rh'), SET, [randomUUID(), omar, 2026, JSON.stringify({ ...base, ...v })]);
    await expect(bad({ ir_centimes: 1.5 })).rejects.toThrow('invalid_input');
    await expect(bad({ ir_centimes: -1 })).rejects.toThrow('invalid_input');
    await expect(bad({ months_paid: 12 })).rejects.toThrow('invalid_input');
    await expect(bad({ gross_taxable_centimes: 2_000_000 })).rejects.toThrow('invalid_input');
    await expect(bad({ days_declared: 131 + 26 })).rejects.toThrow('invalid_input');
    await expect(bad({ exempt: { transport: 100_001 } })).rejects.toThrow('opening_ytd_exempt_over');
    await expect(bad({ exempt: { voiture: 1 } })).rejects.toThrow('invalid_input');
    // Fable S2-1: plausibility bounds from the year's legal rows, each named in the DETAIL.
    //   family deducted: at most 3 600,00 a year (6 people) x 5 / 12 = 1 500,00; 300,00 typed as 30 000,00 is refused
    await expect(bad({ family_deducted_centimes: 3_000_000 })).rejects.toMatchObject({ message: 'invalid_input', detail: 'family_deducted_centimes' });
    await expect(bad({ family_deducted_centimes: 150_001 })).rejects.toMatchObject({ detail: 'family_deducted_centimes' });
    //   frais pro: at most ceil(35 000,00 x 5 / 12) + 5 centimes = 14 583,39 (on a gross that would allow more)
    const big = { gross_centimes: 20_000_000, gross_taxable_centimes: 20_000_000, net_taxable_centimes: 18_000_000 };
    await expect(bad({ ...big, frais_pro_centimes: 1_458_340, cnss_employee_centimes: 541_660, amo_employee_centimes: 0 }))
      .rejects.toMatchObject({ detail: 'frais_pro_centimes' });
    //   deductions declared (taxable - frais pro - net taxable = 100 000) above the contributions typed (99 999)
    await expect(bad({ amo_employee_centimes: 39_999 })).rejects.toMatchObject({ detail: 'deductions_over_contributions' });
    //   IR: at most the net taxable x 37 % (the top band): 7 000,00 x 37 % = 2 590,00
    await expect(bad({ ir_centimes: 259_001 })).rejects.toMatchObject({ detail: 'ir_centimes' });
    await expect(bad({ ir_centimes: 5_000_000 })).rejects.toMatchObject({ detail: 'ir_centimes' });
    await expect(q(ctx(a, 'rh'), SET, [randomUUID(), randomUUID(), 2026, JSON.stringify(base)])).rejects.toThrow('not_found');
    // Omar (left in May): his earlier payroll paid transport and panier exempt; the rest of the exempt part is "other".
    await q(ctx(a, 'rh'), SET, [randomUUID(), omar, 2026, JSON.stringify({ ...base, exempt: { transport: 60_000, panier: 30_000, representation: 0 } })]);
  });
});

describe('the run: guard, year to date, frais pro to the annual cap', () => {
  it('July refuses anyone employed before July with nothing earlier, until RH enters it or ticks "no earlier pay"', async () => {
    julyA = await open(a, 7);
    await compute(a, julyA);
    const code = (w: Json[]) => w.filter((x) => x.code.startsWith('opening_ytd')).map((x) => [x.code, x.blocking]);
    expect(code(await runWarnings(julyA, youssef))).toEqual([['opening_ytd_missing', true]]);
    expect(code(await runWarnings(julyA, samir))).toEqual([['opening_ytd_missing', true]]);
    // Hired on 1 July: nothing earlier this year. Nadia: her opening row.
    expect(code(await runWarnings(julyA, hiba))).toEqual([]);
    expect(code(await runWarnings(julyA, nadia))).toEqual([]);
    expect(code(await runWarnings(julyA, karim))).toEqual([['opening_ytd_missing', true]]);
    await expect(post(a, julyA)).rejects.toThrow();
    await q(ctx(a, 'rh'), NONE, [randomUUID(), youssef, 2026, 'Embauché ailleurs, rien payé ici avant juillet']);
    // "No earlier pay before Mosaid" for everyone listed, in one call: Samir and Karim get a signed 'none' row; Nadia
    // (her amounts row) and Youssef (his row) are left as they are; an unknown id refuses the whole call.
    await expect(q(ctx(a, 'rh'), NONE_ALL, [randomUUID(), 2026, [samir, randomUUID()], null])).rejects.toThrow('not_found');
    await expect(ai(ctx(a, 'owner'), NONE_ALL, [randomUUID(), 2026, [samir], null])).rejects.toThrow('forbidden_role');
    await expect(q(ctx(a, 'achats'), NONE_ALL, [randomUUID(), 2026, [samir], null])).rejects.toThrow('forbidden_role');
    const allEvent = randomUUID();
    await q(ctx(a, 'owner'), NONE_ALL, [allEvent, 2026, [samir, karim, nadia, youssef], 'Démarrage fictif']);
    await q(ctx(a, 'owner'), NONE_ALL, [allEvent, 2026, [samir, karim, nadia, youssef], 'Démarrage fictif']);
    const rows = await admin<{ employee_id: string; version: number; kind: string; signed: boolean }>(
      `SELECT employee_id::text, version, kind, entered_by IS NOT NULL AS signed FROM payroll_opening_ytd
        WHERE company_id = $1 AND employee_id = ANY($2::uuid[]) ORDER BY employee_id, version`, [a.companyId, [samir, karim, nadia, youssef]]);
    const last = (id: string) => rows.filter((r) => r.employee_id === id).at(-1);
    expect(last(samir)).toMatchObject({ version: 1, kind: 'none', signed: true });
    expect(last(karim)).toMatchObject({ version: 1, kind: 'none', signed: true });
    expect(last(nadia)).toMatchObject({ version: 2, kind: 'amounts' });
    expect(last(youssef)).toMatchObject({ version: 1, kind: 'none' });
    expect(rows.filter((r) => r.employee_id === samir || r.employee_id === karim)).toHaveLength(2);
    // Too many months for July (7 > 6): blocking, the engine gets 6. Then corrected.
    const hibaRow = await one<{ id: string }>(ctx(a, 'rh'), SET, [randomUUID(), hiba, 2026, JSON.stringify({ months_paid: 7,
      gross_centimes: 100, gross_taxable_centimes: 100, frais_pro_centimes: 0, net_taxable_centimes: 100, ir_centimes: 0, days_declared: 0,
      family_deducted_centimes: 0, cnss_employee_centimes: 0, amo_employee_centimes: 0, cimr_employee_centimes: 0, insurance_employee_centimes: 0 })]);
    expect(hibaRow.id).toBeTruthy();
    await compute(a, julyA);
    expect(code(await runWarnings(julyA, youssef))).toEqual([]);
    expect(code(await runWarnings(julyA, samir))).toEqual([]);
    expect(code(await runWarnings(julyA, karim))).toEqual([]);
    expect(code(await runWarnings(julyA, hiba))).toEqual([['opening_ytd_months_over', true]]);
    await q(ctx(a, 'rh'), NONE, [randomUUID(), hiba, 2026, 'Saisie par erreur']);
    await compute(a, julyA);
    expect(code(await runWarnings(julyA, hiba))).toEqual([]);
    // The run shows which row it used.
    const [src] = await admin<{ s: Json }>('SELECT source AS s FROM pay_run_employees WHERE run_id = $1 AND employee_id = $2', [julyA, nadia]);
    expect(src!.s.opening).toMatchObject({ version: 2, kind: 'amounts', months_paid: 6 });
    // The 300,00 typed reach the engine x 12, in its annual form (one 600,00 reduction for each of the six months).
    const [inp] = await admin<{ i: Json }>('SELECT inputs AS i FROM pay_run_employees WHERE run_id = $1 AND employee_id = $2', [julyA, nadia]);
    expect(Number(inp!.i.ytd.family_annual_sum_centimes)).toBe(360_000);
    await post(a, julyA);
  });

  it('once a payslip of the year is posted the row is locked; a new version before that would have been used', async () => {
    await expect(q(ctx(a, 'rh'), SET, [randomUUID(), nadia, 2026, JSON.stringify({ months_paid: 6, gross_centimes: 0,
      gross_taxable_centimes: 0, frais_pro_centimes: 0, net_taxable_centimes: 0, ir_centimes: 0, days_declared: 0,
      family_deducted_centimes: 0, cnss_employee_centimes: 0, amo_employee_centimes: 0, cimr_employee_centimes: 0,
      insurance_employee_centimes: 0 })])).rejects.toThrow('opening_ytd_locked');
    await expect(q(ctx(a, 'rh'), NONE, [randomUUID(), youssef, 2026, null])).rejects.toThrow('opening_ytd_locked');
    const list = (await one<{ l: Json[] }>(ctx(a, 'rh'), LIST, [2026])).l;
    expect(list.find((r) => r.employee_id === nadia)).toMatchObject({ state: 'entered', locked: true });
    expect(list.find((r) => r.employee_id === youssef)).toMatchObject({ state: 'none', locked: true });
  });

  it('July to December continue the year exactly as if Mosaid had paid it from January; the year ends on 35 000,00', async () => {
    for (let m = 8; m <= 12; m++) await postMonth(a, m);
    for (let m = 7; m <= 12; m++) await postMonth(b, m);
    const mine = await slips(a, nadia);
    const ref = (await slips(b, twin)).filter((s) => s.month >= 7);
    expect(mine.map((s) => s.month)).toEqual([7, 8, 9, 10, 11, 12]);
    for (const k of ['gross', 'gross_taxable', 'frais_pro', 'net_taxable', 'ir', 'days']) {
      expect(mine.map((s) => n(s[k])), k).toEqual(ref.map((s) => n(s[k])));
    }
    // A capped earner: 11 x 2 916,66 then December 2 916,74, the six opening months included.
    expect(mine.slice(0, 5).every((s) => n(s.frais_pro) === 291_666)).toBe(true);
    expect(n(mine[5]!.frais_pro)).toBe(291_674);
    const opening = (await one<{ l: Json[] }>(ctx(a, 'rh'), LIST, [2026])).l.find((r) => r.employee_id === nadia)!.opening;
    expect(opening.frais_pro_centimes + sum(mine, 'frais_pro')).toBe(3_500_000);
    // The run handed the engine the opening year to date (N = 6 opening months + the Mosaid months).
    const [dec] = await admin<{ i: Json }>(
      `SELECT pe.inputs AS i FROM pay_run_employees pe JOIN pay_runs r ON r.id = pe.run_id
        WHERE r.company_id = $1 AND r.month = 12 AND r.status = 'valide' AND pe.employee_id = $2`, [a.companyId, nadia]);
    expect(dec!.i.ytd).toMatchObject({ months: 11, days_declared: 286 });
  });
});

describe('the état 9421', () => {
  it('declares the whole year: the opening amounts with the payslips, and a person paid only before Mosaid', async () => {
    const ya = (await one<{ y: Json }>(ctx(a, 'rh'), 'SELECT app.payroll_dts_year(2026) AS y')).y;
    const yb = (await one<{ y: Json }>(ctx(b, 'rh'), 'SELECT app.payroll_dts_year(2026) AS y')).y;
    const pa = ya.people.find((p: Json) => p.employee_id === nadia);
    const pb = yb.people.find((p: Json) => p.employee_id === twin);
    // The same year as the person paid by Mosaid from January.
    for (const k of ['gross_centimes', 'exempt_centimes', 'gross_taxable_centimes', 'frais_pro_centimes', 'retirement_centimes',
      'other_deductions_centimes', 'total_deductions_centimes', 'net_taxable_centimes', 'ir_centimes', 'days', 'dependents', 'reductions',
      'frais_pro_rate_bp', 'rate_code']) {
      expect(pa[k], k).toEqual(pb[k]);
    }
    expect(pa.frais_pro_centimes).toBe(3_500_000);
    expect(pa.days).toBe(312);
    expect(pa).toMatchObject({ opening_months: 6, payslips: 7 });
    expect(pb).toMatchObject({ opening_months: 0, payslips: 12 });
    // Omar: his opening row only (January-May), exempt by code, the rest of the exempt part as NAT_ELEM_EXO_25.
    const po = ya.people.find((p: Json) => p.employee_id === omar);
    expect(po).toMatchObject({ payslips: 1, opening_months: 5, gross_centimes: 1_000_000, gross_taxable_centimes: 900_000, exempt_centimes: 100_000,
      frais_pro_centimes: 100_000, net_taxable_centimes: 700_000, ir_centimes: 50_000, days: 130, dependents: 2, reductions: 2,
      retirement_centimes: 0, other_deductions_centimes: 100_000, total_deductions_centimes: 200_000,
      // 9 000,00 x 12 / 5 = 21 600,00 a year, under the 78 000,00 threshold: 35 %.
      frais_pro_rate_bp: 3500, rate_code: 'TPP.35.2009',
      exempt: [{ code: 'NAT_ELEM_EXO_14', centimes: 30_000 }, { code: 'NAT_ELEM_EXO_25', centimes: 10_000 }, { code: 'NAT_ELEM_EXO_5', centimes: 60_000 }] });
    // Youssef, Samir and Hiba ("no earlier pay"): their Mosaid payslips only.
    expect(ya.people.find((p: Json) => p.employee_id === youssef)).toMatchObject({ opening_months: 0, payslips: 6 });
    // Still reconciles: rows = totals = the payslips and opening rows read straight from their tables.
    const [direct] = await admin<Json>(
      `SELECT count(*)::int AS slips, sum(gross_centimes)::bigint AS gross, sum((totals ->> 'gross_taxable_centimes')::bigint)::bigint AS taxable,
              sum(net_taxable_centimes)::bigint AS net, sum(ir_centimes)::bigint AS ir
         FROM payslips WHERE company_id = $1 AND status = 'valide'`, [a.companyId]);
    const list = (await one<{ l: Json[] }>(ctx(a, 'rh'), LIST, [2026])).l;
    const openings = [nadia, omar].map((id) => list.find((r) => r.employee_id === id)!.opening as Json);
    expect(ya.check).toEqual({ payslips: n(direct!.slips) + 2, opening_rows: 2,
      gross_centimes: n(direct!.gross) + sum(openings, 'gross_centimes'),
      gross_taxable_centimes: n(direct!.taxable) + sum(openings, 'gross_taxable_centimes'),
      net_taxable_centimes: n(direct!.net) + sum(openings, 'net_taxable_centimes'),
      ir_centimes: n(direct!.ir) + sum(openings, 'ir_centimes') });
    expect(ya.totals.permanent).toMatchObject({ gross_centimes: ya.check.gross_centimes, gross_taxable_centimes: ya.check.gross_taxable_centimes,
      net_taxable_centimes: ya.check.net_taxable_centimes, ir_centimes: ya.check.ir_centimes });
    expect(ya.people.reduce((s: number, p: Json) => s + p.payslips, 0)).toBe(ya.check.payslips);
    for (const p of ya.people as Json[]) {
      expect(p.gross_centimes - p.exempt_centimes).toBe(p.gross_taxable_centimes);
      expect(p.total_deductions_centimes).toBe(p.frais_pro_centimes + p.retirement_centimes + p.other_deductions_centimes);
      expect(p.gross_taxable_centimes - p.total_deductions_centimes).toBe(p.net_taxable_centimes);
      expect((p.exempt as Json[]).reduce((s, r) => s + r.centimes, 0)).toBe(p.exempt_centimes);
    }
  });

  it('no ledger, bank or CNSS line comes from an opening row (they are not payslips)', async () => {
    const [x] = await admin<Json>(
      `SELECT (SELECT count(*) FROM payslips WHERE company_id = $1 AND employee_id = $2)::int AS omar_slips,
              (SELECT count(*) FROM pay_run_employees WHERE company_id = $1 AND employee_id = $2 AND result IS NOT NULL)::int AS omar_rows`,
      [a.companyId, omar]);
    expect(x).toEqual({ omar_slips: 0, omar_rows: 0 });
  });
});
