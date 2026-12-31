// Payroll C6 (0959-0961): post a checked run (PIN at the API), reverse it, payslips, numbering, the ledger entry.
// Invented people only. The golden payslips G1-G12 (plan §6) are typed (manual time) in a run of March 2026, checked
// by the owner, then posted; parameters are the 2026 seed of 0951, signed in beforeAll (the check needs them signed).
//   company a  ledger live from 2026-01-01: the twelve golden people (G10 without its advance: C8 does advances)
//   company c  ledger live: G1 + G7 + G10 only, the per-account totals checked by hand
//   company b  ledger off: posting works, nothing posts; the activation replays the run into the books
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GOLDEN } from '../scripts/payroll-golden.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let c: SeededCompany;
let off: SeededCompany;
let connector: string;
const gold = new Map<string, string>(); // company a: G id -> employee id
const goldC = new Map<string, string>(); // company c
let run: string; // company a, 2026-03
/** 1175 R2: a net to pay rounded up to the whole dirham. */
const roundUp = (c: number) => Math.ceil(c / 100) * 100;

const as = (co: SeededCompany, role: Role, deviceId = co.deviceId): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = (ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x(sql, args);
});

const OPEN = 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id';
const FILL = 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)::text AS id';
const COMPUTE = 'SELECT app.payroll_run_compute($1) AS r';
const CHECK = 'SELECT app.payroll_run_check_once($1, $2)::text AS id';
const GET = 'SELECT app.payroll_run_get($1) AS r';
const POST = 'SELECT app.payroll_run_post_once($1, $2)::text AS id';
const REVERSE = 'SELECT app.payroll_run_reverse_once($1, $2, $3)::text AS id';
const SLIPS = 'SELECT app.payroll_payslips_list($1) AS r';
const TERMS = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id';
const FACTS = 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id';

// 1178 guard (lead, #305): these fixtures start their payroll after January; before a run of a later month their staff
// get "no earlier pay before Mosaid" (payrollNoEarlierPay, the Reprise des cumuls bulk action), as RH would tick it.
const open = async (ctx: UserCtx, year: number, month: number) => {
  if (month > 1) await payrollNoEarlierPay(t, ctx, year);
  return one<{ id: string }>(ctx, OPEN, [randomUUID(), year, month]).then((r) => r.id);
};
const fill = (ctx: UserCtx, runId: string, emp: string, typed: Json) => q(ctx, FILL, [randomUUID(), runId, emp, JSON.stringify(typed)]);
const compute = (ctx: UserCtx, runId: string) => one<{ r: Json }>(ctx, COMPUTE, [runId]).then((r) => r.r);
const check = (ctx: UserCtx, runId: string) => q(ctx, CHECK, [randomUUID(), runId]);
const get = (ctx: UserCtx, runId: string) => one<{ r: Json }>(ctx, GET, [runId]).then((r) => r.r);
const post = (ctx: UserCtx, runId: string, event = randomUUID()) => one<{ id: string }>(ctx, POST, [event, runId]).then((r) => r.id);
const reverse = (ctx: UserCtx, runId: string, reason: string | null = 'Erreur de saisie fictive', event = randomUUID()) =>
  one<{ id: string }>(ctx, REVERSE, [event, runId, reason]).then((r) => r.id);
const status = (runId: string) => admin<{ status: string }>('SELECT status FROM pay_runs WHERE id = $1', [runId]).then(([r]) => r!.status);

let cnssSeq = 0;
async function employee(co: SeededCompany, name: string, hiredOn = '2015-01-01'): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, 'immatricule', $4) RETURNING id::text AS id`,
    [co.companyId, name, `TPOST${String(++cnssSeq).padStart(4, '0')}`, hiredOn]);
  return row!.id;
}

/** Golden person with typed (manual) time: what the engine receives is exactly the golden inputs. */
async function goldenPerson(co: SeededCompany, id: string): Promise<string> {
  const g = GOLDEN.find((x) => x.id === id)!;
  const i = g.inputs as Json;
  const emp = await employee(co, `${g.id} fictif`);
  const amount = i.pay_basis === 'mois' ? i.base_monthly_centimes : i.pay_basis === 'jour' ? i.day_rate_centimes : i.hourly_rate_centimes;
  await q(as(co, 'rh'), TERMS, [randomUUID(), emp, '2026-01-01', i.pay_basis, amount, 'manual', i.seniority_start ?? null, false, 'cdi']);
  await q(as(co, 'rh'), FACTS, [randomUUID(), emp, '2026-01-01', i.dependents ?? 0, 'marie', null, 'virement']);
  return emp;
}
/** What RH types for a golden person (no advance: C8). */
function typedFor(id: string): Json {
  const i = GOLDEN.find((x) => x.id === id)!.inputs as Json;
  const typed: Json = {};
  for (const k of ['full_days', 'half_days', 'worked_minutes', 'absence_days', 'overtime_minutes']) if (i[k] !== undefined) typed[k] = i[k];
  return typed;
}

const entry = async (co: SeededCompany, runId: string, event: string) => (await admin<Json>(
  `SELECT e.id::text, j.code AS journal, e.entry_date::text AS date, e.origin, e.label, e.reverses_id::text AS reverses_id, e.total_centimes::int AS total
     FROM ledger_entries e JOIN ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
    WHERE e.company_id = $1 AND e.source_type = 'pay_run' AND e.source_id = $2 AND e.source_event = $3`, [co.companyId, runId, event]));
const accounts = (entryId: string) => admin<{ code: string; dr: number; cr: number }>(
  `SELECT a.code, sum(l.debit_centimes)::int AS dr, sum(l.credit_centimes)::int AS cr
     FROM ledger_lines l JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.entry_id = $1 GROUP BY a.code ORDER BY a.code`, [entryId]);

/** One validated roll-call day for one person (written as the migration login). */
async function rollCall(co: SeededCompany, emp: string, date: string): Promise<void> {
  const site = (await one<{ id: string }>(as(co, 'owner'),
    `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`,
    [randomUUID(), `Chantier fictif ${date}`])).id;
  await t.asAdmin(async (x) => {
    const [s] = await x<{ id: string }>(
      `INSERT INTO attendance_sheets (company_id, project_id, work_date, client_event_id, created_by, updated_by)
       VALUES ($1, $2, $3, gen_random_uuid(), $4, $4) RETURNING id::text AS id`, [co.companyId, site, date, co.userIds.owner]);
    await x(`INSERT INTO attendance_days (company_id, sheet_id, project_id, work_date, employee_id, state, created_by)
             VALUES ($1, $2, $3, $4, $5, 'present', $6)`, [co.companyId, s!.id, site, date, emp, co.userIds.owner]);
    await x(`UPDATE attendance_sheets SET status = 'signe', signed_by = $2, signed_at = now(), head_count = 1 WHERE id = $1`, [s!.id, co.userIds.owner]);
    await x(`UPDATE attendance_sheets SET status = 'valide', validated_by = $2, validated_at = now() WHERE id = $1`, [s!.id, co.userIds.owner]);
  });
}

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Paie validation fictive A');
  b = await seedCompany(t, 'Paie validation sans compta B');
  c = await seedCompany(t, 'Paie validation fictive C');
  off = await seedCompany(t, 'Paie validation éteinte');
  for (const co of [a, b, c]) await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  // 0972: a Marches company has payroll from its plan; its owner switches it off (was: off until switched on).
  await q(as(off, 'owner'), 'SELECT app.set_payroll_enabled(false)');
  await ledgerOn(t, a.companyId, '2026-01-01');
  await ledgerOn(t, c.companyId, '2026-01-01');
  const [device] = await admin<{ id: string }>(
    `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
     VALUES ($1, 'Connecteur de test', $2, $2, 'connector') RETURNING id::text AS id`, [a.companyId, a.userIds.owner]);
  connector = device!.id;
  // The accountant signs the 2026 rates (a check and a posting need them signed).
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  for (const g of GOLDEN) gold.set(g.id, await goldenPerson(a, g.id));
  for (const id of ['G1', 'G7', 'G10']) goldC.set(id, await goldenPerson(c, id));
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('tables and wall', () => {
  it('payslips and payslip_lines: forced RLS, owner app_owner, nothing granted, a payroll policy with the AI term', async () => {
    for (const table of ['payslips', 'payslip_lines']) {
      await expect(q(as(a, 'owner'), `SELECT count(*) FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
      expect(await admin(`SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
                            FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]))
        .toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
      const [pol] = await admin<{ expr: string; roles: string }>(
        `SELECT string_agg(coalesce(qual, '') || ' ' || coalesce(with_check, ''), ' ') AS expr, string_agg(roles::text, ',') AS roles
           FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`, [table]);
      expect(pol!.roles).toBe('{app_owner}');
      expect(pol!.expr).toMatch(/payroll\.view/);
      expect(pol!.expr).toMatch(/payroll\.post/);
      expect(pol!.expr).toMatch(/_payroll_ai_channel/);
      expect(pol!.expr).toMatch(/payroll_enabled/);
    }
    // The ledger side of a run holds totals by rule key only, and app_user cannot read it either.
    await expect(q(as(a, 'owner'), 'SELECT count(*) FROM public.ledger_pay_run_events')).rejects.toMatchObject({ code: '42501' });
    expect((await admin<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns
                                         WHERE table_schema = 'public' AND table_name = 'ledger_pay_run_events' ORDER BY ordinal_position`)).map((r) => r.c))
      .toEqual(['company_id', 'run_id', 'event', 'event_date', 'label', 'lines', 'total_centimes', 'created_at']);
    for (const fn of ['app._payroll_run_ledger_lines(uuid)', 'app._ledger_from_pay_run(uuid,text)', 'app._ledger_lines_pay_run(uuid,text)']) {
      expect(await admin(`SELECT has_function_privilege('app_user', $1, 'EXECUTE') AS ok`, [fn]), fn).toEqual([{ ok: false }]);
    }
    // The rule keys exist with their default accounts.
    expect(await admin(`SELECT r.key, a.code FROM ledger_account_rules r JOIN ledger_accounts a ON a.id = r.account_id
                         WHERE r.company_id = $1 AND r.key LIKE 'payroll\\_%' ORDER BY r.key`, [a.companyId])).toEqual([
      { key: 'payroll_advances', code: '3431' }, { key: 'payroll_allowances', code: '61713' }, { key: 'payroll_bonuses', code: '61712' },
      { key: 'payroll_cnss', code: '4441' }, { key: 'payroll_family_allowances', code: '61741' },
      // 0974 (D2): the health insurance employee share, owed to the insurer.
      { key: 'payroll_insurance', code: '4445' }, { key: 'payroll_ir', code: '44525' },
      // 1637: the centimes of an IR payment rounded up to the dirham.
      { key: 'payroll_ir_rounding', code: '61678' },
      // 1010 (W4-2, C23): the gérant's pay, 61715 Rémunérations des administrateurs, gérants et associés.
      { key: 'payroll_management', code: '61715' },
      { key: 'payroll_net', code: '4432' },
      { key: 'payroll_retirement', code: '4443' }, { key: 'payroll_retirement_employer', code: '61742' },
      { key: 'payroll_social_employer', code: '61741' }, { key: 'payroll_tfp', code: '61741' }, { key: 'payroll_wages', code: '61711' },
    ]);
  });
});

describe('posting the golden month (company a, ledger live)', () => {
  it('prepares and checks the run; a draft cannot be posted, rh cannot post', async () => {
    const rh = as(a, 'rh');
    run = await open(rh, 2026, 3);
    for (const g of GOLDEN) {
      const typed = typedFor(g.id);
      // G10 is typed WITH an unregistered advance first: posting refuses it (not_found) without using a number.
      if (g.id === 'G10') typed.advances = [{ ref: 'avance-test-1', amount_centimes: 50000 }];
      if (Object.keys(typed).length > 0) await fill(rh, run, gold.get(g.id)!, typed);
    }
    expect(await compute(rh, run)).toEqual({ included: 12, excluded: 0, blocking: 0 });
    await expect(post(as(a, 'owner'), run)).rejects.toThrow('invalid_transition');
    await check(as(a, 'owner'), run);
    expect(await status(run)).toBe('verifie');
    await expect(post(rh, run)).rejects.toThrow('forbidden_role');
  });

  it('refuses unregistered advances taken back without using a number', async () => {
    await expect(post(as(a, 'owner'), run)).rejects.toThrow('not_found');
    expect(await admin(`SELECT count(*)::int AS n FROM document_counters WHERE company_id = $1 AND doc_type IN ('pay_run', 'payslip')`, [a.companyId]))
      .toEqual([{ n: 0 }]);
    const rh = as(a, 'rh');
    await fill(rh, run, gold.get('G10')!, typedFor('G10'));
    await compute(rh, run);
    await check(as(a, 'owner'), run);
  });

  it('re-checks freshness under the run lock: a roll-call day added after the check refuses the posting (stale)', async () => {
    // G10 is typed (manual): a new validated roll-call day of another person who has no pay terms makes them a listed person
    // who worked (the run population changed), which no payroll write flags.
    const extra = await employee(a, 'Ouvrier sans conditions fictif A');
    const site = (await one<{ id: string }>(as(a, 'owner'),
      `SELECT app.create_chantier_once($1, NULL, 'Chantier fictif paie', NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`, [randomUUID()])).id;
    await t.asAdmin(async (x) => {
      const [s] = await x<{ id: string }>(
        `INSERT INTO attendance_sheets (company_id, project_id, work_date, client_event_id, created_by, updated_by)
         VALUES ($1, $2, '2026-03-10', gen_random_uuid(), $3, $3) RETURNING id::text AS id`, [a.companyId, site, a.userIds.owner]);
      await x(`INSERT INTO attendance_days (company_id, sheet_id, project_id, work_date, employee_id, state, created_by)
               VALUES ($1, $2, $3, '2026-03-10', $4, 'present', $5)`, [a.companyId, s!.id, site, extra, a.userIds.owner]);
      await x(`UPDATE attendance_sheets SET status = 'signe', signed_by = $2, signed_at = now(), head_count = 1 WHERE id = $1`, [s!.id, a.userIds.owner]);
      await x(`UPDATE attendance_sheets SET status = 'valide', validated_by = $2, validated_at = now() WHERE id = $1`, [s!.id, a.userIds.owner]);
    });
    expect(await status(run)).toBe('verifie');
    await expect(post(as(a, 'owner'), run)).rejects.toThrow('stale');
    // RH acknowledges the person (left out, worked: excluded_has_time), recomputes, the owner checks again.
    const rh = as(a, 'rh');
    await fill(rh, run, extra, { excluded_time_ack: true });
    expect(await compute(rh, run)).toEqual({ included: 12, excluded: 1, blocking: 0 });
    await check(as(a, 'owner'), run);
  });

  it('re-reads the signatures under the run lock: an unsigned rate refuses the posting (run_blocked), rolled back', async () => {
    const probe = new Error('rollback probe');
    let outcome = '';
    await expect(t.asAdmin(async (x) => {
      await x('SET LOCAL session_replication_role = replica');
      await x(`DELETE FROM legal_parameter_signoffs WHERE code = 'payroll.smig' AND valid_from = '2026-01-01'`);
      await x('SET LOCAL session_replication_role = origin');
      await x("SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)",
        [a.companyId, a.userIds.owner, a.deviceId]);
      await x('SET LOCAL ROLE app_user');
      try {
        await x(POST, [randomUUID(), run]);
        outcome = 'posted';
      } catch (e) {
        outcome = (e as Error).message;
      }
      throw probe;
    })).rejects.toBe(probe);
    expect(outcome).toBe('run_blocked');
    expect(await status(run)).toBe('verifie');
  });

  it('posts: replay safe, numbered, payslips equal to the stored preview to the centime', async () => {
    const event = randomUUID();
    expect(await post(as(a, 'owner'), run, event)).toBe(run);
    expect(await post(as(a, 'owner'), run, event)).toBe(run);
    await expect(post(as(a, 'owner'), run)).rejects.toThrow('already_decided');
    const r = await get(as(a, 'rh'), run);
    expect(r).toMatchObject({ status: 'valide', number: 'PAIE-2026-0001', posted_by: a.userIds.owner });
    expect(r.posted_at).toBeTruthy();
    expect(r.ledger_entry_id).toBeTruthy();
    // A posted run is frozen: a roll-call day added after the posting never makes it read stale.
    await rollCall(a, await employee(a, 'Ouvrier tardif sans conditions fictif A'), '2026-03-20');
    expect(await get(as(a, 'rh'), run)).toMatchObject({ status: 'valide', fresh: true, warnings: [] });
    // Gap-free numbers 1..12, given in name order (the database's own collation).
    const slips = await admin<{ number: number; display_number: string }>(
      `SELECT p.number, p.display_number FROM payslips p JOIN employees e ON e.id = p.employee_id
        WHERE p.run_id = $1 ORDER BY lower(e.display_name), e.id`, [run]);
    expect(slips.map((s) => s.number)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(slips[0]!.display_number).toBe('BP-2026-0001');
    expect(slips[11]!.display_number).toBe('BP-2026-0012');
    // Every payslip: totals and lines exactly as stored in the run (rebuilt in SQL, compared as jsonb).
    expect(await admin(
      `SELECT pe.employee_id::text AS emp,
              p.totals = pe.result -> 'totals' AS totals_equal,
              (SELECT jsonb_agg(jsonb_build_object('rubric', l.rubric_code, 'kind', l.kind, 'quantity', l.quantity, 'unit', l.unit,
                                 'base_centimes', l.base_centimes, 'rate_bp', l.rate_bp, 'gain_centimes', l.gain_centimes,
                                 'deduction_centimes', l.deduction_centimes, 'employer_centimes', l.employer_centimes,
                                 'position', l.position) || CASE WHEN l.ref IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('ref', l.ref) END
                                ORDER BY l.position)
                 FROM payslip_lines l WHERE l.payslip_id = p.id) = pe.result -> 'lines' AS lines_equal,
              p.ir_annual_centimes = (pe.result -> 'totals' ->> 'ir_annual_centimes')::numeric AS ir_annual_exact
         FROM pay_run_employees pe JOIN payslips p ON p.run_id = pe.run_id AND p.employee_id = pe.employee_id
        WHERE pe.run_id = $1 ORDER BY 1`, [run])).toEqual(
      [...gold.values()].sort().map((emp) => ({ emp, totals_equal: true, lines_equal: true, ir_annual_exact: true })));
    // The golden figures themselves, per payslip.
    for (const g of GOLDEN) {
      const [p] = await admin<Json>(
        `SELECT gross_centimes::int AS gross, ir_centimes::int AS ir, net_centimes::int AS net, net_to_pay_centimes::int AS net_to_pay,
                employer_total_centimes::int AS employer, status, pay_method, dependents
           FROM payslips WHERE run_id = $1 AND employee_id = $2`, [run, gold.get(g.id)]);
      const e = g.expected;
      // 1175 R2: the net to pay is the net rounded up to the whole dirham (no advance in this run).
      expect([g.id, p]).toEqual([g.id, { gross: e.gross, ir: e.ir, net: e.net, net_to_pay: roundUp(e.net), employer: e.employerTotal, status: 'valide',
        pay_method: 'virement', dependents: (g.inputs as Json).dependents ?? 0 }]);
    }
    // G8's annual IR is fractional (29 601,9312 DH: 155 299,68 × 34 % − 12 × 1 833,33 − 1 200, 1175 R1 + R3): kept exact,
    // never rounded to an integer.
    expect(await admin(`SELECT ir_annual_centimes = 2960193.12 AS exact, ir_annual_centimes <> trunc(ir_annual_centimes) AS fractional,
                               pg_typeof(ir_annual_centimes)::text AS type FROM payslips WHERE run_id = $1 AND employee_id = $2`, [run, gold.get('G8')]))
      .toEqual([{ exact: true, fractional: true, type: 'numeric' }]);
    // Labels copied from the rubrics at posting.
    expect(await admin(`SELECT l.label_fr, l.label_ar, l.ledger_key FROM payslip_lines l JOIN payslips p ON p.id = l.payslip_id
                         WHERE p.run_id = $1 AND l.rubric_code = 'cnss' LIMIT 1`, [run]))
      .toEqual([{ label_fr: 'Cotisation CNSS', label_ar: 'اشتراك الضمان الاجتماعي', ledger_key: 'payroll_cnss' }]);
  });

  it('writes ONE balanced OD entry dated the last day of the month, no name, per-account totals = the golden sums', async () => {
    const e = (await entry(a, run, 'post'))[0]!;
    expect(e).toMatchObject({ journal: 'OD', date: '2026-03-31', origin: 'auto', reverses_id: null, label: 'Paie 03/2026 PAIE-2026-0001' });
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1 AND source_type = 'pay_run'`, [a.companyId])).toEqual([{ n: 1 }]);
    const sum = (f: (x: (typeof GOLDEN)[number]['expected']) => number) => GOLDEN.reduce((s, g) => s + f(g.expected), 0);
    const gross = sum((x) => x.gross);
    const employer = sum((x) => x.employerTotal);
    // 1175 R2: each net to pay is rounded up to the whole dirham; the "Arrondies" lines are wages paid (61711) and part
    // of the net owed (4432): the entry balances to the centime.
    const toPay = sum((x) => roundUp(x.net));
    const rounding = toPay - sum((x) => x.net);
    expect(rounding).toBeGreaterThan(0);
    expect(await accounts(e.id)).toEqual([
      { code: '4432', dr: 0, cr: toPay },
      { code: '4441', dr: 0, cr: sum((x) => x.cnss + x.amo) + employer },
      { code: '44525', dr: 0, cr: sum((x) => x.ir) },
      { code: '61711', dr: gross + rounding, cr: 0 },
      { code: '61741', dr: employer, cr: 0 },
    ]);
    expect(e.total).toBe(gross + rounding + employer);
    expect(await admin(`SELECT sum(l.gain_centimes)::int AS s, count(*)::int AS n, min(l.label_fr) AS fr, min(l.ledger_key) AS k
                          FROM payslip_lines l JOIN payslips p ON p.id = l.payslip_id
                         WHERE p.run_id = $1 AND l.rubric_code = 'arrondi_net'`, [run]))
      .toEqual([{ s: rounding, n: GOLDEN.filter((g) => g.expected.net % 100 !== 0).length, fr: 'Arrondies', k: 'payroll_wages' }]);
    // No person in the books: no line label or entry label names anyone.
    const labels = await admin<{ l: string }>(`SELECT DISTINCT label AS l FROM ledger_lines WHERE entry_id = $1`, [e.id]);
    for (const l of labels) expect(l.l).not.toMatch(/fictif/);
    await expectLedgerClean(t, as(a, 'owner'));
    const [chk] = await q<Json>(as(a, 'owner'), `SELECT expected_centimes::int AS exp, actual_centimes::int AS act, blocking
                                                  FROM app.ledger_checks() WHERE code = 'payroll_net_due'`);
    expect(chk).toEqual({ exp: toPay, act: toPay, blocking: false });
  });

  it('a posted run and its payslips are frozen, even for the migration login', async () => {
    await expect(admin(`UPDATE payslips SET gross_centimes = gross_centimes + 1, totals = totals || '{"gross_centimes": 1}' WHERE run_id = $1`, [run]))
      .rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE payslip_lines SET gain_centimes = 0 WHERE payslip_id IN (SELECT id FROM payslips WHERE run_id = $1)`, [run]))
      .rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM payslips WHERE run_id = $1`, [run])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE pay_runs SET number = 'PAIE-2026-9999' WHERE id = $1`, [run])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE pay_runs SET status = 'annule' WHERE id = $1`, [run])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE pay_runs SET reversed_by = posted_by, reversed_at = now(), reverse_reason = 'x' WHERE id = $1`, [run]))
      .rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE ledger_pay_run_events SET total_centimes = 0 WHERE run_id = $1`, [run])).rejects.toThrow();
    // A payslip can only be written while its run is being posted.
    await expect(admin(`INSERT INTO payslip_lines (company_id, payslip_id, position, rubric_code, kind, label_fr, label_ar, gain_centimes,
                          deduction_centimes, employer_centimes)
                        SELECT company_id, id, 99, 'base', 'info', 'x', 'x', 0, 0, 0 FROM payslips WHERE run_id = $1 LIMIT 1`, [run]))
      .rejects.toThrow('immutable_row');
  });

  it('lists the payslips of a run for payroll.view; payroll audit rows are masked and walled', async () => {
    const list = (await one<{ r: Json[] }>(as(a, 'rh'), SLIPS, [run])).r;
    expect(list).toHaveLength(12);
    expect(list[0]).toMatchObject({ number: 'BP-2026-0001', status: 'valide' });
    expect(list.find((p) => p.display_name === 'G1 fictif')).toMatchObject({ gross_centimes: 342272, net_to_pay_centimes: 319300 });
    expect(list[0]!.lines.length).toBeGreaterThan(5);
    const audit = await admin<{ new_row: Json }>(`SELECT new_row FROM audit_log WHERE table_name = 'payslips' AND company_id = $1`, [a.companyId]);
    expect(audit).toHaveLength(12);
    for (const r of audit) expect(r.new_row).toMatchObject({ gross_centimes: '[masqué]', totals: '[masqué]', ir_annual_centimes: '[masqué]' });
    const visible = (rows: Json[]) => rows.map((r) => r.table_name).filter((n: string) => ['payslips', 'payslip_lines', 'pay_runs'].includes(n)).length;
    const audited = 'SELECT table_name FROM audit_log WHERE company_id = app.current_company_id()';
    expect(visible(await q(as(a, 'owner'), audited))).toBeGreaterThan(0);
    // An AI channel, or the payroll switch off, hides every payroll audit row even from the owner (audit.view + payroll.view).
    expect(visible(await ai(as(a, 'owner'), audited) as Json[])).toBe(0);
    await q(as(a, 'owner'), 'SELECT app.set_payroll_enabled(false)');
    expect(visible(await q(as(a, 'owner'), audited))).toBe(0);
    await q(as(a, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  });
});

describe('reversing a posted run', () => {
  it('owner only, with a reason; the mirror entry, payslips annule with their numbers, the month free again', async () => {
    await expect(reverse(as(a, 'rh'), run)).rejects.toThrow('forbidden_role');
    // A non-owner who holds payroll.post is still refused: reversal is the owner's.
    await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'payroll.view'), ($1, $2, 'payroll.post')`,
      [a.companyId, a.roleIds.admin]);
    await expect(reverse(as(a, 'admin'), run)).rejects.toThrow('forbidden_role');
    await expect(reverse(as(a, 'owner'), run, '  ')).rejects.toThrow('reason_required');
    await expect(reverse(as(a, 'owner'), run, null)).rejects.toThrow('reason_required');
    const event = randomUUID();
    expect(await reverse(as(a, 'owner'), run, 'Erreur de saisie fictive', event)).toBe(run);
    expect(await reverse(as(a, 'owner'), run, 'Erreur de saisie fictive', event)).toBe(run);
    await expect(reverse(as(a, 'owner'), run)).rejects.toThrow('already_decided');
    expect(await get(as(a, 'rh'), run)).toMatchObject({ status: 'annule', reversed_by: a.userIds.owner, reverse_reason: 'Erreur de saisie fictive',
      number: 'PAIE-2026-0001' });
    expect(await admin(`SELECT DISTINCT status FROM payslips WHERE run_id = $1`, [run])).toEqual([{ status: 'annule' }]);
    const p = (await entry(a, run, 'post'))[0]!;
    const rv = (await entry(a, run, 'reverse'))[0]!;
    expect(rv).toMatchObject({ journal: 'OD', date: '2026-03-31', reverses_id: p.id, total: p.total });
    expect((await accounts(rv.id)).map((x) => ({ ...x, dr: x.cr, cr: x.dr }))).toEqual(await accounts(p.id));
    await expectLedgerClean(t, as(a, 'owner'));
    expect((await q<Json>(as(a, 'owner'), `SELECT expected_centimes::int AS exp, actual_centimes::int AS act FROM app.ledger_checks() WHERE code = 'payroll_net_due'`))[0])
      .toEqual({ exp: 0, act: 0 });
    // A payslip once annule stays so.
    await expect(admin(`UPDATE payslips SET status = 'valide', cancelled_at = NULL WHERE run_id = $1`, [run])).rejects.toThrow('immutable_row');
  });

  it('a new run of the same month gets the next numbers: gap-free across the reversal', async () => {
    const rh = as(a, 'rh');
    const again = await open(rh, 2026, 3);
    for (const g of GOLDEN) {
      const typed = typedFor(g.id);
      if (Object.keys(typed).length > 0) await fill(rh, again, gold.get(g.id)!, typed);
    }
    await compute(rh, again);
    for (const w of await admin<{ id: string }>(`SELECT id::text FROM employees WHERE company_id = $1 AND display_name LIKE '%sans conditions fictif A'`,
      [a.companyId])) await fill(rh, again, w.id, { excluded_time_ack: true });
    await compute(rh, again);
    await check(as(a, 'owner'), again);
    await post(as(a, 'owner'), again);
    expect((await get(rh, again)).number).toBe('PAIE-2026-0002');
    expect((await admin<{ n: number }>(`SELECT number AS n FROM payslips WHERE company_id = $1 ORDER BY number`, [a.companyId])).map((r) => r.n))
      .toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1 AND source_type = 'pay_run'`, [a.companyId])).toEqual([{ n: 3 }]);
    await expectLedgerClean(t, as(a, 'owner'));
  });
});

describe('G1 + G7 + G10, per-account totals checked by hand (company c)', () => {
  let runC: string;
  it('posts the hand-checked entry', async () => {
    const rh = as(c, 'rh');
    runC = await open(rh, 2026, 3);
    await fill(rh, runC, goldC.get('G10')!, typedFor('G10'));
    await compute(rh, runC);
    await check(as(c, 'owner'), runC);
    await post(as(c, 'owner'), runC);
    const e = (await entry(c, runC, 'post'))[0]!;
    // Gross 3 422,72 + 11 000,00 + 3 637,50 = 18 060,22 (61711).
    // Employer CNSS + AF + AMO + TFP: G1 307,36 + 219,05 + 140,67 + 54,76; G7 538,80 + 704,00 + 452,10 + 176,00;
    //   G10 326,65 + 232,80 + 149,50 + 58,20 = 3 359,89 (61741, TFP on 61741 by default).
    // 4441: employee CNSS + AMO 153,34 + 77,35 + 268,80 + 248,60 + 162,96 + 82,21 = 993,26, + employer 3 359,89 = 4 353,15.
    // 44525: IR 0 + 819,78 + 0. 4432 (1175 R2, each net rounded up to the whole dirham): 3 192,03 → 3 193,00,
    // 9 662,82 → 9 663,00, 3 392,33 → 3 393,00 = 16 249,00; the roundings 0,97 + 0,18 + 0,67 = 1,82 are wages paid
    // (61711 18 060,22 + 1,82 = 18 062,04). Dr 21 421,93 = Cr 21 421,93.
    expect(await accounts(e.id)).toEqual([
      { code: '4432', dr: 0, cr: 1624900 },
      { code: '4441', dr: 0, cr: 435315 },
      { code: '44525', dr: 0, cr: 81978 },
      { code: '61711', dr: 1806204, cr: 0 },
      { code: '61741', dr: 335989, cr: 0 },
    ]);
    expect(e.total).toBe(2142193);
    expect(await admin(`SELECT lines FROM ledger_pay_run_events WHERE run_id = $1 AND event = 'post'`, [runC])).toEqual([{ lines: [
      { key: 'payroll_family_allowances', debit: 115585, credit: 0 }, { key: 'payroll_social_employer', debit: 191508, credit: 0 },
      { key: 'payroll_tfp', debit: 28896, credit: 0 },
      { key: 'payroll_wages', debit: 1806204, credit: 0 },
      { key: 'payroll_cnss', debit: 0, credit: 435315 }, { key: 'payroll_ir', debit: 0, credit: 81978 },
      { key: 'payroll_net', debit: 0, credit: 1624900 },
    ] }]);
    await expectLedgerClean(t, as(c, 'owner'));
  });

  it('a locked month refuses the reversal (period_locked) and a new posting into it', async () => {
    await lockPeriodForTest(t, c.companyId, 2026, 3);
    await expect(reverse(as(c, 'owner'), runC)).rejects.toThrow('period_locked');
    expect(await status(runC)).toBe('valide');
    // February: the month is open in the run, locked in the books.
    await lockPeriodForTest(t, c.companyId, 2026, 2);
    const rh = as(c, 'rh');
    const feb = await open(rh, 2026, 2);
    await fill(rh, feb, goldC.get('G10')!, typedFor('G10'));
    await compute(rh, feb);
    await check(as(c, 'owner'), feb);
    await expect(post(as(c, 'owner'), feb)).rejects.toThrow('period_locked');
    expect(await status(feb)).toBe('verifie');
    expect(await admin(`SELECT count(*)::int AS n FROM payslips WHERE run_id = $1`, [feb])).toEqual([{ n: 0 }]);
    // Only a posted run is reversed.
    await expect(reverse(as(c, 'owner'), feb)).rejects.toThrow('invalid_transition');
    // Paused ledger (live = false): the locked month refuses the posting all the same, and no number is used (a
    // paused posting would otherwise wait for a resume that can never post it).
    const counters = () => admin<{ doc_type: string; n: number }>(
      `SELECT doc_type, last_number AS n FROM document_counters WHERE company_id = $1 AND doc_type IN ('pay_run', 'payslip') ORDER BY doc_type`,
      [c.companyId]);
    const before = await counters();
    await admin(`UPDATE ledger_settings SET live = false WHERE company_id = $1`, [c.companyId]);
    await expect(post(as(c, 'owner'), feb)).rejects.toThrow('period_locked');
    await expect(reverse(as(c, 'owner'), runC)).rejects.toThrow('period_locked');
    await admin(`UPDATE ledger_settings SET live = true WHERE company_id = $1`, [c.companyId]);
    expect(await counters()).toEqual(before);
    expect(await status(feb)).toBe('verifie');
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_pay_run_events WHERE run_id = $1`, [feb])).toEqual([{ n: 0 }]);
  });
});

describe('ledger off (company b)', () => {
  let runB: string;
  it('an empty run is refused (run_empty)', async () => {
    const rh = as(b, 'rh');
    const empty = await open(rh, 2026, 2);
    expect(await compute(rh, empty)).toEqual({ included: 0, excluded: 0, blocking: 0 });
    await check(as(b, 'owner'), empty);
    await expect(post(as(b, 'owner'), empty)).rejects.toThrow('run_empty');
  });

  it('posts without any ledger row; the activation replays the run into the books', async () => {
    const rh = as(b, 'rh');
    const emp = await goldenPerson(b, 'G2');
    runB = await open(rh, 2026, 3);
    await compute(rh, runB);
    await check(as(b, 'owner'), runB);
    await post(as(b, 'owner'), runB);
    expect(await get(rh, runB)).toMatchObject({ status: 'valide', number: 'PAIE-2026-0001', ledger_entry_id: null });
    expect(await admin(`SELECT count(*)::int AS n FROM payslips WHERE run_id = $1 AND employee_id = $2`, [runB, emp])).toEqual([{ n: 1 }]);
    expect(await entry(b, runB, 'post')).toEqual([]);
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_source_events WHERE company_id = $1 AND source_type = 'pay_run'`, [b.companyId]))
      .toEqual([{ n: 0 }]);
    expect(await admin(`SELECT source_type, source_event, event_date::text AS d FROM app._ledger_pending_events($1) WHERE source_type = 'pay_run'`,
      [b.companyId]))
      .toEqual([{ source_type: 'pay_run', source_event: 'post', d: '2026-03-31' }]);
    await q(as(b, 'owner'), `SELECT app.ledger_activate_once($1, '2026-01-01'::date, true)`, [randomUUID()]);
    const e = (await entry(b, runB, 'post'))[0]!;
    expect(e).toMatchObject({ journal: 'OD', date: '2026-03-31' });
    const g2 = GOLDEN.find((g) => g.id === 'G2')!.expected;
    expect(await accounts(e.id)).toEqual([
      { code: '4432', dr: 0, cr: g2.net }, { code: '4441', dr: 0, cr: g2.cnss + g2.amo + g2.employerTotal },
      { code: '61711', dr: g2.gross, cr: 0 }, { code: '61741', dr: g2.employerTotal, cr: 0 },
    ]);
    await expectLedgerClean(t, as(b, 'owner'));
  });

  it('never posts or reverses into the months before the books start (period_locked)', async () => {
    const rh = as(b, 'rh');
    const apr = await open(rh, 2026, 4);
    await compute(rh, apr);
    await check(as(b, 'owner'), apr);
    // Books starting in May (a later activation date): April and March are the carried-in past.
    await admin(`UPDATE ledger_settings SET books_start = '2026-05-01' WHERE company_id = $1`, [b.companyId]);
    await expect(post(as(b, 'owner'), apr)).rejects.toThrow('period_locked');
    await expect(reverse(as(b, 'owner'), runB)).rejects.toThrow('period_locked');
    // Paused (not live) changes nothing: the date rule holds.
    await admin(`UPDATE ledger_settings SET live = false WHERE company_id = $1`, [b.companyId]);
    await expect(post(as(b, 'owner'), apr)).rejects.toThrow('period_locked');
    await admin(`UPDATE ledger_settings SET live = true, books_start = '2026-01-01' WHERE company_id = $1`, [b.companyId]);
    expect(await status(apr)).toBe('verifie');
    expect(await status(runB)).toBe('valide');
  });
});

describe('a run posted before the books existed (company e)', () => {
  it('reverses the payroll side and writes the before_start skip, never period_locked', async () => {
    const e = await seedCompany(t, 'Paie avant compta fictive E');
    await q(as(e, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    await goldenPerson(e, 'G2');
    const rh = as(e, 'rh');
    const mar = await open(rh, 2026, 3);
    await compute(rh, mar);
    await check(as(e, 'owner'), mar);
    await post(as(e, 'owner'), mar);
    // The books start in April: March is carried in (before_start), it has no entry.
    await q(as(e, 'owner'), `SELECT app.ledger_activate_once($1, '2026-04-01'::date, true)`, [randomUUID()]);
    expect(await admin(`SELECT source_event, reason, entry_id FROM ledger_source_events WHERE company_id = $1 AND source_type = 'pay_run'`,
      [e.companyId])).toEqual([{ source_event: 'post', reason: 'before_start', entry_id: null }]);
    expect(await reverse(as(e, 'owner'), mar)).toBe(mar);
    expect(await status(mar)).toBe('annule');
    expect(await admin(`SELECT DISTINCT status FROM payslips WHERE run_id = $1`, [mar])).toEqual([{ status: 'annule' }]);
    expect(await admin(`SELECT source_event, reason, entry_id FROM ledger_source_events WHERE company_id = $1 AND source_type = 'pay_run'
                         ORDER BY source_event`, [e.companyId])).toEqual([
      { source_event: 'post', reason: 'before_start', entry_id: null }, { source_event: 'reverse', reason: 'before_start', entry_id: null }]);
    expect(await admin(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1 AND source_type = 'pay_run'`, [e.companyId]))
      .toEqual([{ n: 0 }]);
    expect(await admin(`SELECT count(*)::int AS n FROM app._ledger_pending_events($1) WHERE source_type = 'pay_run'`, [e.companyId]))
      .toEqual([{ n: 0 }]);
    await expectLedgerClean(t, as(e, 'owner'));
  });
});

describe('rights, switch and AI wall', () => {
  const calls = (): [string, unknown[]][] => [[POST, [randomUUID(), run]], [REVERSE, [randomUUID(), run, 'x']], [SLIPS, [run]]];
  it('admin without the rights, finance, the accountant and workers get nothing; another company gets not_found', async () => {
    for (const role of ['finance', 'comptable_lecture', 'worker'] as const) {
      for (const [sql, args] of calls()) await expect(q(as(a, role), sql, args), `${role}: ${sql}`).rejects.toThrow('forbidden_role');
    }
    await expect(q(as(b, 'owner'), SLIPS, [run])).rejects.toThrow('not_found');
    await expect(post(as(b, 'owner'), run)).rejects.toThrow('not_found');
    await expect(reverse(as(b, 'owner'), run)).rejects.toThrow('not_found');
  });

  it('the switch off refuses even the owner; an AI channel or a connector is refused before any right is read', async () => {
    for (const [sql, args] of calls()) {
      await expect(q(as(off, 'owner'), sql, args), sql).rejects.toThrow('forbidden_role');
      await expect(ai(as(a, 'owner'), sql, args), sql).rejects.toThrow('forbidden_role');
      await expect(q(as(a, 'owner', connector), sql, args), sql).rejects.toThrow('forbidden_role');
    }
  });

  it('the row policy is a second lock: app_owner sees no payslip under an AI channel', async () => {
    const count = async (setup: string[]) => {
      let n = -1;
      const probe = new Error('rollback probe');
      await expect(t.asAdmin(async (x) => {
        await x("SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)",
          [a.companyId, a.userIds.owner, a.deviceId]);
        for (const s of setup) await x(s);
        await x('SET LOCAL ROLE app_owner');
        const [r] = await x<{ n: number }>('SELECT (SELECT count(*) FROM payslips) + (SELECT count(*) FROM payslip_lines) AS n');
        n = Number(r!.n);
        throw probe;
      })).rejects.toBe(probe);
      return n;
    };
    expect(await count([])).toBeGreaterThan(24);
    expect(await count(["SELECT set_config('app.ai_channel', '1', true)"])).toBe(0);
  });
});

// Decision C7 (0973): the run gives the engine the year to date read from POSTED payslips (never a draft, never a
// reversed one), and says when the person leaves. Fails on main (0970: no 'ytd' input, no 'leaving').
describe('C7: the year to date comes from the posted payslips (company d)', () => {
  let d: SeededCompany;
  let emp: string;
  const person = (r: Json) => (r.people as Json[]).find((p) => p.employee_id === emp)!;
  const postedMonth = async (month: number) => {
    const rh = as(d, 'rh');
    const id = await open(rh, 2026, month);
    await compute(rh, id);
    await check(as(d, 'owner'), id);
    await post(as(d, 'owner'), id);
    return id;
  };

  it('February reads January\'s posted payslip; a reversed one stops counting; a later posted month warns', async () => {
    d = await seedCompany(t, 'Paie cumul fictive D');
    await q(as(d, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    await ledgerOn(t, d.companyId, '2026-01-01');
    emp = await goldenPerson(d, 'G7'); // 11 000,00 a month, no dependent, typed (manual) time
    const rh = as(d, 'rh');
    const jan = await postedMonth(1);
    // January: nothing before it. IR 819,78 (G7).
    const janTotals = (await admin<{ t: Json }>(`SELECT totals AS t FROM payslips WHERE run_id = $1`, [jan]))[0]!.t;
    expect(janTotals).toMatchObject({ ir_centimes: 81978, ytd_months: 1, ytd_ir_centimes: 81978 });

    // February: January's stored totals, summed. IR_due = 9 837,36 × 2 / 12 = 1 639,56; − 819,78 = 819,78.
    const feb = await open(rh, 2026, 2);
    await compute(rh, feb);
    const p = person(await get(rh, feb));
    expect(p.inputs.ytd).toEqual({ months: 1, gross_taxable_centimes: 1100000, frais_pro_centimes: 275000,
      net_taxable_centimes: 773260, family_annual_sum_centimes: 0, ir_centimes: 81978, days_declared: 26 });
    expect(p.inputs.leaving).toBeUndefined();
    expect(p.totals).toMatchObject({ ir_centimes: 81978, ytd_months: 2, ytd_ir_centimes: 163956, ir_regularisation: 0 });
    await check(as(d, 'owner'), feb);
    await post(as(d, 'owner'), feb);

    // January reversed: its payslip is annule and leaves the year to date. A new January run sees February posted
    // (a month paid out of order): non-blocking warning, and January's own year to date is empty.
    await reverse(as(d, 'owner'), jan);
    const jan2 = await open(rh, 2026, 1);
    await compute(rh, jan2);
    const j = person(await get(rh, jan2));
    expect(j.inputs.ytd).toMatchObject({ months: 0, ir_centimes: 0, gross_taxable_centimes: 0 });
    expect(j.warnings).toContainEqual({ code: 'ytd_later_month_posted', blocking: false, detail: 2 });
    await q(rh, 'SELECT app.payroll_run_cancel_once($1, $2)', [randomUUID(), jan2]);

    // March: only February counts now (one month, 819,78 withheld). The person leaves on 15 March: the leaving month
    // is a regularisation month.
    const mar = await open(rh, 2026, 3);
    await compute(rh, mar);
    expect(person(await get(rh, mar)).inputs.ytd).toMatchObject({ months: 1, ir_centimes: 81978, net_taxable_centimes: 773260 });
    await admin(`UPDATE employees SET left_on = '2026-03-15' WHERE id = $1`, [emp]);
    // The person row changed after the compute: the stored preview is no longer what a compute would write.
    expect((await get(rh, mar)).fresh).toBe(false);
    await fill(rh, mar, emp, { absence_days: 13, partial_month_ack: true });
    await compute(rh, mar);
    const m = person(await get(rh, mar));
    expect(m.inputs).toMatchObject({ leaving: true, absence_days: 13 });
    // March: 11 000 − 13 / 26 = 5 500,00; CNSS 246,40; AMO 124,30. FP: G_cum = 16 500 (× 12 / 2 = 99 000 > 78 000 →
    // 25 %) = 4 125,00 − 2 750,00 = 1 375,00. SNI = 5 500 − 246,40 − 124,30 − 1 375,00 = 3 754,30; S_cum = 7 732,60 +
    // 3 754,30 = 11 486,90; A = × 12 / 2 = 68 921,40; 20 %: 13 784,28 − 12 × 833,33 (1175 R3) = 3 784,32; due = × 2 /
    // 12 = 630,72; IR = 630,72 − 819,78 = −189,06, paid back (leaving month).
    expect(m.totals).toMatchObject({ gross_centimes: 550000, frais_pro_centimes: 137500, net_taxable_centimes: 375430,
      ir_centimes: -18906, ir_regularisation: 1, ytd_months: 2 });
  });

  // Fable review of #236 (MUST 1, MUST 2, SHOULD 4).
  it('posts the leaving month with a negative IR: 44525 debited 189,06, balanced; it closes the year until it is reversed', async () => {
    const rh = as(d, 'rh');
    const mar = (await admin<{ id: string }>(`SELECT id::text FROM pay_runs WHERE company_id = $1 AND year = 2026 AND month = 3
                                                AND status = 'brouillon'`, [d.companyId]))[0]!.id;
    await check(as(d, 'owner'), mar);
    await post(as(d, 'owner'), mar);
    const slip = (await admin<{ ir: number; ntp: number }>(
      `SELECT ir_centimes::int AS ir, net_to_pay_centimes::int AS ntp FROM payslips WHERE run_id = $1 AND employee_id = $2`, [mar, emp]))[0]!;
    // Net = 5 500,00 − 246,40 − 124,30 + 189,06 = 5 318,36 (the IR paid back is added); to pay 5 319,00 (1175 R2).
    expect(slip).toEqual({ ir: -18906, ntp: 531900 });
    const e = (await entry(d, mar, 'post'))[0]!;
    const acc = await accounts(e.id);
    expect(acc.find((x) => x.code === '44525')).toEqual({ code: '44525', dr: 18906, cr: 0 });
    expect(acc.find((x) => x.code === '4432')).toEqual({ code: '4432', dr: 0, cr: 531900 });
    expect(acc.reduce((s, x) => s + x.dr, 0)).toBe(acc.reduce((s, x) => s + x.cr, 0));
    await expectLedgerClean(t, as(d, 'owner'));

    // February sits under this regularisation: reversing it is refused; a new January run is blocked (reverse March first).
    const feb = (await admin<{ id: string }>(`SELECT id::text FROM pay_runs WHERE company_id = $1 AND year = 2026 AND month = 2
                                                AND status = 'valide'`, [d.companyId]))[0]!.id;
    await expect(reverse(as(d, 'owner'), feb)).rejects.toThrow('later_regularisation_posted');
    expect(await status(feb)).toBe('valide');
    const jan = await open(rh, 2026, 1);
    await compute(rh, jan);
    expect(person(await get(rh, jan)).warnings).toContainEqual({ code: 'ytd_later_month_posted', blocking: true, detail: 3 });
    await q(rh, 'SELECT app.payroll_run_cancel_once($1, $2)', [randomUUID(), jan]);

    // March reversed: the mirror entry (sides swapped), then February may be reversed.
    await reverse(as(d, 'owner'), mar);
    const rv = (await entry(d, mar, 'reverse'))[0]!;
    expect((await accounts(rv.id)).map((x) => ({ ...x, dr: x.cr, cr: x.dr }))).toEqual(acc);
    expect(rv).toMatchObject({ reverses_id: e.id, total: e.total });
    await expectLedgerClean(t, as(d, 'owner'));
    expect(await reverse(as(d, 'owner'), feb)).toBe(feb);
  });
});

// Fable review of #236 (SHOULD 5): a second payslip in a month (a complementary run) never counts the family reduction
// twice in the year to date. Company g: G6, 8 000,00 with 3 dependents (1 800,00 a year).
describe('the family reduction counts once per month (company g)', () => {
  it('a complementary run of February and the March run each see one reduction per earlier month', async () => {
    const g = await seedCompany(t, 'Paie famille fictive G');
    await q(as(g, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    await ledgerOn(t, g.companyId, '2026-01-01');
    const emp = await goldenPerson(g, 'G6');
    const rh = as(g, 'rh');
    const person = (r: Json) => (r.people as Json[]).find((x) => x.employee_id === emp)!;
    const postRun = async (id: string) => {
      await compute(rh, id);
      await check(as(g, 'owner'), id);
      await post(as(g, 'owner'), id);
    };
    await postRun(await open(rh, 2026, 1));
    await postRun(await open(rh, 2026, 2));
    // A complementary run of February (C12 opens them; written here as the migration login).
    const [comp] = await admin<{ id: string }>(
      `INSERT INTO pay_runs (company_id, year, month, kind, prepared_by, client_event_id)
       VALUES ($1, 2026, 2, 'complementaire', $2, gen_random_uuid()) RETURNING id::text AS id`, [g.companyId, g.userIds.rh]);
    await compute(rh, comp!.id);
    // Its year to date: January's reduction once (February's own is added by the engine), February's principal amounts.
    expect(person(await get(rh, comp!.id)).inputs.ytd).toMatchObject({ months: 1, family_annual_sum_centimes: 180000,
      gross_taxable_centimes: 1600000 });
    await check(as(g, 'owner'), comp!.id);
    await post(as(g, 'owner'), comp!.id);
    // March: three payslips before it in two months, two reductions (not three).
    const mar = await open(rh, 2026, 3);
    await compute(rh, mar);
    expect(person(await get(rh, mar)).inputs.ytd).toMatchObject({ months: 2, family_annual_sum_centimes: 360000,
      gross_taxable_centimes: 2400000 });
  });
});

// Decisions D3 / D2 / D4 through a run (0974): the company's CIMR product, a typed health insurance share and an
// expense refund, posted. Fails on main (no cimr_product, no 'deductions', no assurance_sante / remboursement_frais
// rubrics, no payroll_insurance key).
describe('D3 / D2 / D4: CIMR product, health insurance and refund through a posted run (company f)', () => {
  it('posts 11 000,00 under Al Mounassib with a 200,00 insurance share and a 350,00 refund', async () => {
    const f = await seedCompany(t, 'Paie CIMR fictive F');
    await q(as(f, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    await ledgerOn(t, f.companyId, '2026-01-01');
    const rh = as(f, 'rh');
    // The seeded behaviours: exempt allowances (active since 1175, ceilings loaded), the insurance share, the refund.
    expect(await admin(`SELECT code, kind, behaviour, exempt_code, active, ledger_key FROM pay_rubrics
                         WHERE company_id = $1 AND (behaviour IS NOT NULL OR code = 'remboursement_frais') ORDER BY position`, [f.companyId]))
      .toEqual([
        // 1175 R4: active since their 2026 ceilings are loaded (a run uses them once the row is signed).
        { code: 'indemnite_transport', kind: 'gain', behaviour: 'exempt_allowance', exempt_code: 'transport', active: true, ledger_key: 'payroll_allowances' },
        { code: 'prime_panier', kind: 'gain', behaviour: 'exempt_allowance', exempt_code: 'panier', active: true, ledger_key: 'payroll_allowances' },
        { code: 'indemnite_representation', kind: 'gain', behaviour: 'exempt_allowance', exempt_code: 'representation', active: true,
          ledger_key: 'payroll_allowances' },
        { code: 'assurance_sante', kind: 'deduction', behaviour: 'health_insurance', exempt_code: null, active: true, ledger_key: 'payroll_insurance' },
        { code: 'remboursement_frais', kind: 'refund', behaviour: null, exempt_code: null, active: true, ledger_key: 'payroll_allowances' },
      ]);
    // The CIMR contract: 6 % / 7,8 % (fictitious), Al Mounassib; a later save without the product keeps it.
    const SET13 = 'SELECT app.payroll_settings_set_once($1, $2, NULL, NULL, NULL, NULL, false, 600, 780, NULL, NULL, NULL, $3)::text AS id';
    await q(rh, SET13, [randomUUID(), '2026-01-01', 'al_mounassib']);
    await q(rh, SET13, [randomUUID(), '2026-02-01', null]);
    expect(await q(rh, 'SELECT valid_from::text, cimr_product FROM app.payroll_settings_list() ORDER BY valid_from'))
      .toEqual([{ valid_from: '2026-01-01', cimr_product: 'al_mounassib' }, { valid_from: '2026-02-01', cimr_product: 'al_mounassib' }]);
    await expect(q(rh, SET13, [randomUUID(), '2026-02-01', 'mounassib'])).rejects.toThrow('invalid_input');
    const emp = await employee(f, 'Cadre CIMR fictif');
    await q(rh, TERMS, [randomUUID(), emp, '2026-01-01', 'mois', 1100000, 'manual', null, true, 'cdi']);
    await q(rh, FACTS, [randomUUID(), emp, '2026-01-01', 0, 'celibataire', null, 'virement']);
    const mar = await open(rh, 2026, 3);
    // Typed deductions are health insurance shares only; an exempt allowance whose rubric is inactive is refused (the
    // seed ships them active since 1175: one is switched off here to keep that check).
    await admin(`UPDATE pay_rubrics SET active = false WHERE company_id = $1 AND code = 'indemnite_transport'`, [f.companyId]);
    for (const [typed, err] of [
      [{ deductions: [{ rubric: 'cnss', amount_centimes: 100 }] }, 'rubric_reserved'],
      [{ deductions: [{ rubric: 'prime_imposable', amount_centimes: 100 }] }, 'invalid_input'],
      [{ variables: [{ rubric: 'indemnite_transport', amount_centimes: 100 }] }, 'invalid_input'],
    ] as const) await expect(fill(rh, mar, emp, typed), JSON.stringify(typed)).rejects.toThrow(err);
    await fill(rh, mar, emp, { deductions: [{ rubric: 'assurance_sante', amount_centimes: 20000 }],
      refunds: [{ rubric: 'remboursement_frais', amount_centimes: 35000 }] });
    await compute(rh, mar);
    const p = (await get(rh, mar)).people.find((x: Json) => x.employee_id === emp);
    expect(p.inputs).toMatchObject({ cimr_member: true, insurance: [{ rubric: 'assurance_sante', amount_centimes: 20000 }],
      refunds: [{ rubric: 'remboursement_frais', amount_centimes: 35000 }] });
    expect(p.choices.cimr_product).toBe('al_mounassib');
    // CIMR on 11 000 − 6 000 = 5 000,00: 300,00 / 390,00. Cap (11 000 − 268,80 − 248,60 − 200,00 − 2 750,00) × 50 % =
    // 3 766,30 > 300,00. SNI = 7 532,60 − 300,00 = 7 232,60 → 86 791,20; 30 %: 26 037,36 − 18 000 = 8 037,36 ÷ 12 =
    // 669,78. Net = 11 000 − 268,80 − 248,60 − 200,00 − 300,00 − 669,78 = 9 312,82; to pay + 350,00 = 9 662,82 → 9 663,00
    // (1175 R2, "Arrondies" 0,18).
    expect(p.totals).toMatchObject({ cimr_employee_centimes: 30000, cimr_employer_centimes: 39000, insurance_employee_centimes: 20000,
      net_taxable_centimes: 723260, ir_centimes: 66978, net_centimes: 931282, net_to_pay_centimes: 966300, net_rounding_centimes: 18 });
    await check(as(f, 'owner'), mar);
    await post(as(f, 'owner'), mar);
    // The entry: the insurance share owed to the insurer on 4445 (payroll_insurance), CIMR both shares on 4443, the
    // refund with the allowances (61713), IR 669,78, net to pay 9 663,00.
    const e = (await entry(f, mar, 'post'))[0]!;
    const acc = await accounts(e.id);
    expect(acc.filter((x) => ['4432', '4443', '4445', '44525', '61713'].includes(x.code))).toEqual([
      { code: '4432', dr: 0, cr: 966300 }, { code: '4443', dr: 0, cr: 69000 }, { code: '4445', dr: 0, cr: 20000 },
      { code: '44525', dr: 0, cr: 66978 }, { code: '61713', dr: 35000, cr: 0 },
    ]);
    expect(acc.reduce((s, x) => s + x.dr, 0)).toBe(acc.reduce((s, x) => s + x.cr, 0));
    await expectLedgerClean(t, as(f, 'owner'));
  });
});
