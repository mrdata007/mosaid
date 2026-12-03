// CNSS e-BDS (1120): the préétabli import and the month read, over a real posted run (November 2026, invented people).
// Round trip: the fictitious préétabli of the contract tests in -> app.payroll_cnss_month -> contract planBds -> the BDS
// file: every record 260 characters, totals equal to the posted payslips, counts right. Plus the tables' wall and the
// named refusals of the import.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planBds, readBds, type BdsInput } from '../../contract/src/cnss-ebds.js';
import { preetabliLines } from '../../contract/test/cnss-fixture.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let other: SeededCompany;
let run: string;
const emp: Record<string, string> = {};

const as = (co: SeededCompany, role: Role): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));

const IMPORT = 'SELECT app.payroll_cnss_preetabli_import_once($1, $2, $3, $4, $5, $6::text[])::text AS id';
const RECORD = 'SELECT app.payroll_cnss_bds_record($1, $2, $3, $4, $5, $6)::text AS id';
const SHA = 'a'.repeat(64);
const MONTH = 'SELECT app.payroll_cnss_month($1, $2) AS m';
const TERMS = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id';
const FACTS = 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id';

const importAs = (ctx: UserCtx, lines: string[], year = 2026, month = 11, event = randomUUID()) =>
  one<{ id: string }>(ctx, IMPORT, [event, year, month, 'AFFEBDS_2468107_202611.txt', SHA, lines]).then((r) => r.id);
const monthAs = (ctx: UserCtx, year = 2026, month = 11) => one<{ m: Json }>(ctx, MONTH, [year, month]).then((r) => r.m);

/** The op's answer from the raw jsonb, as api/src/registry/payroll-cnss.ts maps it (numbers as numbers). */
function opAnswer(m: Json): BdsInput & { preetabli: (BdsInput['preetabli'] & Json) | null } {
  const p = m.preetabli;
  return ({
    year: m.year, month: m.month, companyAffiliate: m.company_affiliate,
    preetabli: p ? { id: p.id, fileName: p.file_name, uploadedAt: String(p.uploaded_at), transferId: p.transfer_id, dueDate: p.due_date, lines: p.lines } : null,
    people: (m.people as Json[]).map((x) => ({
      employeeId: x.employee_id, name: x.name, cnssNumber: x.cnss_number, leftOn: x.left_on, payslips: Number(x.payslips), subject: x.subject,
      days: Number(x.days), realCentimes: Number(x.real_centimes), cappedCentimes: Number(x.capped_centimes),
    })),
    postedRuns: Number(m.posted_runs), openRuns: Number(m.open_runs),
    posted: { payslips: Number(m.posted.payslips), days: Number(m.posted.days), realCentimes: Number(m.posted.real_centimes),
      cappedCentimes: Number(m.posted.capped_centimes) },
    ceilingCentimes: m.ceiling_centimes === null ? null : Number(m.ceiling_centimes),
  });
}

async function employee(co: SeededCompany, name: string, cnss: string | null, monthly: number): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, $4, '2020-01-01') RETURNING id::text AS id`,
    [co.companyId, name, cnss, cnss === null ? 'a_immatriculer' : 'immatricule']);
  const id = row!.id;
  await q(as(co, 'rh'), TERMS, [randomUUID(), id, '2026-01-01', 'mois', monthly, 'manual', null, false, 'cdi']);
  await q(as(co, 'rh'), FACTS, [randomUUID(), id, '2026-01-01', 0, 'marie', null, 'virement']);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Paie CNSS fictive');
  other = await seedCompany(t, 'Paie CNSS autre');
  for (const co of [a, other]) await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  await admin(`INSERT INTO company_legal_details (company_id, cnss_number) VALUES ($1, '2468107')
               ON CONFLICT (company_id) DO UPDATE SET cnss_number = excluded.cnss_number`, [a.companyId]);
  emp.alami = await employee(a, 'Zakaria Alami fictif', '123456785', 450_000);
  emp.bennani = await employee(a, 'Fatima Bennani fictive', '150077249', 800_000);
  emp.entrant = await employee(a, 'Saïd Entrant fictif', '123456793', 300_000);
  const rh = as(a, 'rh');
  // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
  await payrollNoEarlierPay(t, as(a, 'owner'), 2026);
  run = (await one<{ id: string }>(rh, 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, 11])).id;
  await one(rh, 'SELECT app.payroll_run_compute($1) AS r', [run]);
  await q(as(a, 'owner'), 'SELECT app.payroll_run_check_once($1, $2)::text AS id', [randomUUID(), run]);
  await q(as(a, 'owner'), 'SELECT app.payroll_run_post_once($1, $2)::text AS id', [randomUUID(), run]);
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('tables and wall', () => {
  it('both tables: forced RLS, owner app_owner, nothing granted to app_user, a payroll policy with the AI term', async () => {
    for (const table of ['cnss_preetablis', 'cnss_preetabli_lines', 'pay_declarations']) {
      await expect(q(as(a, 'owner'), `SELECT count(*) FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
      expect(await admin(`SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
                            FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]))
        .toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
      const [pol] = await admin<{ expr: string; roles: string }>(
        `SELECT string_agg(coalesce(qual, '') || ' ' || coalesce(with_check, ''), ' ') AS expr, string_agg(roles::text, ',') AS roles
           FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`, [table]);
      expect(pol!.roles).toBe('{app_owner}');
      expect(pol!.expr).toMatch(/payroll\.view/);
      expect(pol!.expr).toMatch(/_payroll_ai_channel/);
    }
  });

  it('both functions refuse under the AI channel and without the right', async () => {
    const ai = (sql: string, args: unknown[]) => t.asUser(as(a, 'owner'), async (x) => {
      await x("SELECT set_config('app.ai_channel', '1', true)");
      return x(sql, args);
    });
    await expect(ai(MONTH, [2026, 11])).rejects.toThrow('forbidden_role');
    await expect(ai(IMPORT, [randomUUID(), 2026, 11, 'x.txt', SHA, preetabliLines()])).rejects.toThrow('forbidden_role');
    await expect(monthAs(as(a, 'ventes'))).rejects.toThrow('forbidden_role');
    await expect(importAs(as(a, 'ventes'), preetabliLines())).rejects.toThrow('forbidden_role');
  });
});

describe('import', () => {
  it('named refusals: not a préétabli (with the line), another month, another affiliate, no company number', async () => {
    const rh = as(a, 'rh');
    await expect(importAs(rh, preetabliLines({ badRecap: true }))).rejects.toMatchObject({ message: 'cnss_preetabli_invalid', detail: 'line 5' });
    const lines = preetabliLines();
    await expect(importAs(rh, [lines[0]!, lines[1]!, lines[3]!, lines[2]!, lines[4]!])).rejects.toMatchObject({ message: 'cnss_preetabli_invalid', detail: 'line 4' });
    await expect(importAs(rh, lines.map((l, i) => (i === 2 ? l.slice(0, 259) : l)))).rejects.toMatchObject({ message: 'cnss_preetabli_invalid', detail: 'line 3' });
    await expect(importAs(rh, preetabliLines({ period: '202610' }))).rejects.toThrow('cnss_preetabli_other_month');
    await expect(importAs(rh, preetabliLines({ affiliate: '1234567' }))).rejects.toThrow('cnss_preetabli_other_affiliate');
    await expect(importAs(as(other, 'rh'), preetabliLines())).rejects.toThrow('cnss_company_number_missing');
    expect(await admin(`SELECT count(*)::int AS n FROM cnss_preetablis`)).toEqual([{ n: 0 }]);
  });

  it('stores the file line for line, replay safe; never updated or deleted', async () => {
    const event = randomUUID();
    const id = await importAs(as(a, 'rh'), preetabliLines(), 2026, 11, event);
    expect(await importAs(as(a, 'rh'), preetabliLines(), 2026, 11, event)).toBe(id);
    expect(await admin(`SELECT affiliate, transfer_id, persons, year, month, sha256 FROM cnss_preetablis WHERE id = $1`, [id]))
      .toEqual([{ affiliate: '2468107', transfer_id: '20261115000001', persons: 2, year: 2026, month: 11, sha256: SHA }]);
    expect(await admin(`SELECT position, cnss_number, line FROM cnss_preetabli_lines WHERE preetabli_id = $1 ORDER BY position`, [id]))
      .toEqual([{ position: 1, cnss_number: '123456785', line: preetabliLines()[2] }, { position: 2, cnss_number: '150077249', line: preetabliLines()[3] }]);
    await expect(admin(`UPDATE cnss_preetabli_lines SET cnss_number = cnss_number WHERE preetabli_id = $1`, [id])).rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM cnss_preetablis WHERE id = $1`, [id])).rejects.toThrow('immutable_row');
  });
});

describe('round trip: préétabli in, BDS out', () => {
  it('the month: the préétabli as received, the people matched by number, the posted totals', async () => {
    const m = opAnswer(await monthAs(as(a, 'rh')));
    expect(m.companyAffiliate).toBe('2468107');
    expect(m.preetabli!.lines).toEqual(preetabliLines());
    expect(m.preetabli!.dueDate).toBe('20261210');
    expect(m).toMatchObject({ postedRuns: 1, openRuns: 0, ceilingCentimes: 600_000 });
    expect(m.people.map((p) => p.cnssNumber).sort()).toEqual(['123456785', '123456793', '150077249']);
    const slips = await admin<{ n: number; days: number; real: number; capped: number }>(
      `SELECT count(*)::int AS n, sum(days_declared)::int AS days, sum((totals ->> 'cnss_gross_centimes')::bigint)::int AS real,
              sum(cnss_base_centimes)::int AS capped
         FROM payslips WHERE company_id = $1 AND year = 2026 AND month = 11 AND status = 'valide'`, [a.companyId]);
    expect(m.posted).toEqual({ payslips: 3, days: slips[0]!.days, realCentimes: slips[0]!.real, cappedCentimes: slips[0]!.capped });
    const bennani = m.people.find((p) => p.employeeId === emp.bennani)!;
    expect(bennani).toMatchObject({ payslips: 1, subject: true, realCentimes: 800_000, cappedCentimes: 600_000 });
  });

  it('the file: every record 260 characters + LF, B02 per préétabli person, the entrant in B04, totals = posted payslips', async () => {
    const m = opAnswer(await monthAs(as(a, 'rh')));
    const plan = planBds({ ...m, afConfirmed: true });
    expect(plan.refusals).toEqual([]);
    const content = plan.content!;
    const lines = content.slice(0, -1).split('\n');
    expect(lines.map((l) => l.slice(0, 3))).toEqual(['B00', 'B01', 'B02', 'B02', 'B03', 'B04', 'B05', 'B06']);
    for (const l of lines) expect(l).toHaveLength(260);
    expect(Buffer.from(content, 'latin1')).toHaveLength(8 * 261);
    expect(lines[5]!.slice(16, 25)).toBe('123456793');
    const read = readBds(content);
    expect(read).toEqual({ ok: true, totals: plan.totals });
    expect(plan.totals).toMatchObject({ b02: 2, b04: 1, days: m.posted.days, realCentimes: m.posted.realCentimes, cappedCentimes: m.posted.cappedCentimes });
    expect(plan.fileName).toBe('DS_2468107_202611.txt');
  });

  it('a newer upload of the month is the one used; another month has none', async () => {
    const id = await importAs(as(a, 'rh'), preetabliLines({ transferId: '20261116000002' }));
    const m = opAnswer(await monthAs(as(a, 'rh')));
    expect(m.preetabli).toMatchObject({ id, transferId: '20261116000002' });
    expect(planBds({ ...m, afConfirmed: true }).content!.slice(3, 17)).toBe('20261116000002');
    const oct = opAnswer(await monthAs(as(a, 'rh'), 2026, 10));
    expect(oct).toMatchObject({ preetabli: null, people: [], postedRuns: 0, openRuns: 0 });
    expect(planBds(oct).refusals.map((r) => r.code)).toEqual(['no_posted_run', 'preetabli_missing']);
  });
});

describe('download record and a reposted month (Fable review #259)', () => {
  it('each BDS handed out is recorded in pay_declarations (kind cnss_bds, sha256, who, when); payroll.view; never updated', async () => {
    const m = opAnswer(await monthAs(as(a, 'rh')));
    const pre = m.preetabli!.id as string;
    const sha = 'b'.repeat(64);
    const { id } = await one<{ id: string }>(as(a, 'rh'), RECORD, [2026, 11, pre, 'DS_2468107_202611.txt', sha, 2088]);
    expect(await admin(`SELECT kind, year, month, preetabli_id::text AS pre, file_name, sha256, bytes, created_by::text AS by
                          FROM pay_declarations WHERE id = $1`, [id]))
      .toEqual([{ kind: 'cnss_bds', year: 2026, month: 11, pre, file_name: 'DS_2468107_202611.txt', sha256: sha, bytes: 2088, by: a.userIds.rh }]);
    await expect(q(as(a, 'ventes'), RECORD, [2026, 11, pre, 'DS_2468107_202611.txt', sha, 2088])).rejects.toThrow('forbidden_role');
    await expect(q(as(a, 'rh'), RECORD, [2026, 10, pre, 'DS_2468107_202611.txt', sha, 2088])).rejects.toThrow('not_found');
    await expect(q(as(a, 'rh'), RECORD, [2026, 11, pre, '../x.txt', sha, 2088])).rejects.toThrow('invalid_input');
    await expect(admin(`UPDATE pay_declarations SET bytes = 1 WHERE id = $1`, [id])).rejects.toThrow('immutable_row');
  });

  it('a run reversed then posted again is counted once', async () => {
    await q(as(a, 'owner'), 'SELECT app.payroll_run_reverse_once($1, $2, $3)::text AS id', [randomUUID(), run, 'Erreur de saisie fictive']);
    const reversed = opAnswer(await monthAs(as(a, 'rh')));
    expect(reversed).toMatchObject({ postedRuns: 0, posted: { payslips: 0, days: 0, realCentimes: 0, cappedCentimes: 0 } });
    expect(planBds({ ...reversed, afConfirmed: true }).refusals.map((r) => r.code)).toContain('no_posted_run');
    const rh = as(a, 'rh');
    const again = (await one<{ id: string }>(rh, 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), 2026, 11])).id;
    await one(rh, 'SELECT app.payroll_run_compute($1) AS r', [again]);
    await q(as(a, 'owner'), 'SELECT app.payroll_run_check_once($1, $2)::text AS id', [randomUUID(), again]);
    await q(as(a, 'owner'), 'SELECT app.payroll_run_post_once($1, $2)::text AS id', [randomUUID(), again]);
    const m = opAnswer(await monthAs(as(a, 'rh')));
    expect(m.postedRuns).toBe(1);
    expect(m.posted.payslips).toBe(3);
    expect(m.people.map((p) => p.payslips)).toEqual([1, 1, 1]);
    const plan = planBds({ ...m, afConfirmed: true });
    expect(plan.refusals).toEqual([]);
    expect(plan.totals).toMatchObject({ b02: 2, b04: 1, realCentimes: m.posted.realCentimes, cappedCentimes: m.posted.cappedCentimes });
    expect(m.people.find((p) => p.employeeId === emp.bennani)).toMatchObject({ realCentimes: 800_000, cappedCentimes: 600_000 });
  });
});
