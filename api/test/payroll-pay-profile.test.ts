// Payroll C2 through the executor: switch, rights, AI wall, PIN only on the RIB change, the RIB sealed with
// the company file key (decrypted here with the test master key only). Invented people and RIBs.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  isPayrollOp,
  payrollEmployeeProfile,
  payrollPayFactsSet,
  payrollPayTermsSet,
  payrollRibSet,
  payrollRubricsList,
  payrollSettingsList,
  payrollSettingsSet,
  ribDigits,
} from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { decryptStream, unwrapKey } from '../src/files/crypto.js';
import { REGISTRY } from '../src/registry/index.js';
import { fakeSessions, poolFor } from './helpers.js';

const RIB = '011780000012345678901296';
const RIB2 = '230780000098765432109852';
const master = { id: 'test-payroll', key: Buffer.alloc(32, 7) };
const now = new Date('2026-11-30T10:00:00Z');
const PAYROLL_OPS = [payrollSettingsList, payrollSettingsSet, payrollRubricsList, payrollEmployeeProfile, payrollPayTermsSet,
  payrollPayFactsSet, payrollRibSet];

let t: TestDb;
let c: SeededCompany;
let pool: DbPool;
let exec: ExecDeps;
let employee: string;
const entry = (name: string) => REGISTRY.get(name)!;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Essai API paie');
  pool = poolFor(t, 2);
  const ctx = (role: 'owner' | 'rh' | 'admin' | 'finance') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  const fresh = new Date(now.getTime() - 60_000);
  const stale = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  exec = {
    pool, now: () => now, filesMasterKey: master,
    sessions: fakeSessions({
      owner: { ...ctx('owner'), pinVerifiedAt: fresh },
      rh: { ...ctx('rh'), pinVerifiedAt: fresh },
      rhNoPin: { ...ctx('rh'), pinVerifiedAt: stale },
      admin: { ...ctx('admin'), pinVerifiedAt: fresh },
      finance: { ...ctx('finance'), pinVerifiedAt: fresh },
    }),
  };
  const [row] = await t.asAdmin((q) => q<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes) VALUES ($1, 'Salariée fictive', 'p/f.jpg', 0)
     RETURNING id::text AS id`, [c.companyId]));
  employee = row!.id;
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
});

const terms = () => ({
  clientEventId: randomUUID(), employeeId: employee, validFrom: '2026-01-01', payBasis: 'mois' as const, amountCentimes: 650000,
  timeSource: 'manual' as const, seniorityStart: '2019-05-01', cimrMember: false, contractKind: 'cdi' as const,
});
const facts = (dependents = 2) => ({
  clientEventId: randomUUID(), employeeId: employee, validFrom: '2026-01-01', dependents, maritalStatus: 'marie' as const,
  address: null, payMethod: 'virement' as const,
});

describe('contract', () => {
  it('registers seven payroll ops; the PIN is asked on the RIB change only, never for the shop phone', () => {
    for (const op of PAYROLL_OPS) {
      expect(ALL_OPS).toContain(op);
      expect([op.name, isPayrollOp(op.name), op.shop]).toEqual([op.name, true, false]);
    }
    expect(PAYROLL_OPS.filter((op) => op.stepUp).map((op) => op.name)).toEqual(['payroll.rib_set']);
  });

  it('accepts a Moroccan RIB only with its 24 digits and a correct key, and keeps the digits only', () => {
    expect(ribDigits('0117 8000 0012 3456 7890 1296')).toBe(RIB);
    expect(ribDigits('011780000012345678901297')).toBeNull();
    expect(ribDigits('01178000001234567890129')).toBeNull();
    const parse = (rib: string) => payrollRibSet.input.safeParse({ clientEventId: randomUUID(), employeeId: randomUUID(), rib });
    expect(parse('0117-8000-0012-3456-7890-1296').data?.rib).toBe(RIB);
    expect(parse('FR76 3000 6000 0112 3456 7890 189').success).toBe(false);
    expect(payrollPayTermsSet.input.safeParse({ ...terms(), validFrom: '2026-01-15' }).success).toBe(false);
    expect(payrollPayTermsSet.input.safeParse({ ...terms(), payBasis: 'tache' }).success).toBe(false);
  });
});

describe('through the executor', () => {
  it('refuses every payroll op while the company switch is off, even for the owner', async () => {
    // 0972: a Marches company has payroll from its plan; its owner switches it off first (was: off until switched on).
    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, (q) => q('SELECT app.set_payroll_enabled(false)'));
    await expect(runOp(exec, entry('payroll.rubrics_list'), 'owner', {})).rejects.toThrow('forbidden_role');
    await expect(runOp(exec, entry('payroll.pay_terms_set'), 'owner', terms())).rejects.toThrow('forbidden_role');
    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, (q) => q('SELECT app.set_payroll_enabled(true)'));
  });

  it('lets owner and rh read and write the pay profile; admin and finance get forbidden_role', async () => {
    for (const who of ['owner', 'rh']) {
      await runOp(exec, entry('payroll.pay_terms_set'), who, terms());
      await runOp(exec, entry('payroll.pay_facts_set'), who, facts());
      expect(await runOp(exec, entry('payroll.rubrics_list'), who, {})).toHaveLength(29); // 26 before 0974 (D2 / D4 rubrics), 28 before 1175 (arrondi_net)
    }
    // D6 / D1 (0969): the overtime-base flag and the hours-to-days rounding go through the contract both ways.
    const rubrics = payrollRubricsList.output.parse(await runOp(exec, entry('payroll.rubrics_list'), 'rh', {}));
    expect(rubrics.filter((r) => r.inOvertimeBase).map((r) => r.code)).toEqual(['prime_imposable']);
    const setting = { clientEventId: randomUUID(), validFrom: '2026-03-01', monthlyHours: null, hoursPerDay: null, absenceDivisorDays: null,
      irRounding: null, amoSolidarityOnly: false, cimrEmployeeBp: null, cimrEmployerBp: null, workAccidentBp: null, salaryBankAccountId: null };
    await runOp(exec, entry('payroll.settings_set'), 'rh', payrollSettingsSet.input.parse({ ...setting, cnssHoursRounding: 'up' }));
    expect(payrollSettingsSet.input.safeParse({ ...setting, cnssHoursRounding: 'down' }).success).toBe(false);
    const settings = payrollSettingsList.output.parse(await runOp(exec, entry('payroll.settings_list'), 'rh', {}));
    expect(settings.find((r) => r.validFrom === '2026-03-01')).toMatchObject({ cnssHoursRounding: 'up' });
    // D3 (0974): the CIMR product goes through the contract both ways; a new month inherits what it does not send.
    await runOp(exec, entry('payroll.settings_set'), 'rh', payrollSettingsSet.input.parse({ ...setting, clientEventId: randomUUID(),
      validFrom: '2026-04-01', cimrEmployeeBp: 600, cimrEmployerBp: 780, cimrProduct: 'al_mounassib' }));
    await runOp(exec, entry('payroll.settings_set'), 'rh', payrollSettingsSet.input.parse({ ...setting, clientEventId: randomUUID(),
      validFrom: '2026-05-01', cimrEmployeeBp: 600, cimrEmployerBp: 780 }));
    expect(payrollSettingsSet.input.safeParse({ ...setting, cimrProduct: 'mounassib' }).success).toBe(false);
    const withCimr = payrollSettingsList.output.parse(await runOp(exec, entry('payroll.settings_list'), 'rh', {}));
    expect(withCimr.filter((r) => r.validFrom >= '2026-03-01').map((r) => [r.validFrom, r.cimrProduct, r.cnssHoursRounding]))
      .toEqual([['2026-05-01', 'al_mounassib', 'up'], ['2026-04-01', 'al_mounassib', 'up'], ['2026-03-01', null, 'up']]);
    for (const who of ['admin', 'finance']) {
      for (const [name, input] of [['payroll.employee_profile', { employeeId: employee }], ['payroll.pay_terms_set', terms()]] as const) {
        await expect(runOp(exec, entry(name), who, input), `${who} ${name}`).rejects.toThrow('forbidden_role');
      }
    }
    const profile = await runOp(exec, entry('payroll.employee_profile'), 'rh', { employeeId: employee });
    expect(payrollEmployeeProfile.output.parse(profile)).toMatchObject({
      terms: [{ validFrom: '2026-01-01', payBasis: 'mois', amountCentimes: 650000, contractKind: 'cdi', seniorityStart: '2019-05-01' }],
      facts: [{ validFrom: '2026-01-01', dependents: 2, ribLast4: null }],
    });
  });

  it('asks for the PIN on a RIB change only: pay terms and facts go through with an old PIN', async () => {
    await runOp(exec, entry('payroll.pay_terms_set'), 'rhNoPin', terms());
    await runOp(exec, entry('payroll.pay_facts_set'), 'rhNoPin', facts(3));
    await expect(runOp(exec, entry('payroll.rib_set'), 'rhNoPin', { clientEventId: randomUUID(), employeeId: employee, rib: RIB }))
      .rejects.toMatchObject({ status: 401, code: 'pin_required' });
    // An AI channel is refused before the PIN is even looked at.
    await expect(runOp({ ...exec, aiChannel: true }, entry('payroll.rib_set'), 'rhNoPin', { clientEventId: randomUUID(), employeeId: employee, rib: RIB }))
      .rejects.toThrow('forbidden_role');
  });

  it('seals the RIB with the company file key: the database holds ciphertext, the API answers the last four digits', async () => {
    const event = randomUUID();
    const input = { clientEventId: event, employeeId: employee, rib: RIB };
    const first = await runOp(exec, entry('payroll.rib_set'), 'rh', input);
    expect(await runOp(exec, entry('payroll.rib_set'), 'rh', input)).toEqual(first);
    await expect(runOp(exec, entry('payroll.rib_set'), 'rh', { ...input, rib: RIB2 })).rejects.toThrow('invalid_event');
    const profile = payrollEmployeeProfile.output.parse(await runOp(exec, entry('payroll.employee_profile'), 'owner', { employeeId: employee }));
    const current = profile.facts.find((f) => f.ribLast4 !== null)!;
    expect(current.ribLast4).toBe('1296');
    expect(JSON.stringify(profile)).not.toContain(RIB);

    const [stored] = await t.asAdmin((q) => q<{ enc: string; key_id: string; wrapped_key: string }>(`
      SELECT encode(f.rib_enc, 'base64') AS enc, k.id::text AS key_id, k.wrapped_key
        FROM public.employee_pay_facts f JOIN public.company_file_keys k ON (k.company_id, k.id) = (f.company_id, f.rib_key_id)
       WHERE f.id = $1`, [current.id]));
    const bytes = Buffer.from(stored!.enc, 'base64');
    expect(bytes.includes(Buffer.from(RIB))).toBe(false);
    const dataKey = unwrapKey(master, c.companyId, stored!.key_id, stored!.wrapped_key);
    const parts: Buffer[] = [];
    for await (const part of decryptStream((async function* () { yield bytes; })(), dataKey, ['mosaid-employee-rib-v1', c.companyId, employee].join(':'))) parts.push(part);
    expect(Buffer.concat(parts).toString('utf8')).toBe(RIB);
  });

  it('never lets an AI channel read or write pay data, whatever the role', async () => {
    for (const op of PAYROLL_OPS) {
      const input = op === payrollEmployeeProfile ? { employeeId: employee }
        : op === payrollPayTermsSet ? terms() : op === payrollPayFactsSet ? facts()
          : op === payrollRibSet ? { clientEventId: randomUUID(), employeeId: employee, rib: RIB2 }
            : op === payrollSettingsSet ? {
              clientEventId: randomUUID(), validFrom: '2026-01-01', monthlyHours: null, hoursPerDay: null, absenceDivisorDays: null, irRounding: null,
              amoSolidarityOnly: false, cimrEmployeeBp: null, cimrEmployerBp: null, workAccidentBp: null, salaryBankAccountId: null,
            } : {};
      await expect(runOp({ ...exec, aiChannel: true }, entry(op.name), 'owner', op.input.parse(input)), op.name).rejects.toThrow('forbidden_role');
    }
  });
});
