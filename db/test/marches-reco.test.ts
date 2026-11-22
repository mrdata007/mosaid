// 0180: Marchés recommendations (plan docs/superpowers/plans/2026-11-19-marches-recommendations.md §4).
// The score against a hand sheet (every criterion, then live changes: qualification, workload, weights),
// each set-aside rule (the 1,5 size factor at its exact edge), inconnu criteria leaving the denominator,
// "profil à compléter", word matching, the Drive rule on papers, history and its fallbacks, the scopes
// and their order, marks, the Casablanca 7-day edge, the shared-table trap between two companies, paper
// alerts / capacity / digest, rights and the company wall, feedback (retours), the per-person "new" cursor,
// similar notices, personal saved searches (0182), and the speed on 5 000 open notices.
// Invented notices, companies and amounts only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let C: SeededCompany;
let today = ''; // Casablanca 'YYYY-MM-DD'

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}
const day = (n: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const at = (n: number, hm = '10:00') => `${day(n)}T${hm}`;

// ---- notices ------------------------------------------------------------------------------------------

const importer = <R>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    return q<R & Record<string, unknown>>(sql, params);
  });
function notice(ref: string, over: Record<string, unknown> = {}) {
  return {
    org: 'cmsale',
    ref,
    procedure: 'aoo',
    nature: 'travaux',
    reference: `${ref}/2026`,
    object: 'Aménagement de la voirie et des trottoirs à Salé',
    buyer_name: 'Commune de Salé',
    place: 'Salé',
    estimate_centimes: 140_400_000,
    caution_centimes: 2_000_000,
    qualification_text: 'Secteur A, qualification A2, classe 3',
    submission_deadline_local: at(20),
    ...over,
  };
}
async function publish(list: unknown[]): Promise<void> {
  const run = (await importer<{ v: string }>('SELECT app.notice_import_begin()::text AS v'))[0]!.v;
  await importer('SELECT app.notice_import_publish($1, $2::jsonb)', [run, JSON.stringify(list)]);
  await importer('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [run]);
}
const N: Record<string, string> = {};
async function noticeId(ref: string): Promise<string> {
  return (N[ref] ||= (await admin<{ id: string }>('SELECT id::text AS id FROM tender_notices WHERE portal_ref = $1', [ref]))[0]!.id);
}

// ---- company data -------------------------------------------------------------------------------------

/** A tender written directly (stage, deadline, estimate as the test needs; history rows decided). */
async function tender(co: SeededCompany, o: { stage?: string; nature?: string; estimate?: number | null; deadline?: string | null; noGo?: boolean } = {}) {
  const stage = o.stage ?? 'etude';
  const decided = stage === 'gagne' || stage === 'perdu';
  const r = await admin<{ id: string }>(
    `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, estimate_centimes, submission_deadline, stage, created_by,
                          submitted_at, submitted_by, submitted_rev, result_at, go_decision, go_decided_by, go_decided_at, cancel_reason)
     VALUES ($1, $2, 'Commune test', 'Travaux test', $3, $4, app._casablanca_ts($5), $6, $7,
             CASE WHEN $8 THEN now() END, CASE WHEN $8 THEN $7::uuid END, CASE WHEN $8 THEN 1 END, CASE WHEN $8 THEN now() END,
             CASE WHEN $9 THEN 'no_go' END, CASE WHEN $9 THEN $7::uuid END, CASE WHEN $9 THEN now() END,
             CASE WHEN $6 = 'annule' THEN 'test' END)
     RETURNING id::text AS id`,
    [co.companyId, `T-${crypto.randomUUID().slice(0, 8)}`, o.nature ?? 'travaux', o.estimate ?? null, o.deadline ?? null, stage, co.userIds.owner, decided, o.noGo ?? false],
  );
  return r[0]!.id;
}
const cancel = (id: string) => admin(`UPDATE tenders SET stage = 'annule', cancel_reason = 'test' WHERE id = $1`, [id]);
async function paper(co: SeededCompany, docType: string, expiresOn: string | null, folder: string | null = null): Promise<string> {
  const r = await admin<{ id: string }>(
    `INSERT INTO drive_documents (company_id, folder_id, name, owner_id, doc_type, expires_on)
     SELECT $1, coalesce($5::uuid, f.id), $2, $3, $4, $6::date FROM drive_folders f WHERE f.company_id = $1 AND f.system_key = 'societe'
     RETURNING id::text AS id`,
    [co.companyId, `Pièce ${crypto.randomUUID().slice(0, 8)}`, co.userIds.owner, docType, folder, expiresOn],
  );
  return r[0]!.id;
}

// ---- reco calls ---------------------------------------------------------------------------------------

const W = (n: 0 | 1 | 2) => ({ mots: n, qualification: n, zone: n, taille: n, charge: n, caution: n, papiers: n, historique: n, retours: n });
const FULL = {
  natures: ['travaux'],
  estimate_min_centimes: 50_000_000,
  estimate_max_centimes: 300_000_000,
  caution_ceiling_centimes: 10_000_000,
  min_days: 5,
  max_same_week: 2,
  weights: W(1),
  terms: [
    { kind: 'domaine', label: 'Voirie', words: ['voirie', 'chaussée', 'route', 'trottoir'], region_code: null },
    { kind: 'exclusion', label: 'À éviter', words: ['gardiennage'], region_code: null },
    { kind: 'zone', label: 'Rabat-Salé', words: ['Salé', 'Rabat', 'Témara'], region_code: 'rabat-sale-kenitra' },
  ],
};
const save = (c: UserCtx, fields: object, rev: number) => val<number>(c, 'SELECT app.reco_profile_save($1::jsonb, $2) AS v', [JSON.stringify(fields), rev]);
const revOf = async (co: SeededCompany) =>
  (await admin<{ r: number }>('SELECT coalesce((SELECT rev FROM tender_reco_profiles WHERE company_id = $1), 0) AS r', [co.companyId]))[0]!.r;
const saveFull = async (co: SeededCompany, over: object = {}) => save(as(co, 'ventes'), { ...FULL, ...over }, await revOf(co));

interface Reason { code: string; criterion: string | null; state: string; points: number | null; max: number | null; weight: number | null; unknownBecause: string | null; data: Record<string, unknown> }
interface Detail { status: string; tier: string | null; score: number | null; confidence: string | null; knownPct: number; mark: unknown; reasons: Reason[]; setAside: Reason[]; unknownCount: number; matchCount: number; criteriaCount: number; isNew: boolean }
const detail = async (c: UserCtx, ref: string) => val<Detail>(c, 'SELECT app.tender_recommendation($1) AS v', [await noticeId(ref)]);
const crit = (d: Detail, criterion: string) => d.reasons.find((r) => r.criterion === criterion)!;
interface Row {
  id: string; rn: number; status: string; tier: string | null; score: number | null; confidence: string | null; known_pct: number;
  top_reasons: Reason[]; set_aside: Reason[]; mark: { mark: string; reason: string | null } | null; match_count: number; criteria_count: number;
  is_new: boolean; total: number;
}
interface ListOpts { sort?: string; natures?: string[]; newOnly?: boolean; dueWeek?: boolean; alert?: string | null }
const list = (c: UserCtx, scope: string, limit = 100, offset = 0, o: ListOpts = {}) =>
  t.asUser(c, (q) =>
    q<Row>(
      `SELECT notice_id::text AS id, rn, status, tier, score, confidence, known_pct, top_reasons, set_aside, mark, match_count, criteria_count,
              is_new, total::int AS total
         FROM app.tender_recommendations($1, $2, $3::text[], $4, $5, $6, $7, $8)`,
      [scope, o.sort ?? 'pertinence', o.natures ?? [], o.newOnly ?? false, o.dueWeek ?? false, o.alert ?? null, limit, offset],
    ),
  );
const mark = (c: UserCtx, ref: string, m: string, reason: string | null = null, note: string | null = null) =>
  noticeId(ref).then((id) => t.asUser(c, (q) => q('SELECT app.reco_notice_mark($1, $2, $3, $4)', [id, m, reason, note])));
const unmark = (c: UserCtx, ref: string) => noticeId(ref).then((id) => t.asUser(c, (q) => q('SELECT app.reco_notice_unmark($1)', [id])));

let chargeTender = '';
let restricted = '';

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  C = await seedCompany(t, 'BTP C');
  today = (await admin<{ d: string }>('SELECT app._casablanca_day(now())::text AS d'))[0]!.d;

  await publish([
    notice('2001'), // the hand sheet
    notice('2002', { estimate_centimes: null }), // taille inconnu
    notice('2003', { reference: null, object: null }), // illisible
    notice('2004', { submission_deadline_local: at(3) }), // délai trop court (3 < 5)
    notice('2005', { nature: 'services' }), // nature hors profil
    notice('2006', { object: 'Gardiennage des routes de Salé' }), // mot exclu
    notice('2007', { estimate_centimes: 450_000_000 }), // exactly max × 1,5: inside
    notice('2008', { estimate_centimes: 450_000_001 }), // one centime over
    notice('2009', { estimate_centimes: 33_333_334 }), // min ÷ 1,5 = 33 333 333,33…: inside
    notice('2010', { estimate_centimes: 33_333_333 }), // under
    notice('2011', { estimate_centimes: 250_000_000 }), // band b2: history falls back to the nature
    notice('2012', { nature: null }), // history falls back to all; papers inconnu
    notice('2013', { object: 'Réfection de la chaussée à Témara', submission_deadline_local: at(26) }), // tie pair (both 4+ days from day 22)
    notice('2014', { object: 'Réfection de la chaussée à Témara', submission_deadline_local: at(27), reference: '2014/B' }),
    notice('2015', { submission_deadline_local: '2020-01-10T10:00' }), // closed
    notice('2016'), // first seen 6 Casablanca days ago, 00:01
    notice('2017'), // first seen 7 Casablanca days ago, 23:59
  ]);

  // A: certificate, cautions (3 000 DH… : 30 000,00 DH active, 20 000,00 DH à constituer), papers, history, workload.
  await admin(`INSERT INTO company_qualifications (company_id, sector_code, qualification_code, class, expires_on) VALUES ($1, 'A', 'A2', '3', '2030-12-31')`, [A.companyId]);
  const gt = await tender(A, { stage: 'annule' });
  await admin(
    `INSERT INTO guarantees (company_id, tender_id, kind, form, amount_centimes, issued_on, status, created_by) VALUES
       ($1, $2, 'provisoire', 'depot', 3000000, '2026-01-10', 'active', $3),
       ($1, $2, 'definitive', 'depot', 2000000, NULL, 'a_constituer', $3)`,
    [A.companyId, gt, A.userIds.owner],
  );
  await paper(A, 'pouvoirs', null);
  await paper(A, 'references', day(10)); // valid today, expired on the deadline day of 2001
  // certificat_qualification sits in a folder only the admin role may read (the owner reads everything).
  restricted = (await admin<{ id: string }>(`INSERT INTO drive_folders (company_id, name) VALUES ($1, 'Coffre') RETURNING id::text AS id`, [A.companyId]))[0]!.id;
  await admin(`INSERT INTO drive_folder_access (company_id, folder_id, role_id, level) VALUES ($1, $2, $3, 'read')`, [A.companyId, restricted, A.roleIds.admin]);
  await paper(A, 'certificat_qualification', '2030-12-31', restricted);
  // History: five decided travaux in band b1 (500 000 – 2 M DH): won 2, lost 3.
  for (const [stage, est] of [['gagne', 60_000_000], ['perdu', 80_000_000], ['gagne', 100_000_000], ['perdu', 150_000_000], ['perdu', 190_000_000]] as const) {
    await tender(A, { stage, estimate: est });
  }
  // Workload: one open tender 2 days after 2001's deadline (counts), one no-go the day after (never counts).
  chargeTender = await tender(A, { stage: 'etude', deadline: at(22) });
  await tender(A, { stage: 'etude', deadline: at(21), noGo: true });
  await admin(`INSERT INTO company_sectors (company_id, sector) VALUES ($1, 'btp')`, [A.companyId]);

  // First seen: the Casablanca 7-day edge.
  await admin(
    `UPDATE tender_notices SET first_seen_at = ((app._casablanca_day(now()) - 6)::timestamp + interval '1 minute') AT TIME ZONE 'Africa/Casablanca'
      WHERE portal_ref = '2016'`,
  );
  await admin(
    `UPDATE tender_notices SET first_seen_at = ((app._casablanca_day(now()) - 7)::timestamp + interval '23 hours 59 minutes') AT TIME ZONE 'Africa/Casablanca'
      WHERE portal_ref = '2017'`,
  );
}, 180_000);

afterAll(async () => {
  await t.db.close();
});

describe('words', () => {
  const hit = async (text: string, term: string) =>
    (await admin<{ v: boolean }>('SELECT app._reco_hit(app._reco_words($1), app._reco_words($2)) AS v', [text, term]))[0]!.v;

  it('a whole word, a final s or x tolerated, accents and case folded', async () => {
    expect(await hit('Réfection des routes', 'route')).toBe(true);
    expect(await hit('RÉFECTION DES ROUTES', 'Route')).toBe(true);
    expect(await hit('Travaux de déroute', 'route')).toBe(false);
    expect(await hit('Fourniture de bureau', 'eau')).toBe(false);
    expect(await hit('Évacuation des eaux pluviales', 'eau')).toBe(true);
    expect(await hit('Réfection de la CHAUSSEE', 'chaussée')).toBe(true);
    expect(await hit('Réfection de la chaussée', 'CHAUSSÉE')).toBe(true);
    expect(await hit('Entretien des routes', 'routes')).toBe(true);
    expect(await hit('Entretien de la route', 'routes')).toBe(true);
  });

  it('a phrase of two words matches as a phrase, not as two loose words', async () => {
    expect(await hit('Aménagement de la VOIRIE URBAINE à Salé', 'voirie urbaine')).toBe(true);
    expect(await hit('Voirie et éclairage urbain', 'voirie urbaine')).toBe(false);
  });

  it('normalises: œ -> oe, punctuation -> one space, nothing left -> NULL', async () => {
    const r = await admin<{ a: string; b: string | null }>(`SELECT app._reco_words('Gros-Œuvre / Cœur  (lot 2)') AS a, app._reco_words(' -- ') AS b`);
    expect(r[0]).toEqual({ a: 'gros oeuvre coeur lot 2', b: null });
  });
});

describe('profile: cold start, save, replay, stale', () => {
  it('no profile: null, no words, suggestions from the sectors and the p10 – p90 of own estimates; list empty', async () => {
    const p = await val<{ profile: unknown; terms: unknown[]; suggestions: unknown; complete: boolean; canManage: boolean }>(as(A, 'checker'), 'SELECT app.reco_profile() AS v');
    // 5 estimates 600 000 / 800 000 / 1 000 000 / 1 500 000 / 1 900 000 DH: p10 = the first, p90 = the last.
    expect(p).toEqual({
      profile: null,
      terms: [],
      suggestions: { natures: ['travaux'], estimateMinCentimes: 60_000_000, estimateMaxCentimes: 190_000_000 },
      complete: false,
      // the certificate typed (10); natures first
      completenessPct: 10,
      nextStep: 'natures',
      canManage: false,
    });
    expect(await list(as(A, 'owner'), 'pour_vous')).toEqual([]);
    // Without a profile the panel still answers: profil_incomplet, profile criteria inconnu.
    const d = await detail(as(A, 'owner'), '2001');
    expect([d.status, d.score, crit(d, 'mots').unknownBecause, crit(d, 'charge').state]).toEqual(['profil_incomplet', null, 'profil', 'a_verifier']);
  });

  it('first save -> rev 1; same content again -> rev 1, nothing written; other content with the old rev -> stale', async () => {
    expect(await save(as(A, 'ventes'), FULL, 0)).toBe(1);
    const audit = async () => (await admin<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name IN ('tender_reco_profiles', 'tender_reco_terms') AND company_id = $1`, [A.companyId]))[0]!.n;
    const before = await audit();
    // a retry after a lost answer: still the old expectedRev 0, same content
    expect(await save(as(A, 'ventes'), FULL, 0)).toBe(1);
    expect(await save(as(A, 'ventes'), { ...FULL, terms: FULL.terms.map((x) => ({ ...x, label: ` ${x.label} ` })) }, 1)).toBe(1); // trimmed = same
    expect(await audit()).toBe(before);
    expect(await code(save(as(A, 'ventes'), { ...FULL, min_days: 6 }, 0))).toBe('stale');
    expect(await revOf(A)).toBe(1);
    const p = await val<{ profile: { rev: number; minDays: number; weights: unknown; natures: string[] }; terms: { kind: string; label: string; words: string[]; regionCode: string | null }[]; complete: boolean; canManage: boolean }>(
      as(A, 'ventes'),
      'SELECT app.reco_profile() AS v',
    );
    expect(p.profile).toMatchObject({ rev: 1, minDays: 5, natures: ['travaux'], weights: W(1) });
    expect(p.terms).toEqual([
      { kind: 'domaine', label: 'Voirie', words: ['voirie', 'chaussée', 'route', 'trottoir'], regionCode: null },
      { kind: 'exclusion', label: 'À éviter', words: ['gardiennage'], regionCode: null },
      { kind: 'zone', label: 'Rabat-Salé', words: ['Salé', 'Rabat', 'Témara'], regionCode: 'rabat-sale-kenitra' },
    ]);
    expect([p.complete, p.canManage]).toEqual([true, true]);
  });

  it('refusals: min > max, a duplicate (kind, label), a short word, a region on a domaine, a bad weight, an unknown key', async () => {
    const bad = [
      { ...FULL, estimate_min_centimes: 400_000_000 },
      { ...FULL, terms: [...FULL.terms, { kind: 'domaine', label: 'VOIRIE', words: ['pont'], region_code: null }] },
      { ...FULL, terms: [{ kind: 'domaine', label: 'X', words: ['ab'], region_code: null }] },
      { ...FULL, terms: [{ kind: 'domaine', label: 'X', words: ['pont'], region_code: 'oriental' }] },
      { ...FULL, weights: { ...W(1), mots: 3 } },
      { ...FULL, weights: { ...W(1), prix: 1 } },
      { ...FULL, natures: [] },
      { ...FULL, natures: ['travaux', 'travaux'] },
      { ...FULL, cost: 1 },
    ];
    for (const f of bad) expect(await code(save(as(A, 'ventes'), f, 1)), JSON.stringify(f).slice(0, 80)).toBe('invalid_event');
    expect(await revOf(A)).toBe(1);
  });
});

describe('the hand sheet: notice 2001 for company A (every criterion known, importance 1 everywhere)', () => {
  // mots 20 (voirie, trottoirs) · qualification 15 (secteur A + code A2) · zone 20 (Salé) · taille 15
  // (1 404 000 DH inside 500 000 – 3 000 000) · charge 10 × 0,5 = 5 (one own deadline 2 days away; the
  // no-go one day away never counts) · caution 5 (20 000 ≤ 100 000 − 30 000 − 20 000 = 50 000 DH) ·
  // papiers 5 × 2/3 = 3,33 (pouvoirs, certificat valid; references valid today, expired on the deadline
  // day) · historique 10 × (2 + 1)/(5 + 2) = 4,29 · retours inconnu (no feedback yet: its 10 leave the
  // denominator). Σ = 87,62 / 100 known -> 88; known 100 of 110 = 91 % -> élevée; à étudier (0505: très bon from 90).
  it('every criterion equals the hand sheet; total 88', async () => {
    const d = await detail(as(A, 'owner'), '2001');
    expect([d.status, d.score, d.tier, d.confidence, d.knownPct, d.unknownCount, d.setAside]).toEqual(['classe', 88, 'a_etudier', 'elevee', 91, 1, []]);
    expect([d.criteriaCount, d.matchCount, d.isNew]).toEqual([8, 5, true]);
    expect(d.reasons.map((r) => [r.code, r.state, r.points, r.max, r.weight])).toEqual([
      ['mots', 'pour', 20, 20, 1],
      ['qualification', 'pour', 15, 15, 1],
      ['zone', 'pour', 20, 20, 1],
      ['taille', 'pour', 15, 15, 1],
      ['charge', 'a_verifier', 5, 10, 1],
      ['caution', 'pour', 5, 5, 1],
      ['papiers', 'a_verifier', 3.3, 5, 1],
      ['historique', 'a_verifier', 4.3, 10, 1],
      ['retours', 'inconnu', null, 10, 1],
    ]);
    expect(crit(d, 'retours')).toMatchObject({ unknownBecause: 'historique', data: { liked: 0, hidden: 0, hiddenReasons: [], example: null } });
    // 0505: two words of one family -> in context (plusieurs_mots), no stop word, no cap
    expect(crit(d, 'mots').data).toEqual({
      families: ['Voirie'],
      words: ['trottoir', 'voirie'],
      matches: [{ family: 'Voirie', words: ['trottoir', 'voirie'] }],
      support: 'plusieurs_mots',
      contextWords: [],
      capsTier: null,
    });
    expect(crit(d, 'qualification').data).toEqual({
      match: 'secteur_et_code',
      sectorCode: 'A',
      qualificationCode: 'A2',
      ourClass: '3',
      askedClass: '3',
      classSame: true,
      askedText: 'Secteur A, qualification A2, classe 3',
      certificateExpiresOn: '2030-12-31',
    });
    expect(crit(d, 'zone').data).toEqual({ zones: ['Rabat-Salé'], words: ['Salé'], place: 'Salé' });
    expect(crit(d, 'taille').data).toEqual({ estimateCentimes: 140_400_000, minCentimes: 50_000_000, maxCentimes: 300_000_000, fit: 'dans' });
    expect(crit(d, 'charge').data).toEqual({ sameWeek: 1, maxSameWeek: 2 });
    expect(crit(d, 'caution').data).toEqual({
      cautionCentimes: 2_000_000,
      ceilingCentimes: 10_000_000,
      blockedCentimes: 3_000_000,
      toSetUpCentimes: 2_000_000,
      headroomCentimes: 5_000_000,
    });
    expect(crit(d, 'papiers').data).toEqual({ valid: 2, total: 3, missing: ['references'] });
    expect(crit(d, 'historique').data).toEqual({ segment: 'nature_bande', band: 'b1', won: 2, decided: 5, needed: 5 });
  });

  it('qualification: sector only -> 0,5 (score 80); certificate expiring before the deadline day -> halved (80); class never counts', async () => {
    const q = async () => crit(await detail(as(A, 'owner'), '2001'), 'qualification');
    await admin(`UPDATE company_qualifications SET qualification_code = 'A5' WHERE company_id = $1`, [A.companyId]);
    let r = await q();
    // 87,62 − 7,5 = 80,12 -> 80
    expect([r.code, r.state, r.points, (r.data as { match: string }).match, (await detail(as(A, 'owner'), '2001')).score]).toEqual(['qualification', 'a_verifier', 7.5, 'secteur', 80]);
    await admin(`UPDATE company_qualifications SET qualification_code = 'A2', expires_on = $2 WHERE company_id = $1`, [A.companyId, day(19)]);
    r = await q();
    expect([r.code, r.state, r.points, (r.data as { match: string }).match, (await detail(as(A, 'owner'), '2001')).score]).toEqual(['certificat_expire_avant', 'a_verifier', 7.5, 'secteur_et_code', 80]);
    // expiring ON the deadline day is still valid that day
    await admin(`UPDATE company_qualifications SET expires_on = $2 WHERE company_id = $1`, [A.companyId, day(20)]);
    expect((await q()).points).toBe(15);
    await admin(`UPDATE company_qualifications SET class = '1', expires_on = '2030-12-31' WHERE company_id = $1`, [A.companyId]);
    r = await q();
    expect([r.points, (r.data as { ourClass: string }).ourClass, (await detail(as(A, 'owner'), '2001')).score]).toEqual([15, '1', 88]);
    await admin(`UPDATE company_qualifications SET class = '3' WHERE company_id = $1`, [A.companyId]);
    // no qualification text on the notice -> inconnu (avis), counted at the neutral 50 % (0505):
    // (72,62 + 7,5) / 100 -> 80; known 85 / 110 = 77 %
    await admin(`UPDATE tender_notices SET qualification_text = NULL WHERE portal_ref = '2001'`);
    const d = await detail(as(A, 'owner'), '2001');
    expect([crit(d, 'qualification').state, crit(d, 'qualification').unknownBecause, d.score, d.knownPct]).toEqual(['inconnu', 'avis', 80, 77]);
    await admin(`UPDATE tender_notices SET qualification_text = 'Secteur A, qualification A2, classe 3' WHERE portal_ref = '2001'`);
  });

  it('charge: 0 own deadlines -> 10 (93), 1 -> 5 (88), 2 -> 0 (83); a no-go tender never counts', async () => {
    const s = async () => {
      const d = await detail(as(A, 'owner'), '2001');
      return [(crit(d, 'charge').data as { sameWeek: number }).sameWeek, crit(d, 'charge').points, d.score];
    };
    expect(await s()).toEqual([1, 5, 88]);
    const second = await tender(A, { stage: 'repere', deadline: at(17) }); // 3 days before: inside ±3
    expect(await s()).toEqual([2, 0, 83]);
    await cancel(second);
    await admin(`UPDATE tenders SET submission_deadline = app._casablanca_ts($2) WHERE id = $1`, [chargeTender, at(24)]); // 4 days: outside
    expect(await s()).toEqual([0, 10, 93]);
    await admin(`UPDATE tenders SET submission_deadline = app._casablanca_ts($2) WHERE id = $1`, [chargeTender, at(22)]);
    expect(await s()).toEqual([1, 5, 88]);
  });

  it('importance: Ignorer removes a criterion (taille × 0 -> 72,62 / 85 = 85); Important doubles it (mots × 2 -> 107,62 / 120 = 90)', async () => {
    await saveFull(A, { weights: { ...W(1), taille: 0 } });
    let d = await detail(as(A, 'owner'), '2001');
    // known 85 of a total of 95 (taille ignored) = 89 %
    expect([d.score, d.knownPct, crit(d, 'taille').weight, crit(d, 'taille').points, crit(d, 'taille').state]).toEqual([85, 89, 0, 15, 'pour']);
    await saveFull(A, { weights: { ...W(1), mots: 2 } });
    d = await detail(as(A, 'owner'), '2001');
    expect([d.score, crit(d, 'mots').weight]).toEqual([90, 2]);
    await saveFull(A);
    expect((await detail(as(A, 'owner'), '2001')).score).toBe(88);
  });

  it('the caller\'s Drive rights: the admin reads the certificate paper (2/3), the vente does not (1/3)', async () => {
    const p = async (role: Role) => (crit(await detail(as(A, role), '2001'), 'papiers').data as { valid: number; missing: string[] });
    expect(await p('admin')).toMatchObject({ valid: 2, missing: ['references'] });
    expect(await p('ventes')).toMatchObject({ valid: 1, missing: ['certificat_qualification', 'references'] });
    // ventes: 87,62 − 5 × 1/3 = 85,95 -> 86
    expect((await detail(as(A, 'ventes'), '2001')).score).toBe(86);
  });
});

describe('set aside, inconnu, profile to complete, history', () => {
  it('each set-aside code, the 1,5 factor at its exact edges', async () => {
    const aside = async (ref: string) => {
      const d = await detail(as(A, 'owner'), ref);
      return [d.status, d.score, d.setAside.map((r) => r.code)];
    };
    expect(await aside('2003')).toEqual(['ecarte_auto', null, ['avis_illisible']]);
    expect(await aside('2004')).toEqual(['ecarte_auto', null, ['delai_trop_court']]);
    expect(await aside('2005')).toEqual(['ecarte_auto', null, ['nature_hors_profil']]);
    expect(await aside('2006')).toEqual(['ecarte_auto', null, ['mot_exclu']]);
    expect(await aside('2008')).toEqual(['ecarte_auto', null, ['hors_taille']]);
    expect(await aside('2010')).toEqual(['ecarte_auto', null, ['hors_taille']]);
    expect(await aside('2015')).toEqual(['ecarte_auto', null, ['delai_trop_court']]);
    const d4 = await detail(as(A, 'owner'), '2004');
    expect(d4.setAside[0]).toEqual({
      code: 'delai_trop_court', criterion: null, state: 'contre', points: null, max: null, weight: null, unknownBecause: null,
      data: { daysLeft: 3, minDays: 5, deadlineLocal: at(3) },
    });
    expect((await detail(as(A, 'owner'), '2006')).setAside[0]!.data).toEqual({ words: ['gardiennage'] });
    expect((await detail(as(A, 'owner'), '2008')).setAside[0]!.data).toEqual({ estimateCentimes: 450_000_001, minCentimes: 50_000_000, maxCentimes: 300_000_000 });
    // inside at exactly × 1,5 and ÷ 1,5: ranked, taille 0,5 (proche)
    for (const ref of ['2007', '2009']) {
      const d = await detail(as(A, 'owner'), ref);
      expect([ref, d.status, crit(d, 'taille').points, (crit(d, 'taille').data as { fit: string }).fit]).toEqual([ref, 'classe', 7.5, 'proche']);
    }
  });

  it('estimate unknown: taille at the neutral 50 % (0505: (72,62 + 7,5) / 100 -> 80), confidence on 85 / 110 = 77 %', async () => {
    const d = await detail(as(A, 'owner'), '2002');
    expect([d.status, d.score, d.knownPct, d.confidence, d.unknownCount]).toEqual(['classe', 80, 77, 'elevee', 2]);
    expect(crit(d, 'taille')).toMatchObject({ state: 'inconnu', points: null, unknownBecause: 'avis', data: { estimateCentimes: null, fit: null } });
    // history falls back to the nature (no band without an estimate)
    expect(crit(d, 'historique').data).toMatchObject({ segment: 'nature', band: null, won: 2, decided: 5 });
  });

  it('known weight under 30 % -> profil_incomplet, no score (C: natures only)', async () => {
    await save(as(C, 'ventes'), { ...FULL, estimate_min_centimes: null, estimate_max_centimes: null, caution_ceiling_centimes: null, terms: [] }, 0);
    const d = await detail(as(C, 'owner'), '2001');
    // known: charge 10 + papiers 5 = 15 of 110 = 14 %
    expect([d.status, d.score, d.tier, d.confidence, d.knownPct]).toEqual(['profil_incomplet', null, null, null, 14]);
    expect(d.reasons.filter((r) => r.state === 'inconnu').map((r) => [r.criterion, r.unknownBecause])).toEqual([
      ['mots', 'profil'],
      ['qualification', 'profil'],
      ['zone', 'profil'],
      ['taille', 'profil'],
      ['caution', 'profil'],
      ['historique', 'historique'],
      ['retours', 'historique'],
    ]);
    expect(await list(as(C, 'owner'), 'pour_vous')).toEqual([]);
    expect((await val<{ complete: boolean }>(as(C, 'owner'), 'SELECT app.reco_profile() AS v')).complete).toBe(false);
  });

  it('history: 4 decided -> inconnu (4 of 5); the 5th -> (won + 1) / 7; fallbacks nature × band -> nature -> all', async () => {
    for (const s of ['gagne', 'perdu', 'perdu', 'perdu'] as const) await tender(C, { stage: s, estimate: 100_000_000 });
    let h = crit(await detail(as(C, 'owner'), '2001'), 'historique');
    expect([h.state, h.unknownBecause, h.data]).toEqual(['inconnu', 'historique', { segment: null, band: 'b1', won: 1, decided: 4, needed: 5 }]);
    await tender(C, { stage: 'perdu', estimate: 100_000_000 });
    h = crit(await detail(as(C, 'owner'), '2001'), 'historique');
    // (1 + 1) / (5 + 2) × 10 = 2,86
    expect([h.state, h.points, h.data]).toEqual(['a_verifier', 2.9, { segment: 'nature_bande', band: 'b1', won: 1, decided: 5, needed: 5 }]);
    // A: b2 has nothing -> the nature; no nature -> all
    expect(crit(await detail(as(A, 'owner'), '2011'), 'historique').data).toEqual({ segment: 'nature', band: 'b2', won: 2, decided: 5, needed: 5 });
    const d12 = await detail(as(A, 'owner'), '2012');
    expect(crit(d12, 'historique').data).toEqual({ segment: 'tout', band: 'b1', won: 2, decided: 5, needed: 5 });
    expect(crit(d12, 'papiers')).toMatchObject({ state: 'inconnu', unknownBecause: 'avis' });
    // an old result typed in (tender_history_entries) counts like a decided tender: C, travaux|b1, a win:
    // 6 decided, 2 won -> (2 + 1) / (6 + 2) × 10 = 3,75 -> 3,8
    await t.asUser(as(C, 'ventes'), (q) =>
      q('SELECT app.tender_history_save_once(gen_random_uuid(), NULL, $1::jsonb)', [
        JSON.stringify({ decided_on: '2026-02-01', nature: 'travaux', buyer_name: 'Commune', object: 'Ancien marché', estimate_centimes: 100_000_000, result: 'gagne' }),
      ]),
    );
    h = crit(await detail(as(C, 'owner'), '2001'), 'historique');
    expect([h.points, h.data]).toEqual([3.8, { segment: 'nature_bande', band: 'b1', won: 2, decided: 6, needed: 5 }]);
    // C's results never move A's figures (and the reverse)
    expect(crit(await detail(as(A, 'owner'), '2001'), 'historique').data).toEqual({ segment: 'nature_bande', band: 'b1', won: 2, decided: 5, needed: 5 });
  });
});

describe('scopes, order, marks', () => {
  it('pour_vous: ranked only (classe), ordered score, confidence, deadline, id; total; a page; counts', async () => {
    const rows = await list(as(A, 'owner'), 'pour_vous');
    expect(rows.every((r) => r.status === 'classe' && r.score !== null && r.mark === null)).toBe(true);
    const ids = rows.map((r) => r.id);
    for (const ref of ['2001', '2002', '2007', '2009', '2011', '2012', '2013', '2014', '2016', '2017']) expect(ids, ref).toContain(await noticeId(ref));
    for (const ref of ['2003', '2004', '2005', '2006', '2008', '2010', '2015']) expect(ids, ref).not.toContain(await noticeId(ref));
    expect(rows.map((r) => r.rn)).toEqual(rows.map((_, i) => i + 1));
    expect(rows.every((r) => r.total === rows.length)).toBe(true);
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.score!).toBeGreaterThanOrEqual(rows[i]!.score!);
    // same score and confidence: the nearer deadline first
    const i13 = ids.indexOf(await noticeId('2013'));
    const i14 = ids.indexOf(await noticeId('2014'));
    expect(rows[i13]!.score).toBe(rows[i14]!.score);
    expect(i13).toBeLessThan(i14);
    // top reasons: at most 3, counted (weight > 0) and known, heaviest first
    const r1 = rows.find((r) => r.id === N['2001'])!;
    expect(r1.top_reasons.map((r) => r.code)).toEqual(['mots', 'zone', 'qualification']);
    // 8 criteria known and counted (retours inconnu); 5 at full value (charge, papiers, historique partial)
    expect([r1.criteria_count, r1.match_count, r1.is_new]).toEqual([8, 5, true]);
    const page = await list(as(A, 'owner'), 'pour_vous', 2, 1);
    expect(page.map((r) => [r.id, r.rn, r.total])).toEqual([rows[1], rows[2]].map((r) => [r!.id, r!.rn, rows.length]));
    expect(await list(as(A, 'owner'), 'pour_vous', 10, 500)).toEqual([]);
    // sorts and filters
    const byDeadline = await list(as(A, 'owner'), 'pour_vous', 100, 0, { sort: 'date_limite' });
    expect(byDeadline.map((r) => r.id).sort()).toEqual([...ids].sort());
    const dl = await admin<{ id: string; d: string }>('SELECT id::text AS id, submission_deadline::text AS d FROM tender_notices WHERE id = ANY ($1::uuid[])', [ids]);
    const dOf = new Map(dl.map((x) => [x.id, new Date(x.d).getTime()]));
    for (let i = 1; i < byDeadline.length; i++) expect(dOf.get(byDeadline[i - 1]!.id)!).toBeLessThanOrEqual(dOf.get(byDeadline[i]!.id)!);
    expect((await list(as(A, 'owner'), 'pour_vous', 100, 0, { sort: 'recent' }))[0]!.id).not.toBe(N['2017']);
    expect((await list(as(A, 'owner'), 'pour_vous', 100, 0, { sort: 'recent' })).at(-1)!.id).toBe(N['2017']);
    expect(await list(as(A, 'owner'), 'pour_vous', 100, 0, { natures: ['services'] })).toEqual([]);
    // 2012 has no nature: a nature filter leaves it out
    expect((await list(as(A, 'owner'), 'pour_vous', 100, 0, { natures: ['services', 'travaux'] })).length).toBe(rows.length - 1);
    expect(await list(as(A, 'owner'), 'pour_vous', 100, 0, { dueWeek: true })).toEqual([]); // nearest ranked deadline: day 20
    expect(await code(list(as(A, 'owner'), 'pour_vous', 100, 0, { alert: crypto.randomUUID() }))).toBe('not_found');
    expect(await code(list(as(A, 'owner'), 'ouverts'))).toBe('invalid_event');
  });

  it('semaine: first seen within the last 7 Casablanca days (6 days ago 00:01 in, 7 days ago 23:59 out)', async () => {
    const ids = (await list(as(A, 'owner'), 'semaine')).map((r) => r.id);
    expect((await list(as(A, 'owner'), 'pour_vous')).map((r) => r.id)).toContain(await noticeId('2017'));
    expect(ids).toContain(await noticeId('2016'));
    expect(ids).not.toContain(await noticeId('2017'));
    expect(ids).toContain(await noticeId('2001'));
  });

  it('marks: suivi / masque move a notice between scopes; twice = one row; a reason only with masque; unknown -> not_found', async () => {
    const owner = as(A, 'owner');
    const v = as(A, 'ventes');
    await mark(v, '2002', 'suivi');
    await mark(v, '2007', 'masque', 'trop_grand', '  trop gros  ');
    await mark(v, '2007', 'masque', 'trop_grand', 'trop gros');
    await mark(v, '2015', 'masque'); // closed, no reason
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_notice_marks WHERE company_id = $1', [A.companyId]))[0]!.n).toBe(3);
    const audit = (await admin<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'tender_notice_marks' AND company_id = $1`, [A.companyId]))[0]!.n;
    expect(audit).toBe(3); // the identical replay wrote nothing
    expect(await code(mark(v, '2001', 'suivi', 'autre'))).toBe('invalid_event');
    expect(await code(mark(v, '2001', 'ecarte', 'autre'))).toBe('invalid_event');
    expect(await code(mark(v, '2001', 'masque', 'acheteur'))).toBe('invalid_event');
    expect(await code(t.asUser(v, (q) => q('SELECT app.reco_notice_mark($1, $2, NULL, NULL)', [crypto.randomUUID(), 'suivi'])))).toBe('not_found');

    const pv = (await list(owner, 'pour_vous')).map((r) => r.id);
    expect(pv).not.toContain(N['2002']);
    expect(pv).not.toContain(N['2007']);
    expect((await list(owner, 'suivis')).map((r) => [r.id, r.mark?.mark])).toEqual([[N['2002'], 'suivi']]);
    const ms = await list(owner, 'masques');
    expect(ms.map((r) => r.id).sort()).toEqual([N['2007'], N['2015']].sort()); // the closed one too
    expect(ms.find((r) => r.id === N['2007'])!.mark).toEqual({ mark: 'masque', reason: 'trop_grand', note: 'trop gros', markedAtLocal: expect.any(String) });
    const ec = await list(owner, 'ecartes');
    const ecIds = ec.map((r) => r.id);
    // set aside automatically, open ones only
    for (const ref of ['2003', '2004', '2005', '2006', '2008', '2010']) expect(ecIds, ref).toContain(await noticeId(ref));
    expect(ecIds).not.toContain(N['2015']);
    expect(ecIds).not.toContain(N['2007']);
    expect(ec.find((r) => r.id === N['2008'])!.set_aside.map((r) => r.code)).toEqual(['hors_taille']);
    // a set-aside notice the company hides is in Masqués only, never in both
    await mark(v, '2008', 'masque', 'trop_grand');
    expect((await list(owner, 'ecartes')).map((r) => r.id)).not.toContain(N['2008']);
    expect((await list(owner, 'masques')).map((r) => r.id)).toContain(N['2008']);
    await unmark(v, '2008');

    await unmark(v, '2002');
    await unmark(v, '2002'); // nothing to remove: fine
    expect((await list(owner, 'pour_vous')).map((r) => r.id)).toContain(N['2002']);
    expect(await list(owner, 'suivis')).toEqual([]);
  });
});

describe('the shared-table trap: two companies, one notice list', () => {
  it("A's marks, follows and results never show for B; same notice, different profiles -> different scores", async () => {
    await save(as(B, 'ventes'), {
      ...FULL,
      estimate_min_centimes: null,
      estimate_max_centimes: 100_000_000,
      caution_ceiling_centimes: 50_000_000,
      terms: [{ kind: 'domaine', label: 'Bâtiment', words: ['école', 'construction'], region_code: null }],
    }, 0);
    await mark(as(A, 'ventes'), '2001', 'masque', 'autre');
    const followed = await t.asUser(as(A, 'ventes'), (q) =>
      q<{ id: string }>('SELECT tender_id::text AS id FROM app.tender_create_from_notice_once($1, $2, NULL)', [crypto.randomUUID(), N['2013']]),
    );
    expect((await detail(as(A, 'owner'), '2013')).status).toBe('suivi');
    expect((await list(as(A, 'owner'), 'pour_vous')).map((r) => r.id)).not.toContain(N['2013']);

    // 0505: none of B's words hit either notice (mots contre -> capped faible), so B's feed leaves them out;
    // B's panel still shows them ranked, unmarked and not followed.
    const bRows = await list(as(B, 'owner'), 'pour_vous');
    expect(bRows.map((r) => r.id)).not.toContain(N['2001']);
    const b1 = await detail(as(B, 'owner'), '2001');
    const b13 = await detail(as(B, 'owner'), '2013');
    expect([b1.status, b1.mark, b13.status, b13.mark]).toEqual(['classe', null, 'classe', null]);
    const dA = await detail(as(A, 'owner'), '2001');
    const dB = await detail(as(B, 'owner'), '2001');
    expect(dA.mark).toMatchObject({ mark: 'masque' });
    expect(dB.mark).toBeNull();
    expect(dB.score).not.toBe(dA.score);
    // B: no words hit, 1 404 000 DH is over 1 000 000 but within × 1,5 (0,5), no zones, no certificate,
    // no history; charge: B has no open tender (A's follow is not B's). Known: mots 20 + taille 15 +
    // charge 10 + caution 5 + papiers 5 = 55: (0 + 7,5 + 10 + 5 + 0) / 55 = 40,9 -> 41; known 55 / 110 = 50 %.
    // A's feedback (its hide of 2001, its follow of 2013) never reaches B's retours.
    expect([dB.score, dB.knownPct, dB.confidence, dB.tier]).toEqual([41, 50, 'moyenne', 'faible']);
    expect(crit(dB, 'retours').data).toEqual({ liked: 0, hidden: 0, hiddenReasons: [], example: null });
    expect(crit(dB, 'historique').data).toEqual({ segment: null, band: 'b1', won: 0, decided: 0, needed: 5 });
    expect((crit(dB, 'charge').data as { sameWeek: number }).sameWeek).toBe(0);
    expect(crit(dB, 'caution').data).toMatchObject({ blockedCentimes: 0, toSetUpCentimes: 0, headroomCentimes: 50_000_000 });
    expect(followed.length).toBe(1);
  });

  it('direct SELECT as app_user: each company sees only its own profile, words and marks (RLS); no write grant', async () => {
    for (const [co, other] of [[A, B], [B, A]] as const) {
      const c = as(co, 'owner');
      const seen = await t.asUser(c, (q) =>
        q<{ n: number }>(
          `SELECT (SELECT count(*)::int FROM tender_reco_profiles WHERE company_id = $1)
                + (SELECT count(*)::int FROM tender_reco_terms WHERE company_id = $1)
                + (SELECT count(*)::int FROM tender_notice_marks WHERE company_id = $1) AS n`,
          [other.companyId],
        ),
      );
      expect(seen[0]!.n).toBe(0);
    }
    expect((await t.asUser(as(A, 'owner'), (q) => q('SELECT 1 FROM tender_notice_marks'))).length).toBe(3); // 2007, 2015, 2001
    expect(await code(t.asUser(as(A, 'owner'), (q) => q(`INSERT INTO tender_notice_marks (company_id, notice_id, mark, marked_by) VALUES ($1, $2, 'plus_tard', $3)`, [A.companyId, N['2002'], A.userIds.owner])))).toMatch(/permission denied/);
    expect(await code(t.asUser(as(A, 'owner'), (q) => q(`UPDATE tender_reco_profiles SET min_days = 0`)))).toMatch(/permission denied/);
    expect(await code(t.asUser(as(A, 'owner'), (q) => q(`DELETE FROM tender_reco_terms`)))).toMatch(/permission denied/);
    // the internal helpers are not callable by app_user
    expect(await code(t.asUser(as(A, 'owner'), (q) => q(`SELECT * FROM app._reco_score(ARRAY[$1::uuid], true)`, [N['2001']])))).toMatch(/permission denied/);
  });
});

describe('paper alerts, capacity, digest', () => {
  let t5 = '';
  let t15 = '';
  let follow = '';

  beforeAll(async () => {
    const create = (deadline: string) =>
      val<string>(as(A, 'ventes'), 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [
        crypto.randomUUID(),
        JSON.stringify({ reference: `AL-${deadline}`, buyer_name: 'Commune', object: 'Alertes', nature: 'travaux', submission_deadline: deadline }),
      ]);
    t5 = await create(at(5));
    t15 = await create(at(15));
    follow = (await admin<{ id: string }>('SELECT id::text AS id FROM tenders WHERE notice_id = $1 AND company_id = $2', [N['2013'], A.companyId]))[0]!.id;
  });

  it('an attestation expiring between two deadlines is listed for the later tenders only', async () => {
    const r = await val<{ papers: { docType: string; state: string; expiresOn: string | null; tenders: { tenderId: string; daysLeft: number }[] }[]; certificates: unknown[] }>(
      as(A, 'owner'),
      'SELECT app.marches_paper_alerts() AS v',
    );
    // references expires on day 10: valid for the tender of day 5, expired for day 15 and the followed one (day 26)
    expect(r.papers.map((p) => [p.docType, p.state, p.expiresOn, p.tenders.map((x) => [x.tenderId, x.daysLeft])])).toEqual([
      ['references', 'expire', day(10), [[t15, 15], [follow, 26]]],
    ]);
    expect(r.certificates).toEqual([]);
    // the vente cannot read the certificate paper: missing for him on every open tender
    const v = await val<{ papers: { docType: string; state: string; tenders: unknown[] }[] }>(as(A, 'ventes'), 'SELECT app.marches_paper_alerts() AS v');
    expect(v.papers.map((p) => [p.docType, p.state, p.tenders.length])).toEqual([
      ['certificat_qualification', 'manquant', 3],
      ['references', 'expire', 2],
    ]);
  });

  it('a certificate expiring before open deadlines is listed with those tenders', async () => {
    const q = (await admin<{ id: string }>(`INSERT INTO company_qualifications (company_id, sector_code, qualification_code, class, expires_on) VALUES ($1, 'B', NULL, '2', $2) RETURNING id::text AS id`, [A.companyId, day(16)]))[0]!.id;
    const r = await val<{ certificates: { qualificationId: string; qualificationCode: string | null; expiresOn: string; tenders: { tenderId: string }[] }[] }>(as(A, 'owner'), 'SELECT app.marches_paper_alerts() AS v');
    expect(r.certificates.map((c) => [c.qualificationId, c.qualificationCode, c.expiresOn, c.tenders.map((x) => x.tenderId)])).toEqual([
      [q, null, day(16), [chargeTender, follow]],
    ]);
    await admin('DELETE FROM company_qualifications WHERE id = $1', [q]);
  });

  it('capacity: busy 7-day windows (≥ 2 deadlines), the no-go left out; cautions block', async () => {
    const r = await val<{ maxSameWeek: number; busyWeeks: { from: string; to: string; count: number; tenders: { tenderId: string }[] }[]; cautions: unknown }>(
      as(A, 'owner'),
      'SELECT app.marches_capacity() AS v',
    );
    // open deadlines: day 5, 15, 22 (etude), 26 (followed); no-go day 21. From 15: 15 – 21 holds one -> no;
    // from 22: 22 – 28 holds 22 and 26 -> busy.
    expect(r.maxSameWeek).toBe(2);
    expect(r.busyWeeks.map((w) => [w.from, w.to, w.count, w.tenders.map((x) => x.tenderId)])).toEqual([[day(22), day(28), 2, [chargeTender, follow]]]);
    // the follow prepared a provisoire of 20 000,00 DH (the notice's caution), still to set up
    expect(r.cautions).toEqual({ blockedCentimes: 3_000_000, toSetUpCentimes: 4_000_000, ceilingCentimes: 10_000_000, headroomCentimes: 3_000_000 });
    expect(t5).not.toBe(t15);
  });

  it('digest: top picks of the week (tier ≥ à étudier), the rest counted, the alert counts', async () => {
    const d = await val<{ hasProfile: boolean; profileComplete: boolean; picks: { noticeId: string; score: number; tier: string; daysLeft: number }[]; morePicks: number; paperAlerts: number; busyWeeks: number; cautions: unknown; alertsNew: number }>(
      as(A, 'owner'),
      'SELECT app.marches_reco_digest() AS v',
    );
    const week = (await list(as(A, 'owner'), 'semaine')).filter((r) => r.score! >= 50);
    expect(d.picks.map((p) => p.noticeId)).toEqual(week.slice(0, 5).map((r) => r.id));
    expect(d.morePicks).toBe(Math.max(0, week.length - 5));
    expect(d.picks.every((p) => p.score >= 50 && p.tier !== 'faible')).toBe(true);
    expect([d.hasProfile, d.profileComplete, d.paperAlerts, d.busyWeeks, d.alertsNew]).toEqual([true, true, 1, 1, 0]);
    const none = await val<{ hasProfile: boolean; picks: unknown[] }>(as(B, 'checker'), 'SELECT app.marches_reco_digest() AS v');
    expect(none.hasProfile).toBe(true);
    // B's picks are B's own (its scores, none followed by B)
    expect(none.picks.length).toBeLessThanOrEqual(5);
  });
});

describe('rights', () => {
  it('no tenders.view -> forbidden_role on every read and write; the Checker reads, cannot write', async () => {
    const w = as(A, 'worker');
    for (const sql of [
      'SELECT app.reco_profile()',
      `SELECT * FROM app.tender_recommendations('pour_vous', 'pertinence', '{}', false, false, NULL, 10, 0)`,
      'SELECT app.marches_paper_alerts()',
      'SELECT app.marches_capacity()',
      'SELECT app.marches_reco_digest()',
    ]) {
      expect([sql, await code(t.asUser(w, (q) => q(sql)))]).toEqual([sql, 'forbidden_role']);
    }
    expect(await code(t.asUser(w, (q) => q('SELECT app.tender_recommendation($1)', [N['2001']])))).toBe('forbidden_role');
    const ck = as(A, 'checker');
    expect((await list(ck, 'pour_vous')).length).toBeGreaterThan(0);
    expect(await code(save(ck, FULL, await revOf(A)))).toBe('forbidden_role');
    expect(await code(mark(ck, '2002', 'plus_tard'))).toBe('forbidden_role');
    expect(await code(unmark(ck, '2001'))).toBe('forbidden_role');
    expect(await code(t.asUser({ userId: A.userIds.owner, companyId: B.companyId }, (q) => q('SELECT app.reco_profile()')))).toBe('not_member');
  });
});

describe('feedback (retours), new since the last visit, similar notices, saved searches — company E', () => {
  // E counts only two criteria: mots (× 1, its trade phrases "travaux de" / "travaux d" are in every object, so
  // 20 / 20: a phrase counts in context, 0505; a lone generic word would give 0,5 and cap the tier)
  // and retours (× 2, max 10 -> weight 20). Total weight 40. A notice without similar feedback: retours
  // inconnu -> 20 / 20 = 100.
  let E: SeededCompany;
  const OBJ = {
    L1: 'Travaux de réhabilitation de la chaussée du boulevard Hassan', // followed (mark suivi)
    L2: 'Travaux de réhabilitation de la chaussée de la corniche', // a tender made from it
    H1: "Travaux d'entretien des espaces verts du jardin", // hidden, hors_metier
    H2: "Travaux de construction d'un château d'eau", // hidden, trop_loin (Oujda)
    H3: 'Travaux de signalisation routière horizontale', // hidden, delai_court (ignored)
    T1: "Travaux de réhabilitation de la chaussée de l'avenue Allal", // shares rehabilitation + chaussee with L1 and L2
    T2: "Travaux d'entretien des espaces verts du parc", // shares entretien + espaces + verts with H1
    T3: 'Travaux de pose de bordures', // in Oujda: a place word shared with H2
    T4: 'Travaux de pose de bordures', // in Fès: nothing similar
    T5: 'Travaux de signalisation routière verticale', // similar to H3 only (delai_court: ignored)
  } as const;
  const REF: Record<keyof typeof OBJ, string> = { L1: '3001', L2: '3002', H1: '3003', H2: '3004', H3: '3005', T1: '3006', T2: '3007', T3: '3008', T4: '3009', T5: '3010' };
  const PLACE: Partial<Record<keyof typeof OBJ, string>> = { H2: 'Oujda', T3: 'Oujda', T4: 'Fès' };
  const score = async (k: keyof typeof OBJ) => detail(as(E, 'owner'), REF[k]);
  const seen = (c: UserCtx) => val<string | null>(c, 'SELECT app.reco_seen() AS v');
  const asave = (c: UserCtx, fields: object, event: string = crypto.randomUUID(), id: string | null = null, places: string[] | null = null) =>
    val<string>(c, 'SELECT app.reco_alert_save_once($1, $2, $3::jsonb, $4::text[])::text AS v', [event, id, JSON.stringify(fields), places]);
  interface Alert { id: string; label: string; matchCount: number; newCount: number; lastOpenedLocal: string | null }
  const alerts = (c: UserCtx) => val<{ alerts: Alert[]; newTotal: number }>(c, 'SELECT app.reco_alerts_list() AS v');

  beforeAll(async () => {
    E = await seedCompany(t, 'BTP E');
    await publish(
      (Object.keys(OBJ) as (keyof typeof OBJ)[]).map((k) =>
        notice(REF[k], { org: 'cmrabat', reference: `E-${REF[k]}`, buyer_name: 'Commune de Rabat', object: OBJ[k], place: PLACE[k] ?? 'Rabat', submission_deadline_local: at(30) }),
      ),
    );
    await save(as(E, 'ventes'), {
      ...FULL,
      estimate_min_centimes: null,
      estimate_max_centimes: null,
      caution_ceiling_centimes: null,
      weights: { ...W(0), mots: 1, retours: 2 },
      terms: [{ kind: 'domaine', label: 'Travaux', words: ['travaux de', 'travaux d'], region_code: null }],
    }, 0);
  });

  it('before any feedback every notice is 100 (retours inconnu); feedback raises the notice like the followed ones and lowers the one like a hidden one', async () => {
    for (const k of ['T1', 'T2', 'T3', 'T4', 'T5'] as const) expect([k, (await score(k)).score]).toEqual([k, 100]);
    const v = as(E, 'ventes');
    await mark(v, REF.L1, 'suivi');
    const l2 = await noticeId(REF.L2); // (resolved before: one PGlite connection, no admin query inside a user transaction)
    await t.asUser(v, (q) => q('SELECT * FROM app.tender_create_from_notice_once($1, $2, NULL)', [crypto.randomUUID(), l2]));
    await mark(v, REF.H1, 'masque', 'hors_metier');
    await mark(v, REF.H2, 'masque', 'trop_loin');
    await mark(v, REF.H3, 'masque', 'delai_court');

    // T1: liked 2 (L1 marked, L2 followed by a tender), hidden 0: (2 + 1) / (2 + 0 + 2) = 0,75 -> 7,5 points;
    // score (20 + 20 × 0,75) / 40 = 87,5 -> 88. Counted 2 criteria, 1 at full value.
    const t1 = await score('T1');
    expect([t1.score, crit(t1, 'retours').state, crit(t1, 'retours').points, crit(t1, 'retours').weight]).toEqual([88, 'a_verifier', 7.5, 2]);
    expect(crit(t1, 'retours').data).toMatchObject({ liked: 2, hidden: 0, hiddenReasons: [] });
    expect([OBJ.L1, OBJ.L2]).toContain((crit(t1, 'retours').data as { example: string }).example);
    // T2: liked 0, hidden 1 (H1, hors_metier): (0 + 1) / (0 + 1 + 2) = 1/3 -> 3,3 points; (20 + 6,67) / 40 = 66,7 -> 67
    const t2 = await score('T2');
    expect([t2.score, crit(t2, 'retours').points, crit(t2, 'retours').state, crit(t2, 'retours').data]).toEqual([
      67, 3.3, 'a_verifier', { liked: 0, hidden: 1, hiddenReasons: ['hors_metier'], example: OBJ.H1 },
    ]);
    // T3: hidden "trop loin" in Oujda, and T3 is in Oujda (no shared object word needed): 67; T4 in Fès: 100
    const t3 = await score('T3');
    expect([t3.score, crit(t3, 'retours').data]).toEqual([67, { liked: 0, hidden: 1, hiddenReasons: ['trop_loin'], example: OBJ.H2 }]);
    expect((await score('T4')).score).toBe(100);
    // T5 is like H3, hidden for "délai trop court": ignored (the minimum days already rule that out)
    expect([(await score('T5')).score, crit(await score('T5'), 'retours').state]).toEqual([100, 'inconnu']);
    const rows = await list(as(E, 'owner'), 'pour_vous');
    const r1 = rows.find((r) => r.id === N[REF.T1])!;
    expect([r1.score, r1.criteria_count, r1.match_count]).toEqual([88, 2, 1]);
    // marked / followed notices are not in Pour vous
    for (const k of ['L1', 'L2', 'H1', 'H2', 'H3'] as const) expect(rows.map((r) => r.id)).not.toContain(N[REF[k]]);
  });

  it('similar notices: same nature, at least 2 shared significant words, most shared first; not itself', async () => {
    const t1 = await noticeId(REF.T1);
    const t4id = await noticeId(REF.T4);
    const r = await t.asUser(as(E, 'owner'), (q) =>
      q<{ id: string; shared: string[]; score: number | null }>('SELECT notice_id::text AS id, shared_words AS shared, score FROM app.tender_recommendation_similar($1)', [t1]),
    );
    expect(r.map((x) => [x.id, x.shared]).sort()).toEqual(
      [[N[REF.L1], ['chaussee', 'rehabilitation']], [N[REF.L2], ['chaussee', 'rehabilitation']]].sort(),
    );
    const t4 = await t.asUser(as(E, 'owner'), (q) => q<{ id: string }>('SELECT notice_id::text AS id FROM app.tender_recommendation_similar($1)', [t4id]));
    expect(t4.map((x) => x.id)).toEqual([N[REF.T3]]); // pose + bordures
    expect(await code(t.asUser(as(E, 'owner'), (q) => q('SELECT * FROM app.tender_recommendation_similar($1)', [crypto.randomUUID()])))).toBe('not_found');
  });

  it('new since the previous visit, per person: first visit = the last 7 days; 30 minutes keep the previous visit', async () => {
    const owner = as(E, 'owner');
    expect(await seen(owner)).toBeNull();
    expect((await list(owner, 'pour_vous')).find((r) => r.id === N[REF.T4])!.is_new).toBe(true);
    // T4 was read 3 hours ago; the owner's last visit was 2 hours ago
    await admin(`UPDATE tender_notices SET first_seen_at = now() - interval '3 hours' WHERE portal_ref = $1`, [REF.T4]);
    await admin(`UPDATE tender_reco_visits SET last_visit_at = now() - interval '2 hours' WHERE company_id = $1 AND user_id = $2`, [E.companyId, E.userIds.owner]);
    const prev = await seen(owner);
    expect(prev).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(await seen(owner)).toBe(prev); // within 30 minutes: same previous visit
    const rows = await list(owner, 'pour_vous');
    expect(rows.find((r) => r.id === N[REF.T4])!.is_new).toBe(false);
    expect(rows.find((r) => r.id === N[REF.T3])!.is_new).toBe(true);
    expect((await list(owner, 'pour_vous', 100, 0, { newOnly: true })).map((r) => r.id)).not.toContain(N[REF.T4]);
    // another person of E never visited: the 7-day rule
    expect((await list(as(E, 'ventes'), 'pour_vous')).find((r) => r.id === N[REF.T4])!.is_new).toBe(true);
  });

  it('saved searches: replay-safe, personal (another person of E and company A see nothing), newCount drops when opened', async () => {
    const owner = as(E, 'owner');
    const ev = crypto.randomUUID();
    const a1 = await asave(owner, { label: 'Bordures', words: ['bordures'] }, ev);
    expect(await asave(owner, { label: 'Bordures', words: ['bordures'] }, ev)).toBe(a1);
    expect(await code(asave(owner, { label: 'Autre', words: ['bordures'] }, ev))).toBe('invalid_event');
    // another person replaying the same event id: invalid_event, never the owner's alert id
    expect(await code(asave(as(E, 'ventes'), { label: 'Bordures', words: ['bordures'] }, ev))).toBe('invalid_event');
    let l = await alerts(owner);
    // T3 and T4 match; both were read before the alert was made
    expect(l.alerts.map((x) => [x.id, x.matchCount, x.newCount])).toEqual([[a1, 2, 0]]);
    await publish([notice('3011', { org: 'cmrabat', reference: 'E-3011', buyer_name: 'Commune de Rabat', object: 'Travaux de pose de bordures et caniveaux', place: 'Rabat', submission_deadline_local: at(30) })]);
    l = await alerts(owner);
    expect([l.alerts[0]!.matchCount, l.alerts[0]!.newCount, l.newTotal]).toEqual([3, 1, 1]);
    expect((await val<{ alertsNew: number }>(owner, 'SELECT app.marches_reco_digest() AS v')).alertsNew).toBe(1);
    expect((await list(owner, 'pour_vous', 100, 0, { alert: a1 })).map((r) => r.id).sort()).toEqual([N[REF.T3], N[REF.T4], await noticeId('3011')].sort());

    // personal wall: E's vente, A's owner
    for (const other of [as(E, 'ventes'), as(A, 'owner')]) {
      expect((await alerts(other)).alerts).toEqual([]);
      expect(await code(t.asUser(other, (q) => q('SELECT app.reco_alert_open($1)', [a1])))).toBe('not_found');
      expect(await code(t.asUser(other, (q) => q('SELECT app.reco_alert_delete($1)', [a1])))).toBe('not_found');
      expect(await code(asave(other, { label: 'Vol', words: ['bordures'] }, crypto.randomUUID(), a1))).toBe('not_found');
      expect(await code(list(other, 'pour_vous', 100, 0, { alert: a1 }))).toBe('not_found');
      expect((await t.asUser(other, (q) => q('SELECT 1 FROM tender_reco_alerts'))).length).toBe(0);
      expect((await t.asUser(other, (q) => q('SELECT 1 FROM tender_reco_visits WHERE user_id = $1', [E.userIds.owner]))).length).toBe(0);
    }
    expect((await t.asUser(owner, (q) => q('SELECT 1 FROM tender_reco_alerts'))).length).toBe(1);

    await t.asUser(owner, (q) => q('SELECT app.reco_alert_open($1)', [a1]));
    l = await alerts(owner);
    expect([l.alerts[0]!.newCount, l.newTotal, l.alerts[0]!.lastOpenedLocal]).toEqual([0, 0, expect.any(String)]);
    expect((await val<{ alertsNew: number }>(owner, 'SELECT app.marches_reco_digest() AS v')).alertsNew).toBe(0);
  });

  it('saved searches: a region (its place names), refusals, at most 20 per person, delete', async () => {
    const owner = as(E, 'owner');
    const rabat = await asave(owner, { label: 'Rabat', region_code: 'rabat_sale_kenitra' }, crypto.randomUUID(), null, ['Rabat', 'Salé', 'Skhirate-Témara']);
    const l = await alerts(owner);
    // every E notice is in Rabat or Oujda / Fès; A's are in Salé: the region matches both cities
    expect(l.alerts.find((x) => x.id === rabat)!.matchCount).toBeGreaterThanOrEqual(10);
    expect(await code(asave(owner, { label: 'X', region_code: 'inconnue' }, crypto.randomUUID(), null, null))).toBe('invalid_event');
    expect(await code(asave(owner, { label: 'Vide' }))).toBe('invalid_event');
    expect(await code(asave(owner, { label: 'X', estimate_min_centimes: 5, estimate_max_centimes: 4 }))).toBe('invalid_event');
    expect(await code(asave(owner, { label: 'X', words: ['ab'] }))).toBe('invalid_event');
    for (let i = 0; i < 18; i++) await asave(owner, { label: `A${i}`, natures: ['travaux'] });
    expect((await alerts(owner)).alerts.length).toBe(20);
    expect(await code(asave(owner, { label: 'Vingt et un', natures: ['travaux'] }))).toBe('too_many');
    // the limit is per person: the vente still saves
    expect(await asave(as(E, 'ventes'), { label: 'Moi', natures: ['services'] })).toMatch(/^[0-9a-f-]{36}$/);
    await t.asUser(owner, (q) => q('SELECT app.reco_alert_delete($1)', [rabat]));
    expect(await asave(owner, { label: 'Vingt', natures: ['travaux'] })).toMatch(/^[0-9a-f-]{36}$/);
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'tender_reco_alerts' AND action = 'delete' AND company_id = $1`, [E.companyId]))[0]!.n).toBe(1);
  });
});

describe('confidence and ranking at the exact thresholds (70 %, 40 %, 30 % known) — company G', () => {
  // G: no words, no certificate, no history, no feedback, no paper on file, no tender. Notice 2001
  // (travaux, 1 404 000 DH, caution 20 000 DH, deadline day 20). Always known: charge (G has no deadline:
  // value 1) and papiers (template of 3, none on file: value 0). Weights chosen so the total is 100.
  let G: SeededCompany;
  const base = { ...FULL, estimate_min_centimes: null, estimate_max_centimes: null, caution_ceiling_centimes: null, terms: [] };
  beforeAll(async () => {
    G = await seedCompany(t, 'BTP G');
  });
  const at_ = async (over: object) => {
    await save(as(G, 'ventes'), { ...base, ...over }, await revOf(G));
    const d = await detail(as(G, 'owner'), '2001');
    return [d.knownPct, d.status, d.confidence, d.score];
  };

  it('30 % known: still ranked, confidence faible', async () => {
    // total mots 20 + qualification 30 + zone 20 + charge 20 + papiers 10 = 100; known charge 20 + papiers 10 = 30
    // score (20 × 1 + 10 × 0) / 30 = 66,7 -> 67
    expect(await at_({ weights: { ...W(0), mots: 1, qualification: 2, zone: 1, charge: 2, papiers: 2 } })).toEqual([30, 'classe', 'faible', 67]);
  });

  it('40 % known: confidence moyenne', async () => {
    // total mots 20 + qualification 30 + charge 20 + caution 10 + papiers 10 + historique 10 = 100; known charge + caution + papiers = 40
    // score (20 + 10 + 0) / 40 = 75
    expect(await at_({ caution_ceiling_centimes: 10_000_000, weights: { ...W(0), mots: 1, qualification: 2, charge: 2, caution: 2, papiers: 2, historique: 1 } }))
      .toEqual([40, 'classe', 'moyenne', 75]);
  });

  it('70 % known: confidence élevée', async () => {
    // total qualification 30 + taille 30 + charge 20 + caution 10 + papiers 10 = 100; known taille + charge + caution + papiers = 70
    // score (30 + 20 + 10 + 0) / 70 = 85,7 -> 86
    expect(await at_({
      estimate_min_centimes: 50_000_000, estimate_max_centimes: 300_000_000, caution_ceiling_centimes: 10_000_000,
      weights: { ...W(0), qualification: 2, taille: 2, charge: 2, caution: 2, papiers: 2 },
    })).toEqual([70, 'classe', 'elevee', 86]);
  });

  it('25 % known: profil à compléter', async () => {
    // total mots 20 + qualification 30 + charge 20 + historique 10 = 80 (papiers ignored); known charge 20 = 25 %
    expect(await at_({ weights: { ...W(0), mots: 1, qualification: 2, charge: 2, historique: 1 } })).toEqual([25, 'profil_incomplet', null, null]);
  });
});

describe('independent review cases (R1 review, folded in) — company F', () => {
  let F: SeededCompany;
  const REFS = ['7001', '7002', '7003', '7004', '7005', '7006', '7007'] as const;
  beforeAll(async () => {
    F = await seedCompany(t, 'Review F');
    await admin(`INSERT INTO company_qualifications (company_id, sector_code, qualification_code, class, expires_on) VALUES ($1, 'A', 'A2', '3', '2030-12-31')`, [F.companyId]);
    const b = { org: 'cmrev', object: 'Voirie urbaine', buyer_name: 'Commune de Salé', qualification_text: 'Rien', submission_deadline_local: at(20) };
    await publish([
      notice('7001', { ...b, reference: 'R/1', qualification_text: 'Dossier à retirer auprès de la commune' }),
      notice('7002', { ...b, reference: 'R/2', qualification_text: 'Il a déjà été qualifié' }),
      notice('7003', { ...b, reference: 'R/3', qualification_text: 'Secteur A, qualification A2' }),
      notice('7004', { ...b, reference: 'R/4', submission_deadline_local: at(5, '00:01') }),
      notice('7005', { ...b, reference: 'R/5', submission_deadline_local: at(5, '23:59') }),
      notice('7006', { ...b, reference: 'R/6', submission_deadline_local: at(4, '23:59') }),
      notice('7007', { ...b, reference: 'R/7', qualification_text: 'Secteurs A et B, qualification A2' }),
    ]);
    for (const r of REFS) await noticeId(r);
    await save(as(F, 'ventes'), {
      ...FULL, estimate_min_centimes: null, estimate_max_centimes: null, caution_ceiling_centimes: null,
      // the phrase makes the trade words count in context (0505), so these notices reach the feed
      terms: [{ kind: 'domaine', label: 'Voirie', words: ['voirie', 'voirie urbaine'], region_code: null }],
    }, 0);
  });
  const fd = (ref: string) => detail(as(F, 'owner'), ref);

  it('a one-letter sector code never matches the French "à" / "a"; it matches after "secteur(s)"', async () => {
    const m = async (ref: string) => (crit(await fd(ref), 'qualification').data as { match: string }).match;
    expect([await m('7001'), await m('7002'), await m('7003'), await m('7007')]).toEqual(['aucun', 'aucun', 'secteur_et_code', 'secteur_et_code']);
  });

  it('minimum days at the edge: 5 days at 00:01 and 23:59 ranked, 4 days at 23:59 set aside', async () => {
    expect([(await fd('7004')).status, (await fd('7005')).status, (await fd('7006')).status]).toEqual(['classe', 'classe', 'ecarte_auto']);
  });

  it('pour_vous = exactly the notices scored classe, unmarked, très bon or à étudier (the pre-filter only drops what the rules set aside)', async () => {
    const got = (await list(as(F, 'owner'), 'pour_vous', 100, 0)).map((r) => r.id);
    // every open notice of the database, scored one by one for F
    const open = await admin<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE submission_deadline IS NULL OR submission_deadline > now()`);
    const want: string[] = [];
    for (const o of open) {
      const d = await val<{ status: string; tier: string | null }>(as(F, 'owner'), 'SELECT app.tender_recommendation($1) AS v', [o.id]);
      // 0505: the feed lists the tiers très bon and à étudier only
      if (d.status === 'classe' && (d.tier === 'tres_bon' || d.tier === 'a_etudier')) want.push(o.id);
    }
    expect(got.sort()).toEqual(want.sort());
  });

  it('first visit: "Nouveau" covers exactly the semaine days (6 days ago 00:01 new, 7 days ago 23:59 not)', async () => {
    await admin(`UPDATE tender_notices SET first_seen_at = ((app._casablanca_day(now()) - 7)::timestamp + interval '23 hours 59 minutes') AT TIME ZONE 'Africa/Casablanca' WHERE portal_ref = '7003'`);
    await admin(`UPDATE tender_notices SET first_seen_at = ((app._casablanca_day(now()) - 6)::timestamp + interval '1 minute') AT TIME ZONE 'Africa/Casablanca' WHERE portal_ref = '7004'`);
    const sem = (await list(as(F, 'owner'), 'semaine', 100, 0)).map((r) => r.id);
    const d3 = await val<{ isNew: boolean }>(as(F, 'owner'), 'SELECT app.tender_recommendation($1) AS v', [N['7003']]);
    const d4 = await val<{ isNew: boolean }>(as(F, 'owner'), 'SELECT app.tender_recommendation($1) AS v', [N['7004']]);
    expect([d3.isNew, sem.includes(N['7003']!), d4.isNew, sem.includes(N['7004']!)]).toEqual([false, false, true, true]);
  });
});

describe('speed', () => {
  it('5 000 open invented notices, a full profile, some feedback: tender_recommendations(pour_vous, 100, 0) under 500 ms on PGlite', async () => {
    await admin(
      `INSERT INTO tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
                                   estimate_centimes, caution_centimes, qualification_text, submission_deadline, parse_status, missing_fields)
       SELECT (900000 + g)::text, 'speed',
              'https://www.marchespublics.gov.ma/index.php?page=x&refConsultation=' || (900000 + g) || '&orgAcronyme=speed',
              'aoo', (ARRAY['travaux', 'fournitures', 'services'])[1 + g % 3], 'SP-' || g,
              (ARRAY['Réfection de la chaussée', 'Construction d''une école', 'Fourniture de bureau', 'Gardiennage des locaux',
                     'Aménagement des trottoirs', 'Travaux de voirie urbaine'])[1 + g % 6] || ' lot ' || g,
              'Commune ' || (g % 50), (ARRAY['Salé', 'Rabat', 'Fès', 'Oujda', 'Témara'])[1 + g % 5],
              (g % 400) * 1000000, (g % 20) * 100000, CASE WHEN g % 2 = 0 THEN 'Secteur A, qualification A2' END,
              now() + make_interval(days => 6 + g % 50), 'ok',
              CASE WHEN g % 2 = 0 THEN '{site_visit,opening}'::text[] ELSE '{qualification,site_visit,opening}'::text[] END
         FROM generate_series(1, 5000) g`,
    );
    const timings: number[] = [];
    let n = 0;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const rows = await list(as(A, 'owner'), 'pour_vous', 100, 0);
      timings.push(Math.round(performance.now() - t0));
      n = rows.length;
      // every open notice is scored; about a sixth of them rank for this profile (travaux, in size, not excluded)
      expect(rows[0]!.total).toBeGreaterThan(500);
    }
    console.log(`[speed] tender_recommendations('pour_vous', 100, 0) over 5 000+ open notices on PGlite: ${timings.join(' / ')} ms`);
    // digest and saved searches on the same set (three alerts of the owner)
    for (const f of [{ label: 'Voirie', words: ['voirie', 'chaussée'] }, { label: 'Travaux', natures: ['travaux'] }, { label: 'Salé', region_code: 'rabat_sale_kenitra' }]) {
      await t.asUser(as(A, 'owner'), (q) =>
        q('SELECT app.reco_alert_save_once(gen_random_uuid(), NULL, $1::jsonb, $2::text[])', [JSON.stringify(f), f.region_code ? ['Rabat', 'Salé'] : null]),
      );
    }
    const more: Record<string, number[]> = { digest: [], alerts_list: [] };
    for (let i = 0; i < 2; i++) {
      let t0 = performance.now();
      await val(as(A, 'owner'), 'SELECT app.marches_reco_digest() AS v');
      more.digest!.push(Math.round(performance.now() - t0));
      t0 = performance.now();
      await val(as(A, 'owner'), 'SELECT app.reco_alerts_list() AS v');
      more.alerts_list!.push(Math.round(performance.now() - t0));
    }
    console.log(`[speed] digest: ${more.digest!.join(' / ')} ms · alerts_list (3 alerts): ${more.alerts_list!.join(' / ')} ms`);
    expect(n).toBe(100);
    expect(Math.min(...timings)).toBeLessThan(500);
    // Worst case, printed only: every open notice scored (all three natures, no size range, so none is
    // set aside before scoring).
    await saveFull(A, { natures: ['travaux', 'fournitures', 'services'], estimate_min_centimes: null, estimate_max_centimes: null });
    const worst: number[] = [];
    for (let i = 0; i < 2; i++) {
      const t0 = performance.now();
      await list(as(A, 'owner'), 'pour_vous', 100, 0);
      worst.push(Math.round(performance.now() - t0));
    }
    console.log(`[speed] worst case (every open notice scored): ${worst.join(' / ')} ms`);
  }, 120_000);
});
