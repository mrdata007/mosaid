// CNSS e-BDS (1120) through the API: both ops are payroll ops (switch + AI wall, never a model tool, no PIN); the
// préétabli goes in through the import op (contract input schema), the BDS file comes out of POST /v1/payroll/cnss/bds,
// read as the caller, written by planBds: latin1 bytes, 260 characters + LF per record, totals equal to the posted
// payslips; refusals answer 409 cnss_bds_refused. Invented people only.
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_OPS, CNSS_OPS, isPayrollOp, payrollCnssMonth, payrollCnssPreetabliImport, readBds } from '@erp/contract';
import { preetabliLines } from '../../contract/test/cnss-fixture.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { webCookies } from '../src/http.js';
import { DRAFT_TOOL_OPS, MCP_INTERNAL_OPS, READ_TOOL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { bdsBytes, registerCnssRoutes } from '../src/payroll/cnss-routes.js';
import { REGISTRY } from '../src/registry/index.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { bearer, fakeSessions, poolFor } from './helpers.js';

const now = new Date('2026-12-02T10:00:00Z');
let t: TestDb;
let c: SeededCompany;
let other: SeededCompany;
let pool: DbPool;
let exec: ExecDeps;
const app = Fastify();
const entry = (name: string) => REGISTRY.get(name)!;
const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => mapDbError(e));
const importInput = (o: { lines?: string[]; month?: number } = {}) => payrollCnssPreetabliImport.input.parse({
  clientEventId: randomUUID(), year: 2026, month: o.month ?? 11, fileName: 'AFFEBDS_2468107_202611.txt', lines: o.lines ?? preetabliLines(),
});

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Essai API CNSS');
  other = await seedCompany(t, 'Autre société CNSS');
  pool = poolFor(t, 2);
  const ctx = (co: SeededCompany, role: 'owner' | 'rh' | 'admin' | 'finance') => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId });
  const stale = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const sessions = fakeSessions({
    owner: { ...ctx(c, 'owner'), pinVerifiedAt: stale },
    rh: { ...ctx(c, 'rh'), pinVerifiedAt: stale },
    admin: { ...ctx(c, 'admin'), pinVerifiedAt: stale },
    otherOwner: { ...ctx(other, 'owner'), pinVerifiedAt: stale },
  });
  exec = { pool, now: () => now, sessions };
  const as = (co: SeededCompany, role: 'owner' | 'rh') => ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
  await t.asAdmin((q) => q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                              FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`));
  for (const co of [c, other]) await t.asUser(as(co, 'owner'), (q) => q('SELECT app.set_payroll_enabled(true)'));
  await t.asAdmin((q) => q(`INSERT INTO company_legal_details (company_id, cnss_number) VALUES ($1, '2468107')
                             ON CONFLICT (company_id) DO UPDATE SET cnss_number = excluded.cnss_number`, [c.companyId]));
  for (const [name, cnss, monthly] of [['Zakaria Alami fictif', '123456785', 450_000], ['Fatima Bennani fictive', '150077249', 800_000]] as const) {
    const [row] = await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
       VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, 'immatricule', '2020-01-01') RETURNING id::text AS id`, [c.companyId, name, cnss]));
    await t.asUser(as(c, 'rh'), (q) => q('SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [randomUUID(), row!.id, '2026-01-01', 'mois', monthly, 'manual', null, false, 'cdi']));
    await t.asUser(as(c, 'rh'), (q) => q('SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)',
      [randomUUID(), row!.id, '2026-01-01', 0, 'marie', null, 'virement']));
  }
  const [r] = await t.asUser(as(c, 'rh'), (q) => q<{ id: string }>('SELECT app.payroll_run_open_once($1, 2026, 11)::text AS id', [randomUUID()]));
  await t.asUser(as(c, 'rh'), (q) => q('SELECT app.payroll_run_compute($1)', [r!.id]));
  await t.asUser(as(c, 'owner'), (q) => q('SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), r!.id]));
  await t.asUser(as(c, 'owner'), (q) => q('SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), r!.id]));
  app.setErrorHandler((e, _req, reply) => {
    const mapped = mapDbError(e);
    return reply.code(mapped?.status ?? 500).send({ code: mapped?.code ?? 'internal', ...(mapped?.detail ? { detail: mapped.detail } : {}) });
  });
  registerCnssRoutes(app, { pool, sessions, now: () => now, cookies: webCookies(false), ipMax: 100 });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app.close();
  await pool?.end();
  await t?.db.close();
});

describe('contract and registry', () => {
  it('two payroll ops, registered, never for the shop phone, never a model tool, no PIN', () => {
    const tools = new Set<string>([...Object.keys(TOOL_OPS), ...Object.values(TOOL_OPS).flat(), ...Object.keys(READ_TOOL_OPS),
      ...Object.values(READ_TOOL_OPS).flat(), ...Object.keys(DRAFT_TOOL_OPS), ...Object.values(DRAFT_TOOL_OPS).flat(),
      ...MCP_INTERNAL_OPS, ...VOICE_TOOLS].map(String));
    for (const op of CNSS_OPS) {
      expect(ALL_OPS).toContain(op);
      expect([op.name, isPayrollOp(op.name), op.shop, op.stepUp, tools.has(op.name)]).toEqual([op.name, true, false, false, false]);
      expect(REGISTRY.get(op.name)?.op).toBe(op);
    }
    expect(REGISTRY.get('payroll.cnss_preetabli_import')!.guard).toEqual({ permission: 'payroll.prepare' });
    expect(REGISTRY.get('payroll.cnss_month')!.guard).toEqual({ permission: 'payroll.view' });
  });

  it('the import input: 260 characters per line, at least A00 + A01 + A03', () => {
    expect(payrollCnssPreetabliImport.input.safeParse({ ...importInput(), lines: preetabliLines().map((l) => l.trimEnd()) }).success).toBe(false);
    expect(payrollCnssPreetabliImport.input.safeParse({ ...importInput(), lines: preetabliLines().slice(0, 2) }).success).toBe(false);
  });
});

describe('through the executor', () => {
  it('the import: rh may, admin may not, an AI channel never; named refusals (409 / 400 with the line)', async () => {
    expect(await err(runOp(exec, entry('payroll.cnss_preetabli_import'), 'admin', importInput()))).toEqual({ status: 403, code: 'forbidden_role' });
    expect(await err(runOp({ ...exec, aiChannel: true }, entry('payroll.cnss_preetabli_import'), 'rh', importInput())))
      .toEqual({ status: 403, code: 'forbidden_role' });
    expect(await err(runOp(exec, entry('payroll.cnss_preetabli_import'), 'rh', importInput({ month: 10 }))))
      .toEqual({ status: 409, code: 'cnss_preetabli_other_month' });
    expect(await err(runOp(exec, entry('payroll.cnss_preetabli_import'), 'rh', importInput({ lines: preetabliLines({ affiliate: '1234567' }) }))))
      .toEqual({ status: 409, code: 'cnss_preetabli_other_affiliate' });
    expect(await err(runOp(exec, entry('payroll.cnss_preetabli_import'), 'rh', importInput({ lines: preetabliLines({ badRecap: true }) }))))
      .toEqual({ status: 400, code: 'cnss_preetabli_invalid', detail: 'line 5' });
    expect(await err(runOp(exec, entry('payroll.cnss_preetabli_import'), 'otherOwner', importInput())))
      .toEqual({ status: 409, code: 'cnss_company_number_missing' });
    expect(await runOp(exec, entry('payroll.cnss_preetabli_import'), 'rh', importInput())).toEqual({ id: expect.any(String) });
  });

  it('the month read, as the op answers it', async () => {
    const m = payrollCnssMonth.output.parse(await runOp(exec, entry('payroll.cnss_month'), 'rh', { year: 2026, month: 11 }));
    expect(m).toMatchObject({ companyAffiliate: '2468107', postedRuns: 1, openRuns: 0, ceilingCentimes: 600_000 });
    expect(m.preetabli).toMatchObject({ transferId: '20261115000001', dueDate: '20261210', lines: preetabliLines() });
    expect(m.people.map((p) => p.cnssNumber).sort()).toEqual(['123456785', '150077249']);
    expect(m.posted.payslips).toBe(2);
    expect(await err(runOp({ ...exec, aiChannel: true }, entry('payroll.cnss_month'), 'owner', { year: 2026, month: 11 })))
      .toEqual({ status: 403, code: 'forbidden_role' });
  });
});

describe('the BDS route', () => {
  const post = (payload: object, token = 'rh') => app.inject({ method: 'POST', url: '/v1/payroll/cnss/bds', payload, headers: bearer(token) });

  it('streams the file: latin1, 8 records of 260 + LF, totals = posted payslips, not stored, not cached', async () => {
    const res = await post({ year: 2026, month: 11 });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toBe('text/plain; charset=iso-8859-1');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-disposition']).toBe('attachment; filename="DS_2468107_202611.txt"');
    const bytes = res.rawPayload;
    expect(bytes).toHaveLength(8 * 261);
    const content = bytes.toString('latin1');
    expect(content.split('\n').slice(0, -1).map((l) => [l.slice(0, 3), l.length])).toEqual(
      ['B00', 'B01', 'B02', 'B02', 'B03', 'B04', 'B05', 'B06'].map((x) => [x, 260]));
    const m = payrollCnssMonth.output.parse(await runOp(exec, entry('payroll.cnss_month'), 'rh', { year: 2026, month: 11 }));
    expect(readBds(content)).toEqual({ ok: true, totals: { b02: 2, b04: 0, days: m.posted.days, realCentimes: m.posted.realCentimes,
      cappedCentimes: m.posted.cappedCentimes, afReverseCentimes: 30_000 } });
    expect(m.posted.realCentimes).toBe(1_250_000);
    expect(m.posted.cappedCentimes).toBe(1_050_000);
  });

  it('refusals: a month with nothing posted and no préétabli, another company with no number: 409 cnss_bds_refused', async () => {
    expect([(await post({ year: 2026, month: 10 })).statusCode, (await post({ year: 2026, month: 10 })).json()]).toEqual([409, { code: 'cnss_bds_refused' }]);
    expect((await post({ year: 2026, month: 11 }, 'otherOwner')).json()).toEqual({ code: 'cnss_bds_refused' });
  });

  it('rights from the op: admin 403, no session 401, bad body 400', async () => {
    expect((await post({ year: 2026, month: 11 }, 'admin')).json()).toEqual({ code: 'forbidden_role' });
    expect((await app.inject({ method: 'POST', url: '/v1/payroll/cnss/bds', payload: { year: 2026, month: 11 } })).statusCode).toBe(401);
    expect((await post({ year: 2026, month: 13 })).statusCode).toBe(400);
  });

  it('one byte per character on the way out', () => {
    expect([...bdsBytes('AÉ\n')]).toEqual([0x41, 0xc9, 0x0a]);
  });
});
