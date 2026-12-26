// The 12 regions of Morocco and their préfectures / provinces (Profil de recherche › Zones: picking a
// region drops its place names in as zone words, editable).
//
// SOURCE (R0, checked 2026-11-19): décret n° 2-15-40 du 20 février 2015 fixant le nombre des régions,
// leurs dénominations, leurs chefs-lieux ainsi que les préfectures et provinces qui les composent (BO n° 6340
// du 5 mars 2015). Read from the UK government transcription of that décret, "Morocco: Administrative
// Structure" (FCDO / PCGN, August 2015):
//   https://assets.publishing.service.gov.uk/media/600b0086e90e07143f5d9679/Morocco-Administrative_Structure-2015_-_v2.pdf
// cross-checked unit by unit with the regional map published at the décret (le360, 2015):
//   https://fr.le360.ma/politique/regionalisation-hassad-devoile-la-nouvelle-carte-du-maroc-22071/
// The Moroccan PDF of the décret (pncl.gov.ma) was unreachable and the adala.justice.gov.ma copies are
// image scans: re-check against them when reachable. 12 regions, 13 préfectures, 62 provinces.
// Not typed from memory. Names are words to match, not legal labels: the company edits them freely.
export type RecoPlaceKind = 'prefecture' | 'province';
export interface RecoRegion {
  readonly code: string;
  readonly name: string;
  readonly places: readonly { readonly name: string; readonly kind: RecoPlaceKind }[];
}

const pre = (name: string) => ({ name, kind: 'prefecture' as const });
const pro = (name: string) => ({ name, kind: 'province' as const });

export const RECO_REGIONS: readonly RecoRegion[] = Object.freeze([
  { code: 'tanger_tetouan_al_hoceima', name: 'Tanger-Tétouan-Al Hoceïma', places: [pre('Tanger-Assilah'), pre("M'diq-Fnideq"), pro('Tétouan'), pro('Fahs-Anjra'), pro('Larache'), pro('Al Hoceïma'), pro('Chefchaouen'), pro('Ouezzane')] },
  { code: 'oriental', name: "L'Oriental", places: [pre('Oujda-Angad'), pro('Nador'), pro('Driouch'), pro('Jerada'), pro('Berkane'), pro('Taourirt'), pro('Guercif'), pro('Figuig')] },
  { code: 'fes_meknes', name: 'Fès-Meknès', places: [pre('Fès'), pre('Meknès'), pro('El Hajeb'), pro('Ifrane'), pro('Moulay Yacoub'), pro('Sefrou'), pro('Boulemane'), pro('Taounate'), pro('Taza')] },
  { code: 'rabat_sale_kenitra', name: 'Rabat-Salé-Kénitra', places: [pre('Rabat'), pre('Salé'), pre('Skhirate-Témara'), pro('Kénitra'), pro('Khémisset'), pro('Sidi Kacem'), pro('Sidi Slimane')] },
  { code: 'beni_mellal_khenifra', name: 'Béni Mellal-Khénifra', places: [pro('Béni Mellal'), pro('Azilal'), pro('Fquih Ben Salah'), pro('Khénifra'), pro('Khouribga')] },
  { code: 'casablanca_settat', name: 'Casablanca-Settat', places: [pre('Casablanca'), pre('Mohammedia'), pro('El Jadida'), pro('Nouaceur'), pro('Médiouna'), pro('Benslimane'), pro('Berrechid'), pro('Settat'), pro('Sidi Bennour')] },
  { code: 'marrakech_safi', name: 'Marrakech-Safi', places: [pre('Marrakech'), pro('Chichaoua'), pro('Al Haouz'), pro('El Kelâa des Sraghna'), pro('Essaouira'), pro('Rehamna'), pro('Safi'), pro('Youssoufia')] },
  { code: 'draa_tafilalet', name: 'Drâa-Tafilalet', places: [pro('Errachidia'), pro('Ouarzazate'), pro('Midelt'), pro('Tinghir'), pro('Zagora')] },
  { code: 'souss_massa', name: 'Souss-Massa', places: [pre('Agadir-Ida-Ou-Tanane'), pre('Inezgane-Aït Melloul'), pro('Chtouka-Aït Baha'), pro('Taroudannt'), pro('Tiznit'), pro('Tata')] },
  { code: 'guelmim_oued_noun', name: 'Guelmim-Oued Noun', places: [pro('Guelmim'), pro('Assa-Zag'), pro('Tan-Tan'), pro('Sidi Ifni')] },
  { code: 'laayoune_sakia_el_hamra', name: 'Laâyoune-Sakia El Hamra', places: [pro('Laâyoune'), pro('Tarfaya'), pro('Es-Semara'), pro('Boujdour')] },
  { code: 'dakhla_oued_ed_dahab', name: 'Dakhla-Oued Ed-Dahab', places: [pro('Oued Ed-Dahab'), pro('Aousserd')] },
]);

/**
 * The short names a notice's place prints for a double-barrelled préfecture ("Tanger", not "Tanger-Assilah"), or in its
 * other spelling. Only used to sort the public notices per region (marches_reco.market), never dropped in a profile.
 */
const PLACE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  tanger_tetouan_al_hoceima: ['Tanger', 'Fnideq', 'Al Hoceima', 'Ouazzane'],
  oriental: ['Oujda', 'Oriental'],
  rabat_sale_kenitra: ['Skhirate', 'Témara'],
  casablanca_settat: ['Casa'],
  marrakech_safi: ['Kelaa des Sraghna', 'Benguerir'],
  draa_tafilalet: ['Tinerhir', 'Drâa'],
  souss_massa: ['Agadir', 'Inezgane', 'Ait Melloul', 'Chtouka', 'Taroudant', 'Souss'],
  guelmim_oued_noun: ['Guelmim', 'Oued Noun'],
  laayoune_sakia_el_hamra: ['Laayoune', 'Smara', 'Es Smara'],
  dakhla_oued_ed_dahab: ['Dakhla'],
};

/** Region code + every word that names it: what app.marches_market matches a notice's place against. */
export const RECO_REGION_WORDS: readonly { readonly code: string; readonly words: readonly string[] }[] = Object.freeze(
  RECO_REGIONS.map((r) => ({ code: r.code, words: [r.name, ...r.places.map((p) => p.name), ...(PLACE_ALIASES[r.code] ?? [])] })),
);
