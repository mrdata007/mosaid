// 0505 / 0506: Marchés recommendations fitted to REAL portal notices (test report §5, 2026-11-21). A small sample of
// public portal notices (test/fixtures/reco-real-notices.json, 32 notices and 17 lots of the 2026-11-20 sweep; the
// deadlines are set here) with the report's profile: qualification read from the portal's real formats (R1), trade
// words in context (R2), the calibration (R3), the readable buyer and what "Suivre" keeps (R5, R6).
// The full 6 155-notice measurement is test/marches-reco-real.test.ts (skipped without the export).
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

interface FixtureNotice {
  key: string; why: string; procedure: string | null; nature: string | null; reference: string | null; object: string | null;
  buyer_name: string | null; place: string | null; estimate_centimes: number | null; caution_centimes: number | null;
  qualification_text: string | null; parse_status: string; activity_domains: string | null; notice_type: string | null; published_at: string | null;
}
interface FixtureLot {
  notice: string; lot_no: number; object: string | null; nature: string | null; estimate_centimes: number | null; caution_centimes: number | null;
  qualification_text: string | null; agrements: string | null;
}
const FX = JSON.parse(fs.readFileSync(new URL('./fixtures/reco-real-notices.json', import.meta.url), 'utf8')) as { notices: FixtureNotice[]; lots: FixtureLot[] };
const byKey = new Map(FX.notices.map((n) => [n.key, n]));
const qtext = (key: string) => byKey.get(key)!.qualification_text!;

// The report's profile (test report §5).
const PROFILE = {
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

let t: TestDb;
let A: SeededCompany;
const ID: Record<string, string> = {};
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const as = (co: SeededCompany, role: 'owner' | 'ventes' = 'owner'): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

interface Reason { code: string; criterion: string | null; state: string; points: number | null; data: Record<string, unknown> }
interface Detail { status: string; tier: string | null; score: number | null; reasons: Reason[] }
const detail = (c: UserCtx, key: string) => val<Detail>(c, 'SELECT app.tender_recommendation($1) AS v', [ID[key]]);
const crit = (d: Detail, criterion: string) => d.reasons.find((r) => r.criterion === criterion)!;
const feed = (c: UserCtx) =>
  t.asUser(c, (q) =>
    q<{ id: string; tier: string; score: number; matched_words: string[]; total: number }>(
      `SELECT notice_id::text AS id, tier, score, matched_words, total::int AS total
         FROM app.tender_recommendations('pour_vous', 'pertinence', '{}'::text[], false, false, NULL, 100, 0)`,
    ),
  );

let seq = 0;
/** Inserts notices as the importer would have stored them (deadline in 20 days, read now; the status from the fields). */
async function insertNotices(list: (Partial<FixtureNotice> & { key: string })[]): Promise<void> {
  for (const n of list) {
    const ref = String(800000 + ++seq);
    const r = await admin<{ id: string }>(
      `INSERT INTO tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
                                   estimate_centimes, caution_centimes, qualification_text, submission_deadline, parse_status,
                                   activity_domains, notice_type, published_at)
       VALUES ($1, 'real', 'https://www.marchespublics.gov.ma/index.php?page=x&refConsultation=' || $1 || '&orgAcronyme=real',
               $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + interval '20 days',
               CASE WHEN $4::text IS NULL OR $5::text IS NULL OR $6::text IS NULL THEN 'illisible'
                    WHEN $2::text IS NULL OR $7::text IS NULL OR $8::bigint IS NULL THEN 'partiel' ELSE 'ok' END, $11, $12, $13::timestamptz)
       RETURNING id::text AS id`,
      [ref, n.procedure ?? 'aoo', n.nature ?? null, n.reference ?? `REF-${ref}`, n.object ?? null, n.buyer_name ?? 'Commune test', n.place ?? null,
       n.estimate_centimes ?? null, n.caution_centimes ?? null, n.qualification_text ?? null,
       n.activity_domains ?? null, n.notice_type ?? null, n.published_at ?? null],
    );
    ID[n.key] = r[0]!.id;
  }
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Test BTP');
  await insertNotices(FX.notices);
  for (const l of FX.lots) {
    await admin(
      `INSERT INTO tender_notice_lots (notice_id, lot_no, object, nature, estimate_centimes, caution_centimes, qualification_text, agrements)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [ID[l.notice], l.lot_no, l.object, l.nature, l.estimate_centimes, l.caution_centimes, l.qualification_text, l.agrements],
    );
  }
  // Invented notices (no portal domains) for the word rules the sample cannot show alone.
  await insertNotices([
    { key: 'x-seul', nature: 'travaux', object: 'Travaux de peinture des locaux administratifs', place: 'Rabat', estimate_centimes: 100_000_000, caution_centimes: 1_000_000 },
    { key: 'x-deux', nature: 'travaux', object: 'Travaux de menuiserie aluminium et de faux plafond', place: 'Rabat', estimate_centimes: 100_000_000, caution_centimes: 1_000_000 },
    { key: 'x-ctx2', nature: 'fournitures', object: 'Fourniture de mobilier et menuiserie pour bloc médical', place: 'Rabat', estimate_centimes: 100_000_000, caution_centimes: 1_000_000 },
    { key: 'x-a', nature: 'travaux', object: 'Travaux de construction de la voirie', place: 'Rabat', estimate_centimes: 100_000_000, caution_centimes: 1_000_000, qualification_text: 'Dossier à retirer auprès de la commune' },
    { key: 'x-serveur', nature: 'fournitures', object: 'Fourniture de serveurs informatiques', place: 'Rabat', estimate_centimes: 100_000_000, caution_centimes: 1_000_000, activity_domains: 'Fournitures / Matériel informatique, logiciels et pièces de rechanges' },
  ]);
  await admin(
    `INSERT INTO company_qualifications (company_id, sector_code, qualification_code, class, expires_on)
     VALUES ($1, 'A', 'A.2', '4', '2030-12-31'), ($1, 'L', 'L.4', '3', '2030-12-31')`,
    [A.companyId],
  );
  await t.asUser(as(A, 'ventes'), (q) => q('SELECT app.reco_profile_save($1::jsonb, 0)', [JSON.stringify(PROFILE)]));
}, 180_000);

afterAll(async () => {
  await t.db.close();
});

describe('qualification items: the portal formats (R1)', () => {
  const items = async (text: string | null) => (await admin<{ v: string[] | null }>('SELECT app._reco_qual_items($1) AS v', [text]))[0]!.v;

  it('reads sector, sub-class and class from 12 real portal strings (Equipement, Habitat, Agriculture, lots, Laboratoires)', async () => {
    expect(await items(qtext('n10'))).toEqual(['a|a.2|4']);
    expect(await items(qtext('n09'))).toEqual(['a|a.2|5']);
    expect(await items(qtext('n12'))).toEqual(['b|b.3|2', 'b|b.6|2', 'c|c.3|4', 'j|j.4|3']);
    expect(await items(qtext('n13'))).toEqual(['b|b.6|4']);
    expect(await items(qtext('n15'))).toEqual(['l|l.1|1', 'l|l.4|1', 'o|o.2|1']);
    expect(await items(qtext('n19'))).toEqual(['9|9.1|6', 'a|a.2|s', 'a|a.3|s']);
    expect(await items(qtext('n21'))).toEqual(['a|a.5|5']);
    expect(await items(qtext('n22'))).toEqual(['a|a.4|s', 'l|l.1|1', 'l|l.4|1', 'o|o.2|1']);
    expect(await items(qtext('n23'))).toEqual(['b|b.10|5', 'b|b.11|5', 'b|b.4|5']);
    expect(await items(qtext('n24'))).toEqual(['2|2.2|6', 'b|b.6|2']);
    expect(await items(qtext('n25'))).toEqual(['1|1.1|2']);
    expect(await items(qtext('n26'))).toEqual(['6|6.2|4', '8|8.1|1']);
    // no code, no sector letter: nothing to compare (a laboratory's own classification)
    expect(await items(qtext('n27'))).toEqual([]);
    // a lot's text, with the "Y1-" codes the portal writes without a dot
    const lot = FX.lots.find((l) => l.notice === 'n29' && l.lot_no === 1)!.qualification_text;
    expect(await items(lot)).toEqual(['f|f.1|3', 'f|f.3|3', 'y|y.1|1', 'y|y.3|1']);
  });

  it('typed texts: "secteur(s)", "qualification(s)" lists, with or without the dot; a lone "à" never counts', async () => {
    expect(await items('Secteur A, qualification A2, classe 3')).toEqual(['a|a.2|3']);
    expect(await items('Secteurs A et B, qualification A2')).toEqual(['a|a.2|', 'b||']);
    expect(await items('secteur B qualification B.11 classe 2')).toEqual(['b|b.11|2']);
    expect(await items('Qualifications : A.2, A.5 et L4 — classe S')).toEqual(['a|a.2|s', 'a|a.5|s', 'l|l.4|s']);
    expect(await items('Dossier à retirer auprès de la commune')).toEqual([]);
    expect(await items('Il a déjà été qualifié')).toEqual([]);
    expect(await items('Rien')).toEqual([]);
    expect(await items(null)).toBeNull();
  });

  it('QA F2: after "secteur" only an upper-case code followed by a list mark or the end; never "d’activité" or "à"', async () => {
    expect(await items("Secteur d'activité : bâtiment")).toEqual([]);
    expect(await items('Secteur : à préciser dans le dossier')).toEqual([]);
    expect(await items('secteur a, classe 2')).toEqual([]); // lower case: the French "a", not a sector
    expect(await items('Secteur BTP')).toEqual([]);
    expect(await items('Secteur A')).toEqual(['a||']);
    expect(await items('Secteur : A ; classe 3')).toEqual(['a||']); // ";" splits the parts: the class belongs to the next part
    expect(await items('Secteurs A, B ou C - classe 2')).toEqual(['a||2', 'b||2', 'c||2']);
    expect(await items('Secteur 9, qualification 9.1, classe 5')).toEqual(['9|9.1|5']);
  });

  it('QA F3: a numbered code only in the portal form "/ 9.1" or after "qualification"; versions, articles, amounts are no codes', async () => {
    expect(await items('Version 2.1 du dossier')).toEqual([]);
    expect(await items("Conformément à l'article 3.2 du CPS")).toEqual([]);
    expect(await items('Prix du dossier : 15.50 DH')).toEqual([]);
    expect(await items('Qualification 9.1 classe 4')).toEqual(['9|9.1|4']);
    expect(await items('Habitat / 9 Gros-oeuvre / 9.1 Travaux courant en béton armé et maçonnerie. / Classe 6')).toEqual(['9|9.1|6']);
  });

  it('a certificate is normalised the same way: A2 / A.2 / "A 2" / "a-2" / "2" with sector A -> a.2; "9.1" stays; classes', async () => {
    const r = await admin<{ a: string; b: string; c: string; d: string; e: string; f: string; g: string; s1: string; s2: string; k1: string; k2: string }>(
      `SELECT app._reco_qual_code('A', 'A2') AS a, app._reco_qual_code('A', 'A.2') AS b, app._reco_qual_code('A', 'A 2') AS c,
              app._reco_qual_code('A', 'a-2') AS d, app._reco_qual_code('A', '2') AS e, app._reco_qual_code('9', '9.1') AS f,
              app._reco_qual_code('B', 'B.11') AS g, app._reco_qual_sector('Secteur A') AS s1, app._reco_qual_sector('A- Construction') AS s2,
              app._reco_qual_class('Classe 4') AS k1, app._reco_qual_class('S') AS k2`,
    );
    expect(r[0]).toEqual({ a: 'a.2', b: 'a.2', c: 'a.2', d: 'a.2', e: 'a.2', f: '9.1', g: 'b.11', s1: 'a', s2: 'a', k1: '4', k2: 's' });
  });
});

describe('qualification against the report\'s certificates (A.2 classe 4, L.4 classe 3)', () => {
  const q = async (key: string) => crit(await detail(as(A), key), 'qualification');

  it('code found -> 1 (15 points), class shown asked vs ours with the flag; never ranked', async () => {
    const same = await q('n10');
    expect([same.state, same.points]).toEqual(['pour', 15]);
    expect(same.data).toMatchObject({ match: 'secteur_et_code', sectorCode: 'A', qualificationCode: 'A.2', ourClass: '4', askedClass: '4', classSame: true });
    // classe 5 asked, ours 4: the same points, the flag says different
    const other = await q('n09');
    expect([other.points, other.data.askedClass, other.data.classSame]).toEqual([15, '5', false]);
    expect((await q('n19')).data).toMatchObject({ match: 'secteur_et_code', askedClass: 'S', classSame: false });
    // L.4 classe 1 among A.4 / L.1 / O.2: the code wins over the sector
    expect((await q('n22')).data).toMatchObject({ match: 'secteur_et_code', sectorCode: 'L', qualificationCode: 'L.4', ourClass: '3', askedClass: '1', classSame: false });
  });

  it('sector only -> 0,5; another sector, a laboratory text, "Dossier à retirer" -> aucun; the lots\' texts count when the notice has none', async () => {
    const sector = await q('n21'); // A.5 asked, we hold A.2
    expect([sector.state, sector.points, sector.data.match, sector.data.askedClass]).toEqual(['a_verifier', 7.5, 'secteur', '5']);
    for (const key of ['n12', 'n27', 'x-a']) expect([key, (await q(key)).data.match]).toEqual([key, 'aucun']);
    // n28 states its qualifications per lot only (A.3): sector A
    const lots = await q('n28');
    expect([lots.state, lots.data.match]).toEqual(['a_verifier', 'secteur']);
    expect(lots.data.askedText).toMatch(/^Equipement \/ A- Construction \/ A\.3-/);
  });

  it('over the sample: 0 matches before 0505 by construction (the rule needed "secteur"); now code / sector / none', async () => {
    const r = await t.asAdmin(async (qq) => {
      await qq(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      return qq<{ m: string; n: number }>(
        `SELECT e -> 'data' ->> 'match' AS m, count(*)::int AS n
           FROM app._reco_score(ARRAY(SELECT id FROM tender_notices WHERE portal_org = 'real'), true) s
           CROSS JOIN LATERAL jsonb_array_elements(s.reasons) e
          WHERE e ->> 'criterion' = 'qualification' AND e ->> 'state' <> 'inconnu' GROUP BY 1 ORDER BY 1`,
      );
    });
    const m = Object.fromEntries(r.map((x) => [x.m, x.n]));
    expect(m.secteur_et_code).toBe(10); // n09 n10 n11 n15 n16 n17 n18 n19 n20 n22
    expect(m.secteur).toBe(2); // n21, n28 (lots)
  });
});

describe('trade words in context (R2)', () => {
  const mots = async (key: string) => crit(await detail(as(A), key), 'mots');

  it('the report\'s misses: a family word with a stop-context word, the portal domains not agreeing -> 0, words and context shown', async () => {
    const cases: [string, string, string[]][] = [
      ['n01', 'salles de classe', ['lampe', 'videoprojecteur']], // projector lamps
      ['n03', 'extension', ['licence']], // Veeam licences
      ['n04', 'bois', ['palette']], // wooden pallets
      ['n05', 'revêtement', ['silicone']], // silicone RTV coating
      ['n06', 'mobilier', ['medical']], // medical furniture
    ];
    for (const [key, word, ctx] of cases) {
      const m = await mots(key);
      expect([key, m.state, m.points, m.data.support]).toEqual([key, 'contre', 0, 'contexte']);
      expect(m.data.words).toEqual([word]);
      for (const w of ctx) expect(m.data.contextWords, key).toContain(w);
    }
    // none of them in Pour vous
    const ids = (await feed(as(A))).map((r) => r.id);
    for (const key of ['n01', 'n02', 'n03', 'n04', 'n05', 'n06', 'n07']) expect(ids, key).not.toContain(ID[key]);
  });

  it('the portal\'s domains agree -> 1 (domaines_portail); two words of a family or a phrase -> 1; one word alone -> 0,5', async () => {
    const m8 = await mots('n08'); // TRAVAUX D'EXTENSION DU LYCEE …, domains "Travaux de construction et d'aménagement"
    expect([m8.state, m8.points, m8.data.support, m8.data.words]).toEqual(['pour', 20, 'domaines_portail', ['extension']]);
    expect(m8.data.matches).toEqual([{ family: 'Bâtiment', words: ['extension'] }]);
    const deux = await mots('x-deux');
    expect([deux.points, deux.data.support]).toEqual([20, 'plusieurs_mots']);
    expect(deux.data.matches).toEqual([{ family: 'Menuiserie et mobilier', words: ['aluminium', 'faux plafond', 'menuiserie'] }]);
    const seul = await mots('x-seul');
    expect([seul.state, seul.points, seul.data.support]).toEqual(['a_verifier', 10, 'seul_mot']);
    // two words with a stop-context word, domains unknown -> 0,5 (contexte)
    const ctx2 = await mots('x-ctx2');
    expect([ctx2.points, ctx2.data.support, ctx2.data.contextWords]).toEqual([10, 'contexte', ['medical']]);
  });

  it('a stop-context word that is one of the company\'s own family words is ignored', async () => {
    const G = await seedCompany(t, 'Info G');
    await t.asUser(as(G, 'ventes'), (q) =>
      q('SELECT app.reco_profile_save($1::jsonb, 0)', [JSON.stringify({
        ...PROFILE,
        terms: [{ kind: 'domaine', label: 'Informatique', words: ['informatique', 'serveur'], region_code: null }],
      })]),
    );
    const m = crit(await detail(as(G), 'x-serveur'), 'mots');
    expect([m.points, m.data.support, m.data.contextWords]).toEqual([20, 'domaines_portail', []]);
  });
});

describe('calibration (R3)', () => {
  it('the tier is capped by the trade criterion (0,5 -> à étudier, 0 -> faible), the score lowered under the floor', async () => {
    const seul = await detail(as(A), 'x-seul');
    expect(seul.tier).not.toBe('tres_bon');
    expect(seul.score).toBeLessThanOrEqual(89);
    const lamps = await detail(as(A), 'n01');
    expect([lamps.tier, lamps.score! < 60]).toEqual(['faible', true]);
    expect(['faible', null]).toContain(crit(lamps, 'mots').data.capsTier);
  });

  it('Pour vous lists très bon and à étudier only, by score; each row carries the trade words found', async () => {
    const rows = await feed(as(A));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.tier === 'tres_bon' || r.tier === 'a_etudier')).toBe(true);
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.score).toBeGreaterThanOrEqual(rows[i]!.score);
    const r8 = rows.find((r) => r.id === ID.n08);
    expect(r8?.matched_words).toEqual(['extension']);
  });
});

describe('readable buyer and "Suivre" (R5, R6)', () => {
  it('the part after the portal\'s code block; other names unchanged', async () => {
    const d = async (p: string | null) => (await admin<{ v: string | null }>('SELECT app._notice_buyer_display($1) AS v', [p]))[0]!.v;
    expect(await d('MENESFC / DPT - DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE TAZA')).toBe('DIRECTION PROVINCIALE DE L’EDUCATION NATIONALE DE TAZA');
    expect(await d('M3 / ANP / ANP/DPMR - AGENCE NATIONALE DES PORTS/ DIRECTION DU PORT MOHAMMEDIA ET REGION')).toBe('AGENCE NATIONALE DES PORTS/ DIRECTION DU PORT MOHAMMEDIA ET REGION');
    expect(await d('MEFPE / CNSS / POLY-DERB-GHALLEF - POLYCLINIQUE CNSS – DERB-GHALLEF')).toBe('POLYCLINIQUE CNSS – DERB-GHALLEF');
    expect(await d('MS / GSTCS - GROUPEMENT SANITAIRE TERRITORIAL CASABLANCA - SETTAT')).toBe('GROUPEMENT SANITAIRE TERRITORIAL CASABLANCA - SETTAT');
    expect(await d('RSMD / CUKMG - Commune urbaine de KALAAT M\'GOUNA')).toBe('Commune urbaine de KALAAT M\'GOUNA');
    expect(await d('Commune de Salé')).toBe('Commune de Salé');
    // QA F4: a name before the dash is not a code block; the 2 real names of the 1 497 that keep their raw form
    expect(await d('ONCF / OFFICE NATIONAL DES CHEMINS DE FER - Direction')).toBe('ONCF / OFFICE NATIONAL DES CHEMINS DE FER - Direction');
    expect(await d('MEFPE / CNSS / POLY-EL JADIDA - POLYCLINIQUE CNSS – EL JADIDA')).toBe('MEFPE / CNSS / POLY-EL JADIDA - POLYCLINIQUE CNSS – EL JADIDA');
    expect(await d("M3 / DRDELBSEDPDEL - DIRECTEUR REGIONAL DE L'EQUIPEMENT")).toBe("DIRECTEUR REGIONAL DE L'EQUIPEMENT");
    expect(await d('M3 / ASTM/TMPA - AGENCE SPECIALE TANGER MEDITERRANEE / TANGER MED PORT AUTHORITY')).toBe('AGENCE SPECIALE TANGER MEDITERRANEE / TANGER MED PORT AUTHORITY');
    expect(await d('Office X / Branche eau - Direction')).toBe('Office X / Branche eau - Direction');
    expect(await d(null)).toBeNull();
    const col = await admin<{ v: string }>('SELECT buyer_display_name AS v FROM tender_notices WHERE id = $1', [ID.n28]);
    expect(col[0]!.v).toBe("AGENCE POUR L'AMENAGEMENT DE LA VALLE DU BOUREGREG");
  });

  it('"Suivre": readable buyer, the one public-buyer customer of that name linked, notice fields and per-lot qualification kept', async () => {
    const cu = await admin<{ id: string }>(
      `INSERT INTO customers (company_id, name, photo_path, is_public_buyer, created_by) VALUES ($1, 'Agence pour l''aménagement de la vallée du Bouregreg', 'x', true, $2),
              ($1, 'Agence pour l''amenagement de la valle du Bouregreg', 'x', true, $2) RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner],
    );
    // "vallée" and "valle" differ: only the second has the notice's key
    const follow = (key: string) =>
      val<string>(as(A, 'ventes'), 'SELECT tender_id::text AS v FROM app.tender_create_from_notice_once($1, $2, NULL)', [crypto.randomUUID(), ID[key]]);
    const tid = await follow('n28');
    const tr = (await admin<Record<string, unknown>>(
      `SELECT buyer_name, buyer_customer_id::text AS cust, notice_type, activity_domains, published_at IS NOT NULL AS pub, caution_centimes
         FROM tenders WHERE id = $1`, [tid]))[0]!;
    expect(tr).toMatchObject({ buyer_name: "AGENCE POUR L'AMENAGEMENT DE LA VALLE DU BOUREGREG", cust: cu[1]!.id, notice_type: byKey.get('n28')!.notice_type, pub: true });
    expect(tr.activity_domains).toBe(byKey.get('n28')!.activity_domains);
    const lots = await admin<{ lot_no: number; q: string | null; caution: string | null }>(
      'SELECT lot_no, qualification_text AS q, caution_centimes::text AS caution FROM tender_lots WHERE tender_id = $1 ORDER BY lot_no', [tid]);
    expect(lots.map((l) => [l.lot_no, l.q])).toEqual(FX.lots.filter((l) => l.notice === 'n28').map((l) => [l.lot_no, l.qualification_text]));
    // two customers with the same key -> no link (never a guess)
    await admin(`INSERT INTO customers (company_id, name, photo_path, is_public_buyer, created_by) VALUES ($1, 'Province de ASSA-ZAG', 'x', true, $2), ($1, 'PROVINCE DE ASSA ZAG', 'x', true, $2)`, [A.companyId, A.userIds.owner]);
    const t14 = await follow('n14');
    expect((await admin<{ c: string | null; b: string }>('SELECT buyer_customer_id::text AS c, buyer_name AS b FROM tenders WHERE id = $1', [t14]))[0]).toEqual({ c: null, b: 'Province de ASSA-ZAG' });
    // the tender's new columns are not writable by the app user (only "Suivre" fills them)
    expect(await code(t.asUser(as(A), (q) => q('UPDATE tenders SET notice_type = $2 WHERE id = $1', [tid, 'x'])))).toMatch(/permission denied/);
  });
});
