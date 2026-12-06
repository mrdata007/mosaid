// Labelled test set of the Calculateur's Mosaid IA (phase 4a). Every case is MADE UP (no real company, tender or supplier).
// Shapes follow what a Moroccan small company writes / receives. Expected values are typed by hand.
//   suggest   : a short description -> the template and the answers (quantities) of its variables
//   bordereau : a tender extract (numbered lines) -> printed quantities kept, "forfait" = 1, lines grouped by trade
//   prices    : a supplier price list (PDF in samples/, made by make-samples.ts) -> the PRINTED prices, in centimes

export interface SuggestCase {
  id: string;
  lang: 'fr' | 'ar' | 'darija';
  sector: string;
  description: string;
  template: string;
  /** variable key -> expected value (number); only what the description gives. */
  answers: Record<string, number>;
}
export const SUGGEST_CASES: SuggestCase[] = [
  { id: 's1', lang: 'fr', sector: 'btp', description: 'Construction d’une villa R+1 en gros oeuvre : fondations, poteaux, dalles et maçonnerie.', template: 'btp_gros_oeuvre', answers: {} },
  { id: 's2', lang: 'fr', sector: 'atelier', description: 'Hangar en charpente métallique de 20 m sur 40 m pour un client agricole.', template: 'charpente_metallique', answers: {} },
  { id: 's3', lang: 'fr', sector: 'btp', description: 'Peinture d’un appartement : murs de 48 m de périmètre, hauteur sous plafond 2,6 m, plafonds 62 m², 2 couches de finition.', template: 'peinture', answers: { perimetre: 48, hauteur: 2.6, surface_plafond: 62, couches: 2 } },
  { id: 's4', lang: 'fr', sector: 'atelier', description: 'Fenêtres en aluminium : 12 fenêtres de 1,2 m de large sur 1 m de haut.', template: 'menuiserie', answers: { nombre: 12, largeur: 1.2, hauteur: 1 } },
  { id: 's5', lang: 'fr', sector: 'services', description: 'Mission de conseil de 5 jours avec 3 personnes chez un client à Casablanca.', template: 'services', answers: { jours: 5, personnes: 3 } },
  { id: 's6', lang: 'fr', sector: 'atelier', description: 'Fabrication en série de 150 pièces en tôle pliée pour un équipementier.', template: 'atelier_fabrication', answers: { quantite: 150 } },
  { id: 's7', lang: 'ar', sector: 'atelier', description: 'أريد 8 أبواب خشبية، عرض الباب الواحد 0.9 متر وارتفاعه 2.1 متر.', template: 'menuiserie', answers: { nombre: 8, largeur: 0.9, hauteur: 2.1 } },
  { id: 's8', lang: 'darija', sector: 'services', description: 'bghit devis l khedma dyal 4 dyal l3mal ghadi i khdmou 10 iyam f chantier.', template: 'services', answers: { personnes: 4, jours: 10 } },
  { id: 's9', lang: 'fr', sector: 'negoce', description: 'Vente de ciment, fer à béton et parpaings à un chantier : un devis de marchandises avec marge.', template: 'negoce', answers: {} },
];

interface RawBordereauCase {
  id: string;
  title: string;
  lines: { n: number; kind: 'section' | 'prix'; priceNo: string | null; designation: string; unit: string | null; quantity: string | null }[];
  /** expected quantity per priced line number (null = none printed and none deducible). "forfait" lines: '1'. */
  qty: Record<number, string | null>;
  /** priced lines that belong together (the same trade); pairs inside a set must share a group, pairs across sets should not. */
  together: number[][];
}
const L = (n: number, kind: 'section' | 'prix', priceNo: string | null, designation: string, unit: string | null = null, quantity: string | null = null) => ({ n, kind, priceNo, designation, unit, quantity });
const RAW_BORDEREAU: RawBordereauCase[] = [
  {
    id: 'b1',
    title: 'Construction d’une école primaire (extrait)',
    lines: [
      L(1, 'section', null, 'LOT 1 - TERRASSEMENTS'),
      L(2, 'prix', '1.1', 'Décapage de la terre végétale sur 30 cm', 'm2', '1 250'),
      L(3, 'prix', '1.2', 'Fouilles en rigole pour semelles filantes', 'm3', '184,5'),
      L(4, 'prix', '1.3', 'Remblai en tout-venant compacté', 'm3', '96'),
      L(5, 'section', null, 'LOT 2 - GROS OEUVRE'),
      L(6, 'prix', '2.1', 'Béton de propreté dosé à 150 kg/m3', 'm3', '12'),
      L(7, 'prix', '2.2', 'Béton armé pour semelles', 'm3', '38,4'),
      L(8, 'prix', '2.3', 'Maçonnerie en agglos de 20 cm', 'm2', '620'),
      L(9, 'prix', '2.4', 'Installation de chantier', 'ens', null),
      L(10, 'section', null, 'LOT 3 - ENDUITS ET PEINTURE'),
      L(11, 'prix', '3.1', 'Enduit au mortier de ciment sur murs intérieurs', 'm2', '1 480'),
      L(12, 'prix', '3.2', 'Peinture vinylique deux couches', 'm2', '1 480'),
    ],
    qty: { 2: '1250', 3: '184.5', 4: '96', 6: '12', 7: '38.4', 8: '620', 9: null, 11: '1480', 12: '1480' },
    together: [[2, 3, 4], [6, 7, 8, 9], [11, 12]],
  },
  {
    id: 'b2',
    title: 'Aménagement d’une voirie communale (extrait)',
    lines: [
      L(1, 'prix', '1', 'Installation et repli du chantier', 'forfait', null),
      L(2, 'prix', '2', 'Terrassement en déblai', 'm3', '2 300'),
      L(3, 'prix', '3', 'Couche de fondation en grave non traitée', 'm3', '860'),
      L(4, 'prix', '4', 'Enduit superficiel bicouche', 'm2', '5 400'),
      L(5, 'prix', '5', 'Bordures de trottoir type T2', 'ml', '1 150'),
      L(6, 'prix', '6', 'Caniveaux en béton', 'ml', '640'),
      L(7, 'prix', '7', 'Panneaux de signalisation verticale', 'u', '14'),
      L(8, 'prix', '8', 'Marquage au sol', 'ml', '3 200'),
    ],
    qty: { 1: '1', 2: '2300', 3: '860', 4: '5400', 5: '1150', 6: '640', 7: '14', 8: '3200' },
    together: [[2, 3, 4], [5, 6], [7, 8]],
  },
  {
    id: 'b3',
    title: 'Fourniture et pose de menuiseries et plomberie (extrait)',
    lines: [
      L(1, 'section', null, 'A - MENUISERIE ALUMINIUM'),
      L(2, 'prix', 'A.1', 'Fenêtre coulissante aluminium 1,20 x 1,00 m', 'u', '24'),
      L(3, 'prix', 'A.2', 'Porte-fenêtre aluminium 2,10 x 1,40 m', 'u', '6'),
      L(4, 'prix', 'A.3', 'Garde-corps en aluminium', 'ml', '38'),
      L(5, 'section', null, 'B - PLOMBERIE SANITAIRE'),
      L(6, 'prix', 'B.1', 'Lavabo sur colonne', 'u', '8'),
      L(7, 'prix', 'B.2', 'WC à l’anglaise complet', 'u', '8'),
      L(8, 'prix', 'B.3', 'Alimentation en tube PER', 'ml', '210'),
      L(9, 'prix', 'B.4', 'Essais et mise en service de l’installation', 'forfait', null),
    ],
    qty: { 2: '24', 3: '6', 4: '38', 6: '8', 7: '8', 8: '210', 9: '1' },
    together: [[2, 3, 4], [6, 7, 8, 9]],
  },
];

/**
 * #414 (« Lire un bordereau » on the tender's calculation): the model gets the SECTIONS of the calculation already made from the tender,
 * one per priced line, numbered 1..k, with the lot title (if the tender has lots). Heading rows of the extract become the lot title
 * (b1, which therefore has lots: the groups are the tender's own) or are dropped (b2, b3: no lots, the model proposes the groups).
 */
export interface BordereauFact { n: number; section: string; title: string; priceNo: string | null; designation: string; unit: string | null; quantity: string | null; lot: string | null }
export interface BordereauCase {
  id: string;
  title: string;
  /** true = the calculation has lots (groups already exist): only labels (and guessed quantities) are proposed. */
  hasGroups: boolean;
  lines: BordereauFact[];
  /** per section number: the quantity a good proposal gives where the tender printed none ('1' for a forfait), null = none. A line with a
   * printed quantity must come back with NO quantity (never touched). */
  guess: Record<number, string | null>;
  /** sections of one trade (by number): same group inside a set, different groups across sets (only when !hasGroups). */
  together: number[][];
}
const sid = (id: string, n: number) => `00000000-0000-4000-8000-${id.charCodeAt(1).toString(16).padStart(2, '0')}${String(n).padStart(10, '0')}`;
export const BORDEREAU_CASES: BordereauCase[] = RAW_BORDEREAU.map((r) => {
  const hasGroups = r.id === 'b1';
  const newN = new Map<number, number>();
  let heading: string | null = null;
  let k = 0;
  const lines: BordereauFact[] = [];
  for (const l of r.lines) {
    if (l.kind === 'section') {
      heading = l.designation;
      continue;
    }
    k++;
    newN.set(l.n, k);
    lines.push({ n: k, section: sid(r.id, k), title: [hasGroups ? heading : null, l.designation].filter(Boolean).join(' · ').slice(0, 160), priceNo: l.priceNo, designation: l.designation, unit: l.unit, quantity: l.quantity, lot: hasGroups ? heading : null });
  }
  const guess: Record<number, string | null> = {};
  for (const l of r.lines) if (l.kind === 'prix' && l.quantity === null) guess[newN.get(l.n)!] = r.qty[l.n] ?? null;
  return { id: r.id, title: r.title, hasGroups, lines, guess, together: r.together.map((set) => set.map((n) => newN.get(n)!)) };
});


export interface PriceRow { ref: string | null; designation: string; unit: string; price: string; vat: string | null; cents: number | null }
export interface PricesCase { id: string; file: string; supplier: string; pages: number; rows: PriceRow[] }
const R = (ref: string | null, designation: string, unit: string, price: string, vat: string | null, cents: number | null): PriceRow => ({ ref, designation, unit, price, vat, cents });
export const PRICES_CASES: PricesCase[] = [
  {
    id: 'p1', file: 'p1-quincaillerie.pdf', supplier: 'Quincaillerie Atlas (fictive)', pages: 1,
    rows: [
      R('CIM-35', 'Ciment CPJ 35 sac de 50 kg', 'sac', '68,50', '20 %', 6850),
      R('CIM-45', 'Ciment CPA 45 sac de 50 kg', 'sac', '74,00', '20 %', 7400),
      R('FER-08', 'Fer à béton HA 8 mm barre de 12 m', 'barre', '31,20', '20 %', 3120),
      R('FER-10', 'Fer à béton HA 10 mm barre de 12 m', 'barre', '48,90', '20 %', 4890),
      R('FER-12', 'Fer à béton HA 12 mm barre de 12 m', 'barre', '70,40', '20 %', 7040),
      R('PAR-20', 'Parpaing de 20 cm', 'u', '4,60', '20 %', 460),
      R('SAB-01', 'Sable de maçonnerie', 'm3', '1 234,50', '20 %', 123450),
      R('GRA-01', 'Gravier 15/25', 'm3', '165,00', '20 %', 16500),
      R('CLO-50', 'Clous 50 mm boîte de 1 kg', 'boîte', '18,00', '20 %', 1800),
      R('TUY-32', 'Tube PVC évacuation 32 mm barre de 4 m', 'barre', '22,75', '20 %', 2275),
      R('VIS-01', 'Visserie spéciale', 'u', 'sur demande', null, null),
      R('COL-05', 'Colle carrelage sac de 25 kg', 'sac', '59,90', '20 %', 5990),
    ],
  },
  {
    id: 'p2', file: 'p2-peinture.pdf', supplier: 'Peintures du Sud (fictive)', pages: 2,
    rows: [
      R('PV-10', 'Peinture vinylique blanche seau de 25 kg', 'seau', '389,00', '20 %', 38900),
      R('PV-04', 'Peinture vinylique blanche seau de 10 kg', 'seau', '165,00', '20 %', 16500),
      R('PA-01', 'Peinture acrylique façade seau de 25 kg', 'seau', '720,00', '20 %', 72000),
      R('SO-05', 'Sous-couche universelle bidon de 5 L', 'bidon', '210,50', '20 %', 21050),
      R('EN-20', 'Enduit de lissage sac de 20 kg', 'sac', '96,00', '20 %', 9600),
      R('RO-01', 'Rouleau 18 cm', 'u', '22,00', '20 %', 2200),
      R('PI-01', 'Pinceau plat 60 mm', 'u', '14,50', '20 %', 1450),
      R('RU-01', 'Ruban de masquage 50 m', 'u', '9,90', '20 %', 990),
      R('DI-01', 'Diluant bidon de 5 L', 'bidon', '88,00', '20 %', 8800),
      R('TE-01', 'Teinte sur mesure (selon nuancier)', 'seau', 'nous consulter', null, null),
    ],
  },
  {
    id: 'p3', file: 'p3-acier.pdf', supplier: 'Aciers et Profilés Maroc (fictive)', pages: 1,
    rows: [
      R(null, 'Cornière 40 x 40 x 4 mm barre de 6 m', 'barre', '212,00', '20 %', 21200),
      R(null, 'Tube carré 40 x 40 x 2 mm barre de 6 m', 'barre', '245,00', '20 %', 24500),
      R(null, 'Tube rectangulaire 60 x 40 x 2 mm barre de 6 m', 'barre', '298,00', '20 %', 29800),
      R(null, 'IPE 200 barre de 12 m', 'barre', '2 840,00', '20 %', 284000),
      R(null, 'HEA 200 barre de 12 m', 'barre', '4 120,00', '20 %', 412000),
      R(null, 'Tôle noire 2 mm plaque 1 x 2 m', 'plaque', '318,00', '20 %', 31800),
      R(null, 'Tôle galvanisée 1 mm plaque 1 x 2 m', 'plaque', '205,00', '20 %', 20500),
      R(null, 'Fer plat 40 x 5 mm barre de 6 m', 'barre', '128,00', '20 %', 12800),
      R(null, 'Rond lisse 12 mm barre de 6 m', 'barre', '39,00', '20 %', 3900),
      R(null, 'Electrodes de soudure boîte de 5 kg', 'boîte', '115,00', '20 %', 11500),
      R(null, 'Meule à tronçonner 230 mm', 'u', '12,50', '20 %', 1250),
      R(null, 'Peinture antirouille 4 kg', 'seau', '149,00', '20 %', 14900),
      R(null, 'Boulon HM 12 x 60 (le cent)', 'cent', '185,00', '20 %', 18500),
      R(null, 'Découpe laser (prix selon plan)', 'u', 'sur devis', null, null),
    ],
  },
];
