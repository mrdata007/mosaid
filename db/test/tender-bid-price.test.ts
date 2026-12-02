// W5-4 (migrations 1210-1213): Tender bid price help — legal safe band, company's own comparables,
// manual public award entry, costs.view wall, cross-company isolation, and zero ledger postings.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role] });

type Band = {
  status: 'ok' | 'no_estimate' | 'no_nature';
  nature: string | null;
  estimateCentimes: number | null;
  lowPct: number | null;
  highPct: number | null;
  lowCentimes: number | null;
  highCentimes: number | null;
  validFrom: string | null;
  sourceText: string | null;
};

type ComparableLot = {
  id: string;
  source: 'pv' | 'history' | 'tender' | 'public_manual';
  lotLabel: string;
  reference: string | null;
  buyerName: string;
  awardDate: string;
  estimateCentimes: number;
  winningCentimes: number;
  winningPctOfEstimate: number;
  deltaPct: number;
  winnerName: string | null;
  score: number;
};

type Comparables = {
  n: number;
  confidence: 'insufficient' | 'faible' | 'ok';
  hasRange: boolean;
  messageCode: 'insufficient_comparables' | 'weak_sample' | 'ok';
  clipped: boolean;
  p25Ratio: number | null;
  medianRatio: number | null;
  p75Ratio: number | null;
  p25Pct: number | null;
  medianPct: number | null;
  p75Pct: number | null;
  p25Centimes: number | null;
  medianCentimes: number | null;
  p75Centimes: number | null;
  lots: ComparableLot[];
};

type Help = {
  enabled: boolean;
  indicative: boolean;
  band: Band | null;
  comparables: Comparables | null;
  ourBidCentimes: number | null;
  costFloorCentimes: number | null;
  belowCost: boolean;
  canSeeCosts: boolean;
};

async function createTender(
  co: SeededCompany,
  fields: {
    reference: string;
    nature: 'travaux' | 'fournitures' | 'services';
    estimate_centimes?: number | null;
    buyer_name?: string;
    place?: string;
    object?: string;
  },
): Promise<string> {
  const payload = {
    reference: fields.reference,
    buyer_name: fields.buyer_name ?? 'Commune Casablanca',
    object: fields.object ?? 'Travaux de voirie lot test',
    nature: fields.nature,
    ...(fields.estimate_centimes !== undefined ? { estimate_centimes: fields.estimate_centimes } : {}),
    ...(fields.place !== undefined ? { place: fields.place } : {}),
  };
  const [row] = await t.asUser(as(co, 'owner'), (q) =>
    q<{ id: string }>('SELECT app.tender_create_once($1, $2::jsonb)::text AS id', [randomUUID(), JSON.stringify(payload)]),
  );
  return row!.id;
}

async function addPublicResult(
  co: SeededCompany,
  opts: {
    decidedOn?: string;
    nature?: 'travaux' | 'fournitures' | 'services';
    buyerName?: string;
    object?: string;
    estimateCentimes: number;
    winningCentimes: number;
    reference?: string | null;
    place?: string | null;
    lotNo?: number | null;
    noticeId?: string | null;
    eventId?: string;
  },
  role: Role = 'owner',
): Promise<string> {
  const [row] = await t.asUser(as(co, role), (q) =>
    q<{ id: string }>(
      `SELECT app.tender_history_add_public($1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ttc',NULL)::text AS id`,
      [
        opts.eventId ?? randomUUID(),
        opts.decidedOn ?? '2026-06-15',
        opts.nature ?? 'travaux',
        opts.buyerName ?? 'Commune Casablanca',
        opts.object ?? 'Réhabilitation voirie',
        opts.estimateCentimes,
        opts.winningCentimes,
        opts.reference ?? 'AO-PUB-01',
        opts.place ?? 'Casablanca',
        opts.lotNo ?? 1,
        opts.noticeId ?? null,
      ],
    ),
  );
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP Atlas W54');
  B = await seedCompany(t, 'BTP Rif W54');
  // Grant ventes role tenders.view/manage (no costs.view), checker tenders.view (no costs.view)
  await t.asAdmin((q) =>
    q(`UPDATE public.companies SET plan_tier = 'marches' WHERE id IN ($1, $2)`, [A.companyId, B.companyId]),
  );
});

afterAll(async () => {
  await t?.db.close();
});

describe('W5-4a (1210-1211): legal safe bands table, switch, and exact centime bounds', () => {
  it('seeds Décret 2-22-431 bands as immutable platform data with no direct app_user access', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ nature: string; low_pct: string; high_pct: string; valid_from: string; source_text: string }>(
        `SELECT nature, low_pct::text, high_pct::text, to_char(valid_from, 'YYYY-MM-DD') AS valid_from, source_text
           FROM public.tender_legal_bands ORDER BY nature`,
      ),
    );
    expect(rows).toEqual([
      expect.objectContaining({ nature: 'fournitures', low_pct: '-25.00', high_pct: '20.00', valid_from: '2023-09-01' }),
      expect.objectContaining({ nature: 'services', low_pct: '-25.00', high_pct: '20.00', valid_from: '2023-09-01' }),
      expect.objectContaining({ nature: 'travaux', low_pct: '-20.00', high_pct: '20.00', valid_from: '2023-09-01' }),
    ]);

    // Immutable trigger blocks UPDATE / DELETE / TRUNCATE even for owner/admin
    await expect(
      t.asAdmin((q) => q(`UPDATE public.tender_legal_bands SET low_pct = -15 WHERE nature = 'travaux'`)),
    ).rejects.toThrow();
    await expect(
      t.asAdmin((q) => q(`DELETE FROM public.tender_legal_bands WHERE nature = 'travaux'`)),
    ).rejects.toThrow();

    // app_user has zero direct privilege
    await expect(t.asUser(as(A, 'owner'), (q) => q(`SELECT * FROM public.tender_legal_bands`))).rejects.toThrow(
      /permission denied/,
    );
  });

  it('defaults companies.bid_price_help to false, gates ON by owner + marches plan, and computes enabled() live', async () => {
    const [init] = await t.asUser(as(A, 'owner'), (q) =>
      q<{ enabled: boolean }>('SELECT app.bid_price_help_enabled() AS enabled'),
    );
    expect(init?.enabled).toBe(false);

    // Non-owner cannot toggle
    await expect(
      t.asUser(as(A, 'ventes'), (q) => q('SELECT app.set_company_bid_price_help(true)')),
    ).rejects.toThrow('forbidden_role');

    // Plan gate: pro plan cannot enable
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_tier = 'pro' WHERE id = $1`, [B.companyId]));
    await expect(
      t.asUser(as(B, 'owner'), (q) => q('SELECT app.set_company_bid_price_help(true)')),
    ).rejects.toThrow('plan_upgrade_required');

    // Marches plan owner enables it (no PIN required)
    const [setRes] = await t.asUser(as(A, 'owner'), (q) =>
      q<{ on: boolean }>('SELECT app.set_company_bid_price_help(true) AS "on"'),
    );
    expect(setRes?.on).toBe(true);

    const [liveOn] = await t.asUser(as(A, 'owner'), (q) =>
      q<{ enabled: boolean }>('SELECT app.bid_price_help_enabled() AS enabled'),
    );
    expect(liveOn?.enabled).toBe(true);

    // Live check: if plan drops to pro, enabled() immediately returns false without touching bid_price_help
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_tier = 'pro' WHERE id = $1`, [A.companyId]));
    const [liveOff] = await t.asUser(as(A, 'owner'), (q) =>
      q<{ enabled: boolean }>('SELECT app.bid_price_help_enabled() AS enabled'),
    );
    expect(liveOff?.enabled).toBe(false);

    // Restore both to marches
    await t.asAdmin((q) =>
      q(`UPDATE public.companies SET plan_tier = 'marches' WHERE id IN ($1, $2)`, [A.companyId, B.companyId]),
    );
  });

  it('computes exact boundary centimes (round half away from zero) per nature and no_estimate when missing', async () => {
    const tTravaux = await createTender(A, { reference: 'AO-B-TRAV', nature: 'travaux', estimate_centimes: 10_003 });
    const tFourn = await createTender(A, { reference: 'AO-B-FOURN', nature: 'fournitures', estimate_centimes: 10 });
    const tServ = await createTender(A, { reference: 'AO-B-SERV', nature: 'services', estimate_centimes: 3 });
    const tNoEst = await createTender(A, { reference: 'AO-B-NOEST', nature: 'travaux', estimate_centimes: null });

    const getBand = async (tid: string, lotId: string | null = null) => {
      const [r] = await t.asUser(as(A, 'owner'), (q) =>
        q<{ b: Band }>('SELECT app.bid_price_band($1, $2) AS b', [tid, lotId]),
      );
      return r!.b;
    };

    // travaux: 10003 * 0.80 = 8002.4 -> 8002; 10003 * 1.20 = 12003.6 -> 12004
    expect(await getBand(tTravaux)).toMatchObject({
      status: 'ok',
      nature: 'travaux',
      estimateCentimes: 10_003,
      lowPct: -20,
      highPct: 20,
      lowCentimes: 8_002,
      highCentimes: 12_004,
      validFrom: '2023-09-01',
    });

    // fournitures: 10 * 0.75 = 7.5 -> 8 (half away from zero!), 10 * 1.20 = 12
    expect(await getBand(tFourn)).toMatchObject({
      status: 'ok',
      nature: 'fournitures',
      lowPct: -25,
      highPct: 20,
      lowCentimes: 8,
      highCentimes: 12,
    });

    // services: 3 * 0.75 = 2.25 -> 2; 3 * 1.20 = 3.6 -> 4
    expect(await getBand(tServ)).toMatchObject({
      status: 'ok',
      nature: 'services',
      lowPct: -25,
      highPct: 20,
      lowCentimes: 2,
      highCentimes: 4,
    });

    // missing estimate -> no_estimate
    expect(await getBand(tNoEst)).toMatchObject({
      status: 'no_estimate',
      nature: 'travaux',
      estimateCentimes: null,
      lowCentimes: null,
      highCentimes: null,
    });

    // Lot-level band uses lot estimate
    const [lotRow] = await t.asUser(as(A, 'owner'), (q) =>
      q<{ id: string }>(
        `SELECT app.tender_lot_save($1, NULL, $2::jsonb)::text AS id`,
        [tNoEst, JSON.stringify({ lot_no: 1, object: 'Lot 1', estimate_centimes: 10_000_000, we_bid: true })],
      ),
    );
    expect(await getBand(tNoEst, lotRow!.id)).toMatchObject({
      status: 'ok',
      estimateCentimes: 10_000_000,
      lowCentimes: 8_000_000,
      highCentimes: 12_000_000,
    });

    // Cross-company isolation
    await expect(
      t.asUser(as(B, 'owner'), (q) => q('SELECT app.bid_price_band($1, NULL)', [tTravaux])),
    ).rejects.toThrow('not_found');

    // Permission check (worker lacks tenders.view)
    await expect(
      t.asUser(as(A, 'worker'), (q) => q('SELECT app.bid_price_band($1, NULL)', [tTravaux])),
    ).rejects.toThrow('forbidden_role');
  });
});

describe('W5-4b & W5-4c (1212-1213): comparables, guardrails, clipping, manual public results, costs.view wall', () => {
  let targetTenderId: string;

  beforeAll(async () => {
    targetTenderId = await createTender(A, {
      reference: 'AO-TARGET-01',
      nature: 'travaux',
      estimate_centimes: 10_000_000,
      buyer_name: 'Commune Casablanca',
      place: 'Casablanca-Settat',
      object: 'Aménagement boulevard principal',
    });
  });

  it('enforces n<3 guardrail, excludes other natures & other companies, and transitions 2 -> 3 (faible) -> 8 (ok)', async () => {
    // Seed 2 travaux comparables for company A, plus 5 fournitures (wrong nature) and 5 travaux in company B (other tenant)
    await addPublicResult(A, {
      nature: 'travaux',
      estimateCentimes: 10_000_000,
      winningCentimes: 8_600_000, // 0.86
      reference: 'PUB-T1',
    });
    await addPublicResult(A, {
      nature: 'travaux',
      estimateCentimes: 12_000_000,
      winningCentimes: 10_800_000, // 0.90
      reference: 'PUB-T2',
    });
    for (let i = 0; i < 5; i++) {
      await addPublicResult(A, {
        nature: 'fournitures',
        estimateCentimes: 10_000_000,
        winningCentimes: 8_000_000,
        reference: `PUB-F${i}`,
      });
      await addPublicResult(B, {
        nature: 'travaux',
        estimateCentimes: 10_000_000,
        winningCentimes: 8_500_000,
        reference: `PUB-B${i}`,
      });
    }

    const readComp = async (tid = targetTenderId) => {
      const [r] = await t.asUser(as(A, 'owner'), (q) =>
        q<{ c: Comparables }>('SELECT app.bid_price_comparables($1, NULL) AS c', [tid]),
      );
      return r!.c;
    };

    // n = 2 -> insufficient, NO range!
    const c2 = await readComp();
    expect(c2.n).toBe(2);
    expect(c2.confidence).toBe('insufficient');
    expect(c2.hasRange).toBe(false);
    expect(c2.messageCode).toBe('insufficient_comparables');
    expect(c2.p25Centimes).toBeNull();
    expect(c2.medianCentimes).toBeNull();
    expect(c2.p75Centimes).toBeNull();
    expect(c2.lots).toHaveLength(2);
    expect(c2.lots.every((l) => l.source === 'public_manual')).toBe(true);

    // Add 3rd comparable via PV revision (0540) — winner name shown ONLY from PV
    const pvPub = {
      key: { ref_consultation: '4401', org_acronyme: 'casa' },
      lot: '1',
      award_date: '2026-07-10',
      category: 'TRAVAUX',
      region: 'Casablanca',
      estimate: '100000.00',
      basis: 'TTC',
      notice: { reference: 'AO-PV-4401' },
      minutes: {
        lot: '1',
        winner: 'Entreprise PV Fictive SARL',
        awarded_amount: '94000.00', // 0.94
        unsuccessful: false,
      },
      pv_sha256: 'e'.repeat(64),
    };
    await t.asUser(as(A, 'owner'), (q) =>
      q('SELECT app.procurement_record_pv($1, $2::jsonb)', [randomUUID(), JSON.stringify(pvPub)]),
    );

    // n = 3 -> faible; ratios are [0.86, 0.90, 0.94] -> p25=0.88, median=0.90, p75=0.92
    const c3 = await readComp();
    expect(c3.n).toBe(3);
    expect(c3.confidence).toBe('faible');
    expect(c3.hasRange).toBe(true);
    expect(c3.messageCode).toBe('weak_sample');
    expect(c3.clipped).toBe(false);
    expect(c3.p25Centimes).toBe(8_800_000);
    expect(c3.medianCentimes).toBe(9_000_000);
    expect(c3.p75Centimes).toBe(9_200_000);
    const pvRow = c3.lots.find((l) => l.source === 'pv');
    expect(pvRow?.winnerName).toBe('Entreprise PV Fictive SARL');
    expect(c3.lots.filter((l) => l.source !== 'pv').every((l) => l.winnerName === null)).toBe(true);

    // Add 5 more comparables -> n = 8 -> confidence 'ok'
    for (const ratio of [0.84, 0.88, 0.91, 0.93, 0.96]) {
      await addPublicResult(A, {
        nature: 'travaux',
        estimateCentimes: 10_000_000,
        winningCentimes: Math.round(10_000_000 * ratio),
        reference: `PUB-MORE-${ratio}`,
      });
    }
    const c8 = await readComp();
    expect(c8.n).toBe(8);
    expect(c8.confidence).toBe('ok');
    expect(c8.messageCode).toBe('ok');
    expect(c8.hasRange).toBe(true);

    // Verify manual public results did NOT enter app._reco_results() / marches_patterns()
    const [patterns] = await t.asUser(as(A, 'owner'), (q) =>
      q<{ p: { total: number } }>('SELECT app.marches_patterns() AS p'),
    );
    expect(patterns?.p.total).toBe(0);
  });

  it('clips p25 / median / p75 inside the legal safe band when historical ratios are outside bounds', async () => {
    // Company B has clean history for services (-25% / +20% -> 0.75..1.20)
    await t.asUser(as(B, 'owner'), (q) => q('SELECT app.set_company_bid_price_help(true)'));
    const tServB = await createTender(B, {
      reference: 'AO-CLIP-SERV',
      nature: 'services',
      estimate_centimes: 1_000_000,
    });
    // Add 3 extreme ratios: 0.60, 0.65, 1.35 -> raw p25=0.625, median=0.65, p75=1.00
    await addPublicResult(B, { nature: 'services', estimateCentimes: 1_000_000, winningCentimes: 600_000 });
    await addPublicResult(B, { nature: 'services', estimateCentimes: 1_000_000, winningCentimes: 650_000 });
    await addPublicResult(B, { nature: 'services', estimateCentimes: 1_000_000, winningCentimes: 1_350_000 });

    const [r] = await t.asUser(as(B, 'owner'), (q) =>
      q<{ c: Comparables }>('SELECT app.bid_price_comparables($1, NULL) AS c', [tServB]),
    );
    expect(r!.c.n).toBe(3);
    expect(r!.c.clipped).toBe(true);
    // Clipped at lower bound 0.75 (750_000) and upper <= 1.20 (1_200_000)
    expect(r!.c.p25Centimes).toBe(750_000);
    expect(r!.c.medianCentimes).toBe(750_000);
    expect(r!.c.p75Centimes).toBe(1_000_000);
  });

  it('returns costFloorCentimes and belowCost ONLY to callers holding costs.view', async () => {
    // Add a priced line with estimated cost = 9_500_000 centimes (above p25/median ~8_800_000..9_050_000!)
    await t.asUser(as(A, 'owner'), (q) =>
      q(
        `SELECT app.tender_line_save($1, NULL, $2::jsonb)`,
        [
          targetTenderId,
          JSON.stringify({
            kind: 'prix',
            price_no: '1',
            designation: 'Voirie forfait',
            unit: 'F',
            quantity: 1,
            unit_price_centimes: 8_000_000,
            vat_rate_bp: 2000,
            estimated_cost_centimes: 9_500_000,
          }),
        ],
      ),
    );

    // Owner holds costs.view -> sees costFloorCentimes and belowCost = true
    const [ownerHelp] = await t.asUser(as(A, 'owner'), (q) =>
      q<{ h: Help }>('SELECT app.bid_price_help($1, NULL, NULL, NULL) AS h', [targetTenderId]),
    );
    expect(ownerHelp!.h.enabled).toBe(true);
    expect(ownerHelp!.h.indicative).toBe(true);
    expect(ownerHelp!.h.canSeeCosts).toBe(true);
    expect(ownerHelp!.h.costFloorCentimes).toBe(9_500_000);
    expect(ownerHelp!.h.belowCost).toBe(true);
    expect(ownerHelp!.h.ourBidCentimes).toBe(9_600_000); // 8M HT + 20% TVA

    // Checker has tenders.view but NOT costs.view -> costFloorCentimes MUST be null, belowCost MUST be false!
    const [checkerHelp] = await t.asUser(as(A, 'checker'), (q) =>
      q<{ h: Help }>('SELECT app.bid_price_help($1, NULL, NULL, NULL) AS h', [targetTenderId]),
    );
    expect(checkerHelp!.h.enabled).toBe(true);
    expect(checkerHelp!.h.canSeeCosts).toBe(false);
    expect(checkerHelp!.h.costFloorCentimes).toBeNull();
    expect(checkerHelp!.h.belowCost).toBe(false);
    expect(checkerHelp!.h.ourBidCentimes).toBe(9_600_000);
    expect(checkerHelp!.h.band?.lowCentimes).toBe(8_000_000);
    expect(checkerHelp!.h.band?.highCentimes).toBe(12_000_000);
  });

  it('enforces tenders.manage, idempotency, and date/amount checks on tender_history_add_public, with zero ledger postings', async () => {
    // Checker lacks tenders.manage
    await expect(
      addPublicResult(A, { estimateCentimes: 500_000, winningCentimes: 450_000 }, 'checker'),
    ).rejects.toThrow('forbidden_role');

    // Future date rejected
    await expect(
      addPublicResult(A, { decidedOn: '2099-01-01', estimateCentimes: 500_000, winningCentimes: 450_000 }),
    ).rejects.toThrow('invalid_event');

    // Idempotent replay on same eventId
    const ev = randomUUID();
    const id1 = await addPublicResult(A, { eventId: ev, estimateCentimes: 500_000, winningCentimes: 450_000, reference: 'IDEMP-1' });
    const id2 = await addPublicResult(A, { eventId: ev, estimateCentimes: 500_000, winningCentimes: 450_000, reference: 'IDEMP-1' });
    expect(id2).toBe(id1);

    // Same eventId with different payload -> invalid_event
    await expect(
      addPublicResult(A, { eventId: ev, estimateCentimes: 500_000, winningCentimes: 460_000, reference: 'IDEMP-1' }),
    ).rejects.toThrow('invalid_event');

    // Zero ledger postings created by any W5-4 operation
    const [led] = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM public.ledger_entries WHERE company_id IN ($1, $2)', [
        A.companyId,
        B.companyId,
      ]),
    );
    expect(led?.n).toBe(0);
  });

  it('scores comparables by trade code (tender_notice_ai), buyer, region, estimate 0.5x..2x, and 3-year recency', async () => {
    const nTarget = randomUUID();
    const nMatch = randomUUID();
    const nOther = randomUUID();
    await t.asAdmin(async (q) => {
      for (const [id, ref, obj, place] of [
        [nTarget, '7101', 'Travaux voirie nord', 'Casablanca'],
        [nMatch, '7102', 'Travaux voirie sud', 'Casablanca'],
        [nOther, '7103', 'Travaux peinture', 'Oujda'],
      ] as const) {
        await q(
          `INSERT INTO public.tender_notices (id, portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place, estimate_centimes, submission_deadline, parse_status)
           VALUES ($1, $2, 'TESTORG', $3, 'aoo', 'travaux', $4, $5, 'Commune Casablanca', $6, 10000000, now() + interval '20 days', 'ok')`,
          [
            id,
            ref,
            `https://www.marchespublics.gov.ma/index.php?refConsultation=${ref}&orgAcronyme=TESTORG`,
            `AO-${ref}`,
            obj,
            place,
          ],
        );
      }
      // Attach tender_notice_ai (0696) trade codes
      await q(
        `INSERT INTO public.tender_notice_ai (notice_id, source_sha256, status, model, pack_version, try_version, items)
         VALUES ($1, $2, 'lu', 'test-model', 'v1', 'v1', $3::jsonb),
                ($4, $5, 'lu', 'test-model', 'v1', 'v1', $6::jsonb),
                ($7, $8, 'lu', 'test-model', 'v1', 'v1', $9::jsonb)`,
        [
          nTarget,
          '1'.repeat(64),
          JSON.stringify([{ kind: 'trade', code: 'voirie', lotNo: null, field: 'object', span: 'Travaux voirie nord' }]),
          nMatch,
          '2'.repeat(64),
          JSON.stringify([{ kind: 'trade', code: 'voirie', lotNo: null, field: 'object', span: 'Travaux voirie sud' }]),
          nOther,
          '3'.repeat(64),
          JSON.stringify([{ kind: 'trade', code: 'peinture_revetements', lotNo: null, field: 'object', span: 'Travaux peinture' }]),
        ],
      );
    });

    // Insert high-match comparable (trade +30, buyer +25, place +15, est 0.5x..2x +15, recent +15 = 100)
    // vs low-match comparable (different trade, different buyer, different region, >2x estimate, >3 years old = 0)
    const highId = await addPublicResult(B, {
      nature: 'travaux',
      buyerName: 'Commune Casablanca',
      place: 'Casablanca',
      estimateCentimes: 10_000_000,
      winningCentimes: 9_000_000,
      decidedOn: '2026-06-01',
      noticeId: nMatch,
      reference: 'HIGH-MATCH',
    });
    const lowId = await addPublicResult(B, {
      nature: 'travaux',
      buyerName: 'Autre Acheteur',
      place: 'Oujda',
      estimateCentimes: 50_000_000,
      winningCentimes: 45_000_000,
      decidedOn: '2020-01-15',
      noticeId: nOther,
      reference: 'LOW-MATCH',
    });

    const [res] = await t.asUser(as(B, 'owner'), (q) =>
      q<{ h: Help }>('SELECT app.bid_price_help(NULL, NULL, $1, NULL) AS h', [nTarget]),
    );
    const high = res!.h.comparables!.lots.find((l) => l.id === highId);
    const low = res!.h.comparables!.lots.find((l) => l.id === lowId);
    expect(high?.score).toBe(100);
    expect(low?.score).toBe(0);
    expect(res!.h.comparables!.lots[0]?.id).toBe(highId);
  });
});
