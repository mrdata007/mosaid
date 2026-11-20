// The notice parser on the portal's REAL layout (MI0 probe, 2026-11-20). The committed page is invented
// in that layout (fixtures/notices/detail-portal-layout.html); its expected values were checked by hand
// against the page. The real saved pages stay outside git: when they are on this computer
// (C:/dev/erp-data/marches-samples/by-hand/portal-probe-2026-11-20), they are read too.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { cleanText, hasLotsLink, parseDateTimeFr, parseListPage, parseLotsPage, parseNoticePage } from '../src/notices/parse.js';
import { toJson } from '../src/notices/store.js';

const FIX = new URL('./fixtures/notices/', import.meta.url);
const page = (name: string) => readFile(new URL(name, FIX), 'utf8');
const REAL = 'C:/dev/erp-data/marches-samples/by-hand/portal-probe-2026-11-20/';
const REAL_LOTS = 'C:/dev/erp-data/marches-samples/by-hand/portal-probe-2026-11-20c/';

describe('the portal layout', () => {
  it('reads every field of the invented page, hand-checked', async () => {
    const n = parseNoticePage({ org: 'fic', ref: '777' }, await page('detail-portal-layout.html'));
    expect(n).toEqual({
      org: 'fic',
      ref: '777',
      procedure: 'aoo',
      nature: 'travaux',
      reference: '77/2030',
      // a capitalised line ending with ":" stays part of the object, it is not a label
      object: "TRAVAUX FICTIFS DE CONSTRUCTION DU CENTRE D'ESSAI : LOT UNIQUE – GROS ŒUVRE & VOIRIE",
      // "Acheteur public" with its ":" apart
      buyer_name: "M9 / DPFIC - DIRECTION PROVINCIALE FICTIVE D'ESSAI",
      // the place shown twice (line + bubble) is kept once
      place: 'Province Fictive, Essai',
      // "Estimation (en Dhs TTC)" / "*" / ":"
      estimate_centimes: 234_567_890,
      caution_centimes: 15_000_000,
      // the full list after "...", plural label
      qualification_text: 'Bâtiment / A- Gros œuvre / A.1- Gros œuvre courant / Classe 2 ; Equipement / B- Voirie / B.2- Chaussées / Classe 3',
      // "Mar 10 Déc 2030 10:30"
      submission_deadline_local: '2030-12-10T10:30',
      // "20/11/2030 10:00 , CHANTIER FICTIF": the date; the place and the contact line dropped
      site_visit_local: '2030-11-20T10:00',
      // no opening date on the page: empty, not missing; the place is kept
      opening_local: null,
      opening_place: "Salle de réunion fictive, Ville d'Essai",
      published_local: '2030-11-04T09:15',
      notice_type: 'Annonce de consultation',
      // the full list; the second, empty "Domaines d'activité" block is skipped
      activity_domains: 'Travaux / Gros œuvre / Bâtiment ; Travaux / Voirie / Chaussées',
      agrements: null,
      meeting: null,
      variant: false,
      plans_price_centimes: 25_000,
      withdrawal_address: "Le dossier peut être retiré au service fictif des marchés, Ville d'Essai.",
      submission_address: 'Dépôt électronique sur le portail des marchés publics : www.marchespublics.gov.ma',
      parse_status: 'ok',
      missing: [],
      // the lots come from the lot page, read separately
      lots: [],
    });
  });

  it('never reads the contact block, nor a person named in a text', async () => {
    const n = parseNoticePage({ org: 'fic', ref: '777' }, await page('detail-portal-layout.html'));
    expect(JSON.stringify(n)).not.toMatch(/FICTIF Prenom|PRENOM NOM|example\.invalid|0600000000|05-00-0000|\(\+212\)/);
  });

  it('a value line ending with ":" stays in its value (only the page\'s label cells are labels)', async () => {
    const html = (await page('detail-portal-layout.html')).replace(
      /TRAVAUX FICTIFS DE CONSTRUCTION DU CENTRE D'ESSAI :<br\/>LOT UNIQUE – GROS ŒUVRE &amp; VOIRIE/,
      'Fourniture de matériel suivant :<br/>lot unique, pièces de rechange',
    );
    const n = parseNoticePage({ org: 'fic', ref: '777' }, html);
    expect(n.object).toBe('Fourniture de matériel suivant : lot unique, pièces de rechange');
    expect(n.parse_status).toBe('ok');
  });

  it('what the importer sends to the database (0212): the details, its missing list, never a contact', async () => {
    const n = parseNoticePage({ org: 'fic', ref: '777' }, await page('detail-portal-layout.html'));
    const j = toJson(n);
    expect(j).toMatchObject({
      published_local: '2030-11-04T09:15',
      notice_type: 'Annonce de consultation',
      activity_domains: 'Travaux / Gros œuvre / Bâtiment ; Travaux / Voirie / Chaussées',
      variant: false,
      plans_price_centimes: 25_000,
      opening_place: "Salle de réunion fictive, Ville d'Essai",
      missing: [],
    });
    expect(JSON.stringify(j)).not.toMatch(/FICTIF Prenom|PRENOM NOM|example\.invalid|0600000000/);
  });

  it('the lot page (0213): each lot, hand-checked; "-" = none; never a contact', async () => {
    const lots = parseLotsPage(await page('lots-portal-layout.html'));
    expect(lots).toEqual([
      {
        lot_no: 1,
        object: 'Construction du bâtiment administratif fictif',
        nature: 'travaux',
        estimate_centimes: 450_000_000,
        caution_centimes: 8_500_000,
        qualification_text: 'Equipement / A- Construction / A.3- Travaux / Classe 2 ; Equipement / B- Voirie / Classe 3',
        agrements: null,
      },
      {
        lot_no: 2,
        object: 'Aménagement des abords et VRD',
        nature: 'travaux',
        estimate_centimes: 196_000_050,
        caution_centimes: null,
        qualification_text: null,
        agrements: "D14- Calcul de structures ; D17- Voirie, réseaux d'assainissement",
      },
    ]);
    expect(JSON.stringify(lots)).not.toMatch(/FICTIF Prenom|0600000000/);
    // the importer sends them with the notice
    const n = { ...parseNoticePage({ org: 'fic', ref: '777' }, await page('detail-portal-layout.html')), lots };
    expect((toJson(n).lots as unknown[]).length).toBe(2);
    expect(hasLotsLink('<a href="javascript:popUp(\'index.php?page=commun.PopUpDetailLots&orgAccronyme=h5j&refConsultation=1&lang=fr\',\'yes\')">')).toBe(true);
    expect(hasLotsLink(await page('detail-portal-layout.html'))).toBe(false);
  });

  it('a lot title ending with ":" stays the title', async () => {
    const html = (await page('lots-portal-layout.html')).replace('Construction du bâtiment administratif fictif', 'Travaux suivants :');
    expect(parseLotsPage(html)[0]).toMatchObject({ lot_no: 1, object: 'Travaux suivants :', estimate_centimes: 450_000_000 });
  });

  it.skipIf(!existsSync(REAL_LOTS))('the 3 real lot pages: 3, 10 and 3 lots, figures as on the page', async () => {
    const read = async (f: string) => parseLotsPage(await readFile(`${REAL_LOTS}lots-${f}.html`, 'utf8'));
    const [a, b, c] = await Promise.all([read('16'), read('20'), read('24')]);
    expect([a.length, b.length, c.length]).toEqual([3, 10, 3]);
    // hand-checked on lots-16: Lot 1 "4 500 000,00 DH" / "85 000,00 DH", Lot 2 "3 960 000,00 DH" / "70 000,00 DH"
    expect(a.map((l) => [l.lot_no, l.estimate_centimes, l.caution_centimes, l.nature])).toEqual([
      [1, 450_000_000, 8_500_000, 'services'],
      [2, 396_000_000, 7_000_000, 'services'],
      [3, 450_000_000, 8_500_000, 'services'],
    ]);
    expect(JSON.stringify([a, b, c])).not.toMatch(/@|\(\+212\)|monsieur|madame/i);
  });

  it('dates as the portal writes them, as Casablanca wall-clock', () => {
    expect(parseDateTimeFr('Mar 09 Fév 2027 10:30')).toBe('2027-02-09T10:30');
    expect(parseDateTimeFr('Lun 16 Nov 2026 15:49')).toBe('2026-11-16T15:49');
    expect(parseDateTimeFr('Mer 28 Oct 2026 11:42')).toBe('2026-10-28T11:42');
    expect(parseDateTimeFr('09 mars 2027 à 10h00')).toBe('2027-03-09T10:00');
    expect(parseDateTimeFr('Jeu 07 Aoû 2027 08:05')).toBe('2027-08-07T08:05');
    expect(parseDateTimeFr('Mar 31 Fév 2027 10:30')).toBeNull();
    expect(parseDateTimeFr('Mar 09 Xyz 2027 10:30')).toBeNull();
    expect(parseDateTimeFr('Mar 09 Fév 2027')).toBeNull();
  });

  it('phones and named persons are removed from kept texts', () => {
    expect(cleanText('contact : Monsieur HADRIA Abdellah (+212) 6 66114279', 200)).toBe('contact : … …');
    expect(cleanText('tél 05-24-4129-65 ou 0661 23 45 67', 200)).toBe('tél … ou …');
    expect(cleanText('Mme. ALAOUI Fatima, bureau 3', 200)).toBe('… , bureau 3');
  });

  it.skipIf(!existsSync(REAL))('the 10 real saved pages: all read, no personal contact kept', async () => {
    const list = await readFile(`${REAL}list-1.html`, 'utf8');
    const keys = parseListPage(list);
    expect(keys).toHaveLength(10);
    const ns = await Promise.all(keys.map(async (k, i) => parseNoticePage(k, await readFile(`${REAL}detail-${i + 1}.html`, 'utf8'))));
    expect(ns.map((n) => n.parse_status)).toEqual(Array(10).fill('ok'));
    // hand-checked on the first page: o8p/1051414
    expect(ns[0]).toMatchObject({
      reference: '43/2026',
      submission_deadline_local: '2027-02-09T10:30',
      published_local: '2026-10-28T11:42',
      caution_centimes: 80_000_000,
      estimate_centimes: 4_093_165_507,
      variant: false,
      plans_price_centimes: 0,
    });
    // hand-checked: d4q/1038546 has a visit "14/10/2026 10:00 , STEP AFOURER" followed by a named contact
    expect(ns[3]!.site_visit_local).toBe('2026-10-14T10:00');
    const all = JSON.stringify(ns);
    expect(all).not.toMatch(/@|\(\+212\)|\b0[5-7]\d{8}\b|monsieur|madame/i);
  });
});
