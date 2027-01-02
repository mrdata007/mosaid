// Payroll C4 through the executor: pay runs (open, fill, compute, check). Switch, rights, no PIN, typed input in
// camelCase stored as the database's snake_case, the run read back through the contract schema. Invented people.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  isPayrollOp,
  PAY_RUN_OPS,
  payrollRunFill,
  payrollRunGet,
  payrollRunsList,
} from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, payrollRatesUnsigned, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { fakeSessions, poolFor } from './helpers.js';

const now = new Date('2026-11-30T10:00:00Z');
let t: TestDb;
let c: SeededCompany;
let pool: DbPool;
let exec: ExecDeps;
let employee: string;
let run: string;
const entry = (name: string) => REGISTRY.get(name)!;
const owner = () => ({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId });

beforeAll(async () => {
  t = await createTestDb();
  await payrollRatesUnsigned(t); // the gate before any evidence; 1640 itself: db/test/payroll-open.test.ts
  c = await seedCompany(t, 'Essai API runs de paie');
  pool = poolFor(t, 2);
  const ctx = (role: 'owner' | 'rh' | 'admin' | 'finance') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  // No PIN anywhere in C4: every session's PIN is old.
  const stale = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  exec = {
    pool, now: () => now,
    sessions: fakeSessions({
      owner: { ...ctx('owner'), pinVerifiedAt: stale },
      rh: { ...ctx('rh'), pinVerifiedAt: stale },
      admin: { ...ctx('admin'), pinVerifiedAt: stale },
      finance: { ...ctx('finance'), pinVerifiedAt: stale },
    }),
  };
  const [row] = await t.asAdmin((q) => q<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on)
     VALUES ($1, 'Salariée fictive runs', 'p/f.jpg', 0, 'TAPI0001', 'immatricule', '2019-01-01') RETURNING id::text AS id`, [c.companyId]));
  employee = row!.id;
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
});

describe('contract', () => {
  it('registers seven pay-run ops in the payroll namespace; none asks for the PIN or is meant for the shop phone', () => {
    expect(PAY_RUN_OPS.map((op) => op.name)).toEqual([
      'payroll.runs_list', 'payroll.run_get', 'payroll.run_open', 'payroll.run_fill', 'payroll.run_compute', 'payroll.run_check',
      'payroll.run_cancel',
    ]);
    for (const op of PAY_RUN_OPS) {
      expect(ALL_OPS).toContain(op);
      expect([op.name, isPayrollOp(op.name), op.stepUp, op.shop]).toEqual([op.name, true, false, false]);
      expect(REGISTRY.get(op.name)?.op).toBe(op);
    }
    expect(REGISTRY.get('payroll.run_check')!.guard).toEqual({ permission: 'payroll.check' });
  });

  it('typed input: a switch to manual needs its reason, amounts are whole centimes, rubric codes are plain', () => {
    const parse = (typed: object) => payrollRunFill.input.safeParse({ clientEventId: randomUUID(), runId: randomUUID(), employeeId: randomUUID(), typed });
    expect(parse({}).success).toBe(true);
    expect(parse({ timeSourceOverride: 'manual' }).success).toBe(false);
    expect(parse({ timeSourceOverride: 'manual', overrideReason: 'Fiche perdue', fullDays: 3 }).success).toBe(true);
    expect(parse({ absenceDays: 1.5 }).success).toBe(true);
    expect(parse({ absenceDays: 1.25 }).success).toBe(false);
    expect(parse({ variables: [{ rubric: 'prime_imposable', amountCentimes: 10.5 }] }).success).toBe(false);
    expect(parse({ variables: [{ rubric: 'Prime 10%', amountCentimes: 1000 }] }).success).toBe(false);
    expect(parse({ overtimeMinutes: { sunday: 60 } }).success).toBe(false);
    // E5 (0970): public holidays worked, in halves.
    expect(parse({ workedHolidayDays: 1.5 }).success).toBe(true);
    expect(parse({ workedHolidayDays: 1.25 }).success).toBe(false);
  });
});

describe('through the executor', () => {
  it('refuses every pay-run op while the company switch is off, even for the owner', async () => {
    // 0972: a Marches company has payroll from its plan; its owner switches it off first (was: off until switched on).
    await t.asUser(owner(), (q) => q('SELECT app.set_payroll_enabled(false)'));
    await expect(runOp(exec, entry('payroll.runs_list'), 'owner', {})).rejects.toThrow('forbidden_role');
    await expect(runOp(exec, entry('payroll.run_open'), 'owner', { clientEventId: randomUUID(), year: 2026, month: 2 })).rejects.toThrow('forbidden_role');
    await t.asUser(owner(), async (q) => {
      await q('SELECT app.set_payroll_enabled(true)');
      await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 500000, 'manual', '2019-01-01', false, 'cdi')`, [randomUUID(), employee]);
      await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 1, 'marie', NULL, 'virement')`, [randomUUID(), employee]);
    });
  });

  it('rh opens, fills (camelCase in, snake_case stored) and computes without a PIN; admin and finance get forbidden_role', async () => {
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, { companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, 2026);
    run = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 2 })) as { id: string }).id;
    const typed = { absenceDays: 2, variables: [{ rubric: 'prime_imposable', amountCentimes: 30000 }], overtimeMinutes: { restDay: 60 },
      partialMonthAck: true };
    await runOp(exec, entry('payroll.run_fill'), 'rh', { clientEventId: randomUUID(), runId: run, employeeId: employee, typed });
    const [stored] = await t.asAdmin((q) => q<{ typed: object }>('SELECT typed FROM pay_run_employees WHERE run_id = $1 AND employee_id = $2', [run, employee]));
    expect(stored!.typed).toEqual({ absence_days: 2, variables: [{ rubric: 'prime_imposable', amount_centimes: 30000 }],
      overtime_minutes: { rest_day: 60 }, partial_month_ack: true });
    expect(await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: run })).toEqual({ included: 1, excluded: 0, blocking: 0 });
    const got = payrollRunGet.output.parse(await runOp(exec, entry('payroll.run_get'), 'rh', { runId: run }));
    expect(got).toMatchObject({ year: 2026, month: 2, status: 'brouillon', fresh: true, warnings: [{ code: 'rate_unverified', blocking: true }] });
    const p = got.people[0]!;
    expect(p.typed).toEqual(typed);
    // 5 000,00 - 2 days / 26 + 300,00 taxable bonus + 1 h on the rest day at +50 % of (5 000 + the 300,00 bonus, flagged
    // in_overtime_base: art. 202, 0969) / 191 h = 41,623… → 41,62, + 10 % seniority (7 years).
    expect(p.lines.map((l) => l.rubric)).toEqual(expect.arrayContaining(['base', 'absence', 'hs_rest_day', 'anciennete', 'prime_imposable', 'cnss', 'ir']));
    expect(p.lines.find((l) => l.rubric === 'hs_rest_day')).toMatchObject({ baseCentimes: 2775, rateBp: 5000, gainCentimes: 4162 });
    // 1175 R2: the "Arrondies" line is a gain after the net, never in the gross.
    expect(p.totals!.gross_centimes).toBe(p.lines.filter((l) => l.kind === 'gain' && l.rubric !== 'arrondi_net').reduce((s, l) => s + l.gainCentimes, 0));
    expect(got.legal.every((l) => l.validFrom === '2026-01-01')).toBe(true);
    const list = payrollRunsList.output.parse(await runOp(exec, entry('payroll.runs_list'), 'rh', {}));
    expect(list).toEqual([expect.objectContaining({ id: run, people: 1, included: 1, grossCentimes: p.totals!.gross_centimes, stale: false })]);
    for (const who of ['admin', 'finance']) {
      for (const [name, input] of [['payroll.run_get', { runId: run }], ['payroll.run_compute', { runId: run }],
        ['payroll.run_open', { clientEventId: randomUUID(), year: 2026, month: 3 }]] as const) {
        await expect(runOp(exec, entry(name), who, input), `${who} ${name}`).rejects.toThrow('forbidden_role');
      }
    }
  });

  it('check: rh lacks payroll.check; the owner is blocked by unsigned rates until the accountant signs', async () => {
    await expect(runOp(exec, entry('payroll.run_check'), 'rh', { clientEventId: randomUUID(), runId: run })).rejects.toThrow('forbidden_role');
    const blocked = await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: run }).catch((e: unknown) => e);
    expect(mapDbError(blocked)).toEqual({ status: 409, code: 'run_blocked' });
    await t.asAdmin((q) => q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                                FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'
                                 AND code <> 'payroll.exempt_allowances'`));
    // 1175 R4: the exempt allowance ceilings stay unsigned here: signing them adds them to the month (the run goes stale).
    expect(await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: run })).toEqual({ id: run });
    expect(payrollRunGet.output.parse(await runOp(exec, entry('payroll.run_get'), 'owner', { runId: run }))).toMatchObject({
      status: 'verifie', checkedBy: c.userIds.owner, selfChecked: false, warnings: [],
    });
  });

  it('answers the C4 codes with their HTTP status: run_exists, rubric_reserved, parameter_missing', async () => {
    const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => mapDbError(e));
    expect(await err(runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 2 })))
      .toEqual({ status: 409, code: 'run_exists' });
    expect(await err(runOp(exec, entry('payroll.run_fill'), 'rh', {
      clientEventId: randomUUID(), runId: run, employeeId: employee, typed: { variables: [{ rubric: 'cnss', amountCentimes: 100 }] },
    }))).toEqual({ status: 400, code: 'rubric_reserved' });
    const next = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2028, month: 1 })) as { id: string }).id;
    expect(await err(runOp(exec, entry('payroll.run_compute'), 'rh', { runId: next }))).toEqual({ status: 409, code: 'parameter_missing' });
    // Typed time the person's source ignores: refused with payroll_input_invalid (400).
    expect(await err(runOp(exec, entry('payroll.run_fill'), 'rh', {
      clientEventId: randomUUID(), runId: next, employeeId: employee, typed: { fullDays: 3 },
    }))).toEqual({ status: 400, code: 'payroll_input_invalid' });
    // The draft opened by mistake is cancelled without a PIN; the month opens again; a checked run cannot be cancelled.
    expect(await runOp(exec, entry('payroll.run_cancel'), 'rh', { clientEventId: randomUUID(), runId: next })).toEqual({ id: next });
    expect(payrollRunGet.output.parse(await runOp(exec, entry('payroll.run_get'), 'rh', { runId: next })).status).toBe('annule');
    await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2028, month: 1 });
    expect(await err(runOp(exec, entry('payroll.run_cancel'), 'rh', { clientEventId: randomUUID(), runId: run })))
      .toEqual({ status: 409, code: 'already_decided' });
    await expect(runOp(exec, entry('payroll.run_cancel'), 'finance', { clientEventId: randomUUID(), runId: run })).rejects.toThrow('forbidden_role');
  });
});

// W4-3 (1020, E2): the daily presence switch of a day worker on timesheets, camelCase in, snake_case stored, read back.
// Fails on main: the contract has no timeMode (strict object) and the database refuses time_mode (invalid_input).
describe('W4-3: daily presence through the executor', () => {
  it('timeMode is daily_presence or nothing; stored as time_mode; the run reads the timesheets as days', async () => {
    const parse = (typed: object) => payrollRunFill.input.safeParse({ clientEventId: randomUUID(), runId: randomUUID(), employeeId: randomUUID(), typed });
    expect(parse({ timeMode: 'daily_presence' }).success).toBe(true);
    expect(parse({ timeMode: 'hours' }).success).toBe(false);
    const [row] = await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on)
       VALUES ($1, 'Journalier fictif présence', 'p/f.jpg', 0, 'TAPI0002', 'immatricule', '2019-01-01') RETURNING id::text AS id`, [c.companyId]));
    const day = row!.id;
    const project = await t.asUser(owner(), (q) => q<{ id: string }>(
      `SELECT app.create_chantier_once($1, NULL, 'Atelier fictif API', NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`,
      [randomUUID()])).then((r) => r[0]!.id);
    await t.asUser(owner(), async (q) => {
      await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'jour', 15000, 'timesheets', NULL, false, 'cdi')`, [randomUUID(), day]);
      await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'marie', NULL, 'virement')`, [randomUUID(), day]);
    });
    await t.asAdmin((q) => q(
      `INSERT INTO timesheet_lines (company_id, employee_id, project_id, work_date, minutes, hourly_cost_centimes, status, validated_by, validated_at, created_by)
       VALUES ($1, $2, $3, '2026-04-01', 480, 0, 'validated', $4, now(), $4), ($1, $2, $3, '2026-04-02', 240, 0, 'validated', $4, now(), $4)`,
      [c.companyId, day, project, c.userIds.owner]));
    const april = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 4 })) as { id: string }).id;
    await runOp(exec, entry('payroll.run_fill'), 'rh', { clientEventId: randomUUID(), runId: april, employeeId: day, typed: { timeMode: 'daily_presence' } });
    const [stored] = await t.asAdmin((q) => q<{ typed: object }>('SELECT typed FROM pay_run_employees WHERE run_id = $1 AND employee_id = $2', [april, day]));
    expect(stored!.typed).toEqual({ time_mode: 'daily_presence' });
    await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: april });
    const got = payrollRunGet.output.parse(await runOp(exec, entry('payroll.run_get'), 'rh', { runId: april }));
    const p = got.people.find((x) => x.employeeId === day)!;
    expect(p.typed).toEqual({ timeMode: 'daily_presence' });
    // 1 April 8 h = a day, 2 April 4 h = a half day: 1,5 × 150,00 = 225,00.
    expect(p.inputs).toMatchObject({ full_days: 1, half_days: 1 });
    expect(p.lines.find((l) => l.rubric === 'days')).toMatchObject({ quantity: 1.5, gainCentimes: 22500 });
  });
});

// W4-3 for W4-2 (#252): a posting refused because a person outside the CNSS still has CNSS lines (run_blocked, DETAIL
// 'cnss_subject:<people>') answers the reason only, never who; any other run_blocked keeps no detail.
describe('W4-3: run_blocked cnss_subject detail', () => {
  it('passes the reason, never the people', () => {
    const pg = (detail?: string) => Object.assign(new Error('run_blocked'), { code: 'P0001', detail });
    expect(mapDbError(pg('cnss_subject:Gérant fictif'))).toEqual({ status: 409, code: 'run_blocked', detail: 'cnss_subject' });
    expect(mapDbError(pg('autre'))).toEqual({ status: 409, code: 'run_blocked' });
    expect(mapDbError(pg())).toEqual({ status: 409, code: 'run_blocked' });
  });
});
