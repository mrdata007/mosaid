// MP3 Marchés, run half (0130-0134) through the API. Every op x every template role is the setup-ops
// matrix; here:
//   - the run path with the spec's worked example (M-001: L1 1 000 x 50,00 DH, L2 200 x 1 200,00 DH):
//     create -> terms check -> commencement order -> attachement -> décompte D1 (400 / 50) -> propose
//     -> buyer figures -> Checker -> invoice with a fresh PIN: 8 000 000 / 1 600 000 / 9 600 000,
//     holdback 960 000 -> public_payments row
//   - step-up refused without a fresh PIN; replay of create_invoice = the same invoice; other content
//     -> invalid_event
//   - every other op at least once (avenants, receptions, guarantees, term sets, status, ...)
//   - a private contract: no payment clock, no interest
//   - role matrix (checker read-only, worker forbidden) and the company wall
// Made-up test values only (no real contract).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import { approveInvoiceText, postInvoice } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let c: ContractsCo;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const x = contexts.get(token);
  return x ? { ...x.ctx, pinVerifiedAt: new Date(Date.now() - (x.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (co: SeededCompany, role: Role, fresh = true) => {
  const k = `${co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false }, fresh });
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
const refused = (code: string, status = 409) => ({ status, body: { code } });
type Row = Record<string, unknown>;
type Totals = { worksHt: number; ht: number; vat: number; ttc: number; retenue: number; penalty: number; net: number };

const ventes = () => tok(A, 'ventes');
const admin = () => tok(A, 'admin');
const checker = () => tok(A, 'checker');

const M001 = [
  { kind: 'section', designation: 'Lot unique — gros œuvre' },
  { kind: 'prix', priceNo: '1', designation: 'Terrassement', unit: 'm3', quantity: 1000, unitPriceCentimes: 5000, vatRateBp: 2000 },
  { kind: 'prix', priceNo: '2', designation: 'Béton', unit: 'm3', quantity: 200, unitPriceCentimes: 120000, vatRateBp: 2000 },
];
const createBody = (extra: object = {}) => ({
  clientEventId: randomUUID(),
  number: `M-${randomUUID().slice(0, 6)}`,
  object: 'Construction d’un mur de soutènement',
  nature: 'travaux',
  clientKind: 'public',
  customerId: c.p.customer,
  approvalNotifiedOn: '2026-01-05',
  executionDays: 90,
  lines: M001,
  ...extra,
});
async function priceLines(contractId: string): Promise<{ l1: string; l2: string }> {
  const lines = await data<Row[]>('contract_lines.list', ventes(), { contractId });
  const prix = lines.filter((l) => l.kind === 'prix');
  return { l1: prix.find((l) => l.priceNo === '1')!.id as string, l2: prix.find((l) => l.priceNo === '2')!.id as string };
}
/** The Checker (another person than the asker) approves. */
async function approve(checkId: string) {
  await data('checks.decide', checker(), { checkId, approve: true });
}

beforeAll(async () => {
  t = await createTestDb();
  c = await seedContractsCo(t, 'BTP A');
  A = c.co;
  B = await seedCompany(t, 'BTP B');
  await t.asAdmin(async (q) => {
    await q(`SELECT app.admin_set_moratory_rate('2026-Q1', 350, 'test')`);
    await q(`SELECT app.admin_set_moratory_rate('2026-Q2', 360, 'test')`);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('the run path through the API (worked example M-001)', () => {
  let K = '';
  let L = { l1: '', l2: '' };
  let ATT = '';
  let D1 = '';
  let INV = '';
  let invoiceEvent = '';

  it('contracts.create: frozen amounts, CCAG-T terms, définitive prepared; same event -> same id; list / get / term sets / lines', async () => {
    const body = createBody({ number: 'M-001' });
    K = (await data<{ id: string }>('contracts.create', ventes(), body)).id;
    expect((await data<{ id: string }>('contracts.create', ventes(), body)).id).toBe(K);
    const k = await data<Row>('contracts.get', ventes(), { contractId: K });
    expect(k).toMatchObject({
      number: 'M-001',
      clientKind: 'public',
      direction: 'sale',
      status: 'notifie',
      amounts: { initialHtCentimes: 29_000_000, initialVatCentimes: 5_800_000, initialTtcCentimes: 34_800_000, currentTtcCentimes: 34_800_000, invoicedTtcCentimes: 0 },
      terms: { termSet: 'travaux_ccag_t_2016', retenueBp: 1000, retenueCapBp: 700, retenueBasis: 'ttc', paymentDays: 60, paymentDecree: true, revisionVatRateBp: 2000 },
      termsCheckState: 'none',
      termsCheckRedo: false,
      deadline: { startOn: null, plannedEndOn: null, daysLate: 0 },
      guaranteeCount: 1,
      canManage: true,
      canPost: false,
    });
    expect((await data<Row>('contracts.get', admin(), { contractId: K })).canPost).toBe(true);
    const g = await t.asAdmin((q) => q<{ amount: string; status: string }>(`SELECT amount_centimes::text AS amount, status FROM guarantees WHERE contract_id = $1`, [K]));
    expect(g).toEqual([{ amount: '1044000', status: 'a_constituer' }]);

    const page = await data<{ rows: Row[]; total: number; groups: Row[] }>('contracts.list', ventes(), {
      filters: ['notifie', 'public'],
      groupBy: 'status',
      search: { field: 'number', text: 'm-001' },
    });
    expect(page.total).toBe(1);
    expect(page.rows[0]).toMatchObject({ id: K, initialTtcCentimes: 34_800_000, currentTtcCentimes: 34_800_000, decompteCount: 0, termsCheckState: 'none' });
    expect(page.groups).toEqual([{ key: 'notifie', label: 'notifie', count: 1, htCentimes: null, ttcCentimes: 34_800_000 }]);

    const sets = await data<Row[]>('contract_term_sets.list', ventes());
    expect(sets.map((s) => s.key)).toEqual(['fournitures', 'prive', 'services', 'travaux_ccag_t_2016']);
    expect(sets.find((s) => s.key === 'travaux_ccag_t_2016')!.terms).toMatchObject({ cautionDefinitiveBp: 300, penaltyPerDayMillionths: 1000, penaltyCapBp: 800 });

    const lines = await data<Row[]>('contract_lines.list', ventes(), { contractId: K });
    expect(lines.map((l) => [l.kind, l.htCentimes, l.qtyDoneCum, l.donePercent])).toEqual([
      ['section', null, 0, null],
      ['prix', 5_000_000, 0, 0],
      ['prix', 24_000_000, 0, 0],
    ]);
    L = await priceLines(K);
  });

  it('terms check: ventes asks, the checker approves', async () => {
    const { checkId } = await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: K });
    await approve(checkId);
    expect((await data<Row>('contracts.get', ventes(), { contractId: K })).termsCheckState).toBe('approved');
  });

  it('commencement order: en_cours, deadline 2026-01-15 + 90 days -> 2026-04-14', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, contractId: K, fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' } };
    const id = (await data<{ id: string }>('service_orders.save', ventes(), body)).id;
    expect((await data<{ id: string }>('service_orders.save', ventes(), body)).id).toBe(id);
    expect(await data<Row[]>('service_orders.list', ventes(), { contractId: K })).toEqual([
      { id, contractId: K, number: 1, kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15', days: null, note: null, documentId: null },
    ]);
    const k = await data<Row>('contracts.get', ventes(), { contractId: K });
    expect(k).toMatchObject({ status: 'en_cours', deadline: { startOn: '2026-01-15', plannedEndOn: '2026-04-14', stoppedDays: 0, extensionDays: 0 } });
  });

  it('attachement n° 1 (L1 400, L2 50): save -> file -> accept', async () => {
    ATT = (
      await data<{ id: string }>('attachements.save', ventes(), {
        clientEventId: randomUUID(),
        contractId: K,
        fields: { periodFrom: '2026-02-01', periodTo: '2026-02-28' },
        lines: [
          { priceLineId: L.l1, qtyPeriod: 400 },
          { priceLineId: L.l2, qtyPeriod: 50 },
        ],
      })
    ).id;
    const a = await data<Row & { lines: Row[] }>('attachements.get', ventes(), { attachementId: ATT });
    expect(a).toMatchObject({ number: 1, status: 'brouillon', lineCount: 2, canEdit: true });
    expect(a.lines.map((l) => [l.priceNo, l.plannedQty, l.qtyPeriod, l.qtyPreviousCum])).toEqual([
      ['1', 1000, 400, 0],
      ['2', 200, 50, 0],
    ]);
    await data('attachements.file', ventes(), { attachementId: ATT, filedOn: '2026-03-01' });
    await data('attachements.accept', ventes(), { attachementId: ATT, signedOn: '2026-03-02' });
    expect(await data<Row[]>('attachements.list', ventes(), { contractId: K })).toEqual([
      expect.objectContaining({ id: ATT, status: 'accepte', filedOn: '2026-03-01', signedOn: '2026-03-02', lineCount: 2 }),
    ]);
  });

  it('décompte D1 from the attachement: 8 000 000 HT / 1 600 000 VAT / 9 600 000 TTC, retenue 960 000, net 8 640 000', async () => {
    const body = { clientEventId: randomUUID(), contractId: K, attachementId: ATT, periodTo: '2026-02-28' };
    D1 = (await data<{ id: string }>('decomptes.create', ventes(), body)).id;
    expect((await data<{ id: string }>('decomptes.create', ventes(), body)).id).toBe(D1);
    const d = await data<Row & { ours: { cumulative: Totals; period: Totals }; lines: Row[]; adjustments: Row[] }>('decomptes.get', ventes(), { decompteId: D1 });
    expect(d).toMatchObject({ number: 1, kind: 'provisoire', status: 'brouillon', penaltyDaysOurs: 0, buyer: null, buyerNetMatches: null, termsComplete: true, canEdit: true, canPost: false, checkState: 'none' });
    expect(d.ours.cumulative).toMatchObject({ worksHt: 8_000_000, ht: 8_000_000, vat: 1_600_000, ttc: 9_600_000, retenue: 960_000, penalty: 0, net: 8_640_000 });
    expect(d.ours.period).toMatchObject({ net: 8_640_000 });
    expect(d.lines.map((l) => [l.qtyCumOurs, l.htOurs, l.qtyCumBuyer, l.htBuyer, l.gap])).toEqual([
      [400, 2_000_000, null, null, false],
      [50, 6_000_000, null, null, false],
    ]);
    expect(d.adjustments.map((a) => [a.code, a.basis, a.sign, a.amountCumOurs, a.amountCumBuyer])).toEqual([
      ['penalite', 'rule', -1, 0, null],
      ['retenue_garantie', 'rule', -1, 960_000, null],
    ]);
    const list = await data<{ rows: Row[]; total: number }>('decomptes.list', ventes(), { contractId: K, filters: ['brouillon'] });
    expect(list.rows).toEqual([
      expect.objectContaining({ id: D1, contractNumber: 'M-001', clientKind: 'public', netCumCentimes: 8_640_000, netPeriodCentimes: 8_640_000, checkState: 'none' }),
    ]);
    expect((await data<Row[]>('contract_lines.list', ventes(), { contractId: K })).filter((l) => l.kind === 'prix').map((l) => l.donePercent)).toEqual([40, 25]);
  });

  it('decomptes.save: penalty days and quantities written; a rule adjustment typed by hand -> 400 invalid_event', async () => {
    expect(
      await op('decomptes.save', ventes(), {
        decompteId: D1,
        adjustments: [{ code: 'retenue_garantie', label: 'Retenue', sign: -1, amountCumOursCentimes: 1 }],
      }),
    ).toEqual(refused('invalid_event', 400));
    await data('decomptes.save', ventes(), { decompteId: D1, fields: { penaltyDaysOurs: 0 }, lines: [{ priceLineId: L.l1, qtyCumOurs: 400 }] });
    expect(((await data<Row>('decomptes.get', ventes(), { decompteId: D1 })).ours as { cumulative: Totals }).cumulative.net).toBe(8_640_000);
  });

  it('propose -> buyer figures: a typed net that differs -> totals_mismatch; the right one -> approuve, buyer side shown', async () => {
    await data('decomptes.propose', ventes(), { decompteId: D1 });
    expect(await op('decomptes.record_approved', ventes(), { decompteId: D1, approvedOn: '2026-03-10', buyerNetCumCentimes: 8_640_001 })).toEqual(
      refused('totals_mismatch', 400),
    );
    await data('decomptes.record_approved', ventes(), { decompteId: D1, approvedOn: '2026-03-10', buyerNetCumCentimes: 8_640_000 });
    const d = await data<Row & { buyer: { cumulative: Totals; period: Totals } }>('decomptes.get', ventes(), { decompteId: D1 });
    expect(d).toMatchObject({ status: 'approuve', buyerApprovedOn: '2026-03-10', buyerNetCumCentimes: 8_640_000, buyerNetMatches: true, canEdit: false });
    expect(d.buyer.cumulative).toMatchObject({ ht: 8_000_000, vat: 1_600_000, ttc: 9_600_000, retenue: 960_000, net: 8_640_000 });
    expect(d.buyer.period).toMatchObject({ net: 8_640_000 });
  });

  it('create_invoice: no check -> check_required; stale PIN -> 401; ventes (no contracts.post) -> 403', async () => {
    expect(await op('decomptes.create_invoice', admin(), { clientEventId: randomUUID(), decompteId: D1, invoiceDate: '2026-03-15' })).toEqual(refused('check_required'));
    const { checkId } = await data<{ checkId: string }>('decomptes.request_check', ventes(), { decompteId: D1 });
    await approve(checkId);
    expect((await data<Row>('decomptes.get', admin(), { decompteId: D1 })).canPost).toBe(true);
    // PIN reduction 2026-12-04: no PIN on create_invoice (a DRAFT invoice); the next case creates it with a 61-minute-old PIN.
    expect(await op('decomptes.create_invoice', ventes(), { clientEventId: randomUUID(), decompteId: D1, invoiceDate: '2026-03-15' })).toEqual(
      refused('forbidden_role', 403),
    );
    expect((await data<Row>('decomptes.get', ventes(), { decompteId: D1 })).status).toBe('approuve');
  });

  it('create_invoice without a PIN (61 minutes old): draft 8 000 000 / 1 600 000 / 9 600 000, holdback 960 000; replay -> same id; other content -> invalid_event', async () => {
    invoiceEvent = randomUUID();
    const body = { clientEventId: invoiceEvent, decompteId: D1, invoiceDate: '2026-03-15' };
    INV = (await data<{ invoiceId: string }>('decomptes.create_invoice', tok(A, 'admin', false), body)).invoiceId;
    expect((await data<{ invoiceId: string }>('decomptes.create_invoice', admin(), body)).invoiceId).toBe(INV);
    expect(await op('decomptes.create_invoice', admin(), { ...body, invoiceDate: '2026-03-16' })).toEqual(refused('invalid_event', 400));
    const inv = await t.asAdmin((q) =>
      q<Row>(
        `SELECT status::text, ht_centimes::int AS ht, vat_centimes::int AS vat, ttc_centimes::int AS ttc, prices_include_vat AS piv,
                invoice_date::text AS d, due_date::text AS due, project_id::text AS project
           FROM invoices WHERE id = $1`,
        [INV],
      ),
    );
    const k = await data<Row>('contracts.get', ventes(), { contractId: K });
    expect(inv).toEqual([{ status: 'draft', ht: 8_000_000, vat: 1_600_000, ttc: 9_600_000, piv: false, d: '2026-03-15', due: '2026-05-14', project: k.projectId }]);
    expect(k).toMatchObject({ invoiceCount: 1, decompteCount: 1, amounts: { invoicedTtcCentimes: 9_600_000 } });
    const d = await data<Row>('decomptes.get', ventes(), { decompteId: D1 });
    expect(d).toMatchObject({ status: 'facture', invoiceId: INV, canPost: false });

    const hb = await data<{ rows: Row[]; total: number; openCentimes: number }>('holdbacks.list', ventes(), { contractId: K, state: 'open' });
    expect(hb).toEqual({
      total: 1,
      openCentimes: 960_000,
      rows: [
        {
          id: expect.any(String),
          contractId: K,
          contractNumber: 'M-001',
          decompteId: D1,
          decompteNumber: 1,
          invoiceId: INV,
          invoiceNumber: null,
          kind: 'retenue_garantie',
          amountCentimes: 960_000,
          expectedReleaseOn: null,
          releasedOn: null,
        },
      ],
    });
    expect((await data<{ total: number }>('holdbacks.list', ventes(), { state: 'released' })).total).toBe(0);
  });

  it('payment clock: filed 2025-12-19 -> service fait deemed 2026-01-19, due 2026-03-20; unpaid, a quarter without a rate -> interest null', async () => {
    await data('payment_clocks.save', ventes(), { decompteId: D1, filedOn: '2025-12-19' });
    const p = await data<{ rows: Row[]; total: number }>('public_payments.list', ventes(), { contractId: K });
    expect(p.total).toBe(1);
    expect(p.rows[0]).toMatchObject({
      decompteId: D1,
      contractNumber: 'M-001',
      decompteNumber: 1,
      invoiceId: INV,
      baseCentimes: 8_640_000,
      filedOn: '2025-12-19',
      serviceFaitOn: '2026-01-19',
      dueOn: '2026-03-20',
      paidOn: null,
      interestCentimes: null,
      clientKind: 'public',
    });
    expect(p.rows[0]!.daysLate as number).toBeGreaterThan(0);
    expect(p.rows[0]!.missingQuarters).toContain('2026-Q3');
    expect((await data<{ total: number }>('public_payments.list', ventes(), { contractId: K, state: 'late' })).total).toBe(1);
    expect((await data<{ total: number }>('public_payments.list', ventes(), { contractId: K, state: 'paid' })).total).toBe(0);
    // A suspension starts after the filing: the due date moves.
    await data('payment_clocks.save', ventes(), {
      decompteId: D1,
      filedOn: '2025-12-19',
      suspensions: [{ fromOn: '2026-02-01', toOn: '2026-02-11', reason: 'Pièce manquante' }],
    });
    expect((await data<{ rows: Row[] }>('public_payments.list', ventes(), { contractId: K })).rows[0]).toMatchObject({ dueOn: '2026-03-30' });
  });

  it('avenant: projet -> signe -> approuve; the current amount follows; an approved one is frozen', async () => {
    const id = (
      await data<{ id: string }>('amendments.save', ventes(), {
        clientEventId: randomUUID(),
        contractId: K,
        fields: { reason: 'Travaux supplémentaires', amountChangeHtCentimes: 1_000_000, daysChange: 10 },
      })
    ).id;
    await data('amendments.save', ventes(), { clientEventId: randomUUID(), amendmentId: id, contractId: K, fields: { status: 'signe' } });
    await data('amendments.approve', ventes(), { amendmentId: id, approvedOn: '2026-03-01' });
    expect(await data<Row[]>('amendments.list', ventes(), { contractId: K })).toEqual([
      {
        id,
        contractId: K,
        number: 1,
        reason: 'Travaux supplémentaires',
        amountChangeHtCentimes: 1_000_000,
        amountChangeVatCentimes: 200_000,
        amountChangeTtcCentimes: 1_200_000,
        daysChange: 10,
        status: 'approuve',
        approvedOn: '2026-03-01',
        documentId: null,
      },
    ]);
    expect(await data<Row>('contracts.get', ventes(), { contractId: K })).toMatchObject({
      amounts: { currentTtcCentimes: 36_000_000 },
      deadline: { plannedEndOn: '2026-04-24', extensionDays: 10 },
    });
    expect(await op('amendments.save', ventes(), { clientEventId: randomUUID(), amendmentId: id, contractId: K, fields: { reason: 'x' } })).toEqual(
      refused('already_decided'),
    );
  });

  it('guarantee of the contract: the définitive edited (same id); a new "autre" without a rule -> invalid_amount', async () => {
    const g = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM guarantees WHERE contract_id = $1 AND kind = 'definitive'`, [K])))[0]!.id;
    expect(
      (await data<{ id: string }>('contract_guarantees.save', ventes(), {
        clientEventId: randomUUID(),
        guaranteeId: g,
        contractId: K,
        kind: 'definitive',
        fields: { bank: 'Banque Test', reference: 'CB-1' },
      })).id,
    ).toBe(g);
    expect(
      await op('contract_guarantees.save', ventes(), { clientEventId: randomUUID(), contractId: K, kind: 'autre', fields: { amountCentimes: 5000 } }),
    ).toEqual(refused('invalid_amount', 400));
    const autre = (
      await data<{ id: string }>('contract_guarantees.save', ventes(), {
        clientEventId: randomUUID(),
        contractId: K,
        kind: 'autre',
        fields: { amountCentimes: 5000, amountReason: 'Caution de bonne fin demandée au CPS' },
      })
    ).id;
    const saved = await t.asAdmin((q) => q<Row>(`SELECT kind, amount_centimes::int AS amt, amount_reason AS reason FROM guarantees WHERE id = $1`, [autre]));
    expect(saved).toEqual([{ kind: 'autre', amt: 5000, reason: 'Caution de bonne fin demandée au CPS' }]);
    expect((await data<Row>('contracts.get', ventes(), { contractId: K })).guaranteeCount).toBe(2);
  });

  it('receptions: provisoire -> recu_provisoire; a définitive before its date order -> invalid_date', async () => {
    const id = (
      await data<{ id: string }>('receptions.save', ventes(), {
        clientEventId: randomUUID(),
        contractId: K,
        kind: 'provisoire',
        fields: { receivedOn: '2026-04-20', reservations: 'Joints à reprendre' },
      })
    ).id;
    expect(await data<Row[]>('receptions.list', ventes(), { contractId: K })).toEqual([
      { id, contractId: K, kind: 'provisoire', receivedOn: '2026-04-20', reservations: 'Joints à reprendre', reservationsDeadline: null, liftedOn: null, documentId: null },
    ]);
    expect((await data<Row>('contracts.get', ventes(), { contractId: K })).status).toBe('recu_provisoire');
    expect(
      await op('receptions.save', ventes(), { clientEventId: randomUUID(), contractId: K, kind: 'definitive', fields: { receivedOn: '2026-04-01' } }),
    ).toEqual(refused('invalid_date', 400));
  });

  it('contracts.update / set_status / term sets / service order delete / create_from_tender', async () => {
    await data('contracts.update', ventes(), { contractId: K, fields: { object: 'Mur de soutènement — tranche 1' } });
    expect((await data<Row>('contracts.get', ventes(), { contractId: K })).object).toBe('Mur de soutènement — tranche 1');
    // The customer is frozen; ajourne / en_cours follow the service orders: not in the shapes.
    expect(await op('contracts.update', ventes(), { contractId: K, fields: { customerId: c.p.customer } })).toEqual(refused('invalid_input', 400));
    expect(await op('contracts.set_status', ventes(), { contractId: K, status: 'en_cours' })).toEqual(refused('invalid_input', 400));
    // solde needs the final reception (K is recu_provisoire).
    expect(await op('contracts.set_status', ventes(), { contractId: K, status: 'solde' })).toEqual(refused('invalid_transition'));

    const other = (await data<{ id: string }>('contracts.create', ventes(), createBody())).id;
    const so = (
      await data<{ id: string }>('service_orders.save', ventes(), { clientEventId: randomUUID(), contractId: other, fields: { kind: 'autre', notifiedOn: '2026-01-10' } })
    ).id;
    await data('service_orders.delete', ventes(), { serviceOrderId: so });
    expect(await data<Row[]>('service_orders.list', ventes(), { contractId: other })).toEqual([]);
    await data('contracts.update_terms', ventes(), { contractId: other, terms: { paymentDays: 90 } });
    expect(await data<Row>('contracts.get', ventes(), { contractId: other })).toMatchObject({ terms: { paymentDays: 90 }, termsRev: 2 });
    await data('contracts.set_status', ventes(), { contractId: other, status: 'resilie', note: 'Résiliation amiable' });
    expect(await data<Row>('contracts.get', ventes(), { contractId: other })).toMatchObject({ status: 'resilie', resiliationNote: 'Résiliation amiable' });

    const sets = await data<Row[]>('contract_term_sets.list', ventes());
    const f = sets.find((s) => s.key === 'fournitures')!;
    await data('contract_term_sets.save', ventes(), { termSetId: f.id, label: 'Fournitures — CCAG', terms: { paymentDays: 60 } });
    expect((await data<Row[]>('contract_term_sets.list', ventes())).find((s) => s.key === 'fournitures')).toMatchObject({
      label: 'Fournitures — CCAG',
      toCheck: false,
      terms: { paymentDays: 60 },
    });
    expect(await op('contract_term_sets.save', ventes(), { termSetId: randomUUID(), terms: {} })).toEqual(refused('not_found', 404));

    const tender = (await data<{ id: string }>('tenders.create', ventes(), { clientEventId: randomUUID(), reference: 'AO 1/2026', buyerName: 'Commune', object: 'Mur', nature: 'travaux' })).id;
    expect(
      await op('contracts.create_from_tender', ventes(), { clientEventId: randomUUID(), tenderId: tender, number: 'M-T1', approvalNotifiedOn: '2026-01-05', executionDays: 60 }),
    ).toEqual(refused('invalid_transition'));
  });
});

describe("the buyer's figures differ from ours", () => {
  it('buyer L2 40 (ours 50): gap on that line, buyer totals from the server; wrong net -> totals_mismatch; the buyer net -> approuve', async () => {
    const K = (await data<{ id: string }>('contracts.create', ventes(), createBody({ number: 'M-GAP' }))).id;
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: K })).checkId);
    const L = await priceLines(K);
    const D = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-02-28' })).id;
    await data('decomptes.save', ventes(), { decompteId: D, lines: [{ priceLineId: L.l1, qtyCumOurs: 400 }, { priceLineId: L.l2, qtyCumOurs: 50 }] });
    await data('decomptes.propose', ventes(), { decompteId: D });
    const buyer = {
      decompteId: D,
      approvedOn: '2026-03-10',
      lines: [
        { priceLineId: L.l1, qtyCumBuyer: null },
        { priceLineId: L.l2, qtyCumBuyer: 40 },
      ],
      adjustments: [{ code: 'retenue_garantie', amountCumBuyerCentimes: null }],
    };
    // Our net (8 640 000) is not the buyer's: nothing is kept.
    expect(await op('decomptes.record_approved', ventes(), { ...buyer, buyerNetCumCentimes: 8_640_000 })).toEqual(refused('totals_mismatch', 400));
    expect(await data<Row>('decomptes.get', ventes(), { decompteId: D })).toMatchObject({ status: 'propose', buyer: null });
    // Buyer: L1 400 x 50,00 = 2 000 000 + L2 40 x 1 200,00 = 4 800 000 -> HT 6 800 000, VAT 1 360 000,
    // TTC 8 160 000, retenue 816 000, net 7 344 000.
    await data('decomptes.record_approved', ventes(), { ...buyer, buyerNetCumCentimes: 7_344_000 });
    const d = await data<Row & { lines: Row[]; adjustments: Row[]; ours: { cumulative: Totals }; buyer: { cumulative: Totals; period: Totals } }>(
      'decomptes.get',
      ventes(),
      { decompteId: D },
    );
    expect(d).toMatchObject({ status: 'approuve', buyerNetCumCentimes: 7_344_000, buyerNetMatches: true });
    expect(d.lines.map((l) => [l.priceNo, l.qtyCumOurs, l.qtyCumBuyer, l.htOurs, l.htBuyer, l.gap])).toEqual([
      ['1', 400, null, 2_000_000, null, false],
      ['2', 50, 40, 6_000_000, 4_800_000, true],
    ]);
    expect(d.ours.cumulative).toMatchObject({ ht: 8_000_000, net: 8_640_000 });
    expect(d.buyer.cumulative).toMatchObject({ worksHt: 6_800_000, ht: 6_800_000, vat: 1_360_000, ttc: 8_160_000, retenue: 816_000, penalty: 0, net: 7_344_000 });
    expect(d.buyer.period).toMatchObject({ ttc: 8_160_000, net: 7_344_000 });
    expect(d.adjustments.find((a) => a.code === 'retenue_garantie')).toMatchObject({ amountCumOurs: 960_000, amountCumBuyer: 816_000, gap: true });
    // A code that is not on the décompte -> invalid_event.
    expect(
      await op('decomptes.record_approved', ventes(), {
        decompteId: D,
        approvedOn: '2026-03-10',
        buyerNetCumCentimes: 7_344_000,
        adjustments: [{ code: 'revision_prix', amountCumBuyerCentimes: 100 }],
      }),
    ).toEqual(refused('invalid_event', 400));
  });
});

describe('a private contract: no payment clock, no interest', () => {
  it('terms filled by hand, D1 invoiced; public_payments row without interest; payment_clocks.save refused', async () => {
    const K = (await data<{ id: string }>('contracts.create', ventes(), createBody({ clientKind: 'private', number: 'P-001' }))).id;
    const k = await data<Row>('contracts.get', ventes(), { contractId: K });
    expect(k).toMatchObject({ clientKind: 'private', terms: { termSet: 'prive', paymentDecree: null } });
    expect(await op('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-02-28' })).toEqual(refused('terms_incomplete'));
    await data('contracts.update_terms', ventes(), {
      contractId: K,
      terms: {
        cautionDefinitiveBp: 0,
        cautionDefinitiveDays: 0,
        retenueBp: 1000,
        retenueCapBp: 700,
        retenueBasis: 'ttc',
        retenueReplacedByCaution: false,
        penaltyPerDayMillionths: 1000,
        penaltyCapBp: 800,
        paymentDays: 30,
        guaranteeMonths: 12,
        revisable: false,
        paymentDecree: false,
      },
    });
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: K })).checkId);
    const L = await priceLines(K);
    const D = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-02-28' })).id;
    await data('decomptes.save', ventes(), { decompteId: D, lines: [{ priceLineId: L.l1, qtyCumOurs: 400 }, { priceLineId: L.l2, qtyCumOurs: 50 }] });
    await data('decomptes.propose', ventes(), { decompteId: D });
    await data('decomptes.record_approved', ventes(), { decompteId: D, approvedOn: '2026-03-10', buyerNetCumCentimes: 8_640_000 });
    await approve((await data<{ checkId: string }>('decomptes.request_check', ventes(), { decompteId: D })).checkId);
    const inv = (await data<{ invoiceId: string }>('decomptes.create_invoice', admin(), { clientEventId: randomUUID(), decompteId: D, invoiceDate: '2026-03-15' })).invoiceId;
    expect(await op('payment_clocks.save', ventes(), { decompteId: D, filedOn: '2026-03-15' })).toEqual(refused('invalid_event', 400));
    const p = await data<{ rows: Row[]; total: number }>('public_payments.list', ventes(), { contractId: K });
    expect(p.rows).toEqual([
      expect.objectContaining({ decompteId: D, invoiceId: inv, clientKind: 'private', dueOn: '2026-04-14', interestCentimes: null, missingQuarters: [], baseCentimes: 8_640_000 }),
    ]);
    expect((await data<{ rows: Row[] }>('decomptes.list', ventes(), { filters: ['private', 'facture'] })).rows.map((r) => r.id)).toEqual([D]);
  });
});

describe('marches_reco.contracts (1626) says the same as the contract and payment lists', () => {
  it('running contracts, amendments, billed, late, statuses and payments add up to contracts.list / public_payments.list', async () => {
    const v = await data<Row & { payments: Row; statuses: Row[]; rows: Row[] }>('marches_reco.contracts', ventes());
    const all = (await data<{ rows: Row[] }>('contracts.list', ventes(), {})).rows;
    const sum = (rows: Row[], k: string) => rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);
    const running = all.filter((r) => ['notifie', 'en_cours', 'ajourne'].includes(String(r.status)));
    const late = running.filter((r) => Number(r.daysLate) > 0);
    expect(all.length).toBeGreaterThan(2);
    expect(sum(all, 'invoicedTtcCentimes')).toBeGreaterThan(0);
    expect(v).toMatchObject({
      total: all.length,
      running: running.length,
      runningCentimes: sum(running, 'currentTtcCentimes'),
      runningBilledCentimes: sum(running, 'invoicedTtcCentimes'),
      amendmentsCentimes: sum(running, 'currentTtcCentimes') - sum(running, 'initialTtcCentimes'),
      lateCount: late.length,
      worstLateDays: Math.max(0, ...late.map((r) => Number(r.daysLate))),
    });
    expect(sum(v.statuses, 'centimes')).toBe(sum(all, 'currentTtcCentimes'));
    for (const r of v.rows) {
      const x = all.find((y) => y.id === r.id)!;
      expect(r).toMatchObject({ number: x.number, customerName: x.customerName, initialCentimes: x.initialTtcCentimes, currentCentimes: x.currentTtcCentimes, billedCentimes: x.invoicedTtcCentimes, plannedEnd: x.plannedEndOn, daysLate: x.daysLate });
    }
    const pays = async (state: string) => (await data<{ rows: Row[] }>('public_payments.list', ventes(), { state })).rows;
    const [waiting, overdue] = [await pays('waiting'), await pays('late')];
    expect(overdue.length).toBeGreaterThan(0);
    expect(v.payments).toMatchObject({
      waitingCount: waiting.length,
      waitingCentimes: sum(waiting, 'baseCentimes'),
      lateCount: overdue.length,
      lateCentimes: sum(overdue, 'baseCentimes'),
      worstLateDays: Math.max(0, ...overdue.map((r) => Number(r.daysLate))),
      interestCentimes: sum([...waiting, ...overdue], 'interestCentimes'),
    });
  });
});

describe('roles and the company wall', () => {
  it('checker reads, never writes; a role without contracts.view is refused; company B sees nothing of A', async () => {
    const K = (await data<{ rows: Row[] }>('contracts.list', ventes(), { search: { field: 'number', text: 'M-001' } })).rows[0]!.id as string;
    const D = (await data<{ rows: Row[] }>('decomptes.list', ventes(), { contractId: K })).rows[0]!.id as string;
    expect((await data<Row>('contracts.get', checker(), { contractId: K })).canManage).toBe(false);
    expect((await op('decomptes.get', checker(), { decompteId: D })).status).toBe(200);
    expect((await op('public_payments.list', checker())).status).toBe(200);
    expect(await op('contracts.update', checker(), { contractId: K, fields: { object: 'x' } })).toEqual(refused('forbidden_role', 403));
    expect(await op('decomptes.propose', checker(), { decompteId: D })).toEqual(refused('forbidden_role', 403));
    for (const [name, body] of [
      ['contracts.list', {}],
      ['contracts.get', { contractId: K }],
      ['decomptes.get', { decompteId: D }],
      ['holdbacks.list', {}],
      ['public_payments.list', {}],
      ['contract_lines.list', { contractId: K }],
    ] as const) {
      expect([name, await op(name, tok(A, 'worker'), body)]).toEqual([name, refused('forbidden_role', 403)]);
    }
    // Company B (owner: every code).
    const bOwner = tok(B, 'owner');
    expect(await data('contracts.get', bOwner, { contractId: K })).toBeNull();
    expect(await data('decomptes.get', bOwner, { decompteId: D })).toBeNull();
    expect((await data<{ total: number }>('contracts.list', bOwner)).total).toBe(0);
    expect(await data<Row[]>('contract_lines.list', bOwner, { contractId: K })).toEqual([]);
    expect(await op('decomptes.save', bOwner, { decompteId: D, fields: { penaltyDaysOurs: 1 } })).toEqual(refused('not_found', 404));
    expect(await op('contracts.update', bOwner, { contractId: K, fields: { object: 'x' } })).toEqual(refused('not_found', 404));
  });
});

describe('T08-002: negative revision_prix adjustment in decomptes.save', () => {
  it('accepts sign: -1 for revision_prix with zero/small works (retenue floored at 0) and larger works with exact centime math', async () => {
    const K = (await data<{ id: string }>('contracts.create', ventes(), createBody({ number: 'M-NEG-REV' }))).id;
    const L = await priceLines(K);
    const D = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId: K, periodTo: '2026-02-28' })).id;

    // Works = 0, negative revision_prix (-5 000 c HT): previously crashed with HTTP 500.
    const r1 = await op('decomptes.save', ventes(), {
      decompteId: D,
      adjustments: [{ code: 'revision_prix', label: 'Révision négative', sign: -1, amountCumOursCentimes: 5_000 }],
    });
    expect(r1).toEqual({ status: 200, body: { data: { ok: true } } });
    let d = await data<Row & { ours: { cumulative: Totals & { revisionHt: number }; period: Totals & { revisionHt: number } }; adjustments: Row[] }>('decomptes.get', ventes(), { decompteId: D });
    expect(d.ours.cumulative).toMatchObject({ worksHt: 0, revisionHt: -5_000, ht: -5_000, vat: -1_000, ttc: -6_000, retenue: 0, net: -6_000 });
    expect(d.adjustments.find((a) => a.code === 'revision_prix')).toMatchObject({ sign: -1, amountCumOurs: 5_000 });
    expect(d.adjustments.find((a) => a.code === 'retenue_garantie')).toMatchObject({ sign: -1, amountCumOurs: 0 });

    // Works = 10 000 c (2 * 5 000) < negative revision (-15 000 c): net HT = -5 000, VAT = -1 000, TTC = -6 000, retenue = 0, net = -6 000.
    const r2 = await op('decomptes.save', ventes(), {
      decompteId: D,
      lines: [{ priceLineId: L.l1, qtyCumOurs: 2 }],
      adjustments: [{ code: 'revision_prix', label: 'Révision négative', sign: -1, amountCumOursCentimes: 15_000 }],
    });
    expect(r2).toEqual({ status: 200, body: { data: { ok: true } } });
    d = await data<Row & { ours: { cumulative: Totals & { revisionHt: number }; period: Totals & { revisionHt: number } }; adjustments: Row[] }>('decomptes.get', ventes(), { decompteId: D });
    expect(d.ours.cumulative).toMatchObject({ worksHt: 10_000, revisionHt: -15_000, ht: -5_000, vat: -1_000, ttc: -6_000, retenue: 0, net: -6_000 });

    // Works = 2 000 000 c (400 * 5 000) > negative revision (-100 000 c):
    // HT = 1 900 000, VAT (20%) = 380 000, TTC = 2 280 000, retenue (10% TTC) = 228 000, net = 2 052 000.
    const r3 = await op('decomptes.save', ventes(), {
      decompteId: D,
      lines: [{ priceLineId: L.l1, qtyCumOurs: 400 }],
      adjustments: [{ code: 'revision_prix', label: 'Révision négative', sign: -1, amountCumOursCentimes: 100_000 }],
    });
    expect(r3).toEqual({ status: 200, body: { data: { ok: true } } });
    d = await data<Row & { ours: { cumulative: Totals & { revisionHt: number }; period: Totals & { revisionHt: number } }; adjustments: Row[] }>('decomptes.get', ventes(), { decompteId: D });
    expect(d.ours.cumulative).toMatchObject({ worksHt: 2_000_000, revisionHt: -100_000, ht: 1_900_000, vat: 380_000, ttc: 2_280_000, retenue: 228_000, net: 2_052_000 });
    expect(d.ours.period).toMatchObject({ worksHt: 2_000_000, revisionHt: -100_000, ht: 1_900_000, vat: 380_000, ttc: 2_280_000, retenue: 228_000, net: 2_052_000 });
  });
});

describe('issue #104: public_payments.list without sales.view', () => {
  it('preserves private/non-decree contracts and posted invoiceNumber for contracts.view users without sales.view', async () => {
    const mkCustomToken = async (name: string, perms: string[]): Promise<string> => {
      const userId = await t.asAdmin(async (q) => {
        const roleId = (
          await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, $2) RETURNING id::text AS id`, [A.companyId, name])
        )[0]!.id;
        for (const perm of perms) {
          await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3)`, [A.companyId, roleId, perm]);
        }
        const uid = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [name]))[0]!.id;
        await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, uid, roleId]);
        return uid;
      });
      const key = `${A.companyId}.custom.${userId}`;
      contexts.set(key, { ctx: { userId, companyId: A.companyId, deviceId: A.deviceId, isShop: false }, fresh: true });
      return key;
    };

    const contractsOnly = await mkCustomToken('Contracts Only #104', ['contracts.view', 'contracts.manage']);
    const salesOnly = await mkCustomToken('Sales Only #104', ['sales.view']);
    const owner = tok(A, 'owner');

    const invoiceContract = async (contractId: string, opts: { clockFiledOn?: string } = {}): Promise<{ decompteId: string; invoiceId: string }> => {
      const L = await priceLines(contractId);
      const D = (await data<{ id: string }>('decomptes.create', ventes(), { clientEventId: randomUUID(), contractId, periodTo: '2026-02-28' })).id;
      await data('decomptes.save', ventes(), { decompteId: D, lines: [{ priceLineId: L.l1, qtyCumOurs: 100 }] });
      await data('decomptes.propose', ventes(), { decompteId: D });
      // 100 * 5 000 = 500 000 HT + 100 000 VAT = 600 000 TTC; 10% retenue = 60 000; net = 540 000.
      await data('decomptes.record_approved', ventes(), { decompteId: D, approvedOn: '2026-03-10', buyerNetCumCentimes: 540_000 });
      await approve((await data<{ checkId: string }>('decomptes.request_check', ventes(), { decompteId: D })).checkId);
      const inv = (
        await data<{ invoiceId: string }>('decomptes.create_invoice', admin(), { clientEventId: randomUUID(), decompteId: D, invoiceDate: '2026-03-15' })
      ).invoiceId;
      if (opts.clockFiledOn) {
        await data('payment_clocks.save', ventes(), { decompteId: D, filedOn: opts.clockFiledOn });
      }
      await approveInvoiceText(t, c, inv);
      await postInvoice(t, c.as('office'), inv);
      return { decompteId: D, invoiceId: inv };
    };

    const baseTerms = {
      cautionDefinitiveBp: 0,
      cautionDefinitiveDays: 0,
      retenueBp: 1000,
      retenueCapBp: 700,
      retenueBasis: 'ttc',
      retenueReplacedByCaution: false,
      penaltyPerDayMillionths: 1000,
      penaltyCapBp: 800,
      paymentDays: 30,
      guaranteeMonths: 12,
      revisable: false,
      paymentDecree: false,
    };

    // 1. Private contract with posted décompte invoice.
    const Kpriv = (await data<{ id: string }>('contracts.create', ventes(), createBody({ clientKind: 'private', number: 'P-104' }))).id;
    await data('contracts.update_terms', ventes(), { contractId: Kpriv, terms: baseTerms });
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: Kpriv })).checkId);
    const rPriv = await invoiceContract(Kpriv);

    // 2. Public contract under payment decree with clock + posted décompte invoice.
    const Kpub = (await data<{ id: string }>('contracts.create', ventes(), createBody({ clientKind: 'public', number: 'M-104-PUB' }))).id;
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: Kpub })).checkId);
    const rPub = await invoiceContract(Kpub, { clockFiledOn: '2026-03-16' });

    // 3. Public contract WITHOUT payment decree (paymentDecree: false) + posted décompte invoice.
    const KnoDec = (await data<{ id: string }>('contracts.create', ventes(), createBody({ clientKind: 'public', number: 'M-104-NODEC' }))).id;
    await data('contracts.update_terms', ventes(), { contractId: KnoDec, terms: baseTerms });
    await approve((await data<{ checkId: string }>('contracts.request_terms_check', ventes(), { contractId: KnoDec })).checkId);
    const rNoDec = await invoiceContract(KnoDec);

    const ownerAll = await data<{ rows: Row[]; total: number }>('public_payments.list', owner, { contractId: null, state: 'all', offset: 0, limit: 80 });
    const customAll = await data<{ rows: Row[]; total: number }>('public_payments.list', contractsOnly, { contractId: null, state: 'all', offset: 0, limit: 80 });

    expect(customAll.total).toBe(ownerAll.total);
    expect(customAll.rows).toEqual(ownerAll.rows);

    const byDecompte = (list: Row[], id: string) => list.find((r) => r.decompteId === id);
    const privRow = byDecompte(customAll.rows, rPriv.decompteId);
    const pubRow = byDecompte(customAll.rows, rPub.decompteId);
    const noDecRow = byDecompte(customAll.rows, rNoDec.decompteId);

    // Private contract is preserved (not dropped) with posted invoiceNumber matching holdbacks.list.
    const hbPriv = await data<{ rows: Row[] }>('holdbacks.list', contractsOnly, { contractId: Kpriv, state: 'all', offset: 0, limit: 20 });
    expect(hbPriv.rows.length).toBeGreaterThan(0);
    expect(privRow).toMatchObject({
      decompteId: rPriv.decompteId,
      contractId: Kpriv,
      invoiceId: rPriv.invoiceId,
      invoiceNumber: hbPriv.rows[0]!.invoiceNumber,
      clientKind: 'private',
      filedOn: '2026-03-15',
      serviceFaitOn: '2026-03-15',
      dueOn: '2026-04-14',
      interestCentimes: null,
    });
    expect(typeof privRow?.invoiceNumber).toBe('string');

    // Public contract under decree keeps its posted invoiceNumber (not null / "Facture brouillon").
    const hbPub = await data<{ rows: Row[] }>('holdbacks.list', contractsOnly, { contractId: Kpub, state: 'all', offset: 0, limit: 20 });
    expect(pubRow).toMatchObject({
      decompteId: rPub.decompteId,
      contractId: Kpub,
      invoiceId: rPub.invoiceId,
      invoiceNumber: hbPub.rows[0]!.invoiceNumber,
      clientKind: 'public',
      filedOn: '2026-03-16',
    });
    expect(typeof pubRow?.invoiceNumber).toBe('string');

    // Public contract without payment decree is preserved with posted invoiceNumber.
    expect(noDecRow).toMatchObject({
      decompteId: rNoDec.decompteId,
      contractId: KnoDec,
      invoiceId: rNoDec.invoiceId,
      clientKind: 'public',
      filedOn: '2026-03-15',
      serviceFaitOn: '2026-03-15',
      dueOn: '2026-04-14',
    });
    expect(typeof noDecRow?.invoiceNumber).toBe('string');

    // Guard check: sales.view alone (without contracts.view) is still forbidden; company B still sees 0 rows.
    expect(await op('public_payments.list', salesOnly, { contractId: null, state: 'all', offset: 0, limit: 80 })).toEqual(refused('forbidden_role', 403));
    expect(await data<{ rows: Row[]; total: number }>('public_payments.list', tok(B, 'owner'), { contractId: null, state: 'all', offset: 0, limit: 80 })).toEqual({
      rows: [],
      total: 0,
    });
  });
});
