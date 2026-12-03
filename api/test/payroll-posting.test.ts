// Payroll C6 through the executor: post (PIN), reverse (owner, PIN), the payslips of a run. Lead decision: the PIN is
// asked on posting AND on reversing a posted run, nowhere else in the run lifecycle. Invented people.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  isPayrollOp,
  PAY_RUN_OPS,
  PAYSLIP_OPS,
  payrollPayslipsList,
  payrollRunGet,
  payrollRunReverse,
} from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../db/src/testing.js';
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
const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => mapDbError(e));

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Essai API validation paie');
  pool = poolFor(t, 2);
  const ctx = (role: 'owner' | 'rh' | 'admin') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  const fresh = new Date(now.getTime() - 60_000);
  const stale = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  exec = {
    pool, now: () => now,
    sessions: fakeSessions({
      owner: { ...ctx('owner'), pinVerifiedAt: fresh },
      ownerNoPin: { ...ctx('owner'), pinVerifiedAt: stale },
      rh: { ...ctx('rh'), pinVerifiedAt: stale },
      admin: { ...ctx('admin'), pinVerifiedAt: fresh },
    }),
  };
  const [row] = await t.asAdmin((q) => q<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on)
     VALUES ($1, 'Salariée fictive validation', 'p/f.jpg', 0, 'TAPIP001', 'immatricule', '2019-01-01') RETURNING id::text AS id`, [c.companyId]));
  employee = row!.id;
  await t.asAdmin((q) => q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                              FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`));
  await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, async (q) => {
    await q('SELECT app.set_payroll_enabled(true)');
    await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 500000, 'manual', NULL, false, 'cdi')`, [randomUUID(), employee]);
    await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'marie', NULL, 'virement')`, [randomUUID(), employee]);
  });
  // A checked run of February 2026 (rh prepares, the owner checks).
  // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
  await payrollNoEarlierPay(t, { companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, 2026);
  run = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 2 })) as { id: string }).id;
  await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: run });
  await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: run });
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
});

describe('contract', () => {
  it('registers post, reverse and the payslip list; the PIN on post and reverse only; none for the shop phone', () => {
    expect(PAYSLIP_OPS.map((op) => [op.name, op.stepUp])).toEqual([
      ['payroll.run_post', true], ['payroll.run_reverse', true], ['payroll.payslips_list', false]]);
    for (const op of PAYSLIP_OPS) {
      expect(ALL_OPS).toContain(op);
      expect([op.name, isPayrollOp(op.name), op.shop]).toEqual([op.name, true, false]);
      expect(REGISTRY.get(op.name)?.op).toBe(op);
    }
    // The rest of the run lifecycle stays without a PIN.
    expect(PAY_RUN_OPS.filter((op) => op.stepUp)).toEqual([]);
    expect(REGISTRY.get('payroll.run_post')!.guard).toEqual({ permission: 'payroll.post' });
    expect(REGISTRY.get('payroll.run_reverse')!.guard).toBe('owner');
    expect(payrollRunReverse.input.safeParse({ clientEventId: randomUUID(), runId: randomUUID(), reason: '   ' }).success).toBe(false);
  });
});

describe('through the executor', () => {
  it('posting asks for the PIN; rh (no payroll.post) and admin are refused', async () => {
    await expect(runOp(exec, entry('payroll.run_post'), 'ownerNoPin', { clientEventId: randomUUID(), runId: run }))
      .rejects.toMatchObject({ status: 401, code: 'pin_required' });
    await expect(runOp(exec, entry('payroll.run_post'), 'admin', { clientEventId: randomUUID(), runId: run })).rejects.toThrow('forbidden_role');
    // An AI channel is refused before the PIN is even looked at.
    await expect(runOp({ ...exec, aiChannel: true }, entry('payroll.run_post'), 'ownerNoPin', { clientEventId: randomUUID(), runId: run }))
      .rejects.toThrow('forbidden_role');
  });

  it('posts with a fresh PIN; the run and its payslips read back through the contract schemas', async () => {
    expect(await runOp(exec, entry('payroll.run_post'), 'owner', { clientEventId: randomUUID(), runId: run })).toEqual({ id: run });
    const got = payrollRunGet.output.parse(await runOp(exec, entry('payroll.run_get'), 'rh', { runId: run }));
    expect(got).toMatchObject({ status: 'valide', number: 'PAIE-2026-0001', postedBy: c.userIds.owner, ledgerEntryId: null, reversedAt: null });
    const slips = payrollPayslipsList.output.parse(await runOp(exec, entry('payroll.payslips_list'), 'rh', { runId: run }));
    expect(slips).toHaveLength(1);
    expect(slips[0]).toMatchObject({ employeeId: employee, number: 'BP-2026-0001', status: 'valide', payMethod: 'virement',
      grossCentimes: 500000, netToPayCentimes: 466300, irCentimes: 0, daysDeclared: 26 });
    expect(slips[0]!.lines.map((l) => l.rubric)).toEqual(expect.arrayContaining(['base', 'cnss', 'amo', 'ir', 'cnss_employer', 'tfp']));
    expect(slips[0]!.lines.find((l) => l.rubric === 'cnss')).toMatchObject({ labelFr: 'Cotisation CNSS', deductionCentimes: 22400, rateBp: 448 });
    expect(await err(runOp(exec, entry('payroll.run_post'), 'owner', { clientEventId: randomUUID(), runId: run })))
      .toEqual({ status: 409, code: 'already_decided' });
  });

  it('reversing asks for the PIN and is the owner\'s; a reason is required', async () => {
    const input = { clientEventId: randomUUID(), runId: run, reason: 'Erreur de saisie fictive' };
    await expect(runOp(exec, entry('payroll.run_reverse'), 'ownerNoPin', input)).rejects.toMatchObject({ status: 401, code: 'pin_required' });
    await expect(runOp(exec, entry('payroll.run_reverse'), 'admin', input)).rejects.toThrow('forbidden_role');
    expect(await runOp(exec, entry('payroll.run_reverse'), 'owner', input)).toEqual({ id: run });
    expect(payrollRunGet.output.parse(await runOp(exec, entry('payroll.run_get'), 'rh', { runId: run })))
      .toMatchObject({ status: 'annule', reversedBy: c.userIds.owner, reverseReason: 'Erreur de saisie fictive' });
    expect(payrollPayslipsList.output.parse(await runOp(exec, entry('payroll.payslips_list'), 'rh', { runId: run }))[0])
      .toMatchObject({ number: 'BP-2026-0001', status: 'annule' });
  });

  it('answers the C6/C8 codes with their HTTP status: not_found on unknown advance (404), run_empty (409)', async () => {
    // March: the person typed with an unregistered advance reference: C8 refuses it (not_found).
    const march = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 3 })) as { id: string }).id;
    await runOp(exec, entry('payroll.run_fill'), 'rh', { clientEventId: randomUUID(), runId: march, employeeId: employee,
      typed: { advances: [{ ref: 'avance-fictive', amountCentimes: 10000 }] } });
    await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: march });
    await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: march });
    expect(await err(runOp(exec, entry('payroll.run_post'), 'owner', { clientEventId: randomUUID(), runId: march })))
      .toEqual({ status: 404, code: 'not_found' });
    // A month before the person was hired: nobody to pay.
    await t.asAdmin((q) => q(`UPDATE employees SET hired_on = '2026-05-01' WHERE id = $1`, [employee]));
    const april = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 4 })) as { id: string }).id;
    await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: april });
    await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: april });
    expect(await err(runOp(exec, entry('payroll.run_post'), 'owner', { clientEventId: randomUUID(), runId: april })))
      .toEqual({ status: 409, code: 'run_empty' });
  });
});
