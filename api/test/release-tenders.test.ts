// Release-bar API flow tests: TENDERS (board, recommendations, décomptes)
// Covers workflow catalogue rows for:
//   - Tenders board (portal notices list/get/match_link/status -> tenders.create_from_notice + tenant/role walls)
//   - Tenders recommendations (search profile, ranked notices with reasons, hide feedback, personal saved alerts)
//   - Tenders décomptes (contract -> terms check -> commencement -> D1 -> buyer figures -> Checker -> invoice -> D2 cumulative & holdbacks)
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedContractsCo, type ContractsCo } from '../../db/test/fixtures/contracts.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let cA: ContractsCo;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let N1 = '';
let N2 = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: c.isShop ? null : new Date() } : null;
};
const tok = (co: SeededCompany, role: Role, isShop = false): string => {
  const key = `${co.companyId}.${role}.${isShop}`;
  contexts.set(key, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop });
  return key;
};

type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

const W1 = { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 };
const PROFILE_A = {
  natures: ['travaux'],
  estimateMinCentimes: 50_000_000,
  estimateMaxCentimes: 300_000_000,
  cautionCeilingCentimes: 10_000_000,
  minDays: 5,
  maxSameWeek: 2,
  weights: W1,
  terms: [
    { kind: 'domaine', label: 'Voirie', words: ['voirie', 'trottoir'], regionCode: null },
    { kind: 'zone', label: 'Rabat-Salé', words: ['Salé'], regionCode: 'rabat_sale_kenitra' },
  ],
};

beforeAll(async () => {
  t = await createTestDb();
  cA = await seedContractsCo(t, 'BTP Marchés Fictif A');
  A = cA.co;
  B = await seedCompany(t, 'BTP Marchés Fictif B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();

  const futureDay = (await t.asAdmin((q) => q<{ d: string }>(`SELECT to_char(app._casablanca_day(now()) + 20, 'YYYY-MM-DD') AS d`)))[0]!.d;
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    const base = {
      org: 'cmsale',
      procedure: 'aoo',
      nature: 'travaux',
      buyer_name: 'Commune Fictive de Salé',
      place: 'Salé',
      caution_centimes: 2_000_000,
    };
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([
        {
          ...base,
          ref: '9001',
          reference: '10/2030',
          object: 'Aménagement de la voirie fictive à Salé',
          submission_deadline_local: `${futureDay}T10:00`,
          published_local: '2026-11-01T09:00',
          notice_type: 'Annonce de consultation',
          missing: ['estimate'],
          lots: [
            { lot_no: 1, object: 'Lot Voirie', nature: 'travaux', estimate_centimes: 90_000_000, caution_centimes: 1_200_000, qualification_text: 'Classe 3', agrements: null },
            { lot_no: 2, object: 'Lot Éclairage', nature: 'travaux', estimate_centimes: 50_400_000, caution_centimes: 800_000, qualification_text: null, agrements: 'D14' },
          ],
        },
        {
          ...base,
          estimate_centimes: 140_400_000,
          ref: '9002',
          reference: '11/2030',
          object: "Construction d'une école fictive à Salé",
          submission_deadline_local: `${futureDay}T11:00`,
        },
        {
          ...base,
          estimate_centimes: 140_400_000,
          ref: '9003',
          reference: '12/2020',
          object: 'Ancien avis clos fictif',
          submission_deadline_local: '2020-01-01T10:00',
        },
      ]),
    ]);
    await q('SELECT app.notice_import_end($1, 3, 0, 0, NULL)', [run]);
  });

  N1 = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '9001'`)))[0]!.id;
  N2 = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '9002'`)))[0]!.id;
}, 600_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-tenders: board, recommendations & décomptes', () => {
  it('tenders board: browse portal notices, inspect multi-lot details, match portal link, and convert notice into a followed tender', async () => {
    const ventesA = tok(A, 'ventes');
    const checkerA = tok(A, 'checker');
    const ownerB = tok(B, 'owner');

    // Open notices listed; closed notice hidden unless show_closed
    const openList = await data<{ rows: { id: string; reference: string; followedTenderId: string | null }[]; total: number }>('tender_notices.list', ventesA, {});
    expect(openList.total).toBe(2);
    expect(openList.rows.map((r) => r.reference)).toEqual(['10/2030', '11/2030']);
    const withClosed = await data<{ total: number }>('tender_notices.list', ventesA, { filters: ['show_closed'] });
    expect(withClosed.total).toBe(3);

    // Multi-lot detail view + importer status
    const detail = await data<{ lots: { lotNo: number }[]; estimateFromLots: boolean }>('tender_notices.get', checkerA, { noticeId: N1 });
    expect(detail.estimateFromLots).toBe(true);
    expect(detail.lots.map((l) => l.lotNo)).toEqual([1, 2]);
    const status = await data<{ stopped: boolean; halted: boolean }>('tender_notices.status', checkerA);
    expect(status).toMatchObject({ stopped: false, halted: false });

    // Match pasted portal URL
    const portalUrl = 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=9001&orgAcronyme=cmsale';
    expect(await data('tender_notices.match_link', ventesA, { portalUrl })).toEqual({ noticeId: N1 });

    // Convert notice into tender (idempotent on second follow); isolated from company B
    const created = await data<{ id: string; created: boolean }>('tenders.create_from_notice', ventesA, { clientEventId: randomUUID(), noticeId: N2 });
    expect(created.created).toBe(true);
    expect(await data('tenders.create_from_notice', tok(A, 'owner'), { clientEventId: randomUUID(), noticeId: N2 })).toEqual({ id: created.id, created: false });
    expect((await data<{ followedTenderId: string | null }>('tender_notices.get', ventesA, { noticeId: N2 })).followedTenderId).toBe(created.id);
    expect((await data<{ followedTenderId: string | null }>('tender_notices.get', ownerB, { noticeId: N2 })).followedTenderId).toBeNull();
    expect(await data('tenders.get', ventesA, { tenderId: created.id })).toMatchObject({ stage: 'repere', reference: '11/2030' });

    // Role walls: worker cannot view notices; checker cannot create tender; shop phone blocked
    expect(await op('tender_notices.list', tok(A, 'worker'), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('tenders.create_from_notice', checkerA, { clientEventId: randomUUID(), noticeId: N1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('tender_notices.list', tok(A, 'worker', true), {})).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('tenders recommendations: save search profile, rank notices with reasons, hide with feedback, save personal alert, and enforce role & tenant walls', async () => {
    const ventesA = tok(A, 'ventes');
    const checkerA = tok(A, 'checker');
    const ownerB = tok(B, 'owner');

    // Cold start before profile -> hasProfile: false
    expect(await data('marches_reco.list', ventesA, { scope: 'pour_vous' })).toEqual({ rows: [], total: 0, hasProfile: false });

    // Save search profile with optimistic concurrency (expectedRev)
    expect(await data('marches_reco.profile_save', ventesA, { ...PROFILE_A, expectedRev: 0 })).toEqual({ rev: 1 });
    expect(await op('marches_reco.profile_save', ventesA, { ...PROFILE_A, minDays: 7, expectedRev: 0 })).toMatchObject({ status: 409, body: { code: 'stale' } });

    // Ranked recommendations match voirie notice with 9-criterion explanation
    await data('marches_reco.seen', ventesA);
    const ranked = await data<{ rows: { id: string; reco: { status: string; topReasons: unknown[] } }[]; total: number; hasProfile: boolean }>(
      'marches_reco.list',
      ventesA,
      { scope: 'pour_vous', sort: 'pertinence' },
    );
    expect([ranked.hasProfile, ranked.total]).toEqual([true, 1]);
    expect(ranked.rows[0]!.id).toBe(N1);
    expect(ranked.rows[0]!.reco.topReasons).toHaveLength(3);

    const detail = await data<{ reco: { reasons: { criterion: string }[] } }>('marches_reco.get', ventesA, { noticeId: N1 });
    expect(detail.reco.reasons.map((r) => r.criterion)).toEqual([
      'mots',
      'qualification',
      'zone',
      'taille',
      'charge',
      'caution',
      'papiers',
      'historique',
      'retours',
    ]);

    // Hide notice with reason -> moves to masques and updates retours criterion on sibling Salé notice
    expect(await data('marches_reco.mark', ventesA, { noticeId: N1, mark: 'masque', reason: 'trop_loin' })).toEqual({ ok: true });
    const hidden = await data<{ rows: { id: string; reco: { mark: { mark: string; reason: string } } }[] }>('marches_reco.list', ventesA, { scope: 'masques' });
    expect(hidden.rows.map((r) => [r.id, r.reco.mark.mark, r.reco.mark.reason])).toEqual([[N1, 'masque', 'trop_loin']]);

    // Personal saved alert + role & tenant walls
    const savedAlert = await data<{ id: string }>('marches_reco.alert_save', checkerA, {
      clientEventId: randomUUID(),
      fields: { label: 'Alerte Voirie Checker', words: ['voirie'] },
    });
    expect((await data<{ alerts: { id: string }[] }>('marches_reco.alerts_list', checkerA)).alerts.some((x) => x.id === savedAlert.id)).toBe(true);
    expect((await data<{ alerts: { id: string }[] }>('marches_reco.alerts_list', ventesA)).alerts.some((x) => x.id === savedAlert.id)).toBe(false);
    expect(await op('marches_reco.profile_save', checkerA, { ...PROFILE_A, expectedRev: 1 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('marches_reco.list', tok(A, 'worker'), { scope: 'pour_vous' })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('marches_reco.profile_get', ownerB)).toMatchObject({ profile: null, terms: [] });
  });

  it('tenders décomptes: contract terms check -> commencement -> cumulative décompte 1 & 2 -> buyer approval -> Checker -> invoice -> dossier & holdbacks', async () => {
    const ventesA = tok(A, 'ventes');
    const checkerA = tok(A, 'checker');
    const ownerA = tok(A, 'owner');

    // Create public contract with 2 lines and approve terms + commencement order
    const contractId = (
      await data<{ id: string }>('contracts.create', ventesA, {
        clientEventId: randomUUID(),
        number: 'M-2026-REL-01',
        object: 'Voirie lotissement fictif',
        nature: 'travaux',
        clientKind: 'public',
        customerId: cA.p.customer,
        approvalNotifiedOn: '2026-01-05',
        executionDays: 90,
        lines: [
          { kind: 'prix', priceNo: '1.01', designation: 'Terrassement', unit: 'm3', quantity: 100, unitPriceCentimes: 45_000, vatRateBp: 2000 },
          { kind: 'prix', priceNo: '1.02', designation: 'Béton armé', unit: 'm2', quantity: 50, unitPriceCentimes: 78_000, vatRateBp: 2000 },
        ],
      })
    ).id;
    const termsCheck = await data<{ checkId: string }>('contracts.request_terms_check', ventesA, { contractId });
    await data('checks.decide', checkerA, { checkId: termsCheck.checkId, approve: true });
    await data('service_orders.save', ventesA, {
      clientEventId: randomUUID(),
      contractId,
      fields: { kind: 'commencement', notifiedOn: '2026-01-15', effectiveOn: '2026-01-15' },
    });

    const contractLines = await data<{ id: string; priceNo: string }[]>('contract_lines.list', ventesA, { contractId });
    const l1 = contractLines.find((l) => l.priceNo === '1.01')!.id;
    const l2 = contractLines.find((l) => l.priceNo === '1.02')!.id;

    // Décompte 1: save cumulative qty (40 x 450 + 20 x 780 = 33 600 DH HT, 40 320 DH TTC)
    const d1 = (await data<{ id: string }>('decomptes.create', ventesA, { clientEventId: randomUUID(), contractId, periodTo: '2026-02-28' })).id;
    await data('decomptes.save', ventesA, {
      decompteId: d1,
      lines: [
        { priceLineId: l1, qtyCumOurs: 40 },
        { priceLineId: l2, qtyCumOurs: 20 },
      ],
    });
    await data('decomptes.propose', ventesA, { decompteId: d1 });

    // Décompte 2 cannot be created before Décompte 1 is invoiced
    expect(await op('decomptes.create', ventesA, { clientEventId: randomUUID(), contractId, periodTo: '2026-03-31' })).toMatchObject({
      status: 409,
      body: { code: 'invalid_transition' },
    });

    const d1State = await data<{ ours: { cumulative: { net: number; ttc: number; retenue: number } } }>('decomptes.get', ventesA, { decompteId: d1 });
    expect(d1State.ours.cumulative.ttc).toBe(4_032_000);
    expect(d1State.ours.cumulative.retenue).toBe(403_200); // 10 % retenue de garantie
    expect(d1State.ours.cumulative.net).toBe(3_628_800);

    // Record buyer approval -> Checker approval -> generate invoice from D1
    await data('decomptes.record_approved', ventesA, {
      decompteId: d1,
      approvedOn: '2026-03-05',
      buyerNetCumCentimes: d1State.ours.cumulative.net,
    });
    const d1Check = await data<{ checkId: string }>('decomptes.request_check', ventesA, { decompteId: d1 });
    await data('checks.decide', checkerA, { checkId: d1Check.checkId, approve: true });
    const inv1 = await data<{ invoiceId: string }>('decomptes.create_invoice', tok(A, 'admin'), {
      clientEventId: randomUUID(),
      decompteId: d1,
      invoiceDate: '2026-03-15',
    });
    expect(inv1.invoiceId).toBeTruthy();
    const inv1Check = await data<{ checkId: string }>('invoices.request_check', ownerA, { invoiceId: inv1.invoiceId });
    await data('checks.decide', checkerA, { checkId: inv1Check.checkId, approve: true });
    await data('invoices.post', ownerA, { invoiceId: inv1.invoiceId });

    // Décompte 2 starts from D1 cumulative figures and bills only period delta
    const d2 = (await data<{ id: string }>('decomptes.create', ventesA, { clientEventId: randomUUID(), contractId, periodTo: '2026-03-31' })).id;
    await data('decomptes.save', ventesA, {
      decompteId: d2,
      lines: [
        { priceLineId: l1, qtyCumOurs: 60 },
        { priceLineId: l2, qtyCumOurs: 30 },
      ],
    });
    const d2State = await data<{ ours: { cumulative: { ttc: number; net: number }; period: { net: number } } }>('decomptes.get', ventesA, { decompteId: d2 });
    expect(d2State.ours.cumulative.ttc).toBe(6_048_000);
    expect(d2State.ours.period.net).toBe(d2State.ours.cumulative.net - d1State.ours.cumulative.net);

    // Holdbacks list & dossier track the held retenue de garantie
    const holdbacks = await data<{ rows: { contractId: string; amountCentimes: number }[]; openCentimes: number }>('holdbacks.list', ownerA, { contractId });
    expect(holdbacks.openCentimes).toBe(403_200);
    expect(holdbacks.rows.find((h) => h.contractId === contractId)?.amountCentimes).toBe(403_200);
    const dossier = await data<{ blocked: { retenueHeldCentimes: number }; billing: { invoiceCount: number } }>('contracts.dossier', ownerA, { contractId });
    expect(dossier.blocked.retenueHeldCentimes).toBe(403_200);
    expect(dossier.billing.invoiceCount).toBe(1);
  });
});
