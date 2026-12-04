// GOLDEN CHAIN 7 (cross-module, end to end on the real API + test database): a company that starts Mosaid payroll in
// July (1177-1179, Ali 2026-12-02). Marchés company, payroll on by plan, ledger live from 1 January.
//   1. a monthly employee hired on 1 February 2026 (paid February-June by the earlier payroll), a capped earner
//   2. July's first run refuses her (opening_ytd_missing, blocking) until RH enters the opening year to date through
//      payroll.opening_ytd_set; entering it posts nothing to the ledger
//   3. July posts (one balanced OD entry); the opening row is then locked (409 opening_ytd_locked)
//   4. August to December post; the frais professionnels of the year end on least(annual cap, trunc(annual cap x N / 12))
//      (main's 1175; N = 5 opening months + 6 Mosaid months = 11: 35 000,00 x 11 / 12 = 32 083,33), the cumulative IR
//      continues from the opening IR
//   5. the état 9421 (payroll.dts_year) declares the whole year: opening + payslips, and still reconciles
//      (checkDtsYear, the same check the file route runs)
// After every step: every new ledger entry balanced, the trial balance 0. Invented company, people and amounts only.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DtsYear } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import type { MasterKey } from '../../src/files/crypto.js';
import { checkDtsYear } from '../../src/payroll/dts-xml.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';

const MASTER: MasterKey = { id: 'test-chain-07', key: Buffer.alloc(32, 7) };
const BASE = 2_000_000; // 20 000 DH a month: 25 % of it (5 000) is above the monthly frais pro cap (2 916,66)
// February-June by the earlier payroll (5 months), as RH reads it on the last earlier payslip (invented).
const OPENING = {
  monthsPaid: 5, grossCentimes: 10_000_000, grossTaxableCentimes: 10_000_000, fraisProCentimes: 5 * 291_666, netTaxableCentimes: 8_181_270,
  irCentimes: 1_900_000, daysDeclared: 130, familyDeductedCentimes: 0, exempt: {}, cnssEmployeeCentimes: 134_400, amoEmployeeCentimes: 226_000,
  cimrEmployeeCentimes: 0, insuranceEmployeeCentimes: 0,
};

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir = '';
let imane = '';
let ledgerMark = 0;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role): string => {
  const k = `${C.co.companyId}.${role}`;
  contexts.set(k, { userId: C.co.userIds[role], companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
  return k;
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
const admin = <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(sql, params));

/** The entries posted since the last call: each balanced, the company trial balance 0. */
async function newEntries(): Promise<number> {
  const entries = await admin<{ seq: string; dr: string; cr: string }>(
    `SELECT e.seq::text, coalesce(sum(l.debit_centimes), 0)::text AS dr, coalesce(sum(l.credit_centimes), 0)::text AS cr
       FROM ledger_entries e LEFT JOIN ledger_lines l ON l.entry_id = e.id
      WHERE e.company_id = $1 AND e.seq > $2 GROUP BY e.id, e.seq ORDER BY e.seq`, [C.co.companyId, ledgerMark]);
  for (const e of entries) expect(Number(e.dr), 'entry balanced').toBe(Number(e.cr));
  const [trial] = await admin<{ dr: string; cr: string }>(
    `SELECT coalesce(sum(debit_centimes), 0)::text AS dr, coalesce(sum(credit_centimes), 0)::text AS cr FROM ledger_lines WHERE company_id = $1`,
    [C.co.companyId]);
  expect(Number(trial!.dr), 'trial balance 0').toBe(Number(trial!.cr));
  if (entries.length) ledgerMark = Math.max(ledgerMark, ...entries.map((e) => Number(e.seq)));
  return entries.length;
}

type Person = { employeeId: string; warnings: { code: string; blocking: boolean }[] };
async function month(m: number): Promise<{ runId: string; blocking: number; people: Person[] }> {
  const rh = tok('rh');
  const runId = (await data<{ id: string }>('payroll.run_open', rh, { clientEventId: randomUUID(), year: 2026, month: m })).id;
  const computed = await data<{ blocking: number }>('payroll.run_compute', rh, { runId });
  const got = await data<{ people: Person[] }>('payroll.run_get', rh, { runId });
  return { runId, blocking: computed.blocking, people: got.people };
}
async function post(runId: string): Promise<void> {
  await data('payroll.run_check', tok('owner'), { clientEventId: randomUUID(), runId });
  await data('payroll.run_post', tok('owner'), { clientEventId: randomUUID(), runId });
}
const slips = () => admin<{ month: number; gross: string; fp: string; ir: string; days: number; net: string; taxable: string }>(
  `SELECT month, gross_centimes::text AS gross, (totals ->> 'frais_pro_centimes') AS fp, ir_centimes::text AS ir, days_declared AS days,
          net_taxable_centimes::text AS net, (totals ->> 'gross_taxable_centimes') AS taxable
     FROM payslips WHERE company_id = $1 AND employee_id = $2 AND status = 'valide' ORDER BY month`, [C.co.companyId, imane]);

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atelier Reprise (chaîne 7, fictive)');
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif chaîne 7', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01' AND verified_at IS NULL`);
  dir = mkdtempSync(join(tmpdir(), 'erp-chain-07-'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: MASTER }), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('chain 7: mid-year payroll start -> opening year to date -> runs -> état 9421', () => {
  it('step 0: ledger live from 2026-01-01; a capped earner hired on 1 February, her pay terms and facts', async () => {
    const owner = tok('owner');
    await data('ledger.activate', owner, { clientEventId: randomUUID(), booksStart: '2026-01-01', recoversVat: true });
    await newEntries();
    imane = (await admin<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, pay_basis, cnss_number, cnss_state, hired_on, trade)
       VALUES ($1, 'Imane Fictive', 'p/f.jpg', 0, 'permanent', 'mois', 'CH7000001', 'immatricule', '2026-02-01', 'Comptable') RETURNING id::text AS id`,
      [C.co.companyId]))[0]!.id;
    await data('payroll.pay_terms_set', tok('rh'), { clientEventId: randomUUID(), employeeId: imane, validFrom: '2026-01-01', payBasis: 'mois',
      amountCentimes: BASE, timeSource: 'manual', seniorityStart: null, cimrMember: false, contractKind: 'cdi' });
    await data('payroll.pay_facts_set', owner, { clientEventId: randomUUID(), employeeId: imane, validFrom: '2026-01-01', dependents: 0,
      maritalStatus: 'celibataire', address: '3 rue Fictive, Rabat', payMethod: 'virement' });
    const list = await data<{ employeeId: string; state: string }[]>('payroll.opening_ytd_list', tok('rh'), { year: 2026 });
    expect(list.find((p) => p.employeeId === imane)).toMatchObject({ state: 'missing' });
  });

  it('step 1: July refuses her until the opening year to date is entered; entering it posts nothing', async () => {
    let july = await month(7);
    expect(july.blocking).toBeGreaterThan(0);
    expect(july.people.find((p) => p.employeeId === imane)!.warnings).toContainEqual({ code: 'opening_ytd_missing', blocking: true,
      detail: { year: 2026, month: 7 } });
    expect((await op('payroll.run_check', tok('owner'), { clientEventId: randomUUID(), runId: july.runId })).status).toBe(409);
    await data('payroll.opening_ytd_set', tok('rh'), { clientEventId: randomUUID(), employeeId: imane, year: 2026, figures: OPENING,
      note: 'Bulletins février-juin du cabinet fictif' });
    expect(await newEntries()).toBe(0);
    const computed = await data<{ blocking: number }>('payroll.run_compute', tok('rh'), { runId: july.runId });
    july = { ...july, blocking: computed.blocking };
    const people = (await data<{ people: Person[] }>('payroll.run_get', tok('rh'), { runId: july.runId })).people;
    expect(people.find((p) => p.employeeId === imane)!.warnings.filter((w) => w.blocking)).toEqual([]);
    await post(july.runId);
    expect(await newEntries()).toBe(1);
    // The opening row is locked once a payslip of her year is posted.
    expect(await op('payroll.opening_ytd_set', tok('rh'), { clientEventId: randomUUID(), employeeId: imane, year: 2026, figures: OPENING, note: null }))
      .toMatchObject({ status: 409, body: { code: 'opening_ytd_locked' } });
    expect(await op('payroll.opening_ytd_none', tok('owner'), { clientEventId: randomUUID(), employeeId: imane, year: 2026, note: null }))
      .toMatchObject({ status: 409, body: { code: 'opening_ytd_locked' } });
  });

  it('step 2: August to December; frais pro of the year = 35 000,00 x 11 / 12, IR continues from the opening IR', async () => {
    for (let m = 8; m <= 12; m++) {
      const run = await month(m);
      expect(run.blocking, `month ${m}`).toBe(0);
      await post(run.runId);
      expect(await newEntries(), `month ${m}`).toBe(1);
    }
    const s = await slips();
    expect(s.map((x) => x.month)).toEqual([7, 8, 9, 10, 11, 12]);
    // July-November: the monthly cap; December regularises to the annual cap prorated by the months (N = 11).
    expect(s.slice(0, 5).map((x) => Number(x.fp))).toEqual([291_666, 291_666, 291_666, 291_666, 291_666]);
    const fpYear = OPENING.fraisProCentimes + s.reduce((a, x) => a + Number(x.fp), 0);
    expect(fpYear).toBe(Math.trunc((3_500_000 * 11) / 12));
    expect(fpYear).toBe(3_208_333);
    expect(OPENING.daysDeclared + s.reduce((a, x) => a + x.days, 0)).toBe(286);
  });

  it('step 3: the état 9421 declares the whole year (opening + payslips) and reconciles', async () => {
    const y = await data<DtsYear>('payroll.dts_year', tok('rh'), { year: 2026 });
    const p = y.people.find((x) => x.employeeId === imane)!;
    const s = await slips();
    const sum = (k: 'gross' | 'ir' | 'net' | 'taxable') => s.reduce((a, x) => a + Number(x[k]), 0);
    expect(p).toMatchObject({
      openingMonths: 5, payslips: 7, days: 286,
      grossCentimes: OPENING.grossCentimes + sum('gross'),
      grossTaxableCentimes: OPENING.grossTaxableCentimes + sum('taxable'),
      fraisProCentimes: 3_208_333,
      netTaxableCentimes: OPENING.netTaxableCentimes + sum('net'),
      irCentimes: OPENING.irCentimes + sum('ir'),
    });
    expect(y.check).toMatchObject({ openingRows: 1, payslips: y.people.reduce((a, x) => a + x.payslips, 0) });
    expect(() => checkDtsYear(y)).not.toThrow();
  });
});
