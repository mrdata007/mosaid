// CNSS e-BDS (1120) through the API: the ops are payroll ops (switch + AI wall, never a model tool, no PIN); the
// préétabli goes in through POST /v1/payroll/cnss/preetabli (raw bytes, 1 MiB: CNSS_PREETABLI_MAX_LINES lines fit; the
// import op is internal), the BDS file comes out of POST /v1/payroll/cnss/bds, read as the caller, written by planBds:
// latin1 bytes, 260 characters + LF per record, totals equal to the posted payslips; the family allowances handed back
// need an explicit tick; each file handed out is recorded in pay_declarations; refusals answer 409 cnss_bds_refused.
// Invented people only.
import { createHash, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_OPS, CNSS_INTERNAL_OPS, CNSS_OPS, CNSS_PREETABLI_MAX_BYTES, CNSS_PREETABLI_MAX_LINES, isPayrollOp, payrollCnssMonth, readBds,
} from '@erp/contract';
import { preetabliLines, preetabliText, type FixturePerson } from '../../contract/test/cnss-fixture.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { webCookies } from '../src/http.js';
import { DRAFT_TOOL_OPS, MCP_INTERNAL_OPS, READ_TOOL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { bdsBytes, registerCnssRoutes } from '../src/payroll/cnss-routes.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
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
const bytesOf = (text: string) => Buffer.from(text, 'latin1');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function upload(body: Buffer, o: { token?: string; month?: number; name?: string; event?: string } = {}) {
  const q = new URLSearchParams({ year: '2026', month: String(o.month ?? 11), event: o.event ?? randomUUID(), name: o.name ?? 'AFFEBDS_2468107_202611.txt' });
  return app.inject({
    method: 'POST', url: `/v1/payroll/cnss/preetabli?${q.toString()}`, payload: body,
    headers: { ...bearer(o.token ?? 'rh'), 'content-type': 'application/octet-stream' },
  });
}
const bds = (payload: object, token = 'rh') => app.inject({ method: 'POST', url: '/v1/payroll/cnss/bds', payload, headers: bearer(token) });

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
  // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
  await payrollNoEarlierPay(t, as(c, 'owner'), 2026);
  const [r] = await t.asUser(as(c, 'rh'), (q) => q<{ id: string }>('SELECT app.payroll_run_open_once($1, 2026, 11)::text AS id', [randomUUID()]));
  await t.asUser(as(c, 'rh'), (q) => q('SELECT app.payroll_run_compute($1)', [r!.id]));
  await t.asUser(as(c, 'owner'), (q) => q('SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), r!.id]));
  await t.asUser(as(c, 'owner'), (q) => q('SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), r!.id]));
  app.setErrorHandler((e, _req, reply) => {
    const status = (e as { statusCode?: number }).statusCode;
    if (status === 413) return reply.code(413).send({ code: 'too_large' });
    const mapped = mapDbError(e);
    return reply.code(mapped?.status ?? 500).send({ code: mapped?.code ?? 'internal', ...(mapped?.detail ? { detail: mapped.detail } : {}) });
  });
  registerCnssRoutes(app, { pool, sessions, now: () => now, cookies: webCookies(false), ipMax: 1000 });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app.close();
  await pool?.end();
  await t?.db.close();
});

describe('contract and registry', () => {
  it('payroll ops, never for the shop phone, never a model tool, no PIN; the import and the record are internal only', () => {
    const tools = new Set<string>([...Object.keys(TOOL_OPS), ...Object.values(TOOL_OPS).flat(), ...Object.keys(READ_TOOL_OPS),
      ...Object.values(READ_TOOL_OPS).flat(), ...Object.keys(DRAFT_TOOL_OPS), ...Object.values(DRAFT_TOOL_OPS).flat(),
      ...MCP_INTERNAL_OPS, ...VOICE_TOOLS].map(String));
    for (const op of [...CNSS_OPS, ...CNSS_INTERNAL_OPS]) {
      expect([op.name, isPayrollOp(op.name), op.shop, op.stepUp, tools.has(op.name)]).toEqual([op.name, true, false, false, false]);
    }
    expect(ALL_OPS).toContain(CNSS_OPS[0]);
    expect(REGISTRY.get('payroll.cnss_month')!.guard).toEqual({ permission: 'payroll.view' });
    expect(REGISTRY.has('payroll.cnss_preetabli_import')).toBe(false);
    expect(REGISTRY.has('payroll.cnss_bds_record')).toBe(false);
    expect(INTERNAL_REGISTRY.get('payroll.cnss_preetabli_import')!.guard).toEqual({ permission: 'payroll.prepare' });
    expect(INTERNAL_REGISTRY.get('payroll.cnss_bds_record')!.guard).toEqual({ permission: 'payroll.view' });
  });
});

describe('the upload route', () => {
  it('rights: admin 403, an AI channel never (executor), no session 401, bad query 400, not a préétabli 400', async () => {
    expect((await upload(bytesOf(preetabliText()), { token: 'admin' })).json()).toEqual({ code: 'forbidden_role' });
    expect(await err(runOp({ ...exec, aiChannel: true }, INTERNAL_REGISTRY.get('payroll.cnss_preetabli_import')!, 'rh', {
      clientEventId: randomUUID(), year: 2026, month: 11, fileName: 'x.txt', fileSha256: 'a'.repeat(64), lines: preetabliLines(),
    }))).toEqual({ status: 403, code: 'forbidden_role' });
    const noSession = await app.inject({ method: 'POST', url: `/v1/payroll/cnss/preetabli?year=2026&month=11&event=${randomUUID()}&name=x`,
      payload: bytesOf(preetabliText()), headers: { 'content-type': 'application/octet-stream' } });
    expect(noSession.statusCode).toBe(401);
    expect((await upload(bytesOf(preetabliText()), { event: 'nope' })).statusCode).toBe(400);
    expect([(await upload(bytesOf('bonjour'))).statusCode, (await upload(bytesOf('bonjour'))).json()]).toEqual([400, { code: 'cnss_preetabli_invalid' }]);
  });

  it('named refusals from the database: another month, another affiliate, the company without a number', async () => {
    expect((await upload(bytesOf(preetabliText()), { month: 10 })).json()).toEqual({ code: 'cnss_preetabli_other_month' });
    expect((await upload(bytesOf(preetabliText({ affiliate: '1234567' })))).json()).toEqual({ code: 'cnss_preetabli_other_affiliate' });
    expect((await upload(bytesOf(preetabliText()), { token: 'otherOwner' })).json()).toEqual({ code: 'cnss_company_number_missing' });
  });

  it('the stored sha256 is the one of the original bytes (a UTF-8 BOM and CRLF included); the BOM is dropped before reading', async () => {
    const body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytesOf(preetabliText({ eol: '\r\n' }))]);
    const res = await upload(body);
    expect(res.statusCode, res.body).toBe(200);
    const id = (res.json() as { data: { id: string } }).data.id;
    expect(await t.asAdmin((q) => q('SELECT sha256, persons FROM cnss_preetablis WHERE id = $1', [id]))).toEqual([{ sha256: sha(body), persons: 2 }]);
  });

  it('at the limit: 3 000 lines (2 997 people, about 783 KB) go in; more than 1 MiB answers 413', async () => {
    const people: FixturePerson[] = Array.from({ length: CNSS_PREETABLI_MAX_LINES - 3 }, (_, i) => ({
      number: String(100_000_001 + i), name: `PERSONNE FICTIVE ${i + 1}`, children: 0, afToPay: 0, afToDeduct: 0 }));
    const body = bytesOf(preetabliText({ people }));
    expect(body.length).toBeGreaterThan(64 * 1024);
    expect(body.length).toBeLessThanOrEqual(CNSS_PREETABLI_MAX_BYTES);
    const res = await upload(body, { name: 'AFFEBDS_2468107_202611_grand.txt' });
    expect(res.statusCode, res.body).toBe(200);
    const id = (res.json() as { data: { id: string } }).data.id;
    expect(await t.asAdmin((q) => q('SELECT persons FROM cnss_preetablis WHERE id = $1', [id]))).toEqual([{ persons: 2997 }]);
    const big = await upload(Buffer.alloc(CNSS_PREETABLI_MAX_BYTES + 1, 0x20));
    expect([big.statusCode, big.json()]).toEqual([413, { code: 'too_large' }]);
    // The month goes back to the two-person préétabli for the BDS tests below.
    expect((await upload(bytesOf(preetabliText()))).statusCode).toBe(200);
  }, 120_000);
});

describe('the month read', () => {
  it('as the op answers it; never under an AI channel', async () => {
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
  it('family allowances handed back (300,00 DH here) need the tick: without it 409, nothing recorded', async () => {
    expect([(await bds({ year: 2026, month: 11 })).statusCode, (await bds({ year: 2026, month: 11, afConfirmed: false })).json()])
      .toEqual([409, { code: 'cnss_bds_refused' }]);
    expect(await t.asAdmin((q) => q('SELECT count(*)::int AS n FROM pay_declarations'))).toEqual([{ n: 0 }]);
  });

  it('with the tick: latin1, 8 records of 260 + LF, totals = posted payslips, recorded with the sha256 of the bytes, not cached', async () => {
    const res = await bds({ year: 2026, month: 11, afConfirmed: true });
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
    expect(await t.asAdmin((q) => q(`SELECT kind, year, month, file_name, sha256, bytes, created_by::text AS by, preetabli_id::text AS pre
                                        FROM pay_declarations`))).toEqual([{ kind: 'cnss_bds', year: 2026, month: 11,
      file_name: 'DS_2468107_202611.txt', sha256: sha(bytes), bytes: 2088, by: c.userIds.rh, pre: m.preetabli!.id }]);
  });

  it('the file name follows the AFFEBDS name\'s period order (MMAAAA)', async () => {
    expect((await upload(bytesOf(preetabliText()), { name: 'AFFEBDS_2468107_112026.txt' })).statusCode).toBe(200);
    const res = await bds({ year: 2026, month: 11, afConfirmed: true });
    expect(res.headers['content-disposition']).toBe('attachment; filename="DS_2468107_112026.txt"');
  });

  it('refusals: nothing posted and no préétabli, another company with no number: 409 cnss_bds_refused', async () => {
    expect([(await bds({ year: 2026, month: 10, afConfirmed: true })).statusCode, (await bds({ year: 2026, month: 10 })).json()])
      .toEqual([409, { code: 'cnss_bds_refused' }]);
    expect((await bds({ year: 2026, month: 11, afConfirmed: true }, 'otherOwner')).json()).toEqual({ code: 'cnss_bds_refused' });
  });

  it('rights from the op: admin 403, no session 401, bad body 400', async () => {
    expect((await bds({ year: 2026, month: 11, afConfirmed: true }, 'admin')).json()).toEqual({ code: 'forbidden_role' });
    expect((await app.inject({ method: 'POST', url: '/v1/payroll/cnss/bds', payload: { year: 2026, month: 11 } })).statusCode).toBe(401);
    expect((await bds({ year: 2026, month: 13 })).statusCode).toBe(400);
    expect((await bds({ year: 2026, month: 11, afConfirmed: 'oui' })).statusCode).toBe(400);
  });

  it('one byte per character on the way out', () => {
    expect([...bdsBytes('AÉ\n')]).toEqual([0x41, 0xc9, 0x0a]);
  });
});
