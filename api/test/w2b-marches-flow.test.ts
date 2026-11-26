// W2-B (trade swarm BTP Souss, 2026-11-26) through the API:
//   BTP-001 décompte 1 -> 2: after "Proposer" decomptes.get says canManage (the buyer's figures, the Checker
//           request, the clock follow it; canEdit stays the brouillon edit right); décompte 2 refused
//           (invalid_transition) until décompte 1 is invoiced, then created from décompte 1's buyer figures
//   BTP-014 guarantees.list contractId: the contract's définitive (tender_id NULL) with its contract, tender
//           reference, buyer and lot; guarantees.get the same
//   BTP-010 checks.waiting subjectLabel (contract terms, décompte, guarantee); checks.page the same
//   BTP-009 tender_lines.save estimatedUnitCostCentimes -> tender_lines.list line cost = qty x unit cost
// Made-up test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role, SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let c: ContractsCo;
let A: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const x = contexts.get(token);
  return x ? { ...x.ctx, pinVerifiedAt: new Date(Date.now() - (x.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { ctx: { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false }, fresh: true });
  return k;
};
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
type Row = Record<string, unknown>;
const ventes = () => tok(A, 'ventes');
const admin = () => tok(A, 'admin');
const checker = () => tok(A, 'checker');
const owner = () => tok(A, 'owner');
const approve = async (checkId: string) => data('checks.decide', checker(), { checkId, approve: true });

beforeAll(async () => {
  t = await createTestDb();
  c = await seedContractsCo(t, 'BTP W2B API');
  A = c.co;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('BTP-001: décompte 1 -> 2 through every step', () => {
  let K = '';
  let D1 = '';
  let L1 = '';
  let L2 = '';

  it('contract, terms checked, commencement order', async () => {
    K = (
      await data<{ id: string }>('contracts.create', ventes(), {
        clientEventId: randomUUID(),
        number: 'M-2026-042',
        object: 'Réfection de voirie',
        nature: 'travaux',
        clientKind: 'public',
        customerId: c.p.customer,
        approvalNotifiedOn: '2026-01-05',
        executionDays: 90,
        lines: [
          { kind: 'prix', priceNo: '1.01', designation: 'Terrassement', unit: 'm3', quantity: 100, unitPriceCentimes: 45000, vatRateBp: 2000 },
          { kind: 'prix', priceNo: '1.02', designation: 'Béton', unit: 'm2', quantity: 50, unitPriceCentimes: 78000, vatRateBp: 2000 },
        ],
      })
    ).id;
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: K })).checkId);
    await data('service_orders.save', ventes(), { clientEventId: randomUUID(), contractId: K, fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' } });
    const lines = await data<Row[]>('contract_lines.list', ventes(), { contractId: K });
    L1 = lines.find((l) => l.priceNo === '1.01')!.id as string;
    L2 = lines.find((l) => l.priceNo === '1.02')!.id as string;
  });

  it('décompte 1: brouillon (canEdit, canManage) -> propose: canEdit false, canManage true (the buttons after "Proposer")', async () => {
    D1 = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-02-28' })).id;
    await data('decomptes.save', ventes(), { decompteId: D1, lines: [{ priceLineId: L1, qtyCumOurs: 40 }, { priceLineId: L2, qtyCumOurs: 20 }] });
    expect(await data<Row>('decomptes.get', ventes(), { decompteId: D1 })).toMatchObject({ status: 'brouillon', canEdit: true, canManage: true, canPost: false });
    await data('decomptes.propose', ventes(), { decompteId: D1 });
    const d = await data<Row & { ours: { cumulative: Row } }>('decomptes.get', ventes(), { decompteId: D1 });
    // 40 x 450 + 20 x 780 = 33 600 HT, TTC 40 320, retenue 4 032, net 36 288 (the swarm's figures)
    expect(d).toMatchObject({ status: 'propose', canEdit: false, canManage: true, canPost: false });
    expect(d.ours.cumulative).toMatchObject({ ht: 3_360_000, ttc: 4_032_000, retenue: 403_200, net: 3_628_800 });
    expect((await data<Row>('decomptes.get', checker(), { decompteId: D1 })).canManage).toBe(false);
  });

  it('décompte 2 while décompte 1 is not invoiced -> 409 invalid_transition', async () => {
    expect(await op('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-03-31' })).toEqual({ status: 409, body: { code: 'invalid_transition' } });
  });

  it("the buyer's figures -> approuve (canManage still); Checker; invoice -> facture", async () => {
    await data('decomptes.record_approved', ventes(), { decompteId: D1, approvedOn: '2026-03-10', buyerNetCumCentimes: 3_628_800 });
    expect(await data<Row>('decomptes.get', ventes(), { decompteId: D1 })).toMatchObject({ status: 'approuve', canEdit: false, canManage: true, checkState: 'none' });
    await approve((await data<{ checkId: string }>('decomptes.request_check', ventes(), { decompteId: D1 })).checkId);
    expect(await data<Row>('decomptes.get', admin(), { decompteId: D1 })).toMatchObject({ checkState: 'approved', canPost: true });
    await data('decomptes.create_invoice', admin(), { clientEventId: randomUUID(), decompteId: D1, invoiceDate: '2026-03-15' });
    expect(await data<Row>('decomptes.get', ventes(), { decompteId: D1 })).toMatchObject({ status: 'facture', canEdit: false, canManage: true });
  });

  it("décompte 2 now: brouillon, quantities start at décompte 1's buyer figures; its period is what is new", async () => {
    const D2 = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-03-31' })).id;
    const d2 = await data<Row & { lines: Row[]; ours: { period: Row } }>('decomptes.get', ventes(), { decompteId: D2 });
    expect(d2).toMatchObject({ number: 2, status: 'brouillon', canEdit: true, canManage: true });
    expect(d2.lines.map((l) => l.qtyCumOurs)).toEqual([40, 20]);
    expect(d2.ours.period).toMatchObject({ ht: 0, net: 0 });
    await data('decomptes.save', ventes(), { decompteId: D2, lines: [{ priceLineId: L1, qtyCumOurs: 70 }, { priceLineId: L2, qtyCumOurs: 20 }] });
    // + 30 x 450 = 13 500 HT, TTC 16 200, retenue 1 620, net 14 580
    expect((await data<Row & { ours: { period: Row } }>('decomptes.get', ventes(), { decompteId: D2 })).ours.period).toMatchObject({ ht: 1_350_000, ttc: 1_620_000, net: 1_458_000 });
    await data('decomptes.propose', ventes(), { decompteId: D2 });
    expect(await data<Row>('decomptes.get', ventes(), { decompteId: D2 })).toMatchObject({ status: 'propose', canManage: true });
  });

  it('BTP-010: checks.waiting / checks.page name the contract terms and the décompte', async () => {
    const D2 = ((await data<{ rows: Row[] }>('decomptes.list', ventes(), { contractId: K })).rows.find((r) => r.number === 2)!.id) as string;
    await data('decomptes.record_approved', ventes(), { decompteId: D2, approvedOn: '2026-04-05', buyerNetCumCentimes: 5_086_800 });
    await data('decomptes.request_check', ventes(), { decompteId: D2 });
    const waiting = await data<Row[]>('checks.waiting', checker(), { includePartnerName: true });
    expect(waiting.find((w) => w.subjectId === D2)).toMatchObject({ subjectType: 'decompte_approved', subjectLabel: 'M-2026-042 — n° 2' });
    const page = await data<{ rows: Row[] }>('checks.page', checker(), {});
    expect(page.rows.find((r) => r.subjectId === D2)).toMatchObject({ subjectLabel: 'M-2026-042 — n° 2' });
    const decided = await data<{ rows: Row[] }>('checks.page', checker(), { status: 'decided' });
    expect(decided.rows.find((r) => r.subjectId === K)).toMatchObject({ subjectType: 'contract_terms', subjectLabel: 'M-2026-042 — Réfection de voirie' });
  });

  it("BTP-014: the contract's définitive by contractId, with the contract, buyer and amount; the same in guarantees.get", async () => {
    const list = await data<{ rows: Row[]; total: number }>('guarantees.list', ventes(), { contractId: K });
    expect(list.total).toBe(1);
    expect(list.rows[0]).toMatchObject({ kind: 'definitive', tenderId: null, contractId: K, contractNumber: 'M-2026-042', status: 'a_constituer' });
    expect(list.rows[0]!.buyerName).toEqual(expect.any(String));
    expect((await data<Row>('contracts.get', ventes(), { contractId: K })).guaranteeCount).toBe(1);
    const g = await data<Row>('guarantees.get', ventes(), { guaranteeId: list.rows[0]!.id });
    expect(g).toMatchObject({ contractId: K, contractNumber: 'M-2026-042', buyerName: list.rows[0]!.buyerName });
    // the search on "tender" finds it by the contract's number too
    expect((await data<{ total: number }>('guarantees.list', ventes(), { search: { field: 'tender', text: 'm-2026-042' } })).total).toBe(1);
  });
});

describe('BTP-009: tender_lines.save with a unit cost', () => {
  it('owner types 320,00 per unit on 100 units -> line cost 32 000,00; ventes cannot send it', async () => {
    const T = (await data<{ id: string }>('tenders.create', ventes(), { clientEventId: randomUUID(), reference: 'AO-W2B', buyerName: 'Commune Test', object: 'Voirie', nature: 'travaux', submissionDeadline: '2030-07-01T11:00' })).id;
    const L = (await data<{ id: string }>('tender_lines.save', ventes(), { tenderId: T, fields: { priceNo: '1.01', designation: 'Déblais', unit: 'm3', quantity: 100, unitPriceCentimes: 45000, vatRateBp: 2000 } })).id;
    expect(await op('tender_lines.save', ventes(), { tenderId: T, lineId: L, fields: { estimatedUnitCostCentimes: 32000 } })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    await data('tender_lines.save', owner(), { tenderId: T, lineId: L, fields: { estimatedUnitCostCentimes: 32000 } });
    const got = await data<{ lines: Row[]; totals: Row[] }>('tender_lines.list', owner(), { tenderId: T });
    expect(got.lines[0]).toMatchObject({ estimatedCostCentimes: 3_200_000, estimatedUnitCostCentimes: 32000 });
    expect(got.totals.find((x) => x.isTotal)).toMatchObject({ htCentimes: 4_500_000, costCentimes: 3_200_000, marginBp: 2889 });
    expect((await data<{ lines: Row[] }>('tender_lines.list', ventes(), { tenderId: T })).lines[0]).toMatchObject({ estimatedCostCentimes: null, estimatedUnitCostCentimes: null });
  });
});
