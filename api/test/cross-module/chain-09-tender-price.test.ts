// Golden Chain 9 (W5-4d — Tender bid price help): cross-module end-to-end on the real API + test DB.
// Extends Chain 4 (Marchés publics):
//   tender 1 -> lot -> priced -> papers -> go -> Checker -> filed -> won (result recorded)
//   -> 2nd & 3rd comparable recorded (PV + manual public result) -> appears as comparable on next similar tender
//   -> exact legal band (-20% / +20%) & hand-computed p25 / median / p75 range on tender 2
//   -> 4th comparable recorded -> range moves strictly as hand-computed
//   -> cost floor warning shown ONLY with costs.view -> zero ledger postings, trial balance 0, ledger_checks clean.
// Fictitious data only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../../db/src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../../src/db.js';
import type { Session, SessionResolver } from '../../src/executor.js';
import { buildServer } from '../../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from '../helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let c: InvoicingCo;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const ctx = contexts.get(token);
  return ctx ? { ...ctx, pinVerifiedAt: new Date() } : null;
};
function tok(role: Role): string {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
}

type Row = Record<string, unknown>;
type OpBody = { data?: unknown; code?: string };
async function callOp(name: string, token: string, payload: object = {}): Promise<{ status: number; body: OpBody }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpBody };
}
async function op<T = Row>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await callOp(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

type BidPriceHelp = {
  enabled: boolean;
  indicative: boolean;
  band: {
    status: string;
    nature: string | null;
    estimateCentimes: number | null;
    lowPct: number | null;
    highPct: number | null;
    lowCentimes: number | null;
    highCentimes: number | null;
  } | null;
  comparables: {
    n: number;
    confidence: string;
    hasRange: boolean;
    messageCode: string;
    clipped: boolean;
    p25Centimes: number | null;
    medianCentimes: number | null;
    p75Centimes: number | null;
    lots: { id: string; source: string; winningPctOfEstimate: number; winnerName: string | null }[];
  } | null;
  ourBidCentimes: number | null;
  costFloorCentimes: number | null;
  belowCost: boolean;
  canSeeCosts: boolean;
};

async function expectZeroLedgerEntries(): Promise<void> {
  const rows = await t.asAdmin((q) =>
    q<{ n: number }>('SELECT count(*)::int AS n FROM public.ledger_entries WHERE company_id = $1', [c.co.companyId]),
  );
  expect(rows[0]!.n).toBe(0);
  await expectLedgerClean(t, c.as('owner'));
}

let T1 = '';
let T2 = '';
let L2 = '';

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  c = await seedInvoicing(t, 'Chain09 BTP Prix Marchés', { live: true });
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat($1)', [false]));
  await ledgerOn(t, c.co.companyId, '2026-01-01');
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('Chain 9 — tender bid price help: tender -> lot -> result -> comparable on next tender -> range moves', () => {
  it('step 0: Marchés plan company starts with bid_price_help OFF, owner switches it ON', async () => {
    const owner = tok('owner');
    expect(await op('company.bid_price_help_status', owner)).toEqual({
      on: false,
      enabled: false,
      inPlan: true,
      isOwner: true,
    });
    expect(await op('company.set_bid_price_help', owner, { on: true })).toEqual({ on: true });
    await expectZeroLedgerEntries();
  });

  it('step 1: tender 1 + lot 1 created, priced, checked, filed, and won (result recorded at 90% of estimate)', async () => {
    const ventes = tok('ventes');
    const admin = tok('admin');
    T1 = (
      await op<{ id: string }>('tenders.create', ventes, {
        clientEventId: randomUUID(),
        reference: 'AO-09-01/2026',
        buyerName: 'Commune Fictive Nord',
        object: 'Réfection voirie urbaine tranche 1',
        nature: 'travaux',
        procedure: 'aoo',
        estimateCentimes: 10_000_000,
        place: 'Tanger',
        submissionDeadline: '2030-12-09T10:00',
      })
    ).id;
    const lot1 = (
      await op<{ id: string }>('tender_lots.save', ventes, {
        tenderId: T1,
        lotNo: 1,
        object: 'Chaussée et bordures',
        estimateCentimes: 10_000_000,
        cautionCentimes: null,
        weBid: true,
      })
    ).id;
    await op('tender_lines.save', ventes, {
      tenderId: T1,
      fields: {
        lotId: lot1,
        kind: 'prix',
        priceNo: '1',
        designation: 'Enrobé bitumineux',
        unit: 'T',
        quantity: 750,
        unitPriceCentimes: 10_000, // 7_500_000 HT + 20% VAT = 9_000_000 TTC (90% of 10M)
        vatRateBp: 2000,
      },
    });
    const reqs = await op<{ rows: Row[] }>('tender_requirements.list', ventes, { tenderId: T1 });
    for (const r of reqs.rows) {
      if (r.askedFrom !== 'tous') continue;
      await op('tender_requirements.save', ventes, {
        tenderId: T1,
        requirementId: r.id,
        fields: r.docType === null ? { markedReady: true } : { notApplicable: true },
      });
    }
    await op('tenders.decide_go', admin, { tenderId: T1, go: true, note: 'Chaîne 9' });
    const { checkId } = await op<{ checkId: string }>('tenders.request_check', ventes, { tenderId: T1 });
    await op('checks.decide', tok('checker'), { checkId, approve: true, note: null });
    await op('tenders.mark_submitted', admin, {
      clientEventId: randomUUID(),
      tenderId: T1,
      submittedAtLocal: null,
      note: null,
      receiptDocumentId: null,
    });
    await op('tenders.mark_won', ventes, {
      tenderId: T1,
      lotIds: [lot1],
    });
    await expectZeroLedgerEntries();
  });

  it('step 2: next similar tender sees tender 1 as comparable (n=1 insufficient), then hits n=3 (faible) with exact hand-computed range', async () => {
    const owner = tok('owner');
    const ventes = tok('ventes');

    T2 = (
      await op<{ id: string }>('tenders.create', ventes, {
        clientEventId: randomUUID(),
        reference: 'AO-09-02/2026',
        buyerName: 'Commune Fictive Nord',
        object: 'Réfection voirie urbaine tranche 2',
        nature: 'travaux',
        procedure: 'aoo',
        estimateCentimes: 20_000_000,
        place: 'Tanger',
        submissionDeadline: '2030-12-20T10:00',
      })
    ).id;
    L2 = (
      await op<{ id: string }>('tender_lots.save', ventes, {
        tenderId: T2,
        lotNo: 1,
        object: 'Chaussée tranche 2',
        estimateCentimes: 20_000_000,
        cautionCentimes: null,
        weBid: true,
      })
    ).id;

    // With only Tender 1 decided -> n = 1 (< 3), NO range, legal band exact (-20% / +20%)
    const h1 = await op<BidPriceHelp>('tenders.bid_price_help', owner, { tenderId: T2, lotId: L2 });
    expect(h1.enabled).toBe(true);
    expect(h1.indicative).toBe(true);
    expect(h1.band).toMatchObject({
      status: 'ok',
      nature: 'travaux',
      estimateCentimes: 20_000_000,
      lowPct: -20,
      highPct: 20,
      lowCentimes: 16_000_000,
      highCentimes: 24_000_000,
    });
    expect(h1.comparables).toMatchObject({
      n: 1,
      confidence: 'insufficient',
      hasRange: false,
      messageCode: 'insufficient_comparables',
      p25Centimes: null,
      medianCentimes: null,
      p75Centimes: null,
    });
    expect(h1.comparables!.lots[0]).toMatchObject({ id: T1, source: 'tender', winningPctOfEstimate: 90 });

    // Record 2nd comparable via manual public result (86% of estimate) -> still n = 2 (no range)
    await op('tender_history.add_public', ventes, {
      clientEventId: randomUUID(),
      decidedOn: '2026-08-01',
      nature: 'travaux',
      buyerName: 'Commune Fictive Nord',
      object: 'Voirie quartier est',
      estimateCentimes: 15_000_000,
      winningAmountCentimes: 12_900_000, // 0.86
      place: 'Tanger',
      lotNo: 1,
    });
    const h2 = await op<BidPriceHelp>('tenders.bid_price_help', owner, { tenderId: T2, lotId: L2 });
    expect(h2.comparables?.n).toBe(2);
    expect(h2.comparables?.hasRange).toBe(false);

    // Record 3rd comparable via company PV (94% of estimate) -> n = 3 (faible)
    await t.asUser(c.as('owner'), (q) =>
      q('SELECT app.procurement_record_pv($1, $2::jsonb)', [
        randomUUID(),
        JSON.stringify({
          key: { ref_consultation: '9091', org_acronyme: 'tanger' },
          lot: '1',
          award_date: '2026-09-01',
          category: 'TRAVAUX',
          region: 'Tanger',
          estimate: '180000.00',
          basis: 'TTC',
          notice: { reference: 'AO-PV-9091' },
          minutes: { lot: '1', winner: 'Route Nord Fictive', awarded_amount: '169200.00', unsuccessful: false }, // 0.94
          pv_sha256: 'f'.repeat(64),
        }),
      ]),
    );

    // Hand-computed for [0.86, 0.90, 0.94] on estimate 20_000_000:
    //   p25 = 0.88 -> 17_600_000
    //   median = 0.90 -> 18_000_000
    //   p75 = 0.92 -> 18_400_000
    const h3 = await op<BidPriceHelp>('tenders.bid_price_help', owner, { tenderId: T2, lotId: L2 });
    expect(h3.comparables).toMatchObject({
      n: 3,
      confidence: 'faible',
      hasRange: true,
      messageCode: 'weak_sample',
      clipped: false,
      p25Centimes: 17_600_000,
      medianCentimes: 18_000_000,
      p75Centimes: 18_400_000,
    });
    expect(h3.comparables!.lots.map((l) => l.source).sort()).toEqual(['public_manual', 'pv', 'tender']);
  });

  it('step 3: 4th comparable recorded moves the range exactly as hand-computed, and cost floor obeys costs.view', async () => {
    const owner = tok('owner');
    const checker = tok('checker');
    const ventes = tok('ventes');

    // Add 4th comparable at 82% -> ratios [0.82, 0.86, 0.90, 0.94]
    // Hand-computed percentile_cont on 4 sorted points (indices 0..3):
    //   p25 at 0.75 -> 0.82 + 0.75 * (0.86 - 0.82) = 0.85 -> 17_000_000
    //   median at 1.5 -> (0.86 + 0.90) / 2 = 0.88 -> 17_600_000
    //   p75 at 2.25 -> 0.90 + 0.25 * (0.94 - 0.90) = 0.91 -> 18_200_000
    await op('tender_history.add_public', ventes, {
      clientEventId: randomUUID(),
      decidedOn: '2026-10-01',
      nature: 'travaux',
      buyerName: 'Commune Fictive Nord',
      object: 'Voirie zone industrielle',
      estimateCentimes: 20_000_000,
      winningAmountCentimes: 16_400_000, // 0.82
      place: 'Tanger',
      lotNo: 1,
    });

    // Add a line on T2 / L2 with cost HT 15_000_000 + 20% VAT => cost floor TTC 18_000_000 (> p25 17_000_000 & median 17_600_000)
    await op('tender_lines.save', owner, {
      tenderId: T2,
      fields: {
        lotId: L2,
        kind: 'prix',
        priceNo: '1',
        designation: 'Travaux chaussée',
        unit: 'F',
        quantity: 1,
        unitPriceCentimes: 16_000_000, // 19_200_000 TTC
        vatRateBp: 2000,
        estimatedCostCentimes: 15_000_000,
      },
    });

    const h4Owner = await op<BidPriceHelp>('tenders.bid_price_help', owner, { tenderId: T2, lotId: L2 });
    expect(h4Owner.comparables).toMatchObject({
      n: 4,
      confidence: 'faible',
      hasRange: true,
      p25Centimes: 17_000_000,
      medianCentimes: 17_600_000,
      p75Centimes: 18_200_000,
    });
    expect(h4Owner.ourBidCentimes).toBe(19_200_000);
    expect(h4Owner.canSeeCosts).toBe(true);
    expect(h4Owner.costFloorCentimes).toBe(18_000_000);
    expect(h4Owner.belowCost).toBe(true);

    // Checker (no costs.view): same range, zero cost floor leakage
    const h4Checker = await op<BidPriceHelp>('tenders.bid_price_help', checker, { tenderId: T2, lotId: L2 });
    expect(h4Checker.comparables).toMatchObject({
      n: 4,
      p25Centimes: 17_000_000,
      medianCentimes: 17_600_000,
      p75Centimes: 18_200_000,
    });
    expect(h4Checker.canSeeCosts).toBe(false);
    expect(h4Checker.costFloorCentimes).toBeNull();
    expect(h4Checker.belowCost).toBe(false);

    // Zero ledger postings across the entire chain
    await expectZeroLedgerEntries();
  });
});
