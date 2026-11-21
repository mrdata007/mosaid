// 0212: the notice details (published date, notice type, activity domains, agréments, meeting, variant,
// plans price, withdrawal / submission addresses, opening place); never a contact person; the four
// optional fields not "missing" when the importer says the page states none. Invented notices only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { centimesAsNumbers, createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
// Raw rows: bigint centimes as numbers on node-pg too (PGlite already gives numbers).
const admin = async <R>(sql: string, params: unknown[] = []) =>
  (await t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params))).map(centimesAsNumbers);
const importer = <R>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    return q<R & Record<string, unknown>>(sql, params);
  });
const future = (days: number, hm = '10:00') => `${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)}T${hm}`;

function notice(ref: string, over: Record<string, unknown> = {}) {
  return {
    org: 'cmdemo',
    ref,
    procedure: 'aoo',
    nature: 'travaux',
    reference: `${ref}/2030`,
    object: `Travaux de voirie ${ref}`,
    buyer_name: `Commune Démo ${ref}`,
    place: 'Ville Démo',
    estimate_centimes: 234_567_890,
    caution_centimes: 15_000_000,
    qualification_text: 'Bâtiment / A.1 / Classe 2',
    submission_deadline_local: future(20, '10:30'),
    site_visit_local: null,
    opening_local: null,
    published_local: '2030-11-04T09:15',
    notice_type: 'Annonce de consultation',
    activity_domains: 'Travaux / Gros œuvre ; Travaux / Voirie',
    agrements: null,
    meeting: null,
    variant: false,
    plans_price_centimes: 25_000,
    withdrawal_address: 'Service des marchés, Ville Démo',
    submission_address: 'Dépôt électronique sur le portail des marchés publics',
    opening_place: 'Salle des réunions, Ville Démo',
    missing: [],
    ...over,
  };
}

async function publish(list: unknown[]): Promise<void> {
  const run = (await importer<{ v: string }>('SELECT app.notice_import_begin()::text AS v'))[0]!.v;
  await importer('SELECT app.notice_import_publish($1, $2::jsonb)', [run, JSON.stringify(list)]);
}
const row = async (ref: string) => (await admin<Record<string, unknown>>('SELECT * FROM tender_notices WHERE portal_ref = $1', [ref]))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  await publish([
    notice('2001'),
    // texts still holding a contact: refused (NULL), never stored
    notice('2002', {
      withdrawal_address: 'Bureau 3, contact : fictif@example.invalid',
      meeting: 'Réunion le 20/11, appeler le (+212) 6 00000000',
      opening_place: 'Salle B, tél 05-22-00-00-00',
      notice_type: 'Annonce 0661 23 45 67',
    }),
    // the importer says: visit and opening not on the page (out of its missing list) -> not missing
    notice('2003', { missing: ['estimate'], estimate_centimes: null }),
    // an older importer (no `missing`): the four optional fields count as missing when empty, as before
    notice('2004', { missing: undefined, caution_centimes: null }),
    // wrong types are dropped, not trusted
    notice('2005', { variant: 'oui', plans_price_centimes: '250', published_local: 'hier', missing: 'estimate' }),
    // a long qualification list (up to 2000)
    notice('2006', { qualification_text: 'Q'.repeat(1500) }),
    // a phone written with no-break spaces, a contact inside the qualification: refused too
    notice('2007', {
      withdrawal_address: 'Bureau 3, tél 06 61 23 45 67',
      submission_address: 'Dépôt : appeler le 0522 41 29 65',
      qualification_text: 'Secteur A, renseignements : fictif@example.invalid',
    }),
  ]);
});
afterAll(async () => {
  await t.db.close();
});

describe('0212 notice details', () => {
  it('stores every detail', async () => {
    const r = await row('2001');
    expect(r).toMatchObject({
      notice_type: 'Annonce de consultation',
      activity_domains: 'Travaux / Gros œuvre ; Travaux / Voirie',
      agrements: null,
      meeting: null,
      variant: false,
      plans_price_centimes: 25000,
      withdrawal_address: 'Service des marchés, Ville Démo',
      submission_address: 'Dépôt électronique sur le portail des marchés publics',
      opening_place: 'Salle des réunions, Ville Démo',
      parse_status: 'ok',
    });
    const at = await admin<{ v: string }>(`SELECT app.casablanca_local(published_at) AS v FROM tender_notices WHERE portal_ref = '2001'`);
    expect(at[0]!.v).toBe('2030-11-04T09:15');
    // visit / opening: none on the page (not in the importer's missing list) -> not missing
    expect(r.missing_fields).toEqual([]);
  });

  it('never stores a text that still holds an e-mail or a phone number', async () => {
    const r = await row('2002');
    expect(r).toMatchObject({ withdrawal_address: null, meeting: null, opening_place: null, notice_type: null });
    expect(r.submission_address).toBe('Dépôt électronique sur le portail des marchés publics');
    expect(await row('2007')).toMatchObject({ withdrawal_address: null, submission_address: null, qualification_text: null });
  });

  it('ordinary figures are not taken for phones', async () => {
    await publish([
      notice('2008', {
        withdrawal_address: 'Bureau 3, BP 426, prix 250,00 MAD, réf 05/2026/12345678',
        opening_place: 'Salle 2, séance du 09/12/2026 à 10:00',
      }),
    ]);
    expect(await row('2008')).toMatchObject({
      withdrawal_address: 'Bureau 3, BP 426, prix 250,00 MAD, réf 05/2026/12345678',
      opening_place: 'Salle 2, séance du 09/12/2026 à 10:00',
    });
  });

  it('the four optional fields follow the importer; the status never does', async () => {
    expect((await row('2003')).missing_fields).toEqual(['estimate']);
    expect((await row('2003')).parse_status).toBe('partiel');
    expect((await row('2004')).missing_fields).toEqual(['caution', 'site_visit', 'opening']);
  });

  it('wrong types are dropped', async () => {
    const r = await row('2005');
    expect(r).toMatchObject({ variant: null, plans_price_centimes: null, published_at: null });
    // a `missing` that is not a list of strings is ignored (empty optional fields count as missing)
    expect(r.missing_fields).toEqual(['site_visit', 'opening']);
  });

  it('a qualification list up to 2000 characters is kept', async () => {
    expect(((await row('2006')).qualification_text as string).length).toBe(1500);
  });

  it('members with tenders.view read the details; the importer still reads nothing', async () => {
    const r = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ opening_place: string }>(`SELECT opening_place, notice_type, activity_domains, variant, plans_price_centimes, published_at FROM tender_notices WHERE portal_ref = '2001'`),
    );
    expect(r[0]!.opening_place).toBe('Salle des réunions, Ville Démo');
    await expect(importer('SELECT opening_place FROM public.tender_notices LIMIT 1')).rejects.toThrow(/permission denied/);
  });
});
