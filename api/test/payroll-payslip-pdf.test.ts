// Payroll C7 through the server: POST /v1/payroll/payslips/:id/pdf (payroll.payslip_print + the renderer). Invented
// company and people only. The PDF comes back in the answer and is never a stored file; a missing mention is a 409
// naming the field; payroll.view only (rh prints, admin does not); no PIN; refused on an AI channel.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPayrollOp, PAYSLIP_DOCUMENT_OPS, PayslipPdfAnswer, payrollPayslipPrint, payslipMissing } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';
import { pdfPages, pdfPieces } from './pdf-text.js';

const now = new Date('2026-11-30T10:00:00Z');
let t: TestDb;
let c: SeededCompany;
let pool: DbPool;
let exec: ExecDeps;
let app: ReturnType<typeof buildServer>;
let dir: string;
let slip: string;
const entry = (name: string) => REGISTRY.get(name)!;

const pdf = (token: string | null, id: string, body: object = {}) =>
  app.inject({ method: 'POST', url: `/v1/payroll/payslips/${id}/pdf`, headers: token ? bearer(token) : {}, payload: body });

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Essai bulletin de paie');
  pool = poolFor(t, 2);
  const ctx = (role: 'owner' | 'rh' | 'admin') => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
  // Nobody has a fresh PIN: printing a payslip never asks for one (spec §5.4).
  const stale = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const fresh = new Date(now.getTime() - 60_000);
  const sessions = fakeSessions({
    owner: { ...ctx('owner'), pinVerifiedAt: fresh },
    rh: { ...ctx('rh'), pinVerifiedAt: stale },
    admin: { ...ctx('admin'), pinVerifiedAt: fresh },
  });
  exec = { pool, now: () => now, sessions };
  dir = mkdtempSync(join(tmpdir(), 'erp-payslip-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions });
  await app.ready();

  const [row] = await t.asAdmin((q) => q<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on, trade)
     VALUES ($1, 'Salariée fictive bulletin', 'p/f.jpg', 0, 'TBULL001', 'immatricule', '2019-01-01', 'Couturière') RETURNING id::text AS id`, [c.companyId]));
  const employee = row!.id;
  await t.asAdmin((q) => q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                              FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`));
  await t.asAdmin((q) => q(`INSERT INTO company_legal_details (company_id, legal_name, address, city, cnss_number)
                              VALUES ($1, 'Couture Fictive SARL', '5 rue de l''Essai', 'Fès', '1122334')`, [c.companyId]));
  await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, async (q) => {
    await q('SELECT app.set_payroll_enabled(true)');
    await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 500000, 'manual', NULL, false, 'cdi')`, [randomUUID(), employee]);
    await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'marie', NULL, 'virement')`, [randomUUID(), employee]);
  });
  // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
  await payrollNoEarlierPay(t, { companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, 2026);
  const run = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 2 })) as { id: string }).id;
  await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: run });
  await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: run });
  await runOp(exec, entry('payroll.run_post'), 'owner', { clientEventId: randomUUID(), runId: run });
  const [s] = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM payslips WHERE run_id = $1', [run]));
  slip = s!.id;
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('contract', () => {
  it('payroll.payslip_print: a payroll op, payroll.view, no PIN, never for the shop phone', () => {
    expect(PAYSLIP_DOCUMENT_OPS.map((op) => [op.name, op.stepUp, op.shop, isPayrollOp(op.name)])).toEqual([
      ['payroll.payslip_print', false, false, true]]);
    expect(REGISTRY.get('payroll.payslip_print')?.op).toBe(payrollPayslipPrint);
    expect(REGISTRY.get('payroll.payslip_print')!.guard).toEqual({ permission: 'payroll.view' });
    expect(payslipMissing('employee_cnss,bogus,paid_on')).toEqual(['employee_cnss', 'paid_on']);
  });
});

describe('POST /v1/payroll/payslips/:id/pdf', () => {
  it('no session: 401; admin (no payroll right): 403; an AI channel: refused', async () => {
    expect((await pdf(null, slip)).statusCode).toBe(401);
    const res = await pdf('admin', slip, { paidOn: '2026-02-28' });
    expect([res.statusCode, res.json().code]).toEqual([403, 'forbidden_role']);
    await expect(runOp({ ...exec, aiChannel: true }, entry('payroll.payslip_print'), 'rh', { payslipId: slip, paidOn: '2026-02-28' }))
      .rejects.toThrow('forbidden_role');
  });

  it('the first print without a payment date: 409 payslip_incomplete naming the field, nothing frozen', async () => {
    const res = await pdf('rh', slip);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'payslip_incomplete', detail: 'paid_on' });
    expect(await t.asAdmin((q) => q('SELECT count(*)::int AS n FROM payslip_mentions'))).toEqual([{ n: 0 }]);
  });

  it('rh prints it (no PIN): one page, the mentions and the stored figures; no file row is created', async () => {
    const files = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE company_id = $1', [c.companyId])))[0]!.n;
    const before = await files();
    const res = await pdf('rh', slip, { paidOn: '2026-02-28' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = PayslipPdfAnswer.parse(res.json());
    expect(body.fileName).toBe('Bulletin de paie - BP-2026-0001.pdf');
    const bytes = Buffer.from(body.pdfBase64, 'base64');
    expect(bytes.length).toBe(body.bytes);
    expect(pdfPages(bytes)).toBe(1);
    const p = pdfPieces(bytes);
    for (const s of ['Couture Fictive SARL', "5 rue de l'Essai, Fès", "N° d'affiliation CNSS : 1122334", 'Salariée fictive bulletin',
      'N° CNSS : TBULL001', 'Emploi / catégorie : Couturière', "Date d'embauche : 01/01/2019", 'Jours payés : 26 j',
      'Paiement prévu le : 28/02/2026 — par virement', 'Aucun règlement des salaires enregistré', '5 000,00 DH']) {
      expect(p, s).toContain(s);
    }
    expect(p.some((x) => x.startsWith('N° BP-2026-0001 — Période : février 2026'))).toBe(true);
    expect(p.join(' ')).not.toContain('Payé le');
    expect(await files()).toBe(before);
  });

  it('a re-print is the same document: same bytes, the frozen payment date, even after the cards change', async () => {
    const first = PayslipPdfAnswer.parse((await pdf('rh', slip)).json());
    await t.asAdmin((q) => q(`UPDATE employees SET trade = 'Autre métier' WHERE company_id = $1`, [c.companyId]));
    const again = PayslipPdfAnswer.parse((await pdf('owner', slip, { paidOn: '2026-03-02' })).json());
    expect(again.pdfBase64).toBe(first.pdfBase64);
    expect(pdfPieces(Buffer.from(again.pdfBase64, 'base64'))).toContain('Emploi / catégorie : Couturière');
  });

  it('a payslip id of nobody: 404; a bad id: 400', async () => {
    expect((await pdf('rh', randomUUID(), { paidOn: '2026-02-28' })).statusCode).toBe(404);
    expect((await pdf('rh', 'not-a-uuid')).statusCode).toBe(400);
  });
});

describe('P1-17 (1173): a gérant outside the CNSS gets his payslip PDF; anyone with CNSS still needs the number', () => {
  let slipGerant: string;
  let slipSalarie: string;

  beforeAll(async () => {
    const owner = { companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId };
    const add = async (name: string) => (await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on, trade)
       VALUES ($1, $2, 'p/f.jpg', 0, NULL, 'a_immatriculer', '2018-01-01', 'Gérance') RETURNING id::text AS id`, [c.companyId, name])))[0]!.id;
    const gerant = await add('Gérant fictif hors CNSS');
    const salarie = await add('Salarié fictif sans CNSS');
    await t.asUser(owner, async (q) => {
      await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 800000, 'manual', NULL, false, 'cdi', 'gerant', false)`, [randomUUID(), gerant]);
      await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 400000, 'manual', NULL, false, 'cdi')`, [randomUUID(), salarie]);
      for (const e of [gerant, salarie]) {
        await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'marie', NULL, 'virement')`, [randomUUID(), e]);
      }
    });
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, owner, 2026);
    const run = ((await runOp(exec, entry('payroll.run_open'), 'rh', { clientEventId: randomUUID(), year: 2026, month: 3 })) as { id: string }).id;
    // The salarié has no CNSS number yet: RH acknowledges it so the run can be posted (0970 no_cnss_number).
    await t.asUser({ ...owner, userId: c.userIds.rh }, (q) =>
      q('SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), run, salarie, JSON.stringify({ cnss_missing_ack: true })]));
    await runOp(exec, entry('payroll.run_compute'), 'rh', { runId: run });
    await runOp(exec, entry('payroll.run_check'), 'owner', { clientEventId: randomUUID(), runId: run });
    await runOp(exec, entry('payroll.run_post'), 'owner', { clientEventId: randomUUID(), runId: run });
    const slips = await t.asAdmin((q) => q<{ id: string; employee_id: string }>(
      'SELECT id::text AS id, employee_id::text AS employee_id FROM payslips WHERE run_id = $1', [run]));
    slipGerant = slips.find((s) => s.employee_id === gerant)!.id;
    slipSalarie = slips.find((s) => s.employee_id === salarie)!.id;
  }, 240_000);

  it('the gérant outside the CNSS: 200, one page, "N° CNSS : non assujetti (gérant)", NULL frozen; the employer CNSS stays', async () => {
    const res = await pdf('rh', slipGerant, { paidOn: '2026-03-31' });
    expect(res.statusCode, res.body).toBe(200);
    const bytes = Buffer.from(PayslipPdfAnswer.parse(res.json()).pdfBase64, 'base64');
    expect(pdfPages(bytes)).toBe(1);
    const p = pdfPieces(bytes);
    expect(p).toContain('N° CNSS : non assujetti (gérant)');
    expect(p).toContain("N° d'affiliation CNSS : 1122334");
    expect(await t.asAdmin((q) => q('SELECT employee_cnss FROM payslip_mentions WHERE payslip_id = $1', [slipGerant])))
      .toEqual([{ employee_cnss: null }]);
    // A re-print answers the same bytes.
    const again = PayslipPdfAnswer.parse((await pdf('rh', slipGerant)).json());
    expect(Buffer.from(again.pdfBase64, 'base64').equals(bytes)).toBe(true);
  });

  it('a salarié without a CNSS number (payslip with CNSS): still 409 payslip_incomplete employee_cnss, nothing frozen', async () => {
    const res = await pdf('rh', slipSalarie, { paidOn: '2026-03-31' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'payslip_incomplete', detail: 'employee_cnss' });
    expect(await t.asAdmin((q) => q('SELECT count(*)::int AS n FROM payslip_mentions WHERE payslip_id = $1', [slipSalarie])))
      .toEqual([{ n: 0 }]);
  });
});
