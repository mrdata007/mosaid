// The notice parser on the portal's REAL layout (MI0 probe, 2026-11-20). The committed page is invented
// in that layout (fixtures/notices/detail-portal-layout.html); its expected values were checked by hand
// against the page. The real saved pages stay outside git: when they are on this computer
// (C:/dev/erp-data/marches-samples/by-hand/portal-probe-2026-11-20), they are read too.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { cleanText, parseDateTimeFr, parseListPage, parseNoticePage } from '../src/notices/parse.js';
import { toJson } from '../src/notices/store.js';

const FIX = new URL('./fixtures/notices/', import.meta.url);
const page = (name: string) => readFile(new URL(name, FIX), 'utf8');
const REAL = 'C:/dev/erp-data/marches-samples/by-hand/portal-probe-2026-11-20/';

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
