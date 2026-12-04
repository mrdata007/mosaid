// Release-bar API flow tests: PAYROLL
// Covers workflow catalogue rows for:
//   - Payroll run lifecycle (open, fill variables/overtime, compute, check, switch & role walls)
//   - Payroll post & owner reversal (PIN step-up, PAIE/BP numbering, payslip freeze & void)
//   - Payslip PDF (POST /v1/payroll/payslips/:id/pdf, Moroccan mentions freeze, byte-identical reprint)
//   - CNSS e-BDS file (préétabli upload, monthly rollup, AF confirmation guard, 260-char latin1 BDS)
//   - 9421 (DTS) file (declarant, employee identities, IR remittance, schema-valid ZIP/XML export)
//   - Occasional workers (30 % withholding, sealed RIB, PIN confirm, FR/AR voucher PDF, yearly CSV/PDF, reverse)
// Synthetic Moroccan test values only.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DtsYear,
  PayslipPdfAnswer,
  payrollCnssMonth,
  payrollPayslipsList,
  payrollRunGet,
  readBds,
} from '@erp/contract';
import { preetabliText } from '../../contract/test/cnss-fixture.js';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { dh, validateDtsStructure } from '../src/payroll/dts-xml.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { pdfPages, pdfPieces } from './pdf-text.js';

const now = new Date('2026-12-02T10:00:00Z');
const masterKey = { id: 'test-release-payroll', key: Buffer.alloc(32, 9) };

let t: TestDb;
let c: SeededCompany;
let other: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let emp1 = '';
let emp2 = '';
let febRunId = '';
let novRunId = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const entry = contexts.get(token);
  if (!entry) return null;
  return {
    ...entry.ctx,
    pinVerifiedAt: new Date(now.getTime() - (entry.fresh ? 60_000 : 2 * 60 * 60 * 1000)),
  };
};
const tok = (co: SeededCompany, role: Role, fresh = true): string => {
  const key = `${co.companyId}.${role}.${fresh}`;
  contexts.set(key, {
    ctx: { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false },
    fresh,
  });
  return key;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string; detail?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

function unzipOne(buf: Buffer): { name: string; data: string } {
  expect(buf.readUInt32LE(0)).toBe(0x04034b50);
  const size = buf.readUInt32LE(18);
  const nameLength = buf.readUInt16LE(26);
  const name = buf.subarray(30, 30 + nameLength).toString('utf8');
  const content = inflateRawSync(buf.subarray(30 + nameLength, 30 + nameLength + size)).toString('utf8');
  expect(buf.readUInt16LE(buf.length - 22 + 8)).toBe(1);
  return { name, data: content };
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedCompany(t, 'Atelier Paie Fictif SARL');
  other = await seedCompany(t, 'Autre Société Paie Fictive');
  pool = poolFor(t, 2);
  dir = mkdtempSync(join(tmpdir(), 'erp-rel-payroll-'));
  app = buildServer({
    db: pool,
    config: testConfig({ filesDir: dir, filesMasterKey: masterKey }),
    sessions: mirrorSessions(sessions),
    now: () => now,
  });
  await app.ready();

  // Verify 2026 statutory payroll parameters (synthetic accountant sign-off)
  await t.asAdmin((q) =>
    q(
      `SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
         FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`,
    ),
  );
  // Seed company legal details (without tax_id yet so DTS incomplete check fires before completion)
  await t.asAdmin((q) =>
    q(
      `INSERT INTO company_legal_details (company_id, legal_name, address, city, cnss_number)
       VALUES ($1, 'Atelier Paie Fictif SARL', '12 rue Fictive', 'Casablanca', '2468107')
       ON CONFLICT (company_id) DO UPDATE
       SET legal_name = excluded.legal_name, address = excluded.address, city = excluded.city, cnss_number = excluded.cnss_number`,
      [c.companyId],
    ),
  );
  // Seed two synthetic permanent employees matching CNSS préétabli fixture numbers
  const rows: string[] = [];
  for (const [name, cnss, cin, trade, monthly] of [
    ['Zakaria Alami fictif', '123456785', 'ZT111201', 'Menuisier', 450_000],
    ['Fatima Bennani fictive', '150077249', 'ZT111202', 'Chef atelier', 800_000],
  ] as const) {
    const [row] = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, trade, id_number)
         VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', $3, 'immatricule', '2019-01-01', $4, $5) RETURNING id::text AS id`,
        [c.companyId, name, cnss, trade, cin],
      ),
    );
    rows.push(row!.id);
    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, async (q) => {
      await q('SELECT app.set_payroll_enabled(true)');
      await q(`SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', $3, 'manual', '2019-01-01', false, 'cdi')`, [
        randomUUID(),
        row!.id,
        monthly,
      ]);
      await q(`SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 1, 'marie', '7 rue Fictive, Casablanca', 'virement')`, [
        randomUUID(),
        row!.id,
      ]);
    });
  }
  [emp1, emp2] = [rows[0]!, rows[1]!];
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('release-payroll: core monthly payroll, PDFs, statutory exports & occasional workers', () => {
  it('payroll run: open, fill variables & overtime, compute, check, and enforce switch & role walls', async () => {
    const owner = tok(c, 'owner', false);
    const rh = tok(c, 'rh', false);

    // Company switch off blocks every payroll op, even for owner
    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, (q) => q('SELECT app.set_payroll_enabled(false)'));
    expect(await op('payroll.runs_list', owner)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    await t.asUser({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, (q) => q('SELECT app.set_payroll_enabled(true)'));

    // Non-payroll roles are refused
    expect(await op('payroll.run_open', tok(c, 'admin'), { clientEventId: randomUUID(), year: 2026, month: 2 })).toMatchObject({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await op('payroll.runs_list', tok(c, 'finance'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    // 1178 guard (#305): this fixture's payroll starts in February and its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, { companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId }, 2026);

    // RH opens, fills variables + overtime, and computes without PIN
    febRunId = (await data<{ id: string }>('payroll.run_open', rh, { clientEventId: randomUUID(), year: 2026, month: 2 })).id;
    await data('payroll.run_fill', rh, {
      clientEventId: randomUUID(),
      runId: febRunId,
      employeeId: emp1,
      typed: {
        absenceDays: 1,
        variables: [{ rubric: 'prime_imposable', amountCentimes: 30_000 }],
        overtimeMinutes: { restDay: 60 },
        partialMonthAck: true,
      },
    });
    const computed = await data<{ included: number; excluded: number; blocking: number }>('payroll.run_compute', rh, { runId: febRunId });
    expect(computed).toEqual({ included: 2, excluded: 0, blocking: 0 });

    const run = payrollRunGet.output.parse(await data('payroll.run_get', rh, { runId: febRunId }));
    expect(run).toMatchObject({ year: 2026, month: 2, status: 'brouillon', fresh: true });
    const p1 = run.people.find((p) => p.employeeId === emp1)!;
    expect(p1.lines.map((l) => l.rubric)).toEqual(expect.arrayContaining(['base', 'absence', 'hs_rest_day', 'anciennete', 'prime_imposable', 'cnss', 'amo', 'ir']));
    // The net rounding line (arrondi_net) is a gain-kind line but is not gross pay: it rounds the net to pay.
    expect(p1.totals!.gross_centimes).toBe(
      p1.lines.filter((l) => l.kind === 'gain' && l.rubric !== 'arrondi_net').reduce((s, l) => s + l.gainCentimes, 0),
    );
    expect(p1.totals!.net_rounding_centimes).toBe(p1.lines.find((l) => l.rubric === 'arrondi_net')?.gainCentimes ?? 0);
    expect(p1.totals!.net_to_pay_centimes).toBe((p1.totals!.net_centimes as number) + (p1.totals!.net_rounding_centimes as number));

    // Owner checks the run (no PIN required)
    await data('payroll.run_check', owner, { clientEventId: randomUUID(), runId: febRunId });
    expect(payrollRunGet.output.parse(await data('payroll.run_get', rh, { runId: febRunId })).status).toBe('verifie');
  });

  it('payroll post & reverse: PIN-gated posting issues PAIE/BP numbers and owner reversal voids run', async () => {
    const ownerFresh = tok(c, 'owner', true);
    const ownerStale = tok(c, 'owner', false);
    const rhFresh = tok(c, 'rh', true);

    // Post requires fresh PIN and payroll.post
    expect(await op('payroll.run_post', ownerStale, { clientEventId: randomUUID(), runId: febRunId })).toMatchObject({
      status: 401,
      body: { code: 'pin_required' },
    });
    expect(await op('payroll.run_post', tok(c, 'admin'), { clientEventId: randomUUID(), runId: febRunId })).toMatchObject({
      status: 403,
      body: { code: 'forbidden_role' },
    });

    await data('payroll.run_post', ownerFresh, { clientEventId: randomUUID(), runId: febRunId });
    const posted = payrollRunGet.output.parse(await data('payroll.run_get', rhFresh, { runId: febRunId }));
    expect(posted).toMatchObject({ status: 'valide', number: 'PAIE-2026-0001', postedBy: c.userIds.owner, reversedAt: null });

    const slips = payrollPayslipsList.output.parse(await data('payroll.payslips_list', rhFresh, { runId: febRunId }));
    expect(slips).toHaveLength(2);
    expect(slips.map((s) => s.status)).toEqual(['valide', 'valide']);
    expect(slips[0]!.number).toMatch(/^BP-2026-\d{4}$/);

    // Reversal requires owner + fresh PIN + reason
    const revInput = { clientEventId: randomUUID(), runId: febRunId, reason: 'Correction test fictif' };
    expect(await op('payroll.run_reverse', rhFresh, revInput)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('payroll.run_reverse', ownerStale, revInput)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    await data('payroll.run_reverse', ownerFresh, revInput);

    expect(payrollRunGet.output.parse(await data('payroll.run_get', rhFresh, { runId: febRunId }))).toMatchObject({
      status: 'annule',
      reversedBy: c.userIds.owner,
      reverseReason: 'Correction test fictif',
    });
    expect(payrollPayslipsList.output.parse(await data('payroll.payslips_list', rhFresh, { runId: febRunId })).every((s) => s.status === 'annule')).toBe(true);
  });

  it('payslip PDF: POST /v1/payroll/payslips/:id/pdf freezes Moroccan mentions, returns identical reprint, and enforces payroll.view', async () => {
    const rhStale = tok(c, 'rh', false);
    const ownerFresh = tok(c, 'owner', true);

    // Open, compute, check & post November 2026 run (used for payslip PDF, CNSS e-BDS, and 9421 DTS)
    novRunId = (await data<{ id: string }>('payroll.run_open', rhStale, { clientEventId: randomUUID(), year: 2026, month: 11 })).id;
    await data('payroll.run_compute', rhStale, { runId: novRunId });
    await data('payroll.run_check', ownerFresh, { clientEventId: randomUUID(), runId: novRunId });
    await data('payroll.run_post', ownerFresh, { clientEventId: randomUUID(), runId: novRunId });

    const slips = payrollPayslipsList.output.parse(await data('payroll.payslips_list', rhStale, { runId: novRunId }));
    const slip1 = slips.find((s) => s.employeeId === emp1)!;

    const pdfReq = (token: string, id: string, payload: object = {}) =>
      app.inject({ method: 'POST', url: `/v1/payroll/payslips/${id}/pdf`, headers: bearer(token), payload });

    // Role wall: admin gets 403
    expect((await pdfReq(tok(c, 'admin'), slip1.id, { paidOn: '2026-11-30' })).statusCode).toBe(403);
    // First print without paidOn -> 409 payslip_incomplete
    const missingRes = await pdfReq(rhStale, slip1.id);
    expect(missingRes.statusCode).toBe(409);
    expect(missingRes.json()).toMatchObject({ code: 'payslip_incomplete', detail: 'paid_on' });

    const filesBefore = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE company_id = $1', [c.companyId])))[0]!.n;
    const res = await pdfReq(rhStale, slip1.id, { paidOn: '2026-11-30' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = PayslipPdfAnswer.parse(res.json());
    const bytes = Buffer.from(body.pdfBase64, 'base64');
    expect(bytes.length).toBe(body.bytes);
    expect(pdfPages(bytes)).toBe(1);
    const pieces = pdfPieces(bytes);
    for (const expectedText of ['Atelier Paie Fictif SARL', "N° d'affiliation CNSS : 2468107", 'Zakaria Alami fictif', 'N° CNSS : 123456785', 'Emploi / catégorie : Menuisier']) {
      expect(pieces, expectedText).toContain(expectedText);
    }
    const filesAfter = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM files WHERE company_id = $1', [c.companyId])))[0]!.n;
    expect(filesAfter).toBe(filesBefore);

    // Reprint stays byte-identical even after employee card changes
    await t.asAdmin((q) => q(`UPDATE employees SET trade = 'Autre poste fictif' WHERE id = $1`, [emp1]));
    const reprint = PayslipPdfAnswer.parse((await pdfReq(ownerFresh, slip1.id, { paidOn: '2026-12-01' })).json());
    expect(reprint.pdfBase64).toBe(body.pdfBase64);
    await t.asAdmin((q) => q(`UPDATE employees SET trade = 'Menuisier' WHERE id = $1`, [emp1]));
  });

  it('CNSS e-BDS file: upload préétabli, inspect monthly rollup, require AF tick, and emit 260-char latin1 BDS file', async () => {
    const rhStale = tok(c, 'rh', false);
    const body = Buffer.from(preetabliText(), 'latin1');

    // Role wall: admin gets 403 on upload and export
    const qBad = new URLSearchParams({ year: '2026', month: '11', event: randomUUID(), name: 'AFFEBDS_2468107_202611.txt' });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/v1/payroll/cnss/preetabli?${qBad.toString()}`,
          payload: body,
          headers: { ...bearer(tok(c, 'admin')), 'content-type': 'application/octet-stream' },
        })
      ).statusCode,
    ).toBe(403);

    // RH uploads préétabli
    const q = new URLSearchParams({ year: '2026', month: '11', event: randomUUID(), name: 'AFFEBDS_2468107_202611.txt' });
    const up = await app.inject({
      method: 'POST',
      url: `/v1/payroll/cnss/preetabli?${q.toString()}`,
      payload: body,
      headers: { ...bearer(rhStale), 'content-type': 'application/octet-stream' },
    });
    expect(up.statusCode, up.body).toBe(200);

    // Monthly rollup matches posted payslips and imported préétabli
    const month = payrollCnssMonth.output.parse(await data('payroll.cnss_month', rhStale, { year: 2026, month: 11 }));
    expect(month).toMatchObject({ companyAffiliate: '2468107', postedRuns: 1, openRuns: 0, ceilingCentimes: 600_000 });
    expect(month.posted.payslips).toBe(2);
    expect(month.people.map((p) => p.cnssNumber).sort()).toEqual(['123456785', '150077249']);

    // AF confirmation required when préétabli has family allowances to pay back (300 DH)
    const refused = await app.inject({
      method: 'POST',
      url: '/v1/payroll/cnss/bds',
      payload: { year: 2026, month: 11, afConfirmed: false },
      headers: bearer(rhStale),
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ code: 'cnss_bds_refused' });

    // With afConfirmed: true -> 260-char latin1 BDS file matching posted totals
    const res = await app.inject({
      method: 'POST',
      url: '/v1/payroll/cnss/bds',
      payload: { year: 2026, month: 11, afConfirmed: true },
      headers: bearer(rhStale),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toBe('text/plain; charset=iso-8859-1');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['content-disposition']).toBe('attachment; filename="DS_2468107_202611.txt"');

    const content = res.rawPayload.toString('latin1');
    expect(content.split('\n').slice(0, -1).every((line) => line.length === 260)).toBe(true);
    expect(readBds(content)).toEqual({
      ok: true,
      totals: {
        b02: 2,
        b04: 0,
        days: month.posted.days,
        realCentimes: month.posted.realCentimes,
        cappedCentimes: month.posted.cappedCentimes,
        afReverseCentimes: 30_000,
      },
    });

    const sha256 = createHash('sha256').update(res.rawPayload).digest('hex');
    const decl = await t.asAdmin((qry) =>
      qry<{ kind: string; file_name: string; sha256: string }>(`SELECT kind, file_name, sha256 FROM pay_declarations WHERE company_id = $1`, [c.companyId]),
    );
    expect(decl).toEqual([{ kind: 'cnss_bds', file_name: 'DS_2468107_202611.txt', sha256 }]);
  });

  it('9421 (DTS) file: fill declarant, employee identities, and IR remittance, then export schema-valid ZIP & XML', async () => {
    const rhStale = tok(c, 'rh', false);
    const fileReq = (token: string, payload: object) =>
      app.inject({ method: 'POST', url: '/v1/payroll/dts/file', headers: bearer(token), payload });

    // Role wall: admin gets 403
    expect((await fileReq(tok(c, 'admin'), { year: 2026 })).statusCode).toBe(403);
    // Incomplete declarant/identities -> 409 dts_incomplete
    const incomplete = await fileReq(rhStale, { year: 2026 });
    expect(incomplete.statusCode).toBe(409);
    expect(incomplete.json()).toEqual({ code: 'dts_incomplete' });

    // Fill company tax_id, declarant commune, employee identities, and IR remittance
    await t.asAdmin((q) => q(`UPDATE company_legal_details SET tax_id = '50505050' WHERE company_id = $1`, [c.companyId]));
    const communes = await data<{ code: string; label: string }[]>('payroll.dts_communes', rhStale);
    const casa = communes.find((x) => x.label.startsWith('CASABLANCA')) ?? communes[0]!;
    await data('payroll.dts_declarant_set', rhStale, {
      clientEventId: randomUUID(),
      communeCode: casa.code,
      fax: null,
      ownerLastName: 'GERANT',
      ownerFirstName: 'FICTIF',
      ownerIdDocType: 'cin',
      ownerIdNumber: 'ZT999000',
    });
    await data('payroll.dts_identity_set', rhStale, {
      clientEventId: randomUUID(),
      employeeId: emp1,
      lastName: 'ALAMI',
      firstName: 'ZAKARIA',
      idDocType: 'cin',
      taxId: null,
      pprNumber: null,
      employeeNumber: '0001',
    });
    await data('payroll.dts_identity_set', rhStale, {
      clientEventId: randomUUID(),
      employeeId: emp2,
      lastName: 'BENNANI',
      firstName: 'FATIMA',
      idDocType: 'cin',
      taxId: null,
      pprNumber: null,
      employeeNumber: '0002',
    });

    const due = await data<{ months: { month: number; withheldCentimes: number }[] }>('payroll.ir_remittances', rhStale, { year: 2026 });
    const novIr = due.months.find((m) => m.month === 11)!.withheldCentimes;
    expect(novIr).toBeGreaterThan(0);
    await data('payroll.ir_remittance_add', rhStale, {
      clientEventId: randomUUID(),
      year: 2026,
      month: 11,
      paidOn: '2026-12-01',
      principalCentimes: novIr,
      penaltyCentimes: 0,
      majorationCentimes: 0,
      means: 'SIR',
      reference: 'REF-9421-FICTIVE',
      receiptNumber: null,
    });

    const yearSummary = DtsYear.parse(await data('payroll.dts_year', rhStale, { year: 2026 }));
    expect(yearSummary.missing).toEqual([]);

    // Export ZIP and verify XML structure + exact posted payslip totals
    const zipRes = await fileReq(rhStale, { year: 2026, format: 'zip' });
    expect(zipRes.statusCode, zipRes.body).toBe(200);
    expect(zipRes.headers['content-type']).toBe('application/zip');
    expect(zipRes.headers['cache-control']).toBe('private, no-store');
    expect(zipRes.headers['content-disposition']).toBe('attachment; filename="TraitementEtSalaire_50505050_2026.zip"');

    const { name, data: xml } = unzipOne(zipRes.rawPayload);
    expect(name).toBe('TraitementEtSalaire_50505050_2026.xml');
    expect(await validateDtsStructure(xml)).toEqual({ valid: true, errors: [] });

    const [totals] = await t.asAdmin((q) =>
      q<{ gross: string; ir: string; net: string }>(
        `SELECT sum(gross_centimes)::text AS gross, sum(ir_centimes)::text AS ir, sum(net_taxable_centimes)::text AS net
           FROM payslips WHERE company_id = $1 AND status = 'valide'`,
        [c.companyId],
      ),
    );
    expect(xml).toContain(`<montantPermanent>${dh(Number(totals!.gross))}</montantPermanent>`);
    expect(xml).toContain(`<totalMtIrPrelevePP>${dh(Number(totals!.ir))}</totalMtIrPrelevePP>`);
    expect(xml).toContain(`<totalMtRevenuNetImposablePP>${dh(Number(totals!.net))}</totalMtRevenuNetImposablePP>`);
    // The IR payment is typed for the screen and the warnings but is not written in the file (payroll-dts.test.ts).
    expect(xml).not.toContain('REF-9421-FICTIVE');

    // The default format is the plain XML, identical to the one inside the ZIP.
    const plainRes = await fileReq(rhStale, { year: 2026 });
    expect(plainRes.statusCode, plainRes.body).toBe(200);
    expect(plainRes.headers['content-type']).toBe('application/xml; charset=utf-8');
    expect(plainRes.headers['content-disposition']).toBe('attachment; filename="TraitementEtSalaire_50505050_2026.xml"');
    expect(plainRes.body).toBe(xml);
  });

  it('occasional workers: create draft with 30 % withholding, seal RIB, confirm with PIN, emit FR/AR voucher PDF & yearly CSV/PDF, and reverse', async () => {
    const rhFresh = tok(c, 'rh', true);
    const rhStale = tok(c, 'rh', false);
    const ownerFresh = tok(c, 'owner', true);

    const payeeId = (
      await data<{ id: string }>('payroll.occasional_payee_save', rhStale, {
        clientEventId: randomUUID(),
        payeeId: null,
        fullName: 'Peintre fictif occasionnel',
        cin: 'zx 654321',
        address: '15 rue Fictive, Casablanca',
      })
    ).id;

    // RIB sealing requires fresh PIN and never returns full RIB
    const ribInput = { clientEventId: randomUUID(), payeeId, rib: '0117 8000 0012 3456 7890 1296' };
    expect(await op('payroll.occasional_payee_rib_set', rhStale, ribInput)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    await data('payroll.occasional_payee_rib_set', rhFresh, ribInput);
    const payees = await data<{ id: string; ribLast4: string | null }[]>('payroll.occasional_payees_list', rhStale);
    expect(payees.find((p) => p.id === payeeId)).toMatchObject({ ribLast4: '1296' });
    expect(JSON.stringify(payees)).not.toContain('011780000012345678901296');

    // Create draft payment -> exact 30 % withholding (2 500 DH -> 750 DH IR, 1 750 DH net)
    const paymentId = (
      await data<{ id: string }>('payroll.occasional_create', rhStale, {
        clientEventId: randomUUID(),
        payeeId,
        paidOn: '2026-10-15',
        grossCentimes: 250_000,
        description: 'Peinture fictive dépôt',
        method: 'virement',
      })
    ).id;
    expect(await data('payroll.occasional_get', rhStale, { paymentId })).toMatchObject({
      status: 'brouillon',
      grossCentimes: 250_000,
      rateBp: 3000,
      withholdingCentimes: 75_000,
      netCentimes: 175_000,
    });

    // Confirm requires PIN; non-payroll roles refused
    expect(await op('payroll.occasional_list', tok(c, 'admin'), { year: 2026 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('payroll.occasional_list', tok(c, 'finance'), { year: 2026 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('payroll.occasional_confirm', rhStale, { clientEventId: randomUUID(), paymentId })).toMatchObject({
      status: 401,
      body: { code: 'pin_required' },
    });
    await data('payroll.occasional_confirm', rhFresh, { clientEventId: randomUUID(), paymentId });
    expect(await data('payroll.occasional_get', rhStale, { paymentId })).toMatchObject({ status: 'valide', number: 'OCC-2026-0001' });

    // FR & AR voucher PDFs + yearly CSV/PDF + cross-tenant isolation
    for (const lang of ['fr', 'ar']) {
      const voucher = await app.inject({
        method: 'POST',
        url: '/v1/payroll/occasional/voucher',
        payload: { paymentId, lang },
        headers: bearer(rhStale),
      });
      expect(voucher.statusCode).toBe(200);
      expect(voucher.headers['content-type']).toBe('application/pdf');
      expect(voucher.headers['cache-control']).toBe('private, no-store');
      expect(voucher.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    }
    const yearCsv = await app.inject({
      method: 'POST',
      url: '/v1/payroll/occasional/year',
      payload: { year: 2026, lang: 'fr', format: 'csv' },
      headers: bearer(rhStale),
    });
    expect(yearCsv.statusCode).toBe(200);
    expect(yearCsv.body).toContain('Peintre fictif occasionnel;ZX654321;15 rue Fictive, Casablanca;1;2500,00;750,00;1750,00');

    const crossTenant = await app.inject({
      method: 'POST',
      url: '/v1/payroll/occasional/voucher',
      payload: { paymentId, lang: 'fr' },
      headers: bearer(tok(other, 'owner')),
    });
    expect(crossTenant.statusCode).toBe(404);

    // Owner reverses with fresh PIN (RH refused)
    const revBody = { clientEventId: randomUUID(), paymentId, reason: 'Annulation test fictif' };
    expect(await op('payroll.occasional_reverse', rhFresh, revBody)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    await data('payroll.occasional_reverse', ownerFresh, revBody);
    expect(await data('payroll.occasional_get', rhStale, { paymentId })).toMatchObject({ status: 'annule' });
  });
});
