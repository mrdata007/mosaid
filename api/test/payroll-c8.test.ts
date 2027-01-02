// Payroll C8 API tests: golden bytes for SIMT type 34 & configurable CSV, refusal on missing/bad RIB
// naming the person, advance receipt PDF, run payments & AI wall through HTTP/executor.
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPayrollOp, PAYROLL_C8_OPS } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../db/src/testing.js';
import { dbSessions, sha256hex } from '../src/auth/session.js';
import type { DbPool } from '../src/db.js';
import { ApiError } from '../src/errors.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { encryptStream, newDataKey, wrapKey, type MasterKey } from '../src/files/crypto.js';
import {
  buildSalaryCsvFile,
  buildSimt34File,
  type ValidatedTransferData,
  validateAndUnsealTransferData,
} from '../src/payroll/bank-file.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { codeFor, enrolAndLogin, ownerPhone, post } from './auth-helpers.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const MASTER_HEX = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const MASTER: MasterKey = { id: 'test-c8', key: Buffer.from(MASTER_HEX, 'hex') };
const NOW = new Date('2026-03-31T14:25:36Z');

const VALID_RIB_BANK = '011780000012345678901296';
const VALID_RIB_EMP1 = '007780000123456789012396';
const VALID_RIB_E2 = '022780000987654321098786';
const BAD_MOD97_RIB = '022780000987654321098700';

describe('golden SIMT type 34 & configurable CSV byte generators (unit)', () => {
  const sample: ValidatedTransferData = {
    companyName: 'Atlas Bâtiment S.A.R.L',
    simtEmitterCode: '011780',
    emitterRib: VALID_RIB_BANK,
    emitterBankAccountId: '00000000-0000-4000-8000-0000000000a1',
    executionDate: '2026-03-31',
    run: { id: '00000000-0000-4000-8000-0000000000r1', year: 2026, month: 3, number: 'PAIE-2026-0001' },
    beneficiaries: [
      {
        employeeId: '00000000-0000-4000-8000-0000000000e1',
        displayName: 'Salma El Idrissi',
        payslipNumber: 'BP-2026-0001',
        netToPayCentimes: 650_025,
        rib: VALID_RIB_EMP1,
      },
      {
        employeeId: '00000000-0000-4000-8000-0000000000e2',
        displayName: 'Karim Benali',
        payslipNumber: 'BP-2026-0002',
        netToPayCentimes: 1_234_500,
        rib: VALID_RIB_E2,
      },
    ],
    totalCentimes: 1_884_525,
  };

  it('produces exact golden 500-byte CRLF SIMT virement type 34 bytes', () => {
    const out = buildSimt34File(sample, NOW);
    const expectedHeader =
      '10' +
      '011' +
      '780' +
      '011780' +
      '20260331' +
      '142536' +
      '000001' +
      'MAD' +
      '2' +
      '34' +
      VALID_RIB_BANK +
      'ATLAS BATIMENT S.A.R.L                  ' +
      '20260331' +
      'PAIE-2026-0001      ' +
      ' '.repeat(368);
    const expectedLine1 =
      '04' +
      '34' +
      '000001' +
      VALID_RIB_BANK +
      VALID_RIB_EMP1 +
      '000000000650025' +
      'SALMA EL IDRISSI                        ' +
      'BP-2026-0001        ' +
      'SALAIRE 03/2026                                   ' +
      '20260331' +
      ' '.repeat(309);
    const expectedLine2 =
      '04' +
      '34' +
      '000002' +
      VALID_RIB_BANK +
      VALID_RIB_E2 +
      '000000001234500' +
      'KARIM BENALI                            ' +
      'BP-2026-0002        ' +
      'SALAIRE 03/2026                                   ' +
      '20260331' +
      ' '.repeat(309);
    const expectedTrailer =
      '11' +
      '34' +
      '00000002' +
      '000000000001884525' +
      ' '.repeat(470);

    const expectedStr = [expectedHeader, expectedLine1, expectedLine2, expectedTrailer].join('\r\n') + '\r\n';
    expect(expectedHeader).toHaveLength(500);
    expect(expectedLine1).toHaveLength(500);
    expect(expectedLine2).toHaveLength(500);
    expect(expectedTrailer).toHaveLength(500);
    expect(out.fileName).toBe('virement-paie-2026-0001-simt34.txt');
    expect(out.content.equals(Buffer.from(expectedStr, 'ascii'))).toBe(true);
    expect(out.content.byteLength).toBe(4 * 502);
    expect(out.sha256).toBe(createHash('sha256').update(out.content).digest('hex'));
  });

  it('produces exact golden configurable CSV bytes (columns, separator, date format, amount format)', () => {
    const out = buildSalaryCsvFile(sample, {
      separator: ',',
      dateFormat: 'YYYY-MM-DD',
      amountFormat: 'decimal_comma',
      includeHeader: true,
      columns: ['payslip_number', 'employee_name', 'rib', 'amount', 'execution_date'],
    });
    const expectedCsv = [
      'Bulletin,Beneficiaire,RIB,Montant,Date execution',
      `BP-2026-0001,Salma El Idrissi,${VALID_RIB_EMP1},"6500,25",2026-03-31`,
      `BP-2026-0002,Karim Benali,${VALID_RIB_E2},"12345,00",2026-03-31`,
    ].join('\r\n') + '\r\n';
    expect(out.fileName).toBe('virement-paie-2026-0001.csv');
    expect(out.content.equals(Buffer.from(expectedCsv, 'utf8'))).toBe(true);

    const outCentimes = buildSalaryCsvFile(sample, {
      separator: '\t',
      dateFormat: 'YYYYMMDD',
      amountFormat: 'centimes',
      includeHeader: false,
      columns: ['rib', 'amount', 'execution_date'],
    });
    const expectedNoHead = [
      `${VALID_RIB_EMP1}\t650025\t20260331`,
      `${VALID_RIB_E2}\t1234500\t20260331`,
    ].join('\r\n') + '\r\n';
    expect(outCentimes.content.equals(Buffer.from(expectedNoHead, 'utf8'))).toBe(true);
  });

  it('uses dedicated simtEmitterCode from payroll_settings and refuses simt_emitter_code_missing when absent', () => {
    const withDedicated = buildSimt34File({ ...sample, simtEmitterCode: 'EM9988' }, NOW);
    const headerLine = withDedicated.content.toString('ascii').split('\r\n')[0]!;
    expect(headerLine.slice(8, 14)).toBe('EM9988');
    expect(() => buildSimt34File({ ...sample, simtEmitterCode: null }, NOW)).toThrow(ApiError);
    try {
      buildSimt34File({ ...sample, simtEmitterCode: null }, NOW);
    } catch (e) {
      expect(e).toMatchObject({ status: 409, code: 'simt_emitter_code_missing' });
    }
  });

  it('refuses an employee whose folded SIMT name is empty (e.g. Arabic-only), naming the person', () => {
    const arOnly: ValidatedTransferData = {
      ...sample,
      beneficiaries: [{ ...sample.beneficiaries[0]!, displayName: 'أمينة العلمي' }],
    };
    let thrown: unknown = null;
    try {
      buildSimt34File(arOnly, NOW);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ApiError);
    expect((thrown as ApiError).status).toBe(409);
    expect((thrown as ApiError).code).toBe('simt_name_empty');
    expect((thrown as ApiError).detail).toBe('أمينة العلمي');
  });

  it('refuses when emitter or any virement beneficiary RIB is missing or invalid, naming the account or person', async () => {
    await expect(validateAndUnsealTransferData({
      company_id: '00000000-0000-4000-8000-0000000000c1',
      company_name: 'Atlas',
      execution_date: '2026-03-31',
      run: { id: 'r1', year: 2026, month: 3, number: 'PAIE-2026-0001' },
      bank_account: {
        id: 'b1', label: 'Compte', bank_name: 'BMCE', rib_last4: null, rib_key_id: null, rib_enc_b64: null, wrapped_key: null,
      },
      beneficiaries: [],
    }, MASTER)).rejects.toMatchObject({ code: 'rib_missing', detail: 'Compte' });

    const cId = '00000000-0000-4000-8000-0000000000c1';
    const sealTestRib = async (scope: 'bank' | 'employee', targetId: string, plain: string) => {
      const keyId = randomUUID();
      const dk = newDataKey();
      const context = scope === 'employee'
        ? ['mosaid-employee-rib-v1', cId, targetId].join(':')
        : ['mosaid-bank-rib-v1', cId, targetId].join(':');
      const parts: Buffer[] = [];
      for await (const chunk of encryptStream(Readable.from([Buffer.from(plain, 'utf8')]), dk, context)) parts.push(chunk);
      const wrappedKey = wrapKey(MASTER, cId, keyId, dk);
      dk.fill(0);
      return { keyId, encB64: Buffer.concat(parts).toString('base64'), wrappedKey };
    };
    const emitter = await sealTestRib('bank', 'b1', VALID_RIB_BANK);
    for (const [bad, code] of [['1234', 'rib_length'], [BAD_MOD97_RIB, 'rib_invalid'], [VALID_RIB_BANK, 'rib_unreadable']] as const) {
      const source = await sealTestRib('bank', 'b1', bad);
      await expect(validateAndUnsealTransferData({
        company_id: cId, company_name: 'Atlas', execution_date: '2026-03-31',
        run: { id: 'r1', year: 2026, month: 3, number: 'PAIE-2026-0001' },
        bank_account: {
          id: 'b1', label: 'TEST Paie', bank_name: 'TEST', rib_last4: bad.slice(-4),
          rib_key_id: source.keyId, rib_enc_b64: code === 'rib_unreadable' ? 'AAAA' : source.encB64, wrapped_key: source.wrappedKey,
        },
        beneficiaries: [],
      }, MASTER)).rejects.toMatchObject({ code, detail: 'TEST Paie' });
    }
    await expect(validateAndUnsealTransferData({
      company_id: cId,
      company_name: 'Atlas',
      execution_date: '2026-03-31',
      run: { id: 'r1', year: 2026, month: 3, number: 'PAIE-2026-0001' },
      bank_account: {
        id: 'b1', label: 'Compte', bank_name: 'BMCE', rib_last4: '1296',
        rib_key_id: emitter.keyId, rib_enc_b64: emitter.encB64, wrapped_key: emitter.wrappedKey,
      },
      beneficiaries: [{
        employee_id: 'e1', display_name: 'Amina Fictive', payslip_number: 'BP-2026-0001',
        net_to_pay_centimes: 500_000, rib_last4: null, rib_key_id: null, rib_enc_b64: null, wrapped_key: null,
      }],
    }, MASTER)).rejects.toMatchObject({ code: 'rib_missing', detail: 'Amina Fictive' });

    const badEmp = await sealTestRib('employee', 'e2', BAD_MOD97_RIB);
    await expect(validateAndUnsealTransferData({
      company_id: cId,
      company_name: 'Atlas',
      execution_date: '2026-03-31',
      run: { id: 'r1', year: 2026, month: 3, number: 'PAIE-2026-0001' },
      bank_account: {
        id: 'b1', label: 'Compte', bank_name: 'BMCE', rib_last4: '1296',
        rib_key_id: emitter.keyId, rib_enc_b64: emitter.encB64, wrapped_key: emitter.wrappedKey,
      },
      beneficiaries: [{
        employee_id: 'e2', display_name: 'Karim Fictive', payslip_number: 'BP-2026-0002',
        net_to_pay_centimes: 400_000, rib_last4: '8700', rib_key_id: badEmp.keyId, rib_enc_b64: badEmp.encB64, wrapped_key: badEmp.wrappedKey,
      }],
    }, MASTER)).rejects.toMatchObject({ code: 'rib_invalid', detail: 'Karim Fictive' });
  });
});

describe('C8 HTTP endpoints and executor integration', () => {
  let t: TestDb;
  let c: SeededCompany;
  let pool: DbPool;
  let exec: ExecDeps;
  let empVirementValid: string;
  let empVirementNoRib: string;
  let empCashNoRib: string;
  let bankId: string;
  let runId: string;
  const tokens = { owner: 'tok-owner', rh: 'tok-rh', rhFresh: 'tok-rh-fresh', rhNow: 'tok-rh-now', admin: 'tok-admin', finance: 'tok-finance', ownerStale: 'tok-owner-stale' };

  beforeAll(async () => {
    t = await createTestDb();
    c = await seedCompany(t, 'API C8 Societe Fictive');
    pool = poolFor(t, 2);
    const stale = new Date(NOW.getTime() - 2 * 60 * 60 * 1000);
    const ctx = (role: 'owner' | 'rh' | 'admin' | 'finance', pinAt = NOW) => ({
      userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, pinVerifiedAt: pinAt,
    });
    exec = {
      pool,
      now: () => NOW,
      filesMasterKey: MASTER,
      sessions: fakeSessions({
        [tokens.owner]: ctx('owner'),
        [tokens.rh]: ctx('rh', stale),
        [tokens.rhFresh]: ctx('rh'),
        // the database PIN gates (1320) read the real clock: a PIN typed now by the wall clock
        [tokens.rhNow]: ctx('rh', new Date()),
        [tokens.admin]: ctx('admin'),
        [tokens.finance]: ctx('finance'),
        // 1171 (P1-12): the owner whose PIN is two hours old (the void of a transfer file needs a fresh one)
        [tokens.ownerStale]: ctx('owner', stale),
      }),
    };

    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, async (x) => {
      await x('SELECT app.set_payroll_enabled(true)');
    });
    await t.asAdmin(async (x) => {
      await x(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable API C8', '2026-11-30T09:00:00Z', 'Décision API C8')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
    });
    await runOp(exec, REGISTRY.get('ledger.activate')!, tokens.owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });

    // Create company bank account with sealed VALID_RIB_BANK via bank_accounts.add.
    const bankAdded = await runOp(exec, REGISTRY.get('bank_accounts.add')!, tokens.owner, {
      clientEventId: randomUUID(), label: 'Compte Paie', bankName: 'Banque Fictive', rib: VALID_RIB_BANK,
    }) as { id: string };
    bankId = bankAdded.id;

    // Create 3 employees: 1 virement with RIB, 1 cash without RIB, 1 virement without RIB (added for refusal test).
    const mkEmp = async (name: string, cnss: string, method: 'virement' | 'especes', rib?: string) => {
      const [row] = await t.asAdmin((x) => x<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
         VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', $3, 'immatricule', '2020-01-01') RETURNING id::text AS id`,
        [c.companyId, name, cnss],
      ));
      const eid = row!.id;
      await runOp(exec, REGISTRY.get('payroll.pay_terms_set')!, tokens.rh, {
        clientEventId: randomUUID(), employeeId: eid, validFrom: '2026-01-01', payBasis: 'mois', amountCentimes: 600_000,
        timeSource: 'manual', seniorityStart: null, cimrMember: false, contractKind: 'cdi',
      });
      await runOp(exec, REGISTRY.get('payroll.pay_facts_set')!, tokens.rh, {
        clientEventId: randomUUID(), employeeId: eid, validFrom: '2026-01-01', dependents: 0, maritalStatus: 'celibataire',
        address: null, payMethod: method,
      });
      if (rib) {
        await runOp(exec, REGISTRY.get('payroll.rib_set')!, tokens.owner, {
          clientEventId: randomUUID(), employeeId: eid, rib,
        });
      }
      return eid;
    };

    empVirementValid = await mkEmp('Salma RIB Valide', 'C8API01', 'virement', VALID_RIB_EMP1);
    empCashNoRib = await mkEmp('Hassan Especes', 'C8API02', 'especes');
    empVirementNoRib = await mkEmp('Rachid Sans Rib', 'C8API03', 'virement');

    // Open & post March 2026 run while Rachid is virement without RIB.
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, { companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, 2026);
    const opened = await runOp(exec, REGISTRY.get('payroll.run_open')!, tokens.rh, {
      clientEventId: randomUUID(), year: 2026, month: 3,
    }) as { id: string };
    runId = opened.id;
    await runOp(exec, REGISTRY.get('payroll.run_compute')!, tokens.rh, { runId });
    await runOp(exec, REGISTRY.get('payroll.run_check')!, tokens.owner, { clientEventId: randomUUID(), runId });
    await runOp(exec, REGISTRY.get('payroll.run_post')!, tokens.owner, { clientEventId: randomUUID(), runId });
  }, 240_000);

  afterAll(async () => {
    await pool?.end();
    await t?.db.close();
  });

  it('registers all C8 ops in the payroll.* wall namespace', () => {
    expect(PAYROLL_C8_OPS.length).toBe(9);
    expect(PAYROLL_C8_OPS.filter((op) => op.stepUp).map((op) => op.name)).toEqual([
      'payroll.run_pay', 'payroll.run_payment_cancel', 'payroll.transfer_batch_void',
    ]);
    // PIN reduction 2026-12-04: an advance asks the PIN in the database above 2 000 DH (pinGate amount)
    expect(PAYROLL_C8_OPS.filter((op) => op.pinGate).map((op) => [op.name, op.pinGate])).toEqual([['payroll.advance_give', 'amount']]);
    for (const op of PAYROLL_C8_OPS) {
      expect(isPayrollOp(op.name)).toBe(true);
      expect(REGISTRY.get(op.name)?.op).toBe(op);
    }
  });

  it('HTTP transfer-file asks for an expired PIN before looking up the run', async () => {
    const app = buildServer({ db: pool, config: testConfig(), sessions: exec.sessions, now: exec.now });
    try {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${randomUUID()}/transfer-file`,
        headers: bearer(tokens.rh),
        payload: { format: 'csv' },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ code: 'pin_required' });
    } finally {
      await app.close();
    }
  });

  it('HTTP transfer-file refuses missing beneficiary RIB naming the person, then succeeds once RIB is set', async () => {
    const app = buildServer({
      db: pool, config: testConfig({ filesMasterKey: MASTER }), now: exec.now,
      sessions: async (conn, token) => (await exec.sessions(conn, token)) ?? dbSessions(conn, token),
    });
    try {
      const owner = await ownerPhone(t, app, c.companyId, c.userIds.owner, '483920');
      const pin = '592847';
      const code = await codeFor(app, owner.token!, c.userIds.rh);
      const rh = await enrolAndLogin(app, code, pin);
      const token = rh.token!;
      const tokenHash = sha256hex(token);
      const badRes = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(tokens.rhFresh),
        payload: { format: 'simt34', bankAccountId: bankId, executionDate: '2026-03-31' },
      });
      expect(badRes.statusCode).toBe(409);
      expect(badRes.json()).toEqual({ code: 'rib_missing', detail: 'Rachid Sans Rib' });

      // A sealed RIB that fails Moroccan mod-97 check is also refused, naming the person.
      await runOp(exec, REGISTRY.get('payroll.rib_set')!, tokens.owner, {
        clientEventId: randomUUID(), employeeId: empVirementNoRib, rib: BAD_MOD97_RIB,
      });
      const invRes = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(tokens.rhFresh),
        payload: { format: 'simt34', bankAccountId: bankId, executionDate: '2026-03-31' },
      });
      expect(invRes.statusCode).toBe(409);
      expect(invRes.json()).toEqual({ code: 'rib_invalid', detail: 'Rachid Sans Rib' });

      // Set Rachid's valid mod-97 RIB. CSV succeeds even without simtEmitterCode; SIMT 34 requires simtEmitterCode first!
      await runOp(exec, REGISTRY.get('payroll.rib_set')!, tokens.owner, {
        clientEventId: randomUUID(), employeeId: empVirementNoRib, rib: VALID_RIB_E2,
      });

      const noCodeSimt = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(tokens.rhFresh),
        payload: { format: 'simt34', bankAccountId: bankId, executionDate: '2026-03-31' },
      });
      expect(noCodeSimt.statusCode).toBe(409);
      expect(noCodeSimt.json()).toEqual({ code: 'simt_emitter_code_missing' });

      // executionDate before server today (2026-03-31) is refused with 400 invalid_date.
      const pastDateRes = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(tokens.rhFresh),
        payload: { format: 'csv', bankAccountId: bankId, executionDate: '2026-03-30' },
      });
      expect(pastDateRes.statusCode).toBe(400);
      expect(pastDateRes.json()).toEqual({ code: 'invalid_date' });

      const csvRes = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(token),
        payload: {
          format: 'csv',
          bankAccountId: bankId,
          executionDate: '2026-03-31',
          csv: { separator: ',', dateFormat: 'YYYY-MM-DD', amountFormat: 'decimal_dot', includeHeader: true, columns: ['employee_name', 'rib', 'amount'] },
        },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.body).toContain('Beneficiaire,RIB,Montant');
      expect(csvRes.body).toContain('Salma RIB Valide');
      expect(csvRes.body).toContain('Rachid Sans Rib');
      expect(csvRes.body).not.toContain('Hassan Especes');
      const renewed = await t.asAdmin((q) =>
        q('SELECT step_up_renewed_at IS NOT NULL AS renewed FROM auth.sessions WHERE token_hash = $1', [tokenHash]),
      );
      expect(renewed).toEqual([{ renewed: true }]);

      // Configure dedicated SIMT emitter code in payroll_settings.
      await runOp(exec, REGISTRY.get('payroll.settings_set')!, tokens.rh, {
        clientEventId: randomUUID(),
        validFrom: '2026-03-01',
        monthlyHours: '191.00',
        hoursPerDay: null,
        absenceDivisorDays: 26,
        irRounding: 'centime',
        amoSolidarityOnly: false,
        cimrEmployeeBp: null,
        cimrEmployerBp: null,
        workAccidentBp: null,
        salaryBankAccountId: bankId,
        simtEmitterCode: 'sm4242',
      });

      // Second export without confirmReissue is refused (409 transfer_exists) with last batch date and total.
      await t.asAdmin((q) => q(`UPDATE auth.sessions SET step_up_renewed_at = now() - interval '10 minutes' WHERE token_hash = $1`, [tokenHash]));
      const dupSimt = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(token),
        payload: { format: 'simt34', bankAccountId: bankId, executionDate: '2026-03-31' },
      });
      expect(dupSimt.statusCode).toBe(409);
      const dupBody = dupSimt.json() as { code: string; detail?: string; lastBatchDate?: string; lastBatchTotalCentimes?: number };
      expect(dupBody.code).toBe('transfer_exists');
      expect(dupBody.lastBatchDate).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
      expect(dupBody.lastBatchTotalCentimes).toBeGreaterThan(0);

      const reissue = () => app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(token),
        payload: { format: 'simt34', bankAccountId: bankId, executionDate: '2026-03-31', confirmReissue: true },
      });
      const refused = await reissue();
      expect(refused.statusCode).toBe(401);
      expect(refused.json()).toEqual({ code: 'pin_required' });
      expect(refused.headers['content-disposition']).toBeUndefined();
      const renewalStillOld = await t.asAdmin((q) =>
        q(`SELECT step_up_renewed_at < now() - interval '5 minutes' AS unchanged FROM auth.sessions WHERE token_hash = $1`, [tokenHash]),
      );
      expect(renewalStillOld).toEqual([{ unchanged: true }]);

      expect(await post(app, '/v1/auth/step-up', { pin }, token)).toEqual({ status: 200, body: { ok: true } });
      // Both requests share one newly typed PIN. The run lock permits only one reissue.
      const issued = await Promise.all([reissue(), reissue()]);
      expect(issued.map((res) => res.statusCode).sort()).toEqual([200, 401]);
      const refusedReplay = issued.find((res) => res.statusCode === 401)!;
      expect(refusedReplay.json()).toEqual({ code: 'pin_required' });
      expect(refusedReplay.headers['content-disposition']).toBeUndefined();
      const simtRes = issued.find((res) => res.statusCode === 200)!;
      expect(simtRes.headers['content-type']).toContain('text/plain');
      const simtLines = simtRes.rawPayload.toString('ascii').split('\r\n').filter(Boolean);
      expect(simtLines).toHaveLength(4); // header + 2 virement employees (not Hassan Especes) + trailer
      expect(simtLines[0]!.slice(8, 14)).toBe('SM4242');
      expect(simtLines[0]!.slice(38, 40)).toBe('34');
      expect(simtLines[1]).toContain(VALID_RIB_E2);
      expect(simtLines[2]).toContain(VALID_RIB_EMP1);

      const batches = await runOp(exec, REGISTRY.get('payroll.transfer_batches_list')!, tokens.rh, { runId }) as unknown[];
      expect(batches).toHaveLength(2);

      // Export after wages are fully recorded paid is refused (409 transfer_already_paid).
      const paySummary = await runOp(exec, REGISTRY.get('payroll.run_payments_list')!, tokens.rh, { runId }) as {
        totals: { wages: { remainingCentimes: number } };
      };
      // PIN reduction 2026-12-04 (folded file + pay): the same real session pays right after its file, inside the 60-minute
      // window opened by the step-up above: no second PIN.
      const payRes = await app.inject({
        method: 'POST',
        url: '/v1/op/payroll.run_pay',
        headers: { ...bearer(token), 'x-mosaid-web': '1' },
        payload: {
          clientEventId: randomUUID(),
          runId,
          kind: 'wages',
          method: 'virement',
          paidOn: '2026-03-31',
          amountCentimes: paySummary.totals.wages.remainingCentimes,
          bankAccountId: bankId,
          cashRegisterId: null,
          reference: 'VIR-MAR-26',
          note: null,
        },
      });
      expect([payRes.statusCode, payRes.body]).toEqual([200, expect.any(String)]);
      const paidRes = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runId}/transfer-file`,
        headers: bearer(tokens.rhFresh),
        payload: { format: 'csv', bankAccountId: bankId, executionDate: '2026-03-31', confirmReissue: true },
      });
      expect(paidRes.statusCode).toBe(409);
      expect(paidRes.json()).toEqual({ code: 'transfer_already_paid' });
    } finally {
      await app.close();
    }
  });

  it('HTTP transfer-file refuses 409 transfer_already_paid without writing a batch when wages are paid between data read and batch record (#246)', async () => {
    const opened = await runOp(exec, REGISTRY.get('payroll.run_open')!, tokens.rh, {
      clientEventId: randomUUID(), year: 2026, month: 4,
    }) as { id: string };
    const runApr = opened.id;
    await runOp(exec, REGISTRY.get('payroll.run_compute')!, tokens.rh, { runId: runApr });
    await runOp(exec, REGISTRY.get('payroll.run_check')!, tokens.owner, { clientEventId: randomUUID(), runId: runApr });
    await runOp(exec, REGISTRY.get('payroll.run_post')!, tokens.owner, { clientEventId: randomUUID(), runId: runApr });

    const paySummary = await runOp(exec, REGISTRY.get('payroll.run_payments_list')!, tokens.rh, { runId: runApr }) as {
      totals: { wages: { remainingCentimes: number } };
    };
    const wagesDue = paySummary.totals.wages.remainingCentimes;
    expect(wagesDue).toBeGreaterThan(0);

    // Intercept the pool right after _payroll_run_transfer_data commits and before
    // _payroll_transfer_batch_record opens its transaction (no nested connection on PGlite).
    let sawTransferData = false;
    let paidBetween = false;
    const racingPool: DbPool = {
      connect: async () => {
        if (sawTransferData && !paidBetween) {
          paidBetween = true;
          await runOp(exec, REGISTRY.get('payroll.run_pay')!, tokens.owner, {
            clientEventId: randomUUID(),
            runId: runApr,
            kind: 'wages',
            method: 'virement',
            paidOn: '2026-03-31',
            amountCentimes: wagesDue,
            bankAccountId: bankId,
            cashRegisterId: null,
            reference: 'VIR-APR-RACE',
            note: null,
          });
        }
        const conn = await pool.connect();
        return {
          query: async <T>(sql: string, params?: unknown[]) => {
            if (sql.includes('app._payroll_run_transfer_data')) sawTransferData = true;
            return conn.query<T>(sql, params);
          },
          release: () => conn.release(),
        };
      },
      end: () => Promise.resolve(),
    };

    const app = buildServer({ db: racingPool, config: testConfig({ filesMasterKey: MASTER }), sessions: exec.sessions, now: exec.now });
    try {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/payroll/runs/${runApr}/transfer-file`,
        headers: bearer(tokens.rhFresh),
        payload: { format: 'csv', bankAccountId: bankId, executionDate: '2026-03-31' },
      });
      expect(paidBetween).toBe(true);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ code: 'transfer_already_paid' });

      const batches = await runOp(exec, REGISTRY.get('payroll.transfer_batches_list')!, tokens.rh, { runId: runApr }) as unknown[];
      expect(batches).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('P1-12: voiding an exported transfer file needs the owner and a fresh PIN; the file is then listed voided', async () => {
    const voidOp = REGISTRY.get('payroll.transfer_batch_void')!;
    const list = REGISTRY.get('payroll.transfer_batches_list')!;
    const before = await runOp(exec, list, tokens.rh, { runId }) as { id: string; voidedAt: string | null }[];
    expect(before.length).toBeGreaterThan(0);
    const live = before.find((b) => b.voidedAt === null)!;
    const body = { batchId: live.id, reason: 'Fichier jamais envoyé à la banque' };
    await expect(runOp(exec, voidOp, tokens.ownerStale, { ...body, clientEventId: randomUUID() }))
      .rejects.toMatchObject({ status: 401, code: 'pin_required' });
    await expect(runOp(exec, voidOp, tokens.admin, { ...body, clientEventId: randomUUID() })).rejects.toMatchObject({ message: 'forbidden_role' }); // fresh PIN, not the owner
    await expect(runOp(exec, voidOp, tokens.owner, { ...body, reason: '   ', clientEventId: randomUUID() })).rejects.toBeTruthy();
    expect((await runOp(exec, list, tokens.rh, { runId }) as { voidedAt: string | null }[]).filter((b) => b.voidedAt !== null)).toEqual([]);

    expect(await runOp(exec, voidOp, tokens.owner, { ...body, clientEventId: randomUUID() })).toEqual({ id: live.id });
    const after = await runOp(exec, list, tokens.rh, { runId }) as { id: string; voidedAt: string | null; voidReason: string | null }[];
    expect(after.find((b) => b.id === live.id)).toMatchObject({ voidReason: 'Fichier jamais envoyé à la banque' });
    expect(after.find((b) => b.id === live.id)?.voidedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // A second void of the same file is refused; nothing else changes.
    await expect(runOp(exec, voidOp, tokens.owner, { ...body, clientEventId: randomUUID() })).rejects.toMatchObject({ message: 'invalid_transition' });
  });

  it('gives an advance via payroll.advance_give and streams a bilingual PDF receipt', async () => {
    const app = buildServer({ db: pool, config: testConfig({ filesMasterKey: MASTER }), sessions: exec.sessions, now: exec.now });
    try {
      const adv = await runOp(exec, REGISTRY.get('payroll.advance_give')!, tokens.rhFresh, {
        clientEventId: randomUUID(),
        employeeId: empVirementValid,
        amountCentimes: 50_000,
        givenOn: '2026-03-15',
        method: 'virement',
        bankAccountId: bankId,
        cashRegisterId: null,
        recoverMode: 'next',
        recoverCentimes: null,
        note: 'Avance test PDF',
      }) as { id: string };

      const pdfRes = await app.inject({
        method: 'POST',
        url: `/v1/payroll/advances/${adv.id}/pdf`,
        headers: { 'x-mosaid-web': '1', authorization: `Bearer ${tokens.rh}` },
      });
      expect(pdfRes.statusCode).toBe(200);
      expect(pdfRes.headers['content-type']).toBe('application/pdf');
      expect(pdfRes.rawPayload.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      const win = new Map([[0x97, '—'], [0x96, '–'], [0x92, '’'], [0x80, '€']]);
      const pieces: string[] = [];
      for (const m of pdfRes.rawPayload.toString('latin1').matchAll(/\[((?:<[0-9a-fA-F]*>\s*-?[\d.]*\s*)+)\]\s*TJ/g)) {
        let piece = '';
        for (const h of m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)) {
          for (const b of Buffer.from(h[1]!, 'hex')) piece += win.get(b) ?? String.fromCharCode(b);
        }
        pieces.push(piece);
      }
      const rawText = pieces.join('\n');
      expect(rawText).toContain('AV-2026-0001');
      expect(rawText).toContain('500,00 DH');
      expect(rawText).not.toMatch(/CNDP|certifi/i);

      // Finance/admin cannot access payroll advance PDF.
      const forbidRes = await app.inject({
        method: 'POST',
        url: `/v1/payroll/advances/${adv.id}/pdf`,
        headers: { 'x-mosaid-web': '1', authorization: `Bearer ${tokens.finance}` },
      });
      expect(forbidRes.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('PIN reduction 2026-12-04: an advance up to 2 000 DH needs no PIN; 2 000,01 DH -> pin_required, nothing written; a fresh PIN gives it', async () => {
    await t.asAdmin((x) => x('DELETE FROM public.pin_free_totals WHERE company_id = $1', [c.companyId]));
    const give = (token: string, amountCentimes: number) => runOp(exec, REGISTRY.get('payroll.advance_give')!, token, {
      clientEventId: randomUUID(), employeeId: empVirementValid, amountCentimes, givenOn: '2026-03-16', method: 'virement',
      bankAccountId: bankId, cashRegisterId: null, recoverMode: 'next', recoverCentimes: null, note: 'Avance seuil PIN',
    });
    const advances = async () => Number((await t.asAdmin((x) => x<{ n: string }>('SELECT count(*)::text AS n FROM salary_advances WHERE company_id = $1', [c.companyId])))[0]!.n);
    // tokens.rh: the PIN typed two hours ago
    await give(tokens.rh, 200_000);
    await t.asAdmin((x) => x('DELETE FROM public.pin_free_totals WHERE company_id = $1', [c.companyId]));
    const before = await advances();
    await expect(give(tokens.rh, 200_001)).rejects.toMatchObject({ message: 'pin_required' });
    expect(await advances()).toBe(before);
    await give(tokens.rhNow, 200_001);
    expect(await advances()).toBe(before + 1);
  });
});
