// Calculateur de devis — MONEY golden files, one per starter template (architecture 2026-12-05 v2, D16, 8.3 test 2).
// Each case reproduces a PUBLIC worked example: the quantities (and, where the source gives them, the amounts) match the
// source; the money rates are fixed test rates written here (Mosaid ships no price: the clients fill them in). Every expected figure below is
// typed by hand (second-checked with an independent decimal calculation, not the engine); the price shown before the
// quote must equal the quote's HT read back from Ventes, to the centime.
//
// Sources (consulted 2026-12-05):
//   BTP gros œuvre  CEMEX France, fiche technique « Mélange à béton », https://www.cemex.fr/fiches-techniques/melange-beton :
//                   « Pour la confection d'1m3 de béton … : 2 tonnes de mélange à béton, 350 kg de ciment, 170 l d'eau ».
//   Charpente       EN 10365:2017 masses and paint surfaces (ArcelorMittal / EN tables): IPE 200 = 22,4 kg/m, 0,768 m²/m;
//                   HEA 200 = 42,3 kg/m, 1,136 m²/m. Our table computes them from the dimensions (calc-libraries test).
//   Négoce          Business News (Tunis), « Comment sont calculés les droits de douane en Tunisie ? », 10 avril 2025
//                   (https://businessnews.com.tn/?p=1358716): lot 10 000, assurance 500, transport 500 -> valeur en douane
//                   11 000; droit de douane 20 % = 2 200; droit de consommation 10 % = 1 100; base TVA 14 300.
//   Atelier         HubSpot France, S. Dahmani, « Coût de production : définition et calcul (+ exemples) », mis à jour le
//                   31 octobre 2024 (https://blog.hubspot.fr/sales/cout-de-production), exemple industriel: 600 unités de
//                   matières à 62,50 = 37 500; 1 400 h d'usinage à 65 = 91 000; charges indirectes usinage 74 765;
//                   coût des 300 produits intermédiaires 203 265 = 677,55 l'unité.
//   Calcul libre    same HubSpot example, finition: 300 intermédiaires à 677,55 + 850 h de finition à 80 = 68 000 +
//                   charges indirectes 42 585 = 313 850 (1 046,17 l'unité).
//   Services        L-Expert-comptable.com, « TJM Consultant indépendant : comment calculer son tarif journalier moyen ? »
//                   (mis à jour le 26 octobre 2026, https://l-expert-comptable.com/a/6644-…): salaire net 3 000, charges
//                   sociales 80 % -> 5 400, mutuelle 80, RC pro 40, divers 200 -> 5 720 pour 15 jours (la source arrondit
//                   le TJM à 382; 5 720 / 15 = 381,33).
// Money: integer centimes. Quote VAT 20 %. The golden company documents are HT.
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
  G = await seedCompany(t, 'Golden SARL');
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
const section = (e: CalcEstimate, title: string) => e.sections.find((s) => s.title === title)!;
interface Preview { htCentimes: number; vatCentimes: number; ttcCentimes: number; exact: boolean; costCentimes: number; basePriceCentimes: number; blockers: string[];
  lines: { description: string; qty: string; listUnitPriceCentimes: number; htCentimes: number }[] }
interface QuoteRow { ht: string; vat: string; ttc: string; est: string; margin: number }
const quoteRow = async (id: string) =>
  (await t.asAdmin((q) => q<QuoteRow>('SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc, estimate_cost_centimes::text AS est, margin_bp AS margin FROM quotes WHERE id = $1', [id])))[0]!;
/** Preview, make the quote, and check the quote read back equals the preview. */
async function quoteAndCheck(id: string, confirmLowMargin = false): Promise<{ p: Preview; q: QuoteRow }> {
  const p = await c.data<Preview>('calc.quote_preview', k, { id });
  expect(p.blockers).toEqual([]);
  expect(p.exact).toBe(true);
  const e = await c.get(k, id);
  const quoteId = (await c.data<{ quoteId: string }>('calc.to_quote', k, { clientEventId: randomUUID(), id, revision: e.revision, confirmLowMargin })).quoteId;
  const q = await quoteRow(quoteId);
  expect([Number(q.ht), Number(q.vat), Number(q.ttc)]).toEqual([p.htCentimes, p.vatCentimes, p.ttcCentimes]);
  return { p, q };
}

describe('golden files (public sources, to the centime)', () => {
  it('Charpente métallique: EN 10365 masses -> 960,6 kg; cost 31 111,37; 20 % margin; one line in kg (achievable price) or exact forfait', async () => {
    await rate('acier_kg', 'material', 'kg', 1400);
    await rate('soudeur_h', 'labour', 'h', 8000);
    await rate('galva_kg', 'subcontract', 'kg', 450);
    await rate('peinture_m2', 'subcontract', 'm²', 3500);
    await rate('camion_voyage', 'transport', 'voyage', 150000);
    await rate('monteur_h', 'labour', 'h', 7000);
    await rate('grue_j', 'machine', 'j', 250000);
    const id = await c.create(k, { templateKey: 'charpente_metallique', customerId: customer, title: 'Hangar' });
    let e = await c.get(k, id);
    const hea = (await c.data<{ id: string; code: string; values: Record<string, string> }[]>('calc_libraries.rows', k, { key: 'steel_profiles', family: 'HEA' })).find((r) => r.code === 'HEA 200')!;
    expect(hea.values.kg_m).toBe('42.3');
    const profil = byLabel(e, 'Profilé');
    expect(profil.refValues.kg_m).toBe('22.4');
    expect(profil.rateKey).toBe('acier_kg');
    await c.save(k, e, {
      lines: {
        upsert: [
          { ...lineToPatch(profil), inputs: { longueur: '6', nombre: '4' } },
          { ...lineToPatch(profil), id: randomUUID(), position: 2, label: 'Profilé HEA 200', libraryRowId: hea.id, inputs: { longueur: '5', nombre: '2' } },
          { ...lineToPatch(byLabel(e, 'Tôle')), position: 3 },
          { ...lineToPatch(byLabel(e, "Boulonnerie (% de l'acier)")), position: 4 },
          { ...lineToPatch(byLabel(e, 'Atelier (heures par tonne)')), inputs: { heures_par_tonne: '20' } },
          { ...lineToPatch(byLabel(e, 'Peinture (surface à peindre)')), qtyTyped: '29.792' },
          { ...lineToPatch(byLabel(e, 'Transport')), qtyTyped: '1' },
          { ...lineToPatch(byLabel(e, 'Montage')), inputs: { jours: '2', equipe: '3' } },
          { ...lineToPatch(byLabel(e, 'Grue')), qtyTyped: '1' },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, "Boulonnerie (% de l'acier)").id, percentBp: 300 },
      { lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 800 },
    ]);
    e = await c.get(k, id);
    await c.price(k, e, { rateBp: 2000 });
    e = await c.get(k, id);
    // quantities (EN 10365): 6 x 22,4 x 4 = 537,6 kg net, +5 % = 564,48; 5 x 42,3 x 2 = 423 kg net, 444,15 gross
    expect(byLabel(e, 'Profilé')).toMatchObject({ qtyNet: '537.600', qty: '564.480', costCentimes: 790272, priceCentimes: 987840 });
    expect(byLabel(e, 'Profilé HEA 200')).toMatchObject({ qtyNet: '423.000', qty: '444.150', costCentimes: 621810, priceCentimes: 777263 });
    expect(byLabel(e, 'Tôle')).toMatchObject({ state: 'inactive', costCentimes: 0 });
    expect(byLabel(e, "Boulonnerie (% de l'acier)")).toMatchObject({ costCentimes: 42362, priceCentimes: 52953 });
    expect(e.published).toEqual({ poids_total: '960.6' });
    expect(byLabel(e, 'Atelier (heures par tonne)')).toMatchObject({ qty: '19.212', costCentimes: 153696, priceCentimes: 192120 });
    expect(byLabel(e, 'Galvanisation')).toMatchObject({ qty: '960.600', costCentimes: 432270, priceCentimes: 540338 });
    expect(byLabel(e, 'Peinture (surface à peindre)')).toMatchObject({ costCentimes: 104272, priceCentimes: 130340 });
    expect(byLabel(e, 'Montage')).toMatchObject({ qty: '48.000', costCentimes: 336000, priceCentimes: 420000 });
    expect(byLabel(e, 'Frais généraux (%)')).toMatchObject({ costCentimes: 230455, priceCentimes: 288069 });
    expect(e.sections.map((s) => [s.title, s.costCentimes, s.priceCentimes])).toEqual([
      ['Acier', 1454444, 1818056],
      ['Atelier et traitement', 690238, 862798],
      ['Transport et montage', 966455, 1208069],
    ]);
    expect([e.costCentimes, e.priceCentimes]).toEqual([3111137, 3888923]);
    // one customer line, 960,6 kg at 40,48 DH/kg: 3 888 509 obtained (asked 3 888 923; the per-kg price is rounded)
    const { p, q } = await quoteAndCheck(id);
    expect(p.lines).toEqual([expect.objectContaining({ description: 'Charpente métallique, fourniture et pose (kg)', qty: '960.600', listUnitPriceCentimes: 4048, htCentimes: 3888509 })]);
    expect([p.basePriceCentimes, p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([3888923, 3888509, 777702, 4666211]);
    expect(q).toMatchObject({ est: '3111137', margin: 1999 });
    // « Prix exact en forfait » on a new version: quantity 1, exact
    const v2 = (await c.data<{ id: string }>('calc.revise', k, { clientEventId: randomUUID(), id })).id;
    const e2 = await c.get(k, v2);
    await c.price(k, e2, { customerQtyFrom: null, customerUnit: 'forfait' });
    const p2 = await c.data<Preview>('calc.quote_preview', k, { id: v2 });
    expect([p2.lines[0]!.qty, p2.htCentimes]).toEqual(['1.000', 3888923]);
  });

  it('BTP gros œuvre: CEMEX 350 kg ciment + 2 t mélange + 170 L eau per m³; per-unit sections; mark-up 25 %', async () => {
    await rate('ciment_t', 'material', 't', 120000);
    await rate('granulats_t', 'material', 't', 15000);
    await rate('eau_m3', 'material', 'm³', 1000);
    await rate('acier_ha_t', 'material', 't', 900000);
    await rate('coffrage_m2', 'subcontract', 'm²', 6000);
    await rate('macon_h', 'labour', 'h', 3000);
    await rate('manoeuvre_h', 'labour', 'h', 2000);
    await rate('betonniere_j', 'machine', 'j', 20000);
    await rate('agglo_u', 'material', 'u', 450);
    const id = await c.create(k, { templateKey: 'btp_gros_oeuvre', customerId: customer, title: 'Villa' });
    let e = await c.get(k, id);
    const ba = section(e, 'Béton armé dosé à 350 kg/m³ pour semelles');
    const ag = section(e, 'Maçonnerie en agglos de 20 cm');
    const inBa = (label: string) => e.lines.find((l) => l.sectionId === ba.id && l.label === label)!;
    const inAg = (label: string) => e.lines.find((l) => l.sectionId === ag.id && l.label === label)!;
    expect([inBa('Ciment').qty, inBa('Mélange à béton (granulats)').qty, inBa('Eau').qty]).toEqual(['350.000', '2.000', '0.170']);
    const sec = (s: typeof ba, qty: string) => ({ id: s.id, groupId: s.groupId, position: s.position, title: s.title, mode: s.mode, priceNo: s.priceNo, unit: s.unit, qty });
    await c.save(k, e, {
      sections: { upsert: [sec(ba, '12'), sec(ag, '50')], remove: [] },
      lines: {
        upsert: [
          { ...lineToPatch(inBa('Acier HA (kg par m³)')), qtyTyped: '80' },
          { ...lineToPatch(inBa('Coffrage (m² par m³)')), qtyTyped: '2' },
          { ...lineToPatch(inBa('Maçon')), qtyTyped: '4' },
          { ...lineToPatch(inBa('Manœuvre')), qtyTyped: '6' },
          { ...lineToPatch(inBa('Bétonnière')), qtyTyped: '0.1' },
          { ...lineToPatch(inAg('Ciment du mortier')), qtyTyped: '15' },
          { ...lineToPatch(inAg('Maçon')), qtyTyped: '0.8' },
          { ...lineToPatch(inAg('Manœuvre')), qtyTyped: '0.8' },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.price(k, e, { pricingMode: 'markup', rateBp: 2500 });
    e = await c.get(k, id);
    expect(inBa('Ciment')).toBeTruthy();
    const ce = await c.get(k, id);
    const secs = ce.sections.map((s) => [s.priceNo, s.qty, s.unitCostCentimes, s.costCentimes, s.unitPriceCentimes, s.priceCentimes]);
    expect(secs).toEqual([
      ['1.1', '12.000', 185770, 2229240, 232213, 2786556],
      ['2.1', '50.000', 10525, 526250, 13156, 657800],
    ]);
    expect([ce.costCentimes, ce.priceCentimes]).toEqual([2755490, 3444356]);
    // sous-détail of 1.1 for ONE m³: 42 000 + 30 000 + 170 + 75 600 (84 kg) + 12 000 + 12 000 + 12 000 + 2 000
    expect(ce.lines.filter((l) => l.sectionId === ba.id).map((l) => l.costCentimes)).toEqual([42000, 30000, 170, 75600, 12000, 12000, 12000, 2000]);
    const { p } = await quoteAndCheck(id);
    expect(p.lines.map((l) => [l.description, l.qty, l.listUnitPriceCentimes, l.htCentimes])).toEqual([
      ['1.1 Béton armé dosé à 350 kg/m³ pour semelles (m³)', '12.000', 232213, 2786556],
      ['2.1 Maçonnerie en agglos de 20 cm (m²)', '50.000', 13156, 657800],
    ]);
    expect([p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([3444356, 688871, 4133227]);
  });

  it('Négoce: valeur en douane 11 000 + consommation 1 100 + douane 2 200 = 14 300 (the source VAT base); 25 % margin', async () => {
    const id = await c.create(k, { templateKey: 'negoce', customerId: customer, title: 'Lot de téléviseurs' });
    let e = await c.get(k, id);
    await c.save(k, e, { lines: { upsert: [{ ...lineToPatch(byLabel(e, 'Article')), label: 'Téléviseurs (lot)' }], remove: [] } });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Téléviseurs (lot)').id, unitCostCentimes: 1000000 },
      { lineId: byLabel(e, 'Assurance').id, unitCostCentimes: 50000 },
      { lineId: byLabel(e, 'Transport').id, unitCostCentimes: 50000 },
      { lineId: byLabel(e, 'Droit de consommation (%)').id, percentBp: 1000 },
      { lineId: byLabel(e, 'Droit de douane (%)').id, percentBp: 2000 },
    ]);
    e = await c.get(k, id);
    await c.price(k, e, { rateBp: 2500 });
    e = await c.get(k, id);
    expect(byLabel(e, 'Droit de consommation (%)').costCentimes).toBe(110000);
    expect(byLabel(e, 'Droit de douane (%)').costCentimes).toBe(220000);
    expect(byLabel(e, 'Transit et manutention')).toMatchObject({ state: 'inactive', costMissing: false });
    expect([e.costCentimes, e.priceCentimes]).toEqual([1430000, 1906667]);
    const { p, q } = await quoteAndCheck(id);
    expect(p.lines).toEqual([expect.objectContaining({ description: 'Téléviseurs (lot) (u)', qty: '1.000', htCentimes: 1906667 })]);
    expect([p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([1906667, 381333, 2288000]);
    expect(q).toMatchObject({ est: '1430000', margin: 2500 });
  });

  it('Atelier / fabrication: 600 u x 62,50 + 1 400 h x 65 + 74 765 = 203 265,00 for 300 pieces (677,55 each); sold at cost (owner confirms)', async () => {
    await rate('matiere_u', 'material', 'u', 6250);
    await rate('usinage_h', 'labour', 'h', 6500);
    const id = await c.create(k, { templateKey: 'atelier_fabrication', customerId: customer, title: 'Produits intermédiaires' });
    let e = await c.get(k, id);
    await c.save(k, e, {
      variables: [{ key: 'quantite', value: '300' }],
      lines: {
        upsert: [
          { ...lineToPatch(byLabel(e, 'Matière première')), inputs: { par_piece: '2' } },
          { ...lineToPatch(byLabel(e, 'Usinage')), qtyFormula: null, qtyTyped: '1400', inputs: {} },
          { ...lineToPatch(byLabel(e, 'Finition')), qtyFormula: null, qtyTyped: '0', inputs: {} },
          { ...lineToPatch(byLabel(e, "Charges indirectes de l'usinage")), qtyTyped: '1' },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, "Charges indirectes de l'usinage").id, unitCostCentimes: 7476500 },
      { lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 0 },
    ]);
    e = await c.get(k, id);
    expect(byLabel(e, 'Matière première')).toMatchObject({ qty: '600.000', costCentimes: 3750000 });
    expect(byLabel(e, 'Usinage')).toMatchObject({ qty: '1400.000', costCentimes: 9100000 });
    expect(e.costCentimes).toBe(20326500);
    const { p, q } = await quoteAndCheck(id, true);
    expect(p.lines).toEqual([expect.objectContaining({ description: 'Fabrication (pièce)', qty: '300.000', listUnitPriceCentimes: 67755, htCentimes: 20326500 })]);
    expect([p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([20326500, 4065300, 24391800]);
    expect(q).toMatchObject({ est: '20326500', margin: 0 });
  });

  it('Calcul libre: 300 x 677,55 + 850 h x 80 + 42 585 = 313 850,00; remise 10 % on free-text lines (one rounding per line)', async () => {
    const id = await c.create(k, { templateKey: 'libre', customerId: customer, title: 'Produits finis' });
    let e = await c.get(k, id);
    const [l1, l2] = e.lines;
    await c.save(k, e, {
      lines: {
        upsert: [
          { ...lineToPatch(l1!), label: 'Produits intermédiaires', unit: 'u', qtyTyped: '300' },
          { ...lineToPatch(l2!), label: 'Main-d’œuvre finition', unit: 'h', qtyTyped: '850' },
          { ...lineToPatch(l1!), id: randomUUID(), position: 3, kind: 'other', costCategory: 'overhead', label: 'Charges indirectes de finition', unit: 'forfait', qtyTyped: '1' },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Produits intermédiaires').id, unitCostCentimes: 67755 },
      { lineId: byLabel(e, 'Main-d’œuvre finition').id, unitCostCentimes: 8000 },
      { lineId: byLabel(e, 'Charges indirectes de finition').id, unitCostCentimes: 4258500 },
    ]);
    e = await c.get(k, id);
    expect(e.costCentimes).toBe(31385000);
    await c.price(k, e, { pricingMode: 'markup', rateBp: 0, discountBp: 1000 });
    const { p, q } = await quoteAndCheck(id, true);
    expect(p.lines.map((l) => [l.qty, l.listUnitPriceCentimes, l.htCentimes])).toEqual([['300.000', 67755, 18293850], ['850.000', 8000, 6120000], ['1.000', 4258500, 3832650]]);
    expect([p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([28246500, 5649300, 33895800]);
    // sold under cost: header margin 0 (the real margin is negative, shown by the screen)
    expect(q).toMatchObject({ est: '31385000', margin: 0 });
  });

  it('Services: 15 j x 200 + 80 % charges + 320 divers = 5 720,00 (the source); target 6 500,00 -> 6 499,95 obtained over 15 days', async () => {
    await rate('intervenant_j', 'labour', 'j', 20000);
    const id = await c.create(k, { templateKey: 'services', customerId: customer, title: 'Mission de conseil' });
    let e = await c.get(k, id);
    await c.save(k, e, {
      variables: [{ key: 'jours', value: '15' }, { key: 'personnes', value: '1' }],
      lines: { upsert: [{ ...lineToPatch(byLabel(e, 'Assurances et frais divers')), qtyTyped: '1' }], remove: [] },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Charges sociales (%)').id, percentBp: 8000 },
      { lineId: byLabel(e, 'Assurances et frais divers').id, unitCostCentimes: 32000 },
      { lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 0 },
    ]);
    e = await c.get(k, id);
    expect(byLabel(e, 'Intervenants')).toMatchObject({ qty: '15.000', costCentimes: 300000 });
    expect(byLabel(e, 'Charges sociales (%)').costCentimes).toBe(240000);
    expect(e.costCentimes).toBe(572000);
    await c.price(k, e, { targetHtCentimes: 650000 });
    const { p, q } = await quoteAndCheck(id);
    expect(p.lines).toEqual([expect.objectContaining({ description: 'Prestation (j)', qty: '15.000', listUnitPriceCentimes: 43333, htCentimes: 649995 })]);
    expect([p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([649995, 129999, 779994]);
    expect(q).toMatchObject({ est: '572000', margin: 1200 });
  });
  it('Mechanics (Fable review): bars of 6 m (waste then step), a merged section spread line by line, rounding to 100 DH, a TTC company', async () => {
    // tube sold by 6 m bars: 20,5 m net + 5 % = 21,525 m -> 4 bars = 24 m bought; 25,00 DH/m -> 600,00
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = true WHERE id = $1', [G.companyId]));
    try {
      const id = await c.create(k, { templateKey: 'libre', customerId: customer, title: 'Garde-corps' });
      let e = await c.get(k, id);
      const [l1, l2] = e.lines;
      const s2 = randomUUID();
      await c.save(k, e, {
        sections: { upsert: [{ id: s2, groupId: null, position: 2, title: 'Transport', mode: 'lines', priceNo: null, unit: null, qty: null }], remove: [] },
        lines: {
          upsert: [
            { ...lineToPatch(l1!), label: 'Tube 40×40×2', unit: 'm', qtyTyped: '20.5', wasteBp: 500, step: '6' },
            { ...lineToPatch(l2!), label: 'Pose', unit: 'h', qtyTyped: '6' },
            { ...lineToPatch(l1!), id: randomUUID(), sectionId: s2, position: 1, kind: 'transport', costCategory: 'transport', label: 'Livraison', unit: 'forfait', qtyTyped: '1', wasteBp: 0, step: null },
          ],
          remove: [],
        },
      });
      e = await c.get(k, id);
      expect(byLabel(e, 'Tube 40×40×2')).toMatchObject({ qtyNet: '20.500', qty: '24.000' });
      await c.costs(k, e, [
        { lineId: byLabel(e, 'Tube 40×40×2').id, unitCostCentimes: 2500 },
        { lineId: byLabel(e, 'Pose').id, unitCostCentimes: 8000 },
        { lineId: byLabel(e, 'Livraison').id, unitCostCentimes: 15000 },
      ]);
      e = await c.get(k, id);
      await c.price(k, e, { rateBp: 2000, priceRounding: 10000, sections: [{ sectionId: s2, customerMode: 'merged' }] });
      e = await c.get(k, id);
      expect(e.lines.map((l) => [l.label, l.costCentimes, l.priceCentimes])).toEqual([['Tube 40×40×2', 60000, 75000], ['Pose', 48000, 60000], ['Livraison', 15000, 18750]]);
      // merged 187,50 spread by price (largest remainder): +104,17 / +83,33 -> 854,17 / 683,33; cost +83,33 / +66,67
      // rounding 1 537,50 -> 1 500,00: -20,83 / -16,67 -> 833,34 / 666,66; unit prices 40,65 / 111,11 HT
      // TTC company: 48,78 / 133,33 TTC unit -> 999,99 + 799,98 = 1 799,97 TTC; VAT per rate round(1 799,97 / 6) = 300,00
      const { p } = await quoteAndCheck(id);
      expect(p.lines.map((l) => [l.description, l.qty, l.listUnitPriceCentimes, (l as unknown as { costCentimes: number }).costCentimes])).toEqual([
        ['Tube 40×40×2 (m)', '20.500', 4065, 68333],
        ['Pose (h)', '6.000', 11111, 54667],
      ]);
      expect([p.htCentimes, p.vatCentimes, p.ttcCentimes]).toEqual([149997, 30000, 179997]);
    } finally {
      await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [G.companyId]));
    }
  });
});
