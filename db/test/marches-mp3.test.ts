// 0184 (R6): public contracts made alone count as wins in the Marchés results — in patterns and in the
// historique criterion; a resilie one and a private one do not; a contract made from a won tender is not
// counted twice (the tender already counts); company B sees none of A's. Invented contracts only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let customer = '';
let project = '';
let N = '';

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const W1 = { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 };

async function contract(o: { kind?: 'public' | 'private'; status?: string; tender?: string | null; object: string }) {
  await admin(
    `INSERT INTO contracts (company_id, number, object, nature, client_kind, customer_id, tender_id, project_id, execution_days,
                            initial_ht_centimes, initial_vat_centimes, initial_ttc_centimes, status, resiliation_note, approval_notified_on, created_by)
     VALUES ($1, $2, $3, 'travaux', $4, $5, $6, $7, 90, 100000000, 20000000, 120000000, $8, CASE WHEN $8 = 'resilie' THEN 'Résilié (test)' END,
             '2026-06-15', $9)`,
    [A.companyId, `M-${crypto.randomUUID().slice(0, 6)}`, o.object, o.kind ?? 'public', customer, o.tender ?? null, project, o.status ?? 'en_cours', A.userIds.owner],
  );
}
const tenderWon = async () =>
  (await admin<{ id: string }>(
    `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, estimate_centimes, stage, created_by, submitted_at, submitted_by, submitted_rev, result_at)
     VALUES ($1, 'AO-GAGNE', 'Commune', 'Marché gagné par appel d''offres', 'travaux', 100000000, 'gagne', $2, now(), $2, 1, now()) RETURNING id::text AS id`,
    [A.companyId, A.userIds.owner],
  ))[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  customer = (await seedPartners(t, A)).customer;
  await admin(`UPDATE customers SET is_public_buyer = true, buyer_type = 'collectivite' WHERE id = $1`, [customer]);
  project = (await admin<{ id: string }>(
    `INSERT INTO projects (company_id, number, year, name, photo_path, created_by) VALUES ($1, 901, 2026, 'Chantier test', 'file:x', $2) RETURNING id::text AS id`,
    [A.companyId, A.userIds.owner],
  ))[0]!.id;
  for (const co of [A, B]) {
    await val(as(co, 'ventes'), 'SELECT app.reco_profile_save($1::jsonb, 0) AS v', [JSON.stringify({
      natures: ['travaux'], estimate_min_centimes: null, estimate_max_centimes: null, caution_ceiling_centimes: null, min_days: 5, max_same_week: 2,
      weights: W1, terms: [],
    })]);
  }
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [run, JSON.stringify([{
      org: 'cmsale', ref: '9001', procedure: 'aoo', nature: 'travaux', reference: '9001/2026', object: 'Voirie', buyer_name: 'Commune de Salé',
      place: 'Salé', estimate_centimes: 140_400_000, submission_deadline_local: '2030-12-01T10:00',
    }])]);
    await q('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [run]);
  });
  N = (await admin<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '9001'`))[0]!.id;

  await contract({ object: 'Marché négocié seul' }); // counts: public, alone, en cours
  await contract({ object: 'Marché résilié', status: 'resilie' }); // never
  await contract({ object: 'Marché privé', kind: 'private' }); // never
  const T = await tenderWon();
  await contract({ object: 'Marché issu de l appel d offres', tender: T }); // the tender counts, not the contract
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('contracts made alone in the results', () => {
  it('patterns: the won tender + the public contract alone = 2 wins; resilie, private and the tender\'s contract left out', async () => {
    const p = await val<{ total: number; won: number; natureBand: unknown[]; buyerType: unknown[] }>(as(A, 'checker'), 'SELECT app.marches_patterns() AS v');
    expect([p.total, p.won]).toEqual([2, 2]);
    // both 1 000 000 – 1 200 000 DH: band b1; the contract's customer is a collectivité, the tender has no customer
    expect(p.natureBand).toEqual([{ key: 'travaux|b1', decided: 2, won: 2, lost: 0, ratePct: null }]);
    expect(p.buyerType).toEqual([
      { key: 'collectivite', decided: 1, won: 1, lost: 0, ratePct: null },
      { key: 'inconnu', decided: 1, won: 1, lost: 0, ratePct: null },
    ]);
    // a win never enters the price position
    expect((await val<{ rows: unknown[] }>(as(A, 'checker'), 'SELECT app.marches_price_position() AS v')).rows).toEqual([]);
  });

  it('historique: the contract counts as a win (2 wins + 3 old losses in travaux|b1 -> (2 + 1) / (5 + 2) × 10 = 4,3)', async () => {
    const h = async (co: SeededCompany) =>
      (await val<{ reasons: { criterion: string; state: string; points: number | null; data: Record<string, unknown> }[] }>(
        as(co, 'owner'), 'SELECT app.tender_recommendation($1) AS v', [N],
      )).reasons.find((r) => r.criterion === 'historique')!;
    expect((await h(A)).data).toMatchObject({ segment: null, won: 2, decided: 2 }); // under 5: inconnu
    await val(as(A, 'ventes'), 'SELECT app.tender_history_import_once(gen_random_uuid(), $1::jsonb) AS v', [JSON.stringify(
      [1, 2, 3].map((i) => ({ decided_on: '2026-03-01', nature: 'travaux', buyer_name: 'Commune', object: `Ancien ${i}`, estimate_centimes: 100_000_000, result: 'perdu' })),
    )]);
    expect(await h(A)).toMatchObject({ state: 'a_verifier', points: 4.3, data: { segment: 'nature_bande', band: 'b1', won: 2, decided: 5 } });
    // the contract's decided day is its approval notification
    const r = await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      return q<{ d: string }>(`SELECT decided_on::text AS d FROM app._reco_results() WHERE source = 'contract'`);
    });
    expect(r.map((x) => x.d)).toEqual(['2026-06-15']);
  });

  it('company wall: B has none of A\'s contracts in its results', async () => {
    expect((await val<{ total: number }>(as(B, 'owner'), 'SELECT app.marches_patterns() AS v')).total).toBe(0);
    const hb = (await val<{ reasons: { criterion: string; data: Record<string, unknown> }[] }>(as(B, 'owner'), 'SELECT app.tender_recommendation($1) AS v', [N]))
      .reasons.find((r) => r.criterion === 'historique')!;
    expect(hb.data).toMatchObject({ won: 0, decided: 0 });
  });
});
