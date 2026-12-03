// Payroll C2 (0952-0954): pay settings, rubrics, pay terms, pay facts and the sealed RIB.
// Invented people only. The RIB envelope is a fake MSDRV1 shape: the API test seals a real one.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let off: SeededCompany;
let connector: string;
let keyA: string;
let empA: string;
let empA2: string;
let empB: string;
let empOff: string;

const PAY_TABLES = ['payroll_settings', 'pay_rubrics', 'employee_pay_terms', 'employee_pay_facts'];
const wrapped = 'test:' + Buffer.alloc(60, 65).toString('base64');
const envelope = (fill: number) => Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, fill)]);
const fingerprint = (c: string) => c.repeat(64);
// First day of the database's month: the same current_date that 0954_employee_rib_sealed.sql stamps, not the machine clock's.
let monthStart = '';
const thisMonth = () => monthStart;

const as = (c: SeededCompany, role: Role, deviceId = c.deviceId): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role], deviceId });
const q = <T>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T>(sql, args));
const ai = <T>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x<T>(sql, args);
});

const TERMS = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id';
const FACTS = 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id';
const RIB = 'SELECT app.employee_rib_set_once($1, $2, $3, $4, $5, $6)::text AS id';
const SETTINGS = 'SELECT app.payroll_settings_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)::text AS id';
const PROFILE = 'SELECT app.employee_pay_profile($1) AS p';
const terms = (emp: string, from: string, basis: string, amount: number, event = randomUUID()) =>
  [event, emp, from, basis, amount, basis === 'heure' ? 'timesheets' : basis === 'jour' ? 'attendance' : 'manual', '2020-03-01', false, 'cdi'];
const facts = (emp: string, from: string, dependents: number, event = randomUUID()) =>
  [event, emp, from, dependents, 'marie', '12 rue fictive, Agadir', 'virement'];
const rib = (emp: string, key: string, last4: string, fill: number, event = randomUUID()) =>
  [event, emp, key, envelope(fill), last4, fingerprint(String(fill % 10))];
const settings = (from: string, event = randomUUID()) =>
  [event, from, null, null, null, null, false, 300, 600, null, null];

type Profile = { terms: Record<string, unknown>[]; facts: Record<string, unknown>[] };
const profile = (ctx: UserCtx, emp: string) => q<{ p: Profile }>(ctx, PROFILE, [emp]).then(([r]) => r!.p);

async function employee(c: SeededCompany, name: string): Promise<string> {
  const [row] = await t.asAdmin((x) => x<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind)
     VALUES ($1, $2, 'p/face.jpg', 5000, 'journalier') RETURNING id::text AS id`, [c.companyId, name]));
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  monthStart = (await t.asAdmin((x) => x<{ d: string }>("SELECT date_trunc('month', current_date)::date::text AS d")))[0]!.d;
  a = await seedCompany(t, 'Paie fictive A');
  b = await seedCompany(t, 'Paie fictive B');
  off = await seedCompany(t, 'Paie fictive éteinte');
  empA = await employee(a, 'Ouvrier fictif A');
  empA2 = await employee(a, 'Employée fictive A2');
  empB = await employee(b, 'Ouvrier fictif B');
  empOff = await employee(off, 'Ouvrier fictif hors paie');
  keyA = randomUUID();
  await t.asAdmin((x) => x('INSERT INTO company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3)', [keyA, a.companyId, wrapped]));
  const [device] = await t.asAdmin((x) => x<{ id: string }>(
    `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
     VALUES ($1, 'Connecteur de test', $2, $2, 'connector') RETURNING id::text AS id`, [a.companyId, a.userIds.owner]));
  connector = device!.id;
  await q(as(a, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await q(as(b, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  // 0972: a Marches company has payroll from its plan; its owner switches it off (was: off until switched on).
  await q(as(off, 'owner'), 'SELECT app.set_payroll_enabled(false)');
}, 240_000);

afterAll(async () => { await t?.db.close(); });

describe('tables', () => {
  it('grant app_user nothing: every read and write goes through a payroll definer function', async () => {
    for (const table of PAY_TABLES) {
      await expect(q(as(a, 'owner'), `SELECT count(*) FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
      const rows = await t.asAdmin((x) => x<{ forced: boolean; enabled: boolean; owner: string }>(
        `SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
           FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]));
      expect(rows).toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
    }
  });

  it('turning payroll on seeds the bilingual rubrics once; exempt allowances ship active (1175: ceilings loaded)', async () => {
    const rows = await q<{ code: string; label_fr: string; label_ar: string; kind: string; active: boolean; in_ir_base: boolean }>(
      as(a, 'rh'), 'SELECT code, label_fr, label_ar, kind, active, in_ir_base FROM app.pay_rubrics_list()');
    // Exactly the line codes the C3 engine emits (0955 app._payroll_compute), plus the exempt allowances
    // and the free taxable bonus. No rate in a code or a label: the payslip prints rate_bp.
    expect(rows.map((r) => r.code)).toEqual([
      'base', 'absence', 'days', 'hours', 'hs_day', 'hs_night', 'hs_rest_day', 'hs_rest_night', 'conge_paye', 'jour_ferie_paye',
      'jour_ferie_travaille', 'anciennete', 'prime_imposable', 'indemnite_transport', 'prime_panier', 'indemnite_representation',
      // 0974 (D2 / D4): the health insurance employee share and the expense refund, typed by RH.
      'cnss', 'amo', 'cimr', 'assurance_sante', 'ir', 'avance', 'remboursement_frais',
      // 1175 R2: the rounding of the net to pay up to the whole dirham ("Arrondies"), after the net.
      'arrondi_net', 'cnss_employer', 'allocations_familiales',
      'amo_employer', 'tfp', 'cimr_employer',
    ]);
    expect(rows.filter((r) => /[0-9%]/.test(r.code + r.label_fr + r.label_ar)).map((r) => r.code)).toEqual([]);
    expect(rows.every((r) => r.label_fr.length > 0 && /[؀-ۿ]/.test(r.label_ar))).toBe(true);
    // 1175 R4: the three exempt allowances ship active (before: inactive, no ceiling row); a run uses them once the
    // payroll.exempt_allowances row is signed (parameter_missing until then).
    expect(rows.filter((r) => !r.active).map((r) => r.code)).toEqual([]);
    expect(rows.filter((r) => r.kind !== 'gain').every((r) => !r.in_ir_base)).toBe(true);
    await q(as(a, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    expect(await q(as(a, 'owner'), 'SELECT * FROM app.pay_rubrics_list()')).toHaveLength(29); // 26 before 0974, 28 before 1175 (arrondi_net)
    // The company that never turned payroll on has no rubric.
    expect(await t.asAdmin((x) => x('SELECT 1 FROM pay_rubrics WHERE company_id = $1', [off.companyId]))).toEqual([]);
  });
});

// D6 (0969, Code du travail art. 202): "inclus base HS". Only the seeded taxable prime, a salary accessory; never an
// exempt allowance (job expenses), seniority (after overtime), an employer or deduction line. Only a gain may carry it.
it('flags the overtime base on prime_imposable only, and only a gain may carry the flag', async () => {
  const rows = await q<{ code: string; in_overtime_base: boolean }>(as(a, 'rh'), 'SELECT code, in_overtime_base FROM app.pay_rubrics_list()');
  expect(rows.filter((r) => r.in_overtime_base).map((r) => r.code)).toEqual(['prime_imposable']);
  // 0969 restates C6's seed (0960): a freshly seeded company keeps allocations familiales on their own ledger key, and
  // the new worked-holiday line posts as wages.
  const keys = await q<{ code: string; ledger_key: string }>(as(a, 'rh'),
    "SELECT code, ledger_key FROM app.pay_rubrics_list() WHERE code IN ('allocations_familiales', 'jour_ferie_travaille') ORDER BY code");
  expect(keys).toEqual([{ code: 'allocations_familiales', ledger_key: 'payroll_family_allowances' },
    { code: 'jour_ferie_travaille', ledger_key: 'payroll_wages' }]);
  expect(await t.asUser(as(a, 'rh'), (x) => x<{ r: boolean }>("SELECT app.payroll_rubric_code_reserved('jour_ferie_travaille') AS r")))
    .toEqual([{ r: true }]);
  await expect(t.asAdmin((x) => x(
    `INSERT INTO pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base, in_seniority_base, in_overtime_base, system, position)
     VALUES ($1, 'remboursement_hs', 'Remboursement fictif', 'تعويض', 'refund', false, false, false, true, false, 520)`, [a.companyId])))
    .rejects.toThrow(/pay_rubrics_overtime_base_gain/);
});

it('reserves the system codes: a company rubric can never take an engine code or an engine code family', async () => {
  const reserved = (code: string) => t.asUser(as(a, 'rh'), (x) => x<{ r: boolean }>('SELECT app.payroll_rubric_code_reserved($1) AS r', [code]))
    .then(([r]) => r!.r);
  for (const code of ['cnss', 'ir', 'avance', 'base', 'absence', 'hs_day', 'hs_new_bucket', 'cnss_employer', 'other_employer', 'prime_imposable']) {
    expect([code, await reserved(code)]).toEqual([code, true]);
  }
  for (const code of ['prime_rendement', 'indemnite_chantier', 'treizieme_mois']) expect([code, await reserved(code)]).toEqual([code, false]);
  const insert = (code: string, system: boolean) => t.asAdmin((x) => x(
    `INSERT INTO pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base, in_seniority_base, system, position)
     VALUES ($1, $2, 'Prime fictive', 'منحة', 'gain', true, true, false, $3, 500)`, [b.companyId, code, system]));
  for (const code of ['cnss', 'hs_bonus', 'amo_employer']) await expect(insert(code, false), code).rejects.toThrow(/pay_rubrics_reserved_code/);
  await expect(insert('prime_rendement', true)).rejects.toThrow(/pay_rubrics_reserved_code/);
  await insert('prime_rendement', false);
});

describe('rights, switch and AI wall', () => {
  const reads = (emp: string): [string, unknown[]][] => [
    [PROFILE, [emp]], ['SELECT * FROM app.payroll_settings_list()', []], ['SELECT * FROM app.pay_rubrics_list()', []],
  ];
  const writes = (emp: string): [string, unknown[]][] => [
    [TERMS, terms(emp, '2026-01-01', 'mois', 500000)], [FACTS, facts(emp, '2026-01-01', 1)],
    [RIB, rib(emp, keyA, '1234', 1)], [SETTINGS, settings('2026-01-01')],
    ['SELECT * FROM app.payroll_rib_key($1, $2)', [randomUUID(), wrapped]],
  ];

  it('owner and a new rh role read and write; admin, finance, read-only accountant and workers get nothing', async () => {
    for (const role of ['owner', 'rh'] as const) {
      for (const [sql, args] of [...writes(empA), ...reads(empA)]) await q(as(a, role), sql, args);
    }
    for (const role of ['admin', 'finance', 'comptable_lecture', 'worker'] as const) {
      for (const [sql, args] of [...reads(empA), ...writes(empA)]) {
        await expect(q(as(a, role), sql, args), `${role}: ${sql}`).rejects.toThrow('forbidden_role');
      }
    }
  });

  it('the company switch off refuses even the owner, and the data of another company stays out of reach', async () => {
    for (const [sql, args] of [...reads(empOff), ...writes(empOff)]) {
      await expect(q(as(off, 'owner'), sql, args), sql).rejects.toThrow('forbidden_role');
    }
    await expect(profile(as(b, 'owner'), empA)).rejects.toThrow('not_found');
    await expect(q(as(b, 'owner'), TERMS, terms(empA, '2026-01-01', 'mois', 500000))).rejects.toThrow('not_found');
    expect((await profile(as(b, 'owner'), empB)).terms).toEqual([]);
  });

  it('refuses every read and write under app.ai_channel and on a connector, before any right is looked at', async () => {
    for (const [sql, args] of [...reads(empA), ...writes(empA)]) {
      await expect(ai(as(a, 'owner'), sql, args), sql).rejects.toThrow('forbidden_role');
      await expect(q(as(a, 'owner', connector), sql, args), sql).rejects.toThrow('forbidden_role');
    }
  });

  it('the row policy is a second lock: app_owner sees no pay row under an AI channel or with the switch off', async () => {
    // Always rolled back: the switch is turned off inside the probe only.
    const count = async (setup: string[]) => {
      let n = -1;
      const probe = new Error('rollback probe');
      await expect(t.asAdmin(async (x) => {
        await x("SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)",
          [a.companyId, a.userIds.owner, a.deviceId]);
        for (const s of setup) await x(s);
        await x('SET LOCAL ROLE app_owner');
        const [r] = await x<{ n: number }>(
          `SELECT (SELECT count(*) FROM employee_pay_terms) + (SELECT count(*) FROM employee_pay_facts)
                + (SELECT count(*) FROM pay_rubrics) + (SELECT count(*) FROM payroll_settings) AS n`);
        n = Number(r!.n);
        throw probe;
      })).rejects.toBe(probe);
      return n;
    };
    expect(await count([])).toBeGreaterThan(20);
    expect(await count(["SELECT set_config('app.ai_channel', '1', true)"])).toBe(0);
    // 0972: the switch off is the owner's opt-out (the retired payroll_enabled is no longer read), or a plan without payroll.
    expect(await count(["UPDATE companies SET payroll_opt_out = true WHERE id = current_setting('app.company_id')::uuid"])).toBe(0);
    expect(await count(["UPDATE companies SET plan_tier = 'atelier' WHERE id = current_setting('app.company_id')::uuid"])).toBe(0);
  });
});

describe('pay terms, pay facts and the sealed RIB', () => {
  it('pay terms are dated by month, replay safe, and keep Pointage\'s pay basis and day rate in step', async () => {
    const owner = as(a, 'owner');
    const event = randomUUID();
    const [first] = await q<{ id: string }>(owner, TERMS, terms(empA2, '2025-01-01', 'jour', 15000, event));
    await expect(q(owner, TERMS, terms(empA2, '2025-01-01', 'jour', 15000, event))).resolves.toEqual([first]);
    await expect(q(owner, TERMS, terms(empA2, '2025-01-01', 'jour', 16000, event))).rejects.toThrow('invalid_event');
    await expect(q(owner, TERMS, terms(empA2, '2025-01-15', 'jour', 15000))).rejects.toThrow('invalid_input');
    await expect(q(owner, TERMS, terms(empA2, '2025-01-01', 'jour', 0))).rejects.toThrow('invalid_amount');
    await expect(q(owner, TERMS, terms(empA2, '2025-01-01', 'tache', 100))).rejects.toThrow('invalid_input');
    const pointage = () => t.asAdmin((x) => x('SELECT pay_basis, day_rate_centimes::int AS rate FROM employees WHERE id = $1', [empA2]));
    expect(await pointage()).toEqual([{ pay_basis: 'jour', rate: 15000 }]);
    // A later month in the future does not move today's figure; the same month again replaces it.
    await q(owner, TERMS, terms(empA2, '2099-01-01', 'mois', 900000));
    expect(await pointage()).toEqual([{ pay_basis: 'jour', rate: 15000 }]);
    await q(owner, TERMS, terms(empA2, '2025-01-01', 'jour', 17500));
    expect(await pointage()).toEqual([{ pay_basis: 'jour', rate: 17500 }]);
    const p = await profile(as(a, 'rh'), empA2);
    expect(p.terms.map((r) => [r.valid_from, r.pay_basis, r.amount_centimes])).toEqual([
      ['2099-01-01', 'mois', 900000], ['2025-01-01', 'jour', 17500],
    ]);
  });

  it('seals the RIB: only the last four digits come back, never the envelope or its key, and the history is masked', async () => {
    const rh = as(a, 'rh');
    await q(rh, FACTS, facts(empA2, '2025-01-01', 2));
    await q(rh, RIB, rib(empA2, keyA, '4321', 3));
    const p = await profile(rh, empA2);
    const now = p.facts.find((f) => f.valid_from === thisMonth())!;
    expect(now).toMatchObject({ rib_last4: '4321', dependents: 2, pay_method: 'virement' });
    expect(JSON.stringify(p)).not.toMatch(/rib_enc|rib_key|MSDRV|TVNEUlYx/);
    // The month before keeps the RIB it had (none), so "changed since the last paid run" stays visible.
    expect(p.facts.find((f) => f.valid_from === '2025-01-01')).toMatchObject({ rib_last4: null, rib_changed_at: null });
    const audit = await t.asAdmin((x) => x<{ new_row: Record<string, unknown> }>(
      "SELECT new_row FROM audit_log WHERE table_name = 'employee_pay_facts' AND row_id = $1", [String(now.id)]));
    expect(audit.length).toBeGreaterThan(0);
    for (const r of audit) {
      expect(r.new_row).toMatchObject({ rib_enc: '[masqué]', rib_last4: '[masqué]', dependents: '[masqué]', address: '[masqué]' });
    }
    const termsAudit = await t.asAdmin((x) => x<{ new_row: Record<string, unknown> }>(
      "SELECT new_row FROM audit_log WHERE table_name = 'employee_pay_terms' AND company_id = $1", [a.companyId]));
    expect(termsAudit.every((r) => r.new_row.day_rate_centimes === '[masqué]' && r.new_row.base_monthly_centimes === '[masqué]')).toBe(true);
  });

  it('only the RIB writer changes a RIB: a facts update keeps it and a new month carries it', async () => {
    const rh = as(a, 'rh');
    await q(rh, FACTS, facts(empA2, thisMonth(), 4));
    await q(rh, FACTS, facts(empA2, '2099-02-01', 1));
    let p = await profile(rh, empA2);
    expect(p.facts.find((f) => f.valid_from === thisMonth())).toMatchObject({ rib_last4: '4321', dependents: 4 });
    expect(p.facts.find((f) => f.valid_from === '2099-02-01')).toMatchObject({ rib_last4: '4321', dependents: 1 });
    // A new RIB reaches this month and the later rows; a bad envelope or a retired key is refused.
    await q(rh, RIB, rib(empA2, keyA, '8765', 5));
    p = await profile(rh, empA2);
    expect(p.facts.filter((f) => f.rib_last4 === '8765').map((f) => f.valid_from)).toEqual(['2099-02-01', thisMonth()]);
    await expect(q(rh, RIB, [randomUUID(), empA2, keyA, Buffer.from('plain RIB 0123456789'), '6789', fingerprint('a')]))
      .rejects.toThrow('invalid_input');
    await expect(q(rh, RIB, rib(empA2, randomUUID(), '1111', 6))).rejects.toThrow('invalid_event');
    await expect(q(rh, RIB, [randomUUID(), empA2, keyA, envelope(7), '12a4', fingerprint('b')])).rejects.toThrow('invalid_input');
    const sig = await t.asAdmin((x) => x<{ args: string }>(
      "SELECT pg_get_function_identity_arguments('app.employee_pay_facts_set_once'::regproc) AS args"));
    expect(sig[0]!.args).not.toMatch(/bytea|rib/);
  });

  it('settings are dated by month, need both CIMR shares together, and refuse an unknown bank account', async () => {
    const rh = as(a, 'rh');
    await q(rh, SETTINGS, settings('2026-02-01'));
    await expect(q(rh, SETTINGS, [randomUUID(), '2026-02-01', null, null, null, null, false, 300, null, null, null])).rejects.toThrow('invalid_input');
    await expect(q(rh, SETTINGS, [randomUUID(), '2026-02-03', null, null, null, null, false, null, null, null, null])).rejects.toThrow('invalid_input');
    await expect(q(rh, SETTINGS, [randomUUID(), '2026-02-01', null, null, null, 'arrondi', false, null, null, null, null])).rejects.toThrow('invalid_input');
    await expect(q(rh, SETTINGS, [randomUUID(), '2026-02-01', null, null, null, null, false, null, null, null, randomUUID()])).rejects.toThrow('not_found');
    const rows = await q<{ valid_from: string; monthly_hours: string | null; cimr_employer_bp: number }>(rh,
      'SELECT valid_from::text, monthly_hours, cimr_employer_bp FROM app.payroll_settings_list()');
    expect(rows.find((r) => r.valid_from === '2026-02-01')).toEqual({ valid_from: '2026-02-01', monthly_hours: null, cimr_employer_bp: 600 });
  });
});

// Lead rule from C2 on (#203): every app / public function or procedure whose body names a payroll table refuses
// under app.ai_channel = '1' before doing anything. Called with NULL arguments as the migration login, so the
// function's own first statement is what is tested (not a grant).
// The payroll tables come from the catalog, not from a typed list (fail closed for C4+): every public table whose
// policy needs a payroll right, plus every table named like pay data, which must then carry that policy and the
// AI-channel term. A new table is in the scan the moment it exists.
type Q = TestDb['db']['query'];
const PAY_NAME = '^(payroll_|pay_|payslip|salary_|employee_pay_|employee_rib)';

async function payTables(x: Q): Promise<{ name: string; payroll_policy: boolean; ai_term: boolean }[]> {
  return x(
    `WITH pol AS (
       SELECT p.tablename, string_agg(coalesce(p.qual, '') || ' ' || coalesce(p.with_check, ''), ' ') AS expr
         FROM pg_policies p WHERE p.schemaname = 'public' GROUP BY p.tablename)
     SELECT c.relname AS name,
            coalesce(pol.expr ~ 'payroll[.](view|prepare)', false) AS payroll_policy,
            coalesce(pol.expr ~ '_payroll_ai_channel', false) AS ai_term
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pol ON pol.tablename = c.relname
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND (c.relname ~ $1 OR coalesce(pol.expr ~ 'payroll[.](view|prepare)', false))
      ORDER BY 1`, [PAY_NAME]);
}
const bodyPattern = (names: string[]) => `\\m(${names.join('|')})\\M`;

async function payrollRoutines(x: Q, pattern: string): Promise<{ sig: string; call: string }[]> {
  return x(
    `SELECT p.oid::regprocedure::text AS sig,
            CASE WHEN p.prokind = 'p' THEN 'CALL ' ELSE 'SELECT * FROM ' END ||
            quote_ident(n.nspname) || '.' || quote_ident(p.proname) || '(' ||
              coalesce((SELECT string_agg('NULL::' || format_type(a.t, NULL), ', ' ORDER BY a.i)
                          FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS a(t, i)), '') || ')' AS call
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('app', 'public') AND p.prokind IN ('f', 'p')
        AND p.prorettype <> 'trigger'::regtype AND regexp_replace(p.prosrc, '^[ \\t]*--[^\\n]*$', '', 'gn') ~ $1
      ORDER BY 1`, [pattern]);
}

async function payrollViews(x: Q, pattern: string): Promise<string[]> {
  const rows = await x<{ name: string }>(
    `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('app', 'public') AND c.relkind IN ('v', 'm') AND pg_get_viewdef(c.oid) ~ $1 ORDER BY 1`, [pattern]);
  return rows.map((r) => r.name);
}

async function refusesUnderAi(call: string): Promise<string> {
  return t.asAdmin(async (x) => {
    await x("SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true), set_config('app.ai_channel', '1', true)",
      [a.companyId, a.userIds.owner, a.deviceId]);
    try {
      await x(call);
      return 'ran';
    } catch (e) {
      return (e as Error).message;
    }
  });
}

it('finds the payroll tables in the catalog: each one carries a payroll-right policy with the AI-channel term', async () => {
  const tables = await t.asAdmin((x) => payTables(x));
  // C4 / C6 tables are found by the scan itself (name or policy), never by a list.
  expect(tables.map((r) => r.name)).toEqual(expect.arrayContaining([...PAY_TABLES, 'pay_runs', 'pay_run_employees', 'payslips', 'payslip_lines',
    'payslip_mentions']));
  expect(tables.filter((r) => !r.payroll_policy || !r.ai_term).map((r) => r.name)).toEqual([]);
});

it('every app / public function or procedure that names a payroll table refuses under app.ai_channel; no view reads one', async () => {
  const pattern = bodyPattern((await t.asAdmin((x) => payTables(x))).map((r) => r.name));
  const fns = await t.asAdmin((x) => payrollRoutines(x, pattern));
  expect(fns.map((f) => f.sig)).toEqual(expect.arrayContaining([
    'app._payroll_seed_rubrics()', 'app.employee_pay_profile(uuid)', 'app.pay_rubrics_list()', 'app.payroll_settings_list()',
    'app.employee_rib_set_once(uuid,uuid,uuid,bytea,text,text)',
    // C6 (0960-0961): post, reverse, the payslip list and the run's ledger lines name the payslip tables.
    'app.payroll_run_post_once(uuid,uuid)', 'app.payroll_run_reverse_once(uuid,uuid,text)', 'app.payroll_payslips_list(uuid)',
    'app._payroll_run_ledger_lines(uuid)',
    // C7 (0976): the payslip to print names payslips, payslip_lines and payslip_mentions.
    'app.payroll_payslip_print(uuid,date,text)',
  ]));
  const leaks: string[] = [];
  for (const f of fns) {
    const outcome = await refusesUnderAi(f.call);
    if (outcome !== 'forbidden_role') leaks.push(`${f.sig}: ${outcome}`);
  }
  expect(leaks).toEqual([]);
  expect(await t.asAdmin((x) => payrollViews(x, pattern))).toEqual([]);
});

it('the scan would catch a new pay table without the policy, a reader or procedure without the wall, and a view (rolled back)', async () => {
  const probe = new Error('rollback probe');
  let tables: { name: string; payroll_policy: boolean; ai_term: boolean }[] = [];
  let routines: string[] = [];
  let views: string[] = [];
  let outcome: unknown;
  await expect(t.asAdmin(async (x) => {
    await x('CREATE TABLE public.pay_zz_probe (company_id uuid, amount_centimes bigint)');
    await x(`CREATE FUNCTION app.zz_forgot_the_wall() RETURNS bigint LANGUAGE sql SECURITY DEFINER
      AS $$ SELECT count(*) FROM public.employee_pay_terms $$`);
    await x(`CREATE PROCEDURE app.zz_forgot_the_wall_too() LANGUAGE sql AS $$ UPDATE public.pay_zz_probe SET amount_centimes = 0 $$`);
    // A comment line is not a read (C4: the pure engine of 0955 mentions pay_rubrics in a comment); a table named on
    // a line that also holds a comment still counts.
    await x(`CREATE FUNCTION app.zz_comment_only() RETURNS int LANGUAGE sql AS $$
      -- reads nothing from public.employee_pay_terms
      SELECT 1 $$`);
    await x(`CREATE FUNCTION app.zz_code_then_comment() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$
      SELECT count(*) FROM public.employee_pay_terms -- hidden? no
    $$`);
    await x('CREATE VIEW public.zz_pay_view AS SELECT employee_id FROM public.employee_pay_facts');
    tables = await payTables(x);
    const pattern = bodyPattern(tables.map((r) => r.name));
    routines = (await payrollRoutines(x, pattern)).map((r) => r.sig).filter((sig) => sig.includes('zz_'));
    views = await payrollViews(x, pattern);
    await x("SELECT set_config('app.ai_channel', '1', true)");
    outcome = (await x<{ n: string }>('SELECT app.zz_forgot_the_wall()::text AS n')).length;
    throw probe;
  })).rejects.toBe(probe);
  expect(tables.find((r) => r.name === 'pay_zz_probe')).toEqual({ name: 'pay_zz_probe', payroll_policy: false, ai_term: false });
  expect(routines.sort()).toEqual(['app.zz_code_then_comment()', 'app.zz_forgot_the_wall()', 'app.zz_forgot_the_wall_too()']);
  expect(views).toEqual(['public.zz_pay_view']);
  expect(outcome).toBe(1);
  expect(await t.asAdmin((x) => x("SELECT 1 FROM pg_class WHERE relname IN ('pay_zz_probe', 'zz_pay_view')"))).toEqual([]);
});
