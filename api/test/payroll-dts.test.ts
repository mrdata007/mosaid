// Payroll C11 through the server: the ops of the salary declaration and POST /v1/payroll/dts/file (payroll.dts_year + the
// XML writer). Invented company and people only. The file is refused (409 dts_incomplete) while the year names something
// missing; once filled, the file is a plain XML (a zip with it at its root on request), valid against Mosaid's structural schema, whose totals are the
// posted payslips'; payroll.declare only (rh yes, admin no); no PIN; refused on an AI channel; nothing is stored.
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DTS_OPS, DtsYear, isPayrollOp } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { dh, validateDtsStructure } from '../src/payroll/dts-xml.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const now = new Date('2026-12-01T10:00:00Z');
let t: TestDb;
let c: SeededCompany;
let pool: DbPool;
let exec: ExecDeps;
let app: ReturnType<typeof buildServer>;
let dir: string;
let employee: string;
const entry = (name: string) => REGISTRY.get(name)!;
const file = (token: string | null, body: object) =>
  app.inject({ method: 'POST', url: '/v1/payroll/dts/file', headers: token ? bearer(token) : {}, payload: body });

/** The single entry of a zip written by export/zip.ts (deflate, sizes in the local header). */
function unzipOne(buf: Buffer): { name: string; data: string } {
  expect(buf.readUInt32LE(0)).toBe(0x04034b50);
  const size = buf.readUInt32LE(18);
  const nameLength = buf.readUInt16LE(26);
  const name = buf.subarray(30, 30 + nameLength).toString('utf8');
  const data = inflateRawSync(buf.subarray(30 + nameLength, 30 + nameLength + size)).toString('utf8');
  expect(buf.readUInt16LE(buf.length - 22 + 8)).toBe(1); // one entry
  return { name, data };
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Essai déclaration 9421');
  pool = poolFor(t, 2);
  const ctx = (role: 'owner' | 'rh' | 'admin') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  // Nobody has a fresh PIN except the owner, who posts the run: the declaration never asks for one.
  const stale = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const fresh = new Date(now.getTime() - 60_000);
  const sessions = fakeSessions({
    owner: { ...ctx('owner'), pinVerifiedAt: fresh },
    rh: { ...ctx('rh'), pinVerifiedAt: stale },
    admin: { ...ctx('admin'), pinVerifiedAt: fresh },
  });
  exec = { pool, now: () => now, sessions };
  dir = mkdtempSync(join(tmpdir(), 'erp-dts-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions });
  await app.ready();

  const [row] = await t.asAdmin((q) => q<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on, trade, id_number)
     VALUES ($1, 'Salariée fictive déclaration', 'p/f.jpg', 0, 'TDTS0002', 'immatricule', '2019-01-01', 'Couturière', 'ZT111222')
     RETURNING id::text AS id`, [c.companyId]));
  employee = row!.id;
  await t.asAdmin((q) => q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                              FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`));
  await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, async (q) => {
    await q('SELECT app.set_payroll_enabled(true)');
    await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 1200000, 'manual', NULL, false, 'cdi')`, [randomUUID(), employee]);
    await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 1, 'marie', '7 rue Fictive, Fès', 'virement')`, [randomUUID(), employee]);
  });
  // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
  await payrollNoEarlierPay(t, { companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, 2026);
  for (const month of [1, 2]) {
    const run = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month })) as { id: string }).id;
    await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: run });
    await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: run });
    await runOp(exec, entry('payroll.run_post'), 'owner', { clientEventId: randomUUID(), runId: run });
  }
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('contract', () => {
  it('payroll ops, no PIN, never for the shop phone; reads payroll.view, identities payroll.prepare, the rest payroll.declare', () => {
    expect(DTS_OPS.map((op) => [op.name, op.stepUp, op.shop, isPayrollOp(op.name), REGISTRY.get(op.name)?.guard])).toEqual([
      ['payroll.dts_communes', false, false, true, { permission: 'payroll.view' }],
      ['payroll.dts_declarant', false, false, true, { permission: 'payroll.view' }],
      ['payroll.dts_declarant_set', false, false, true, { permission: 'payroll.declare' }],
      ['payroll.dts_identities', false, false, true, { permission: 'payroll.view' }],
      ['payroll.dts_identity_set', false, false, true, { permission: 'payroll.prepare' }],
      ['payroll.ir_remittances', false, false, true, { permission: 'payroll.view' }],
      ['payroll.ir_remittance_add', false, false, true, { permission: 'payroll.declare' }],
      ['payroll.ir_remittance_cancel', false, false, true, { permission: 'payroll.declare' }],
      ['payroll.dts_year', false, false, true, { permission: 'payroll.declare' }],
    ]);
  });
});

describe('POST /v1/payroll/dts/file', () => {
  it('no session: 401; admin (no payroll right): 403; an AI channel: refused; a bad year: 400', async () => {
    expect((await file(null, { year: 2026 })).statusCode).toBe(401);
    const res = await file('admin', { year: 2026 });
    expect([res.statusCode, res.json().code]).toEqual([403, 'forbidden_role']);
    await expect(runOp({ ...exec, aiChannel: true }, entry('payroll.dts_year'), 'rh', { year: 2026 })).rejects.toThrow('forbidden_role');
    expect((await file('rh', { year: 1999 })).statusCode).toBe(400);
  });

  it('something missing: 409 dts_incomplete; the year op names each item', async () => {
    const res = await file('rh', { year: 2026 });
    expect([res.statusCode, res.json().code]).toEqual([409, 'dts_incomplete']);
    const y = DtsYear.parse(await runOp(exec, entry('payroll.dts_year'), 'rh', { year: 2026 }));
    expect(y.missing.map((m) => [m.code, m.name ?? null])).toEqual([
      ['company_tax_id', null], ['company_legal_name', null], ['company_owner_name', null], ['company_owner_id', null],
      ['company_commune', null], ['company_address', null],
      ['employee_name', 'Salariée fictive déclaration'],
    ]);
  });

  it('filled through the ops: the plain XML, valid, with the posted figures and the representative; the same XML zipped on request; nothing stored', async () => {
    await t.asAdmin((q) => q(`INSERT INTO company_legal_details (company_id, legal_name, tax_id, address, city, cnss_number)
                               VALUES ($1, 'Couture Fictive SARL', '50505050', '5 rue de l''Essai', 'Fès', '1122334')`, [c.companyId]));
    const communes = (await runOp(exec, entry('payroll.dts_communes'), 'rh', {})) as { code: string; label: string }[];
    const fes = communes.find((x) => x.label.startsWith('FES-'))!;
    await runOp(exec, entry('payroll.dts_declarant_set'), 'rh', { clientEventId: randomUUID(), communeCode: fes.code, fax: null,
      ownerLastName: 'GERANT', ownerFirstName: 'FICTIF', ownerIdDocType: 'cin', ownerIdNumber: 'ZT999000' });
    await runOp(exec, entry('payroll.dts_identity_set'), 'rh', { clientEventId: randomUUID(), employeeId: employee, lastName: 'FICTIVE',
      firstName: 'COUTURIERE', idDocType: 'cin', taxId: '', pprNumber: null, employeeNumber: ' 0007 ' });
    // numMatricule: digits only (the contract refuses through /v1/op, the database refuses a direct call).
    await expect(runOp(exec, entry('payroll.dts_identity_set'), 'rh', { clientEventId: randomUUID(), employeeId: employee, lastName: 'FICTIVE',
      firstName: 'COUTURIERE', idDocType: 'cin', taxId: null, pprNumber: null, employeeNumber: 'M-7' })).rejects.toThrow('matricule_digits_only');
    const ids = (await runOp(exec, entry('payroll.dts_identities'), 'rh', {})) as { employeeId: string; employeeNumber: string | null; taxId: string | null }[];
    expect(ids.find((r) => r.employeeId === employee)).toMatchObject({ employeeNumber: '0007', taxId: null });
    const due = (await runOp(exec, entry('payroll.ir_remittances'), 'rh', { year: 2026 })) as { months: { month: number; withheldCentimes: number }[] };
    const jan = due.months.find((m) => m.month === 1)!.withheldCentimes;
    expect(jan).toBeGreaterThan(0);
    await runOp(exec, entry('payroll.ir_remittance_add'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 1, paidOn: '2026-02-09',
      principalCentimes: jan, penaltyCentimes: 0, majorationCentimes: 0, means: 'SIR', reference: 'REF-FICTIVE', receiptNumber: null });

    const y = DtsYear.parse(await runOp(exec, entry('payroll.dts_year'), 'rh', { year: 2026 }));
    expect(y.missing).toEqual([]);
    expect(y.warnings.map((w) => w.code)).toEqual(['company_trade_register', 'company_professional_tax', 'ir_payment_missing']);

    const exports = async () => (await t.asAdmin((q) => q<{ year: number; format: string; people: number; by: string }>(
      `SELECT year, format, people, exported_by::text AS by FROM payroll_dts_exports WHERE company_id = $1 ORDER BY exported_at, id`, [c.companyId])));
    expect(await exports()).toEqual([]);
    const files = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE company_id = $1', [c.companyId])))[0]!.n;
    const before = await files();
    // The default: the plain XML, named as the file Simpl-IR accepted.
    const plain = await file('rh', { year: 2026 });
    expect(plain.statusCode).toBe(200);
    expect(plain.headers['content-type']).toBe('application/xml; charset=utf-8');
    expect(plain.headers['cache-control']).toBe('private, no-store');
    expect(plain.headers['content-disposition']).toBe('attachment; filename="TraitementEtSalaire_50505050_2026.xml"');
    const data = plain.body;
    expect(await validateDtsStructure(data)).toEqual({ valid: true, errors: [] });
    const [direct] = await t.asAdmin((q) => q<{ gross: string; ir: string; net: string }>(
      `SELECT sum(gross_centimes)::text AS gross, sum(ir_centimes)::text AS ir, sum(net_taxable_centimes)::text AS net
         FROM payslips WHERE company_id = $1 AND status = 'valide'`, [c.companyId]));
    const dirhams = (v: string) => dh(Number(v));
    expect(data).toContain(`<montantPermanent>${dirhams(direct!.gross)}</montantPermanent>`);
    expect(data).toContain(`<totalSommePayeRTS>${dirhams(direct!.gross)}</totalSommePayeRTS>`);
    expect(data).toContain(`<totalMtIrPrelevePP>${dirhams(direct!.ir)}</totalMtIrPrelevePP>`);
    expect(data).toContain(`<totalMtRevenuNetImposablePP>${dirhams(direct!.net)}</totalMtRevenuNetImposablePP>`);
    expect(data).toContain(`<code>${fes.code}</code>`);
    expect(data).toContain('<nom>GERANT</nom><prenom>FICTIF</prenom><raisonSociale>Couture Fictive SARL</raisonSociale>');
    expect(data).toContain('<numeroCIN>ZT999000</numeroCIN>');
    expect(data).toContain('<numCNI>ZT111222</numCNI>');
    expect(data).toContain('<numMatricule>000007</numMatricule>');
    // The IR payment is typed (the screen and the warnings use it) but never written in the file.
    expect(data).not.toContain('REF-FICTIVE');
    expect(data).not.toContain('listVersements');

    const res = await file('rh', { year: 2026, format: 'zip' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe('attachment; filename="TraitementEtSalaire_50505050_2026.zip"');
    const zipped = unzipOne(res.rawPayload);
    expect(zipped.name).toBe('TraitementEtSalaire_50505050_2026.xml');
    expect(zipped.data).toBe(data);
    expect(await files()).toBe(before);
    // The export trace: one row per file handed out (the 409 earlier wrote none), committed before the answer.
    expect(await exports()).toEqual([{ year: 2026, format: 'xml', people: 1, by: c.userIds.rh }, { year: 2026, format: 'zip', people: 1, by: c.userIds.rh }]);
    expect(INTERNAL_REGISTRY.get('payroll.dts_file')?.guard).toEqual({ permission: 'payroll.declare' });
    expect(REGISTRY.has('payroll.dts_file')).toBe(false);
  });
});
