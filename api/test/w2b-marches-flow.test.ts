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
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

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
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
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

describe('W2-B review: no revision VAT on a not-revisable contract (0661 / 0663), rights on labels and cautions', () => {
  let K = '';
  let D = '';
  let L1 = '';

  it('two VAT rates, not revisable: a non-zero revision is refused when typed (revision_rate_missing), a zero one is kept', async () => {
    K = (
      await data<{ id: string }>('contracts.create', ventes(), {
        clientEventId: randomUUID(),
        number: 'M-REV-1',
        object: 'Deux taux',
        nature: 'travaux',
        clientKind: 'public',
        customerId: c.p.customer,
        approvalNotifiedOn: '2026-01-05',
        executionDays: 90,
        lines: [
          { kind: 'prix', priceNo: '1', designation: 'Travaux', unit: 'm3', quantity: 100, unitPriceCentimes: 5000, vatRateBp: 2000 },
          { kind: 'prix', priceNo: '2', designation: 'Fournitures', unit: 'U', quantity: 10, unitPriceCentimes: 10000, vatRateBp: 1000 },
        ],
      })
    ).id;
    expect((await data<Row & { terms: Row }>('contracts.get', ventes(), { contractId: K })).terms).toMatchObject({ revisable: false, revisionVatRateBp: null });
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: K })).checkId);
    await data('service_orders.save', ventes(), { clientEventId: randomUUID(), contractId: K, fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' } });
    L1 = (await data<Row[]>('contract_lines.list', ventes(), { contractId: K })).find((l) => l.priceNo === '1')!.id as string;
    D = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-02-28' })).id;
    const revision = (amount: number) => [{ code: 'revision_prix', label: 'Révision', sign: 1, amountCumOursCentimes: amount }];
    expect(await op('decomptes.save', ventes(), { decompteId: D, lines: [{ priceLineId: L1, qtyCumOurs: 10 }], adjustments: revision(5000) })).toEqual({ status: 409, body: { code: 'revision_rate_missing' } });
    // nothing kept from the refused save
    expect((await data<Row & { lines: Row[] }>('decomptes.get', ventes(), { decompteId: D })).lines.map((l) => l.qtyCumOurs)).toEqual([0, 0]);
    await data('decomptes.save', ventes(), { decompteId: D, lines: [{ priceLineId: L1, qtyCumOurs: 10 }], adjustments: revision(0) });
    await data('decomptes.propose', ventes(), { decompteId: D });
    expect((await data<Row>('decomptes.get', ventes(), { decompteId: D })).status).toBe('propose');
  });

  it('an avenant without its own VAT rate on that contract is still refused (terms_incomplete); with a rate it is kept', async () => {
    const body = (vat: number | null) => ({ clientEventId: randomUUID(), contractId: K, fields: { reason: 'Travaux en plus', amountChangeHtCentimes: 100_000, vatRateBp: vat, daysChange: 0, status: 'projet' } });
    expect(await op('amendments.save', ventes(), body(null))).toEqual({ status: 409, body: { code: 'terms_incomplete' } });
    expect((await op('amendments.save', ventes(), body(2000))).status).toBe(200);
  });

  it('#97: a 0 MAD time-extension avenant on that non-revisable contract succeeds without a VAT rate and can be approved', async () => {
    const saved = await data<{ id: string }>('amendments.save', ventes(), {
      clientEventId: randomUUID(),
      contractId: K,
      fields: { reason: 'Prolongation 30 jours', amountChangeHtCentimes: 0, daysChange: 30, status: 'signe' },
    });
    const list = await data<Row[]>('amendments.list', ventes(), { contractId: K });
    expect(list.find((a) => a.id === saved.id)).toMatchObject({
      reason: 'Prolongation 30 jours',
      amountChangeHtCentimes: 0,
      amountChangeVatCentimes: 0,
      amountChangeTtcCentimes: 0,
      daysChange: 30,
      status: 'signe',
    });
    await data('amendments.approve', ventes(), { amendmentId: saved.id, approvedOn: '2026-02-15' });
    expect((await data<Row>('contracts.get', ventes(), { contractId: K })).deadline).toMatchObject({ extensionDays: 30 });
  });

  it('a revision typed while the rate existed, rate removed afterwards: the décompte is still refused (terms_incomplete)', async () => {
    const K2 = (await data<{ id: string }>('contracts.create', ventes(), {
      clientEventId: randomUUID(), number: 'M-REV-2', object: 'Taux retiré', nature: 'travaux', clientKind: 'public', customerId: c.p.customer,
      approvalNotifiedOn: '2026-01-05', executionDays: 90,
      lines: [{ kind: 'prix', priceNo: '1', designation: 'Travaux', unit: 'm3', quantity: 100, unitPriceCentimes: 5000, vatRateBp: 2000 }],
    })).id;
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: K2 })).checkId);
    const D2 = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K2, periodTo: '2026-02-28' })).id;
    await data('decomptes.save', ventes(), { decompteId: D2, adjustments: [{ code: 'revision_prix', label: 'Révision', sign: 1, amountCumOursCentimes: 5000 }] });
    await data('contracts.update_terms', ventes(), { contractId: K2, terms: { revisionVatRateBp: null } });
    const after = await op('decomptes.propose', ventes(), { decompteId: D2 });
    const read = await op('decomptes.get', ventes(), { decompteId: D2 });
    // refused at the next step that computes it, never a silent 0 % revision
    expect([after.body.code, read.body.code]).toContain('terms_incomplete');
  });

  it('subjectLabel without contracts.view: the décompte check has no label; guarantees.list without tenders.view: 403', async () => {
    const net = (await data<Row & { ours: { cumulative: { net: number } } }>('decomptes.get', ventes(), { decompteId: D })).ours.cumulative.net;
    await data('decomptes.record_approved', ventes(), { decompteId: D, approvedOn: '2026-03-10', buyerNetCumCentimes: net });
    await data('decomptes.request_check', ventes(), { decompteId: D });
    // two custom roles of company A, made by the owner: a checker without contracts.view, a contracts reader without tenders.view
    const roleOf = async (name: string, codes: string[], who: Role) =>
      t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, async (q) => {
        const [r] = await q<{ id: string }>('SELECT app.create_role($1, NULL, false)::text AS id', [name]);
        await q('SELECT app.set_role_permissions($1, $2::text[])', [r!.id, codes]);
        await q('SELECT app.set_member_role($1, $2)', [A.userIds[who], r!.id]);
      });
    await roleOf('Vérif sans marchés', ['text.check', 'partners.view'], 'office');
    await roleOf('Marchés sans AO', ['contracts.view'], 'rh');
    const page = await data<{ rows: Row[] }>('checks.page', tok(A, 'office'), {});
    expect(page.rows.find((r) => r.subjectId === D)).toMatchObject({ subjectType: 'decompte_approved', subjectLabel: null });
    const waiting = await data<Row[]>('checks.waiting', tok(A, 'office'), { includePartnerName: true });
    expect(waiting.find((r) => r.subjectId === D)).toMatchObject({ subjectLabel: null });
    // the template checker (contracts.view) sees it
    expect((await data<{ rows: Row[] }>('checks.page', checker(), {})).rows.find((r) => r.subjectId === D)).toMatchObject({ subjectLabel: 'M-REV-1 — n° 1' });
    // the contract is readable; its guarantees are not (row security on guarantees: tenders.view), not even their count
    expect((await data<Row>('contracts.get', tok(A, 'rh'), { contractId: K })).guaranteeCount).toBe(0);
    expect(await op('guarantees.list', tok(A, 'rh'), { contractId: K })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});

describe('W2-B review S1: an older line total follows a quantity change in proportion', () => {
  it('cost 100,00 for 3 (no unit cost) -> quantity 6 -> 200,00; shown 33,33 per unit', async () => {
    const T = (await data<{ id: string }>('tenders.create', ventes(), { clientEventId: randomUUID(), reference: 'AO-LEGACY', buyerName: 'Commune Test', object: 'Voirie', nature: 'travaux', submissionDeadline: '2030-07-01T11:00' })).id;
    const L = (await data<{ id: string }>('tender_lines.save', owner(), { tenderId: T, fields: { designation: 'Ancienne ligne', unit: 'U', quantity: 3, unitPriceCentimes: 5000, vatRateBp: 2000, estimatedCostCentimes: 10_000 } })).id;
    await data('tender_lines.save', ventes(), { tenderId: T, lineId: L, fields: { quantity: 6 } });
    const got = await data<{ lines: Row[]; totals: Row[] }>('tender_lines.list', owner(), { tenderId: T });
    expect(got.lines[0]).toMatchObject({ estimatedCostCentimes: 20_000, estimatedUnitCostCentimes: 3333 });
    expect(got.totals.find((x) => x.isTotal)).toMatchObject({ htCentimes: 30_000, costCentimes: 20_000 });
  });
});
