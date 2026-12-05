// Calculateur de devis, phase 2a: MONEY golden files for the four trade templates added as data (1415 / 1416): BTP second
// œuvre, Peinture, Menuiserie bois / alu, Transport / logistique (architecture 2026-12-05 v2, D16, 8.3 test 2).
// Same rules as calc-golden.test.ts: the quantities reproduce a PUBLIC worked example; every money rate is a fixed test rate
// written here (Mosaid ships no price: the clients fill them in); every expected figure below is typed by hand and was
// re-computed with an independent decimal calculation (not the engine); the price shown before the quote equals the quote's
// HT read back from Ventes, to the centime. Money: integer centimes, quote VAT 20 %, HT company documents.
//
// Sources (consulted 2026-12-05):
//   BTP second œuvre  Castorama, « Calculer la bonne quantité de carrelage mural » (https://www.castorama.fr/idees-et-conseils/
//                     murs/carrelage-mural/calculer-la-bonne-quantite-de-carrelage-mural): mur 4 m x 2,25 m = 9 m², porte 2 m x
//                     0,90 m retirée -> 7,20 m²; marge de 8 à 10 % (10 % retenu). Parexlanko, fiche « Colle carrelage sol et mur
//                     intérieur » (Castorama 442569): peigne 6 mm = 3,5 kg/m²; sacs de 25 kg. Siniat, fiche « Plafond PRÉGYMÉTAL sur
//                     fourrures S47 - 2 BA13 - REI30 » (02/09/2026): entraxe ossature 500 mm, entraxe suspentes 1150 mm, 2 BA13
//                     (the 20 m² of ceiling is a test value; the quantities per m² follow from the published spacings).
//   Peinture          Habitatpresto, « Avec 1 litre de peinture, combien de mètres carrés peut-on couvrir ? », 06/01/2025: mur de
//                     25 m², peinture à 10 m²/L, deux couches: 25 x 2 / 10 = 5 litres; pot de 5 litres; marge de 10 % (aussi
//                     Castorama, « Comment calculer un besoin en peinture ? »). 25 m² = 10 m de périmètre x 2,5 m.
//   Menuiserie        Studyraid, « Calcul du débit des profilés pour le dormant et l'ouvrant » (mise à jour 15/07/2026): baie 900 x
//                     2100 mm; dormant 2 x (L + H) = 6 000 mm; ouvrant avec 8 mm de jeu (892 x 2092) = 5 968 mm; total 11 968 mm,
//                     + 5 % de marge, barres de 6 m -> 3 barres (18 m).
//   Transport         travail-industrie.com, « Coût de revient, prix et seuil de rentabilité en transport », chapitre 4.2
//                     (exemple fictif publié): 600 km en 2 jours, 48 € de péages; carburant 0,36 €/km, pneumatiques 0,04 €/km,
//                     entretien 0,06 €/km (= 0,46 €/km x 600 = 276 €); charges fixes 73 000 € / 230 jours = 317,39 € par jour
//                     (amortissement 21 000, assurance 4 800 + taxes 2 200, conducteur 45 000); total du voyage 958,78 €.
//                     The test splits the 317,39 € per day into three rates that add up to it: amortissement 91,30, conducteur
//                     195,65, assurance et taxes 30,44 (7 000 / 230 = 30,43 rounded up so that the three give 317,39).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalcEstimate } from '@erp/contract';
import { seedCompany, seedPartners, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';
import { mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let G: SeededCompany;
let customer = '';
let c: CalcClient;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
let k = '';

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig() });
  G = await seedCompany(t, 'Golden P2A SARL');
  ({ customer } = await seedPartners(t, G));
  await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [G.companyId]));
  k = `${G.companyId}.owner`;
  contexts.set(k, { userId: G.userIds.owner, companyId: G.companyId, deviceId: G.deviceId, isShop: false });
  c = makeCalcClient(app);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

const rate = (key: string, kind: string, unit: string, amountCentimes: number) =>
  c.data('calc_rates.save', k, { key, kind, labelFr: key, labelAr: key, unit, amountCentimes });
const byLabel = (e: CalcEstimate, label: string) => {
  const l = e.lines.find((x) => x.label === label);
  if (!l) throw new Error(`no line ${label}`);
  return l;
};
interface Preview { htCentimes: number; vatCentimes: number; ttcCentimes: number; exact: boolean; costCentimes: number; basePriceCentimes: number; blockers: string[];
  lines: { description: string; qty: string; listUnitPriceCentimes: number; htCentimes: number }[] }
interface QuoteRow { ht: string; vat: string; ttc: string; est: string; margin: number }
const quoteRow = async (id: string) =>
  (await t.asAdmin((q) => q<QuoteRow>('SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc, estimate_cost_centimes::text AS est, margin_bp AS margin FROM quotes WHERE id = $1', [id])))[0]!;
/** Preview, make the quote, and check the quote read back equals the preview. */
async function quoteAndCheck(id: string): Promise<{ p: Preview; q: QuoteRow }> {
  const p = await c.data<Preview>('calc.quote_preview', k, { id });
  expect(p.blockers).toEqual([]);
  expect(p.exact).toBe(true);
  const e = await c.get(k, id);
  const quoteId = (await c.data<{ quoteId: string }>('calc.to_quote', k, { clientEventId: randomUUID(), id, revision: e.revision, confirmLowMargin: false })).quoteId;
  const q = await quoteRow(quoteId);
  expect([Number(q.ht), Number(q.vat), Number(q.ttc)]).toEqual([p.htCentimes, p.vatCentimes, p.ttcCentimes]);
  return { p, q };
}

describe('golden files, phase 2a templates (public sources, to the centime)', () => {
  it('BTP second œuvre: Castorama 7,20 m² of tiles (+10 %), Parexlanko 3,5 kg/m² in 25 kg sacks, Siniat S47 spacings; mark-up 25 %', async () => {
    await rate('carreaux_m2', 'material', 'm²', 15000);
    await rate('colle_kg', 'material', 'kg', 300);
    await rate('joint_kg', 'material', 'kg', 2000);
    await rate('pose_carrelage_m2', 'labour', 'm²', 6000);
    await rate('plaque_ba13_u', 'material', 'u', 4500);
    await rate('fourrure_ml', 'material', 'ml', 1200);
    await rate('suspente_u', 'material', 'u', 300);
    await rate('pose_faux_plafond_m2', 'labour', 'm²', 8000);
    const id = await c.create(k, { templateKey: 'btp_second_oeuvre', customerId: customer, title: 'Appartement' });
    let e = await c.get(k, id);
    // the library rows come from the shipped tables
    expect(byLabel(e, 'Colle (sacs de 25 kg)').refValues.kg_m2).toBe('3.5');
    expect(byLabel(e, 'Fourrures').refValues).toMatchObject({ entraxe_fourrures_m: '0.5', entraxe_suspentes_m: '1.15' });
    // nothing asked yet: every line is inactive, no cost is missing
    expect(e.lines.filter((l) => l.kind !== 'percent').every((l) => l.state === 'inactive')).toBe(true);
    await c.save(k, e, {
      variables: [{ key: 'surface_carrelage', value: '7.2' }, { key: 'surface_faux_plafond', value: '20' }],
      lines: {
        upsert: [
          { ...lineToPatch(byLabel(e, 'Joint')), qtyTyped: '3' },
          { ...lineToPatch(byLabel(e, 'Plaques de plâtre BA13')), inputs: { couches: '2', surface_plaque: '3' } },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [{ lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 0 }]);
    e = await c.get(k, id);
    await c.price(k, e, { pricingMode: 'markup', rateBp: 2500 });
    e = await c.get(k, id);
    // carrelage: 7,2 m² net, +10 % = 7,92 m²; colle 7,2 x 3,5 = 25,2 kg -> 2 sacs = 50 kg
    expect(byLabel(e, 'Carreaux')).toMatchObject({ qtyNet: '7.200', qty: '7.920', costCentimes: 118800, priceCentimes: 148500 });
    expect(byLabel(e, 'Colle (sacs de 25 kg)')).toMatchObject({ qtyNet: '25.200', qty: '50.000', costCentimes: 15000, priceCentimes: 18750 });
    expect(byLabel(e, 'Joint')).toMatchObject({ qty: '3.000', costCentimes: 6000, priceCentimes: 7500 });
    expect(byLabel(e, 'Plinthes')).toMatchObject({ state: 'inactive', costCentimes: 0 });
    expect(byLabel(e, 'Pose du carrelage')).toMatchObject({ qty: '7.200', costCentimes: 43200, priceCentimes: 54000 });
    // faux plafond 20 m², 2 BA13 of 3 m²: 13,333 -> 14 plates; fourrures 20 / 0,5 = 40 ml; suspentes 20 / (0,5 x 1,15) = 34,783 -> 35
    expect(byLabel(e, 'Plaques de plâtre BA13')).toMatchObject({ qtyNet: '13.333', qty: '14.000', costCentimes: 63000, priceCentimes: 78750 });
    expect(byLabel(e, 'Fourrures')).toMatchObject({ qty: '40.000', costCentimes: 48000, priceCentimes: 60000 });
    expect(byLabel(e, 'Suspentes')).toMatchObject({ qtyNet: '34.783', qty: '35.000', costCentimes: 10500, priceCentimes: 13125 });
    expect(byLabel(e, 'Pose du faux plafond')).toMatchObject({ qty: '20.000', costCentimes: 160000, priceCentimes: 200000 });
    expect(e.sections.map((s) => [s.title, s.costCentimes, s.priceCentimes])).toEqual([
      ['Carrelage', 183000, 228750],
      ['Plâtrerie et enduit', 0, 0],
      ['Faux plafond', 281500, 351875],
      ['Électricité (par point)', 0, 0],
      ['Plomberie (par point)', 0, 0],
      ['Frais', 0, 0],
    ]);
    expect([e.costCentimes, e.priceCentimes]).toEqual([464500, 580625]);
    // one quote line per trade at a price per m²: 228 750 / 7,2 = 317,71 -> 7,2 x 317,71 = 2 287,51; 351 875 / 20 = 175,94 -> 3 518,80
    const { p, q } = await quoteAndCheck(id);
    expect(p.lines.map((l) => [l.description, l.qty, l.listUnitPriceCentimes, l.htCentimes])).toEqual([
      ['Carrelage (m²)', '7.200', 31771, 228751],
      ['Faux plafond (m²)', '20.000', 17594, 351880],
    ]);
    expect([p.basePriceCentimes, p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([580625, 580631, 116126, 696757]);
    expect(q).toMatchObject({ est: '464500', margin: 2000 });
  });

  it('Peinture: Habitatpresto 25 m² x 2 couches / 10 m²/L = 5 L, +10 %, pots de 5 L -> 10 L; margin 20 %, price 116,00 DH/m²', async () => {
    await rate('preparation_m2', 'labour', 'm²', 1500);
    await rate('peinture_l', 'material', 'L', 9000);
    await rate('application_m2', 'labour', 'm²', 2000);
    const id = await c.create(k, { templateKey: 'peinture', customerId: customer, title: 'Salon' });
    let e = await c.get(k, id);
    expect(byLabel(e, 'Peinture de finition (pots de 5 L)').refValues.rendement_m2_l).toBe('10');
    await c.save(k, e, { variables: [{ key: 'perimetre', value: '10' }] });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Petites fournitures (% de la peinture)').id, percentBp: 500 },
      { lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 0 },
    ]);
    e = await c.get(k, id);
    await c.price(k, e, { rateBp: 2000 });
    e = await c.get(k, id);
    expect(byLabel(e, 'Préparation (surface à peindre)')).toMatchObject({ qtyNet: '25.000', costCentimes: 37500, priceCentimes: 46875 });
    expect(byLabel(e, 'Sous-couche')).toMatchObject({ state: 'inactive', costCentimes: 0 });
    expect(byLabel(e, 'Peinture de finition (pots de 5 L)')).toMatchObject({ qtyNet: '5.000', qty: '10.000', costCentimes: 90000, priceCentimes: 112500 });
    expect(byLabel(e, 'Petites fournitures (% de la peinture)')).toMatchObject({ costCentimes: 4500, priceCentimes: 5625 });
    expect(byLabel(e, 'Application (m² par couche)')).toMatchObject({ qty: '50.000', costCentimes: 100000, priceCentimes: 125000 });
    expect(byLabel(e, 'Échafaudage (jours)')).toMatchObject({ state: 'inactive', costMissing: false });
    expect([e.costCentimes, e.priceCentimes]).toEqual([232000, 290000]);
    const { p, q } = await quoteAndCheck(id);
    expect(p.lines).toEqual([expect.objectContaining({ description: 'Travaux de peinture, fourniture et pose (m²)', qty: '25.000', listUnitPriceCentimes: 11600, htCentimes: 290000 })]);
    expect([p.basePriceCentimes, p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([290000, 290000, 58000, 348000]);
    expect(q).toMatchObject({ est: '232000', margin: 2000 });
  });

  it('Menuiserie: Studyraid baie 900 x 2100 mm -> 11,968 m of profiles, +5 %, bars of 6 m -> 3 bars (18 m); margin 25 %', async () => {
    await rate('profile_ml', 'material', 'ml', 4000);
    await rate('vitrage_m2', 'material', 'm²', 25000);
    await rate('quincaillerie_u', 'material', 'u', 18000);
    await rate('pose_h', 'labour', 'h', 7000);
    const id = await c.create(k, { templateKey: 'menuiserie', customerId: customer, title: 'Fenêtre alu' });
    let e = await c.get(k, id);
    await c.save(k, e, {
      variables: [{ key: 'largeur', value: '0.9' }, { key: 'hauteur', value: '2.1' }],
      lines: { upsert: [{ ...lineToPatch(byLabel(e, 'Pose (heures)')), inputs: { heures_pose: '3' } }], remove: [] },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Joints et accessoires (% de la matière)').id, percentBp: 300 },
      { lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 0 },
    ]);
    e = await c.get(k, id);
    await c.price(k, e, { rateBp: 2500 });
    e = await c.get(k, id);
    // dormant 6,000 + ouvrant 5,968 = 11,968 m net; x 1,05 = 12,5664; step 6 -> 18 m
    expect(byLabel(e, 'Profilés dormant et ouvrant (barres de 6 m)')).toMatchObject({ qtyNet: '11.968', qty: '18.000', costCentimes: 72000, priceCentimes: 96000 });
    // vitrage 0,892 x 2,092 = 1,866064 -> 1,866 m²
    expect(byLabel(e, "Vitrage (surface de l'ouvrant)")).toMatchObject({ qty: '1.866', costCentimes: 46650, priceCentimes: 62200 });
    expect(byLabel(e, 'Quincaillerie')).toMatchObject({ qty: '1.000', costCentimes: 18000, priceCentimes: 24000 });
    // 3 % of 136 650 = 4 099,5 -> 4 100 (half away from zero)
    expect(byLabel(e, 'Joints et accessoires (% de la matière)')).toMatchObject({ costCentimes: 4100, priceCentimes: 5467 });
    expect(byLabel(e, 'Pose (heures)')).toMatchObject({ qty: '3.000', costCentimes: 21000, priceCentimes: 28000 });
    expect(byLabel(e, 'Livraison')).toMatchObject({ state: 'inactive', costMissing: false });
    expect([e.costCentimes, e.priceCentimes]).toEqual([161750, 215667]);
    const { p, q } = await quoteAndCheck(id);
    expect(p.lines).toEqual([expect.objectContaining({ qty: '1.000', listUnitPriceCentimes: 215667, htCentimes: 215667 })]);
    expect([p.basePriceCentimes, p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([215667, 215667, 43133, 258800]);
    expect(q).toMatchObject({ est: '161750', margin: 2500 });
  });

  it('Transport: travail-industrie.com 600 km en 2 jours = 276 + 634,78 + 48 = 958,78 EUR; margin 20 %, price per km rounded to 2,00', async () => {
    await rate('gazole_l', 'transport', 'L', 120);
    await rate('pneus_km', 'transport', 'km', 4);
    await rate('entretien_km', 'transport', 'km', 6);
    await rate('amortissement_j', 'machine', 'j', 9130);
    await rate('chauffeur_j', 'labour', 'j', 19565);
    await rate('assurance_taxes_j', 'other', 'j', 3044);
    const id = await c.create(k, { templateKey: 'transport_logistique', customerId: customer, title: 'Voyage' });
    let e = await c.get(k, id);
    // 300 km aller + 100 % de retour à vide = 600 km; 30 L/100 km x 1,20 per L = 0,36 per km (the source's carburant)
    await c.save(k, e, {
      variables: [{ key: 'km', value: '300' }, { key: 'conso', value: '30' }, { key: 'jours', value: '2' }],
      lines: { upsert: [{ ...lineToPatch(byLabel(e, 'Péages')), qtyTyped: '1' }], remove: [] },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Péages').id, unitCostCentimes: 4800 },
      { lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 0 },
    ]);
    e = await c.get(k, id);
    await c.price(k, e, { rateBp: 2000 });
    e = await c.get(k, id);
    expect(byLabel(e, 'Carburant')).toMatchObject({ qty: '180.000', costCentimes: 21600, priceCentimes: 27000 });
    expect(byLabel(e, 'Pneumatiques')).toMatchObject({ qty: '600.000', costCentimes: 2400, priceCentimes: 3000 });
    expect(byLabel(e, 'Entretien et réparations')).toMatchObject({ qty: '600.000', costCentimes: 3600, priceCentimes: 4500 });
    expect(byLabel(e, 'Péages')).toMatchObject({ qty: '1.000', costCentimes: 4800, priceCentimes: 6000 });
    expect(byLabel(e, "Amortissement du véhicule")).toMatchObject({ qty: '2.000', costCentimes: 18260, priceCentimes: 22825 });
    expect(byLabel(e, 'Chauffeur')).toMatchObject({ qty: '2.000', costCentimes: 39130, priceCentimes: 48913 });
    expect(byLabel(e, 'Assurance et taxes')).toMatchObject({ qty: '2.000', costCentimes: 6088, priceCentimes: 7610 });
    // the source: distance 276,00 + immobilisation 2 x 317,39 = 634,78 + péages 48,00 = 958,78
    expect(e.sections.map((s) => [s.title, s.costCentimes])).toEqual([['Roulage (au kilomètre)', 32400], ['Véhicule et chauffeur (par jour)', 63478], ['Frais', 0]]);
    expect([e.costCentimes, e.priceCentimes]).toEqual([95878, 119848]);
    // one line in km: 1 198,48 / 600 km = 1,9975 -> 2,00 per km -> 1 200,00 obtained (asked 1 198,48)
    const { p, q } = await quoteAndCheck(id);
    expect(p.lines).toEqual([expect.objectContaining({ description: 'Transport (km)', qty: '600.000', listUnitPriceCentimes: 200, htCentimes: 120000 })]);
    expect([p.basePriceCentimes, p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([119848, 120000, 24000, 144000]);
    expect(q).toMatchObject({ est: '95878', margin: 2010 });
  });
});
