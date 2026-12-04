// W5-4 API tests: tenders.bid_price_help, tender_history.add_public, company.bid_price_help_status,
// company.set_bid_price_help — plan gate, construction pack gate, costs.view wall, notice support, isolation.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { catalog } from '../src/cli/company-copy-data.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: InvoicingCo;
let B: InvoicingCo;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const ctx = contexts.get(token);
  return ctx ? { ...ctx, pinVerifiedAt: null } : null; // deliberately stale PIN: W5-4 needs NO PIN!
};
function tok(co: InvoicingCo, role: Role): string {
  const k = `${co.co.companyId}.${role}`;
  contexts.set(k, { userId: co.co.userIds[role], companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false });
  return k;
}

type OpBody = { data?: unknown; code?: string };
async function callOp(name: string, token: string, payload: object = {}): Promise<{ status: number; body: OpBody }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as OpBody };
}
async function op<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await callOp(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  A = await seedInvoicing(t, 'API Atlas W54');
  B = await seedInvoicing(t, 'API Rif W54');
}, 180_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('W5-4 API surface: switch, plan gate, bid_price_help, manual public result', () => {
  let tenderId = '';
  let noticeId = '';

  it('toggles company.set_bid_price_help as owner without PIN and enforces Marchés plan', async () => {
    const ownerA = tok(A, 'owner');
    const ventesA = tok(A, 'ventes');
    const workerA = tok(A, 'worker');

    // Worker (no tenders.view) refused on status op
    expect(await callOp('company.bid_price_help_status', workerA)).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });

    expect(await op('company.bid_price_help_status', ownerA)).toEqual({
      on: false,
      enabled: false,
      inPlan: true,
      isOwner: true,
    });

    // Non-owner refused
    expect(await callOp('company.set_bid_price_help', ventesA, { on: true })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });

    // Pro plan company refused with plan_upgrade_required
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_tier = 'pro' WHERE id = $1`, [B.co.companyId]));
    expect(await callOp('company.set_bid_price_help', tok(B, 'owner'), { on: true })).toEqual({
      status: 403,
      body: { code: 'plan_upgrade_required' },
    });
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_tier = 'marches' WHERE id = $1`, [B.co.companyId]));

    // Owner on Marchés plan enables it with NO PIN (pinVerifiedAt is null!)
    expect(await op('company.set_bid_price_help', ownerA, { on: true })).toEqual({ on: true });
    expect(await op('company.bid_price_help_status', ownerA)).toEqual({
      on: true,
      enabled: true,
      inPlan: true,
      isOwner: true,
    });
  });

  it('returns legal band, comparables, and enforces costs.view on tenders.bid_price_help for tender and notice', async () => {
    const ownerA = tok(A, 'owner');
    const checkerA = tok(A, 'checker');
    const ventesA = tok(A, 'ventes');

    tenderId = (
      await op<{ id: string }>('tenders.create', ventesA, {
        clientEventId: randomUUID(),
        reference: 'AO-API-54',
        buyerName: 'ONEE Eau',
        object: 'Fourniture conduites PEHD',
        nature: 'fournitures',
        estimateCentimes: 4_000_000,
        place: 'Rabat',
      })
    ).id;

    await op('tender_lines.save', ownerA, {
      tenderId,
      fields: {
        kind: 'prix',
        priceNo: '1',
        designation: 'Conduites PEHD DN110',
        unit: 'ml',
        quantity: 100,
        unitPriceCentimes: 30_000,
        vatRateBp: 2000,
        estimatedCostCentimes: 2_900_000, // HT 2_900_000 -> TTC 3_480_000 (above p25 3_300_000 & median 3_400_000!)
      },
    });

    // Seed 3 manual public results via tender_history.add_public (tenders.manage)
    for (const [idx, win] of [3_200_000, 3_400_000, 3_600_000].entries()) {
      await op('tender_history.add_public', ventesA, {
        clientEventId: randomUUID(),
        decidedOn: '2026-07-01',
        nature: 'fournitures',
        buyerName: 'ONEE Eau',
        object: `Fourniture lot ${idx + 1}`,
        estimateCentimes: 4_000_000,
        winningAmountCentimes: win,
        place: 'Rabat',
      });
    }

    // Checker cannot add public result (tenders.view only)
    expect(
      await callOp('tender_history.add_public', checkerA, {
        clientEventId: randomUUID(),
        decidedOn: '2026-07-02',
        nature: 'fournitures',
        buyerName: 'ONEE Eau',
        object: 'Refused',
        estimateCentimes: 4_000_000,
        winningAmountCentimes: 3_400_000,
      }),
    ).toEqual({ status: 403, body: { code: 'forbidden_role' } });

    // Owner sees TTC cost floor (2_900_000 * 1.20 = 3_480_000) and belowCost = true (p25=3_300_000, median=3_400_000 < 3_480_000)
    const ownerHelp = await op<{
      enabled: boolean;
      indicative: boolean;
      band: { lowCentimes: number; highCentimes: number; lowPct: number; highPct: number };
      comparables: { n: number; confidence: string; p25Centimes: number; medianCentimes: number; p75Centimes: number };
      costFloorCentimes: number | null;
      belowCost: boolean;
      canSeeCosts: boolean;
    }>('tenders.bid_price_help', ownerA, { tenderId });
    expect(ownerHelp.enabled).toBe(true);
    expect(ownerHelp.indicative).toBe(true);
    expect(ownerHelp.band).toMatchObject({ lowPct: -25, highPct: 20, lowCentimes: 3_000_000, highCentimes: 4_800_000 });
    expect(ownerHelp.comparables).toMatchObject({
      n: 3,
      confidence: 'faible',
      p25Centimes: 3_300_000,
      medianCentimes: 3_400_000,
      p75Centimes: 3_500_000,
    });
    expect(ownerHelp.canSeeCosts).toBe(true);
    expect(ownerHelp.costFloorCentimes).toBe(3_480_000);
    expect(ownerHelp.belowCost).toBe(true);

    // Checker (no costs.view) sees band + comparables, NEVER cost floor or belowCost
    const checkerHelp = await op<{
      costFloorCentimes: number | null;
      belowCost: boolean;
      canSeeCosts: boolean;
      band: { lowCentimes: number };
    }>('tenders.bid_price_help', checkerA, { tenderId });
    expect(checkerHelp.canSeeCosts).toBe(false);
    expect(checkerHelp.costFloorCentimes).toBeNull();
    expect(checkerHelp.belowCost).toBe(false);
    expect(checkerHelp.band.lowCentimes).toBe(3_000_000);

    // Also works on a public notice (NOTICE_FORM)
    noticeId = randomUUID();
    await t.asAdmin((q) =>
      q(
        `INSERT INTO public.tender_notices (id, portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place, estimate_centimes, submission_deadline, parse_status)
         VALUES ($1, '8801', 'ONEE', 'https://www.marchespublics.gov.ma/index.php?refConsultation=8801&orgAcronyme=ONEE', 'aoo', 'fournitures', 'AO-8801', 'Fourniture vannes', 'ONEE Eau', 'Rabat', 4000000, now() + interval '15 days', 'ok')`,
        [noticeId],
      ),
    );
    const noticeHelp = await op<{
      enabled: boolean;
      indicative: boolean;
      band: { status: string; lowCentimes: number; highCentimes: number };
      comparables: { n: number };
      costFloorCentimes: number | null;
    }>('tenders.bid_price_help', ownerA, { noticeId });
    expect(noticeHelp.enabled).toBe(true);
    expect(noticeHelp.indicative).toBe(true);
    expect(noticeHelp.band).toMatchObject({ status: 'ok', lowCentimes: 3_000_000, highCentimes: 4_800_000 });
    expect(noticeHelp.comparables.n).toBe(3);
    expect(noticeHelp.costFloorCentimes).toBeNull();

    // Public manual results appear in history_list as result='public', without inflating win/loss patterns
    const hist = await op<{ rows: { result: string }[] }>('marches_reco.history_list', ownerA, {
      filters: [],
      groupBy: null,
      search: null,
      sort: { field: 'decided', dir: 'desc' },
      offset: 0,
      limit: 20,
    });
    expect(hist.rows.filter((r) => r.result === 'public')).toHaveLength(3);
    const patterns = await op<{ total: number }>('marches_reco.patterns', ownerA);
    expect(patterns.total).toBe(0);

    // Company B with switch OFF gets enabled=false
    const bHelp = await op<{ enabled: boolean; band: null }>('tenders.bid_price_help', tok(B, 'owner'), { noticeId });
    expect(bHelp).toMatchObject({ enabled: false, band: null });
  });

  it('keeps company-copy-policy coverage complete (tender_legal_bands is global, tender_history_entries is copied)', async () => {
    const tables = await catalog(t.db);
    const classified = new Set<string>([...copyTables, ...Object.values(skippedTables).flat()]);
    const unclassifiedTenant: string[] = [];
    for (const [name, cols] of tables) {
      if (name === 'companies' || name.startsWith('auth.') || name.startsWith('staff.')) continue;
      if (!cols.some((c) => c.name === 'company_id')) continue;
      if (!classified.has(name)) unclassifiedTenant.push(name);
    }
    expect(unclassifiedTenant).toEqual([]);
    expect(copyTables).toContain('tender_history_entries');
    expect(tables.get('tender_legal_bands')?.some((c) => c.name === 'company_id')).toBe(false);
  });
});
