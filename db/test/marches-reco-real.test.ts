// Measurement on REAL portal notices (2026-11-21 sweep, 6 175 notices, 1 992 lots). SKIPPED unless
// RECO_REAL_NOTICES points at the notices.jsonl export (row_to_json of tender_notices, COPY text format;
// lots.jsonl next to it). The full data is never committed. Prints the numbers of the measures doc
// (docs/superpowers/plans/2026-11-21-reco-real-data-measures.md) and, with RECO_REAL_OUT, writes the
// "Pour vous" top 50 and the band counts as JSON for labelling.
//
//   RECO_REAL_NOTICES=/path/notices.jsonl RECO_REAL_OUT=/path/out.json npx vitest run test/marches-reco-real.test.ts
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

const FILE = process.env.RECO_REAL_NOTICES;
const OUT = process.env.RECO_REAL_OUT;
const BS = String.fromCharCode(92);
// COPY text output doubles every backslash.
const readJsonl = (f: string) =>
  fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l.split(BS + BS).join(BS)) as Record<string, unknown>);

// The report's profile (test report §5, 2026-11-21).
export const REPORT_PROFILE = {
  natures: ['travaux', 'fournitures'],
  estimate_min_centimes: 50_000_000,
  estimate_max_centimes: 2_000_000_000,
  caution_ceiling_centimes: 150_000_000,
  min_days: 10,
  max_same_week: 3,
  weights: { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 },
  terms: [
    { kind: 'domaine', label: 'Bâtiment', words: ['construction', 'extension', 'réhabilitation', 'aménagement', 'salles de classe'], region_code: null },
    { kind: 'domaine', label: 'Menuiserie et mobilier', words: ['menuiserie', 'mobilier', 'aluminium', 'bois', 'faux plafond', 'revêtement', 'peinture'], region_code: null },
    { kind: 'domaine', label: 'Voirie et réseaux', words: ['voirie', 'chaussée', 'assainissement', 'électrification', 'éclairage public'], region_code: null },
    { kind: 'exclusion', label: 'À éviter', words: ['nettoyage', 'gardiennage', 'véhicule', 'informatique'], region_code: null },
    { kind: 'zone', label: 'Casablanca-Settat', words: ['Casablanca', 'Mohammedia', 'El Jadida', 'Nouaceur', 'Médiouna', 'Benslimane', 'Berrechid', 'Settat', 'Sidi Bennour'], region_code: 'casablanca_settat' },
    { kind: 'zone', label: 'Rabat-Salé-Kénitra', words: ['Rabat', 'Salé', 'Skhirate-Témara', 'Kénitra', 'Khémisset', 'Sidi Kacem', 'Sidi Slimane'], region_code: 'rabat_sale_kenitra' },
  ],
};

describe.skipIf(!FILE)('real portal notices (measurement)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let owner: UserCtx;
  const out: Record<string, unknown> = {};

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Atelier Test BTP');
    owner = { userId: A.userIds.owner, companyId: A.companyId };
    const notices = readJsonl(FILE!);
    const lotsFile = path.join(path.dirname(FILE!), 'lots.jsonl');
    const lots = fs.existsSync(lotsFile) ? readJsonl(lotsFile) : [];
    const cols = await t.asAdmin((q) =>
      q<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tender_notices'`),
    );
    const has = new Set(cols.map((r) => r.c));
    for (let i = 0; i < notices.length; i += 500) {
      const batch = notices.slice(i, i + 500).map((n, j) => ({ ...n, portal_ref: String(100000 + i + j) }));
      await t.asAdmin((q) =>
        q(
          `INSERT INTO tender_notices (id, portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
                                       estimate_centimes, caution_centimes, qualification_text, submission_deadline, first_seen_at,
                                       parse_status, activity_domains, notice_type, published_at)
           SELECT r.id, r.portal_ref, 'real',
                  'https://www.marchespublics.gov.ma/index.php?page=x&refConsultation=' || r.portal_ref || '&orgAcronyme=real',
                  r.procedure, r.nature, r.reference, r.object, r.buyer_name, r.place, r.estimate_centimes, r.caution_centimes,
                  r.qualification_text, r.submission_deadline, r.first_seen_at, r.parse_status, r.activity_domains, r.notice_type, r.published_at
             FROM jsonb_to_recordset($1::jsonb) r (id uuid, portal_ref text, procedure text, nature text, reference text, object text,
                    buyer_name text, place text, estimate_centimes bigint, caution_centimes bigint, qualification_text text,
                    submission_deadline timestamptz, first_seen_at timestamptz, parse_status text, activity_domains text,
                    notice_type text, published_at timestamptz)`,
          [JSON.stringify(batch)],
        ),
      );
    }
    for (let i = 0; i < lots.length; i += 500) {
      await t.asAdmin((q) =>
        q(
          `INSERT INTO tender_notice_lots (notice_id, lot_no, object, nature, estimate_centimes, caution_centimes, qualification_text, agrements)
           SELECT r.notice_id, r.lot_no, r.object, r.nature, r.estimate_centimes, r.caution_centimes, r.qualification_text, r.agrements
             FROM jsonb_to_recordset($1::jsonb) r (notice_id uuid, lot_no int, object text, nature text, estimate_centimes bigint,
                    caution_centimes bigint, qualification_text text, agrements text)`,
          [JSON.stringify(lots.slice(i, i + 500))],
        ),
      );
    }
    if (has.has('caution_from_lots')) {
      // The export lacks the from-lots flags: a notice without its own caution whose lots all carry one gets their sum (as the importer).
      await t.asAdmin((q) =>
        q(`UPDATE tender_notices x SET caution_centimes = s.total, caution_from_lots = true
             FROM (SELECT notice_id, sum(caution_centimes) AS total FROM tender_notice_lots GROUP BY notice_id
                   HAVING bool_and(caution_centimes IS NOT NULL)) s
            WHERE x.id = s.notice_id AND x.caution_centimes IS NULL`),
      );
    }
    await t.asAdmin((q) =>
      q(`INSERT INTO company_qualifications (company_id, sector_code, qualification_code, class, expires_on)
         VALUES ($1, 'A', 'A.2', '4', '2030-12-31'), ($1, 'L', 'L.4', '3', '2030-12-31')`, [A.companyId]),
    );
    await t.asUser({ ...owner, userId: A.userIds.ventes }, (q) => q('SELECT app.reco_profile_save($1::jsonb, 0)', [JSON.stringify(REPORT_PROFILE)]));
    out.loaded = { notices: notices.length, lots: lots.length };
  }, 900_000);

  afterAll(async () => {
    if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
    await t?.db.close();
  });

  const list = (scope: string, limit: number, offset: number) =>
    t.asUser(owner, (q) =>
      q<{ id: string; rn: number; status: string; tier: string | null; score: number | null; total: number }>(
        `SELECT notice_id::text AS id, rn, status, tier, score, total::int AS total
           FROM app.tender_recommendations($1, 'pertinence', '{}'::text[], false, false, NULL, $2, $3)`,
        [scope, limit, offset],
      ),
    );

  it('qualification matches, bands, feed size, top 50, speed', async () => {
    // Every notice with a qualification text, scored with reasons in one call (internal function, as admin with the company set).
    const qual = await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      return q<{ m: string | null; n: number }>(
        `SELECT r.e -> 'data' ->> 'match' AS m, count(*)::int AS n
           FROM app._reco_score(ARRAY(SELECT id FROM tender_notices WHERE qualification_text IS NOT NULL), true) s
           CROSS JOIN LATERAL jsonb_array_elements(s.reasons) r (e)
          WHERE r.e ->> 'criterion' = 'qualification'
          GROUP BY 1 ORDER BY 1`,
      );
    });
    out.qualification = qual;
    console.log('[real] qualification match over notices with a text:', JSON.stringify(qual));

    // The whole "Pour vous" ranked (pages of 100), its tiers.
    const timings: number[] = [];
    let first = await list('pour_vous', 100, 0);
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      first = await list('pour_vous', 100, 0);
      timings.push(Math.round(performance.now() - t0));
    }
    const total = first[0]?.total ?? 0;
    const all = [...first];
    for (let off = 100; off < total; off += 100) all.push(...(await list('pour_vous', 100, off)));
    const tiers: Record<string, number> = {};
    for (const r of all) tiers[r.tier ?? 'null'] = (tiers[r.tier ?? 'null'] ?? 0) + 1;
    // Every open notice scored (no pre-filter) for the band distribution over the feed's universe.
    const universe = await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      return q<{ status: string; tier: string | null; n: number }>(
        `SELECT s.status, s.tier, count(*)::int AS n
           FROM app._reco_score(ARRAY(SELECT id FROM tender_notices WHERE submission_deadline IS NULL OR submission_deadline > now()), false) s
          GROUP BY 1, 2 ORDER BY 1, 2`,
      );
    });
    const histogram = await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      return q<{ score: number; n: number }>(
        `SELECT s.score, count(*)::int AS n
           FROM app._reco_score(app._reco_candidates('pour_vous'), false) s WHERE s.status = 'classe' GROUP BY 1 ORDER BY 1 DESC`,
      );
    });
    out.histogram = histogram;
    // What each score is made of: the criterion states (p pour, c contre, v à vérifier, i inconnu) per score.
    out.makeup = await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      return q<{ score: number; states: string; n: number }>(
        `SELECT s.score, (SELECT string_agg(left(e ->> 'criterion', 4) || ':' || left(e ->> 'state', 1), ' ' ORDER BY i)
                            FROM jsonb_array_elements(s.reasons) WITH ORDINALITY y (e, i)) AS states, count(*)::int AS n
           FROM app._reco_score(app._reco_candidates('pour_vous'), true) s WHERE s.status = 'classe' AND s.score >= 60
          GROUP BY 1, 2 ORDER BY 1 DESC, 3 DESC`,
      );
    });
    const open = (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM tender_notices WHERE submission_deadline IS NULL OR submission_deadline > now()`)))[0]!.n;
    // The ranking pass alone (every candidate scored, no reasons), to split the time.
    const pass1: number[] = [];
    for (let i = 0; i < 2; i++) {
      const t0 = performance.now();
      await t.asAdmin(async (q) => {
        await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
        return q(`SELECT count(*) FROM app._reco_score(app._reco_candidates('pour_vous'), false)`);
      });
      pass1.push(Math.round(performance.now() - t0));
    }
    out.feed = { total, tiers, open, universe, ms: timings, pass1Ms: pass1 };
    console.log(`[real] open notices ${open}; pour_vous total ${total}; tiers ${JSON.stringify(tiers)}`);
    console.log('[real] every open notice by status / tier:', JSON.stringify(universe));
    console.log(`[real] tender_recommendations('pour_vous', 100, 0) over ${open} open real notices: ${timings.join(' / ')} ms`);

    // Top 50 with what a person reads to label it.
    const top = await t.asUser(owner, (q) =>
      q<Record<string, unknown>>(
        `SELECT r.rn, r.score, r.tier, x.reference, x.nature, left(x.object, 220) AS object, x.buyer_name, x.place, x.activity_domains,
                (SELECT e -> 'data' FROM jsonb_array_elements(app.tender_recommendation(r.notice_id) -> 'reasons') e WHERE e ->> 'criterion' = 'mots') AS mots
           FROM app.tender_recommendations('pour_vous', 'pertinence', '{}'::text[], false, false, NULL, 50, 0) r
           JOIN tender_notices x ON x.id = r.notice_id
          ORDER BY r.rn`,
      ),
    );
    out.top50 = top;
    // The report's out-of-context examples (R2): where are they now?
    out.probes = await t.asUser(owner, (q) =>
      q<Record<string, unknown>>(
        `SELECT left(x.object, 90) AS object, d -> 'score' AS score, d ->> 'tier' AS tier, d ->> 'status' AS status,
                (SELECT e -> 'data' FROM jsonb_array_elements(d -> 'reasons') e WHERE e ->> 'criterion' = 'mots') AS mots
           FROM tender_notices x CROSS JOIN LATERAL (SELECT app.tender_recommendation(x.id) AS d) r
          WHERE x.object ~* '(lampes.*projecteur|extension des syst|palette|silicone|mobilier medical|veeam|baies de.*stockage|biom[eé]dicaux|plateforme.*donn)'
            AND (x.submission_deadline IS NULL OR x.submission_deadline > now())
          ORDER BY 1`,
      ),
    );
    expect(total).toBeGreaterThan(0);
  }, 900_000);
});
