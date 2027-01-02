// W4-4 through the API: the occasional ops are payroll ops (switch + AI wall, never a model tool), the PIN is asked on
// confirm, on reverse (owner only) and on the RIB, nowhere else; the voucher (FR + AR) and the yearly list (PDF + CSV) are
// streamed to the caller with no-store, read as the caller. Invented people only.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ALL_OPS, isPayrollOp, OCCASIONAL_OPS, occasionalWithholding, payrollOccasionalCreate, payrollOccasionalPayeeRibSet } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, payrollRatesUnsigned, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import { runOp, type ExecDeps } from '../src/executor.js';
import { diskStore } from '../src/files/store.js';
import { webCookies } from '../src/http.js';
import { DRAFT_TOOL_OPS, MCP_INTERNAL_OPS, READ_TOOL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { registerOccasionalRoutes } from '../src/payroll/occasional-routes.js';
import { REGISTRY } from '../src/registry/index.js';
import { VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { bearer, fakeSessions, poolFor } from './helpers.js';

const now = new Date('2026-12-01T10:00:00Z');
let t: TestDb;
let c: SeededCompany;
let other: SeededCompany;
let pool: DbPool;
let exec: ExecDeps;
let payee: string;
let payment: string;
const app = Fastify();
const entry = (name: string) => REGISTRY.get(name)!;
const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => mapDbError(e));
const masterKey = { id: 'test-occasional', key: Buffer.alloc(32, 7) };

beforeAll(async () => {
  t = await createTestDb();
  await payrollRatesUnsigned(t); // the gate before any evidence; 1640 itself: db/test/payroll-open.test.ts
  c = await seedCompany(t, 'Essai API occasionnels');
  other = await seedCompany(t, 'Autre société occasionnels');
  pool = poolFor(t, 2);
  const ctx = (co: SeededCompany, role: 'owner' | 'rh' | 'admin' | 'finance') => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId });
  const fresh = new Date(now.getTime() - 60_000);
  const stale = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const sessions = fakeSessions({
    owner: { ...ctx(c, 'owner'), pinVerifiedAt: fresh },
    ownerNoPin: { ...ctx(c, 'owner'), pinVerifiedAt: stale },
    rh: { ...ctx(c, 'rh'), pinVerifiedAt: fresh },
    rhNoPin: { ...ctx(c, 'rh'), pinVerifiedAt: stale },
    admin: { ...ctx(c, 'admin'), pinVerifiedAt: fresh },
    finance: { ...ctx(c, 'finance'), pinVerifiedAt: fresh },
    otherOwner: { ...ctx(other, 'owner'), pinVerifiedAt: fresh },
  });
  exec = { pool, now: () => now, sessions, filesMasterKey: masterKey };
  await t.asAdmin((q) => q(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                              FROM legal_parameters WHERE code = 'payroll.occasional_withholding' AND valid_from = '2026-01-01'`));
  for (const co of [c, other]) {
    await t.asUser({ companyId: co.companyId, userId: co.userIds.owner, deviceId: co.deviceId }, (q) => q('SELECT app.set_payroll_enabled(true)'));
  }
  payee = ((await runOp(exec, entry('payroll.occasional_payee_save'), 'rh', {
    clientEventId: randomUUID(), payeeId: null, fullName: 'Maçon fictif', cin: 'zx 123456', address: '12 rue fictive, Fès',
  })) as { id: string }).id;
  payment = ((await runOp(exec, entry('payroll.occasional_create'), 'rh', {
    clientEventId: randomUUID(), payeeId: payee, paidOn: '2026-10-15', grossCentimes: 250000, description: 'Réparation fictive d’un mur', method: 'virement',
  })) as { id: string }).id;
  app.setErrorHandler((e, _req, reply) => {
    const mapped = mapDbError(e);
    return reply.code(mapped?.status ?? 500).send({ code: mapped?.code ?? 'internal' });
  });
  registerOccasionalRoutes(app, { pool, sessions, now: () => now, files: diskStore(mkdtempSync(join(tmpdir(), 'erp-print-'))), cookies: webCookies(false), ipMax: 100 });
  await app.ready();
}, 240_000);

afterAll(async () => {
  await app.close();
  await pool?.end();
  await t?.db.close();
});

describe('contract', () => {
  it('eleven payroll ops, registered, never for the shop phone, never a model tool; PIN on RIB, confirm, reverse only', () => {
    expect(OCCASIONAL_OPS.map((op) => [op.name, op.stepUp])).toEqual([
      ['payroll.occasional_payees_list', false], ['payroll.occasional_payee_save', false], ['payroll.occasional_payee_rib_set', true],
      ['payroll.occasional_rate', false], ['payroll.occasional_list', false], ['payroll.occasional_get', false],
      ['payroll.occasional_create', false], ['payroll.occasional_discard', false], ['payroll.occasional_confirm', true],
      ['payroll.occasional_reverse', true], ['payroll.occasional_year', false],
    ]);
    const tools = new Set<string>([...Object.keys(TOOL_OPS), ...Object.values(TOOL_OPS).flat(), ...Object.keys(READ_TOOL_OPS),
      ...Object.values(READ_TOOL_OPS).flat(), ...Object.keys(DRAFT_TOOL_OPS), ...Object.values(DRAFT_TOOL_OPS).flat(),
      ...MCP_INTERNAL_OPS, ...VOICE_TOOLS].map(String));
    for (const op of OCCASIONAL_OPS) {
      expect(ALL_OPS).toContain(op);
      expect([op.name, isPayrollOp(op.name), op.shop, tools.has(op.name)]).toEqual([op.name, true, false, false]);
      expect(REGISTRY.get(op.name)?.op).toBe(op);
    }
    expect(REGISTRY.get('payroll.occasional_confirm')!.guard).toEqual({ permission: 'payroll.pay' });
    expect(REGISTRY.get('payroll.occasional_reverse')!.guard).toBe('owner');
    expect(REGISTRY.get('payroll.occasional_create')!.guard).toEqual({ permission: 'payroll.prepare' });
    expect(REGISTRY.get('payroll.occasional_list')!.guard).toEqual({ permission: 'payroll.view' });
  });

  it('golden arithmetic in the contract equals the database rule (half away from zero)', () => {
    expect(occasionalWithholding(250000, 3000)).toEqual({ withholdingCentimes: 75000, netCentimes: 175000 });
    expect(occasionalWithholding(5, 3000)).toEqual({ withholdingCentimes: 2, netCentimes: 3 });
  });
});

describe('through the executor', () => {
  it('the draft computes 30 % from the legal row; admin and finance are refused; an AI channel too', async () => {
    const got = (await runOp(exec, entry('payroll.occasional_get'), 'rh', { paymentId: payment })) as Record<string, unknown>;
    expect(got).toMatchObject({ status: 'brouillon', grossCentimes: 250000, rateBp: 3000, withholdingCentimes: 75000, netCentimes: 175000,
      payee: { fullName: 'Maçon fictif', cin: 'ZX123456' }, netWordsFr: expect.stringContaining('mille') });
    for (const role of ['admin', 'finance']) {
      expect(await err(runOp(exec, entry('payroll.occasional_list'), role, { year: 2026 }))).toEqual({ status: 403, code: 'forbidden_role' });
    }
    expect(await err(runOp({ ...exec, aiChannel: true }, entry('payroll.occasional_list'), 'owner', { year: 2026 })))
      .toEqual({ status: 403, code: 'forbidden_role' });
    expect(await err(runOp(exec, entry('payroll.occasional_rate'), 'rh', { on: '2025-06-01' }))).toEqual({ status: 409, code: 'parameter_missing' });
    // Virement only for now: a cheque answers its own code (409), said in words on the screen.
    expect(await err(runOp(exec, entry('payroll.occasional_create'), 'rh', payrollOccasionalCreate.input.parse({
      clientEventId: randomUUID(), payeeId: payee, paidOn: '2026-10-15', grossCentimes: 1000, description: 'Travail fictif', method: 'cheque',
    })))).toEqual({ status: 409, code: 'occasional_cheque_unsupported' });
  });

  it('the RIB is checked, sealed and asks for the PIN; only the last four digits come back', async () => {
    // The HTTP layer parses the input with the contract schema (runOp does not): the 24 digits and their key.
    const input = payrollOccasionalPayeeRibSet.input.parse({ clientEventId: randomUUID(), payeeId: payee, rib: '0117 8000 0012 3456 7890 1296' });
    expect(input.rib).toBe('011780000012345678901296');
    await expect(runOp(exec, entry('payroll.occasional_payee_rib_set'), 'rhNoPin', input)).rejects.toMatchObject({ status: 401, code: 'pin_required' });
    expect(await runOp(exec, entry('payroll.occasional_payee_rib_set'), 'rh', input)).toEqual({ id: payee });
    const payees = (await runOp(exec, entry('payroll.occasional_payees_list'), 'rh', {})) as { id: string; ribLast4: string | null }[];
    expect(payees.find((p) => p.id === payee)).toMatchObject({ ribLast4: '1296' });
    expect(JSON.stringify(payees)).not.toContain('011780000012345678901296');
    expect(payrollOccasionalPayeeRibSet.input.safeParse({ ...input, rib: '0117 8000 0012 3456 7890 1297' }).success).toBe(false);
  });

  it('confirming asks for the PIN (payroll.pay: rh may); reversing is the owner\'s with the PIN', async () => {
    await expect(runOp(exec, entry('payroll.occasional_confirm'), 'rhNoPin', { clientEventId: randomUUID(), paymentId: payment }))
      .rejects.toMatchObject({ status: 401, code: 'pin_required' });
    expect(await runOp(exec, entry('payroll.occasional_confirm'), 'rh', { clientEventId: randomUUID(), paymentId: payment })).toEqual({ id: payment });
    expect(await runOp(exec, entry('payroll.occasional_get'), 'rh', { paymentId: payment })).toMatchObject({ status: 'valide', number: 'OCC-2026-0001' });
    const input = { clientEventId: randomUUID(), paymentId: payment, reason: 'Erreur fictive' };
    await expect(runOp(exec, entry('payroll.occasional_reverse'), 'rh', input)).rejects.toThrow('forbidden_role');
    await expect(runOp(exec, entry('payroll.occasional_reverse'), 'ownerNoPin', input)).rejects.toMatchObject({ status: 401, code: 'pin_required' });
  });
});

describe('voucher and yearly list routes', () => {
  const post = (url: string, payload: object, token = 'rh') =>
    app.inject({ method: 'POST', url: '/v1/payroll/occasional/' + url, payload, headers: bearer(token) });

  it('the voucher in French and in Arabic: a PDF, not stored, not cached', async () => {
    for (const lang of ['fr', 'ar']) {
      const res = await post('voucher', { paymentId: payment, lang });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['content-disposition']).toBe(`attachment; filename="mosaid-OCC-2026-0001-${lang}.pdf"`);
      expect(res.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    }
  });

  it('the yearly list as CSV (totals, formula-safe) and as PDF', async () => {
    const csv = await post('year', { year: 2026, lang: 'fr', format: 'csv' });
    expect(csv.statusCode, csv.body).toBe(200);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    const lines = csv.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Nom et prénom;CIN;Adresse;Paiements;Montant brut;Retenue à la source IR;Net payé');
    expect(lines[1]).toBe('Maçon fictif;ZX123456;12 rue fictive, Fès;1;2500,00;750,00;1750,00');
    expect(lines.at(-1)).toBe('Total;;;1;2500,00;750,00;1750,00');
    const pdf = await post('year', { year: 2026, lang: 'ar', format: 'pdf' });
    expect(pdf.statusCode, pdf.body).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('rights and company come from the ops: admin 403, another company 404, no session 401, bad body 400', async () => {
    expect((await post('voucher', { paymentId: payment, lang: 'fr' }, 'admin')).json()).toEqual({ code: 'forbidden_role' });
    const res = await post('voucher', { paymentId: payment, lang: 'fr' }, 'otherOwner');
    expect([res.statusCode, res.json()]).toEqual([404, { code: 'not_found' }]);
    expect((await app.inject({ method: 'POST', url: '/v1/payroll/occasional/voucher', payload: { paymentId: payment, lang: 'fr' } })).statusCode).toBe(401);
    expect((await post('year', { year: 2026, lang: 'fr', format: 'xlsx' })).statusCode).toBe(400);
  });
});

describe('W4-5 per-bank routing on payroll.occasional_create', () => {
  it('books confirmed occasional payments to the selected bank account (5141x / BQn) when multiple banks exist', async () => {
    const bank1 = ((await runOp(exec, entry('bank_accounts.add'), 'otherOwner', {
      clientEventId: randomUUID(), label: 'Attijari 1', bankName: 'Attijariwafa', rib: '007780000123456789361111',
    })) as { id: string }).id;
    const bank2 = ((await runOp(exec, entry('bank_accounts.add'), 'otherOwner', {
      clientEventId: randomUUID(), label: 'BMCE 2', bankName: 'BMCE Bank', rib: '011780000123456789302222',
    })) as { id: string }).id;

    // Activate ledger for other company.
    await t.asUser({ companyId: other.companyId, userId: other.userIds.owner, deviceId: other.deviceId }, (q) =>
      q(`SELECT app.ledger_activate_once($1, '2026-01-01'::date, true)`, [randomUUID()]),
    );

    const occOtherSessions = fakeSessions({
      rhOther: { userId: other.userIds.rh, companyId: other.companyId, deviceId: other.deviceId, pinVerifiedAt: new Date(now.getTime() - 60_000) },
    });
    const occExec: ExecDeps = { pool, now: () => now, sessions: occOtherSessions, filesMasterKey: masterKey };

    const pOther = ((await runOp(occExec, entry('payroll.occasional_payee_save'), 'rhOther', {
      clientEventId: randomUUID(), payeeId: null, fullName: 'Soudure fictive', cin: 'AB987654', address: '8 rue fictive, Tanger',
    })) as { id: string }).id;

    const payB1 = ((await runOp(occExec, entry('payroll.occasional_create'), 'rhOther', {
      clientEventId: randomUUID(), payeeId: pOther, paidOn: '2026-10-15', grossCentimes: 100000, description: 'Portail B1', method: 'virement', bankAccountId: bank1,
    })) as { id: string }).id;
    const payB2 = ((await runOp(occExec, entry('payroll.occasional_create'), 'rhOther', {
      clientEventId: randomUUID(), payeeId: pOther, paidOn: '2026-10-16', grossCentimes: 200000, description: 'Portail B2', method: 'virement', bankAccountId: bank2,
    })) as { id: string }).id;

    await runOp(occExec, entry('payroll.occasional_confirm'), 'rhOther', { clientEventId: randomUUID(), paymentId: payB1 });
    await runOp(occExec, entry('payroll.occasional_confirm'), 'rhOther', { clientEventId: randomUUID(), paymentId: payB2 });

    const lines = await t.asAdmin((q) =>
      q<{ source_id: string; journal: string; code: string; credit: string }>(
        `SELECT e.source_id::text, j.code AS journal, a.code, l.credit_centimes::text AS credit
           FROM public.ledger_entries e
           JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
           JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE e.company_id = $1 AND e.source_type = 'occasional_payment' AND a.code LIKE '5141%'
          ORDER BY e.entry_date`,
        [other.companyId],
      ),
    );
    expect(lines).toEqual([
      { source_id: payB1, journal: 'BQ1', code: '51411', credit: '70000' },
      { source_id: payB2, journal: 'BQ2', code: '51412', credit: '140000' },
    ]);
  });
});
