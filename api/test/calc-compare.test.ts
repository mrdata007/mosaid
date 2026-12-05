// Calculateur de devis, phase 2e — version compare and « Et si… » (migration 1423; research 2026-12-05: version compare
// with per-category deltas and a reason, what-if scenarios without saving, a labelled risk line, a fixed surcharge order).
//
// Every expected figure is typed by hand from an independent decimal calculation (not from the engine): per line
// round(qty x unit cost), percent lines on the stored costs placed before them (overhead 8 %, then « Aléas / risque » 5 %,
// on everything before, so the aléas include the frais généraux: the fixed order), price = cost x 10000 / (10000 - margin).
//
//   v1  Acier 100 kg x 14,50 = 145 000 · Maçon 40 h x 80 = 320 000 · Grue 2 j x 2 500 = 500 000 · Camion 3 x 333,33 = 99 999
//       frais généraux 8 % of 1 064 999 = 85 200 · aléas 5 % of 1 150 199 = 57 510 -> cost 1 207 709; margin 20 % -> price 1 509 637
//   what-if (acier +10 %, main-d'œuvre +5 %): acier unit 15,95 (159 500), maçon unit 84,00 (336 000); frais généraux 87 640,
//       aléas 59 157 -> cost 1 242 296; price 1 552 870
//   v2  Acier 120 kg (174 000), no camion, échafaudage 1 x 700 (70 000), margin 25 %: frais généraux 85 120, aléas 57 456
//       -> cost 1 206 576; price 1 608 768
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { Writable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalcDiff, CalcEstimate } from '@erp/contract';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { lineToPatch, makeCalcClient, trimDec, type CalcClient } from './calc-helpers.js';
import { mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let filesDir: string;
let A: SeededCompany;
let B: SeededCompany;
let customer = '';
let c: CalcClient;
const errorLogs: string[] = [];
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
const owner = () => tok(A, 'owner');
/** The production role holds calc.use only (ticked for the test): the métreur. */
const metreur = () => tok(A, 'production');

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  filesDir = mkdtempSync(join(tmpdir(), 'erp-calc-cmp-'));
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig({ logLevel: 'error', filesDir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'test')! }),
    logStream: new Writable({ write(chunk, _e, cb) { errorLogs.push(String(chunk)); cb(); } }) });
  A = await seedCompany(t, 'Compare A SARL');
  B = await seedCompany(t, 'Compare B SARL');
  ({ customer } = await seedPartners(t, A));
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use')`, [A.companyId, A.roleIds.production]);
    await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [A.companyId]);
  });
  c = makeCalcClient(app, errorLogs);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(filesDir, { recursive: true, force: true });
});

const byLabel = (e: CalcEstimate, label: string) => {
  const l = e.lines.find((x) => x.label === label);
  if (!l) throw new Error(`no line ${label}`);
  return l;
};
const secPatch = (s: CalcEstimate['sections'][number], title = s.title, qty: string | null = s.qty === null ? null : trimDec(s.qty)) =>
  ({ id: s.id, groupId: s.groupId, position: s.position, title, mode: s.mode, priceNo: s.priceNo, unit: s.unit, qty });
const revise = async (token: string, id: string, reason?: string) =>
  (await c.data<{ id: string }>('calc.revise', token, { clientEventId: randomUUID(), id, ...(reason === undefined ? {} : { reason }) })).id;
const compare = (token: string, a: string, b: string) => c.data<CalcDiff>('calc.compare', token, { a, b });
const whatif = (token: string, id: string, changes: { category: string; pctBp: number }[]) => c.data<CalcDiff>('calc.whatif', token, { id, changes });
const sumOf = (rows: { a: { costCentimes: number; priceCentimes: number }; b: { costCentimes: number; priceCentimes: number } }[], side: 'a' | 'b', f: 'costCentimes' | 'priceCentimes') =>
  rows.reduce((n, r) => n + r[side][f], 0);

/** « Villa »: the v1 of the header comment (customer, 20 % margin, an aléas line with its own category). */
async function villa(title = 'Villa'): Promise<CalcEstimate> {
  const k = owner();
  const id = await c.create(k, { templateKey: 'libre', title, customerId: customer });
  let e = await c.get(k, id);
  const [l1, l2] = e.lines;
  const free = { ...lineToPatch(l1!), qtyFormula: null, inputs: {}, percentBase: null };
  const pct = { ...free, qtyTyped: null, unit: null, kind: 'percent' as const, percentBase: { scope: 'before' as const, categories: [] } };
  await c.save(k, e, {
    lines: {
      upsert: [
        { ...lineToPatch(l1!), label: 'Acier', unit: 'kg', qtyTyped: '100' },
        { ...lineToPatch(l2!), label: 'Maçon', unit: 'h', qtyTyped: '40' },
        { ...free, id: randomUUID(), position: 3, kind: 'machine', costCategory: 'equipment', label: 'Grue', unit: 'j', qtyTyped: '2' },
        { ...free, id: randomUUID(), position: 4, kind: 'transport', costCategory: 'transport', label: 'Camion', unit: 'voyage', qtyTyped: '3' },
        { ...pct, id: randomUUID(), position: 5, costCategory: 'overhead', label: 'Frais généraux (%)' },
        { ...pct, id: randomUUID(), position: 6, costCategory: 'risk', label: 'Aléas / risque (%)' },
      ],
      remove: [],
    },
  });
  e = await c.get(k, id);
  await c.costs(k, e, [
    { lineId: byLabel(e, 'Acier').id, unitCostCentimes: 1450 },
    { lineId: byLabel(e, 'Maçon').id, unitCostCentimes: 8000 },
    { lineId: byLabel(e, 'Grue').id, unitCostCentimes: 250000 },
    { lineId: byLabel(e, 'Camion').id, unitCostCentimes: 33333 },
    { lineId: byLabel(e, 'Frais généraux (%)').id, percentBp: 800 },
    { lineId: byLabel(e, 'Aléas / risque (%)').id, percentBp: 500 },
  ]);
  e = await c.get(k, id);
  await c.price(k, e, { rateBp: 2000 });
  return c.get(k, id);
}

const CATS = ['material', 'labour', 'equipment', 'transport', 'overhead', 'risk'];

describe('« Aléas / risque »: a percent line with its own category, after the frais généraux', () => {
  it('the writer takes the category, the engine puts the aléas on everything before it (frais généraux included)', async () => {
    const e = await villa();
    expect(byLabel(e, 'Aléas / risque (%)')).toMatchObject({ kind: 'percent', costCategory: 'risk', costCentimes: 57510, priceCentimes: 71888 });
    expect(byLabel(e, 'Frais généraux (%)')).toMatchObject({ costCentimes: 85200 });
    expect([e.costCentimes, e.priceCentimes]).toEqual([1207709, 1509637]);
    // an unknown category stays refused
    const bad = await c.op('calc.save', owner(), { id: e.id, revision: e.revision, patch: { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), costCategory: 'aleas' }], remove: [] } } });
    expect(bad.status).toBe(400);
  });
});

describe('version compare', () => {
  it('v1 against v2: totals, categories, sections and changed lines to the centime; the reason is kept', async () => {
    const k = owner();
    const e1 = await villa('Compare');
    const v2 = await revise(k, e1.id, '  Le client veut un échafaudage et plus d’acier  ');
    let e2 = await c.get(k, v2);
    expect(e2).toMatchObject({ version: 2, rootId: e1.id });
    const camion = byLabel(e2, 'Camion');
    await c.save(k, e2, {
      sections: { upsert: [secPatch(e2.sections[0]!, 'Gros œuvre')], remove: [] },
      lines: {
        upsert: [
          { ...lineToPatch(byLabel(e2, 'Acier')), qtyTyped: '120' },
          { ...lineToPatch(camion), id: randomUUID(), position: 4, kind: 'machine', costCategory: 'equipment', label: 'Échafaudage', unit: 'forfait', qtyTyped: '1' },
        ],
        remove: [camion.id],
      },
    });
    e2 = await c.get(k, v2);
    await c.costs(k, e2, [{ lineId: byLabel(e2, 'Échafaudage').id, unitCostCentimes: 70000 }]);
    e2 = await c.get(k, v2);
    await c.price(k, e2, { rateBp: 2500 });
    e2 = await c.get(k, v2);
    expect([e2.costCentimes, e2.priceCentimes]).toEqual([1206576, 1608768]);

    const d = await compare(k, e1.id, v2);
    expect(d.a).toMatchObject({ id: e1.id, version: 1, reason: null, costCentimes: 1207709, priceCentimes: 1509637, marginCentimes: 301928, marginBp: 2000, costsMissing: 0 });
    expect(d.b).toMatchObject({ id: v2, version: 2, reason: 'Le client veut un échafaudage et plus d’acier', costCentimes: 1206576, priceCentimes: 1608768, marginCentimes: 402192, marginBp: 2500, markupBp: 3333 });
    expect(d.delta).toEqual({ costCentimes: -1133, priceCentimes: 99131, marginCentimes: 100264, marginBp: 500 });
    // by category, fixed order, empty categories left out
    const cat = (name: string) => d.categories.find((x) => x.category === name)!;
    expect(d.categories.map((x) => x.category)).toEqual(['material', 'labour', 'equipment', 'transport', 'overhead', 'risk']);
    expect(cat('material')).toMatchObject({ a: { costCentimes: 145000, priceCentimes: 181250 }, b: { costCentimes: 174000, priceCentimes: 232000 }, delta: { costCentimes: 29000, priceCentimes: 50750, marginCentimes: 21750 } });
    expect(cat('labour').delta).toEqual({ costCentimes: 0, priceCentimes: 26667, marginCentimes: 26667 });
    expect(cat('equipment')).toMatchObject({ a: { costCentimes: 500000, priceCentimes: 625000 }, b: { costCentimes: 570000, priceCentimes: 760000 } });
    expect(cat('transport')).toMatchObject({ b: { costCentimes: 0, priceCentimes: 0 }, delta: { costCentimes: -99999, priceCentimes: -124999, marginCentimes: -25000 } });
    expect(cat('overhead')).toMatchObject({ a: { costCentimes: 85200 }, b: { costCentimes: 85120 }, delta: { costCentimes: -80, priceCentimes: 6993 } });
    expect(cat('risk')).toMatchObject({ a: { costCentimes: 57510, priceCentimes: 71888 }, b: { costCentimes: 57456, priceCentimes: 76608 }, delta: { costCentimes: -54, priceCentimes: 4720 } });
    // the categories add up to the totals, to the centime, on both sides
    expect([sumOf(d.categories, 'a', 'costCentimes'), sumOf(d.categories, 'a', 'priceCentimes')]).toEqual([d.a.costCentimes, d.a.priceCentimes]);
    expect([sumOf(d.categories, 'b', 'costCentimes'), sumOf(d.categories, 'b', 'priceCentimes')]).toEqual([d.b.costCentimes, d.b.priceCentimes]);
    expect(d.categories.reduce((n, x) => n + x.delta.costCentimes, 0)).toBe(d.delta.costCentimes);
    expect(d.categories.reduce((n, x) => n + x.delta.priceCentimes, 0)).toBe(d.delta.priceCentimes);
    // the renamed section is still the same section (lineage), the old name is shown
    expect(d.sections).toEqual([
      { title: 'Gros œuvre', titleBefore: 'Travaux', status: 'changed', a: { costCentimes: 1207709, priceCentimes: 1509637, marginCentimes: 301928 },
        b: { costCentimes: 1206576, priceCentimes: 1608768, marginCentimes: 402192 }, delta: { costCentimes: -1133, priceCentimes: 99131, marginCentimes: 100264 } },
    ]);
    // changed lines only, biggest cost change first; the percent lines moved because their base moved
    expect(d.linesTotal).toBe(5);
    expect(d.lines.map((l) => [l.label, l.status, l.deltaCostCentimes])).toEqual([
      ['Camion', 'removed', -99999],
      ['Échafaudage', 'added', 70000],
      ['Acier', 'changed', 29000],
      ['Frais généraux (%)', 'changed', -80],
      ['Aléas / risque (%)', 'changed', -54],
    ]);
    expect(d.lines.find((l) => l.label === 'Acier')).toMatchObject({ a: { qty: '100', unitCostCentimes: 1450, costCentimes: 145000 }, b: { qty: '120', unitCostCentimes: 1450, costCentimes: 174000 }, category: 'material', perUnit: false });
    // the version list carries the reason, newest first
    const vs = await c.data<{ id: string; version: number; reason: string | null; priceCentimes: number | null }[]>('calc.versions', k, { id: e1.id });
    expect(vs.map((v) => [v.version, v.reason, v.priceCentimes])).toEqual([[2, 'Le client veut un échafaudage et plus d’acier', 1608768], [1, null, 1509637]]);
    // B against A is the mirror image
    const m = await compare(k, v2, e1.id);
    expect([m.delta.costCentimes, m.delta.priceCentimes, m.delta.marginCentimes]).toEqual([1133, -99131, -100264]);
  });

  it('a per-unit section: its cost and price are split across its categories (largest remainder), the categories add up exactly', async () => {
    const k = owner();
    const id = await c.create(k, { templateKey: 'libre', title: 'Bordereau', customerId: customer });
    let e = await c.get(k, id);
    const secId = randomUUID();
    const tpl = { ...lineToPatch(e.lines[0]!), qtyFormula: null, inputs: {}, percentBase: null };
    await c.save(k, e, {
      sections: { upsert: [{ id: secId, groupId: null, position: 2, title: 'Béton armé', mode: 'per_unit', priceNo: '1.1', unit: 'm³', qty: '7' }], remove: [] },
      lines: {
        upsert: [
          { ...lineToPatch(e.lines[0]!), qtyTyped: '0' },
          { ...lineToPatch(e.lines[1]!), qtyTyped: '0' },
          { ...tpl, id: randomUUID(), sectionId: secId, position: 1, kind: 'material', costCategory: 'material', label: 'Béton', unit: 'm³', qtyTyped: '1' },
          { ...tpl, id: randomUUID(), sectionId: secId, position: 2, kind: 'labour', costCategory: 'labour', label: 'Équipe', unit: 'h', qtyTyped: '1' },
          { ...tpl, id: randomUUID(), sectionId: secId, position: 3, kind: 'transport', costCategory: 'transport', label: 'Livraison', unit: 'u', qtyTyped: '1' },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Béton').id, unitCostCentimes: 10001 },
      { lineId: byLabel(e, 'Équipe').id, unitCostCentimes: 5000 },
      { lineId: byLabel(e, 'Livraison').id, unitCostCentimes: 3333 },
    ]);
    e = await c.get(k, id);
    await c.price(k, e, { rateBp: 2000 });
    e = await c.get(k, id);
    // unit cost 18 334, section 7 x 18 334 = 128 338; unit price 22 918 (22 917,5 rounds up), section 160 426
    expect(e.sections.find((s) => s.id === secId)).toMatchObject({ unitCostCentimes: 18334, costCentimes: 128338, unitPriceCentimes: 22918, priceCentimes: 160426 });
    const v2 = await revise(k, id, 'Quantité revue');
    const e2 = await c.get(k, v2);
    await c.save(k, e2, { sections: { upsert: [secPatch(e2.sections.find((s) => s.title === 'Béton armé')!, 'Béton armé', '8')], remove: [] } });
    const d = await compare(k, id, v2);
    const cat = (name: string) => d.categories.find((x) => x.category === name)!;
    // 160 426 x 10001 / 18334 ... largest remainder: 87 511 + 43 751 + 29 164
    expect(cat('material').a).toMatchObject({ costCentimes: 70007, priceCentimes: 87511 });
    expect(cat('labour').a).toMatchObject({ costCentimes: 35000, priceCentimes: 43751 });
    expect(cat('transport').a).toMatchObject({ costCentimes: 23331, priceCentimes: 29164 });
    expect([d.a.costCentimes, d.a.priceCentimes, d.b.costCentimes, d.b.priceCentimes]).toEqual([128338, 160426, 146672, 183344]);
    expect([sumOf(d.categories, 'a', 'costCentimes'), sumOf(d.categories, 'a', 'priceCentimes')]).toEqual([128338, 160426]);
    expect([sumOf(d.categories, 'b', 'costCentimes'), sumOf(d.categories, 'b', 'priceCentimes')]).toEqual([146672, 183344]);
    // the section changed (quantity), its sous-détail lines did not (their amounts are per unit)
    expect(d.sections.find((s) => s.title === 'Béton armé')).toMatchObject({ status: 'changed', delta: { costCentimes: 18334, priceCentimes: 22918 } });
    expect(d.linesTotal).toBe(0);
  });

  it('refused: another job, another company, an unknown id', async () => {
    const e1 = await villa('Un');
    const e2 = await villa('Deux');
    expect((await c.op('calc.compare', owner(), { a: e1.id, b: e2.id })).body.code).toBe('invalid_event');
    expect((await c.op('calc.compare', owner(), { a: e1.id, b: randomUUID() })).status).toBe(404);
    expect((await c.op('calc.compare', tok(B, 'owner'), { a: e1.id, b: e1.id })).status).toBe(404);
    expect((await c.op('calc.versions', tok(B, 'owner'), { id: e1.id })).status).toBe(404);
  });
});

describe('« Et si… »', () => {
  it('shows the new cost, price and margin, equals a saved version with the same changes, and writes nothing', async () => {
    const k = owner();
    const e = await villa('Et si');
    const counts = async () =>
      (await t.asAdmin((q) => q<Record<string, string>>(
        `SELECT (SELECT count(*) FROM calc_estimates)::text AS est, (SELECT count(*) FROM calc_sections)::text AS sec, (SELECT count(*) FROM calc_lines)::text AS lin,
                (SELECT count(*) FROM calc_variables)::text AS var, (SELECT count(*) FROM audit_log)::text AS audit,
                (SELECT revision || '/' || updated_at::text || '/' || cost_centimes || '/' || price_centimes FROM calc_estimates WHERE id = $1) AS orig`, [e.id])))[0]!;
    const before = await counts();
    const changes = [{ category: 'material', pctBp: 1000 }, { category: 'labour', pctBp: 500 }];
    const w = await whatif(k, e.id, changes);
    expect(await counts()).toEqual(before);
    // A = as it is, B = with the changes (the copy has no id and no version)
    expect(w.a).toMatchObject({ id: e.id, costCentimes: 1207709, priceCentimes: 1509637 });
    expect(w.b).toMatchObject({ id: null, version: null, costCentimes: 1242296, priceCentimes: 1552870, marginCentimes: 310574, marginBp: 2000, costsMissing: 0 });
    expect(w.delta).toEqual({ costCentimes: 34587, priceCentimes: 43233, marginCentimes: 8646, marginBp: 0 });
    const cat = (name: string) => w.categories.find((x) => x.category === name)!;
    expect(cat('material').delta).toEqual({ costCentimes: 14500, priceCentimes: 18125, marginCentimes: 3625 });
    expect(cat('labour').delta).toEqual({ costCentimes: 16000, priceCentimes: 20000, marginCentimes: 4000 });
    expect(cat('equipment').delta).toEqual({ costCentimes: 0, priceCentimes: 0, marginCentimes: 0 });
    // the percent lines follow their base (overhead 8 %: 85 200 -> 87 640; aléas 5 %: 57 510 -> 59 157)
    expect(cat('overhead').delta).toEqual({ costCentimes: 2440, priceCentimes: 3050, marginCentimes: 610 });
    expect(cat('risk').delta).toEqual({ costCentimes: 1647, priceCentimes: 2058, marginCentimes: 411 });
    expect(w.lines.map((l) => [l.label, l.deltaCostCentimes])).toEqual([['Maçon', 16000], ['Acier', 14500], ['Frais généraux (%)', 2440], ['Aléas / risque (%)', 1647]]);
    expect(w.lines.find((l) => l.label === 'Acier')!.b).toMatchObject({ unitCostCentimes: 1595, costCentimes: 159500 });

    // « Créer une version avec ces changements »: the very same figures, to the centime, in a saved version
    const ev = randomUUID();
    const body = { clientEventId: ev, id: e.id, changes, reason: 'Et si : acier +10 %, main-d’œuvre +5 %' };
    const v2 = (await c.data<{ id: string }>('calc.whatif_version', k, body)).id;
    expect((await c.data<{ id: string }>('calc.whatif_version', k, body)).id).toBe(v2);
    const saved = await c.get(k, v2);
    expect(saved).toMatchObject({ version: 2, rootId: e.id, frozen: false, costCentimes: w.b.costCentimes, priceCentimes: w.b.priceCentimes });
    const d = await compare(k, e.id, v2);
    expect(d.b).toMatchObject({ reason: 'Et si : acier +10 %, main-d’œuvre +5 %', costCentimes: w.b.costCentimes, priceCentimes: w.b.priceCentimes, marginCentimes: w.b.marginCentimes, marginBp: w.b.marginBp });
    expect(d.categories).toEqual(w.categories);
    expect(d.sections).toEqual(w.sections);
    expect(d.lines).toEqual(w.lines);
    expect(d.delta).toEqual(w.delta);
    // the original was not touched; one new version and nothing else
    const after = await counts();
    expect(after.orig).toBe(before.orig);
    expect(Number(after.est)).toBe(Number(before.est) + 1);
    // the saved version's changed lines went through the normal money write: typed costs
    expect(byLabel(saved, 'Acier')).toMatchObject({ unitCostCentimes: 1595, costSource: 'typed' });
    // what-if of the what-if version: a replay never made a second version
    expect((await c.data<unknown[]>('calc.versions', k, { id: e.id })).length).toBe(2);
  });

  it('works on a frozen calculation (the quote was sent) and still writes nothing', async () => {
    const k = owner();
    const e = await villa('Figé');
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', k, { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    expect((await c.op('quotes.send', k, { quoteId: q })).status).toBe(200);
    expect((await c.get(k, e.id)).frozen).toBe(true);
    const snap = async () =>
      (await t.asAdmin((x) => x<{ n: string }>(
        `SELECT ((SELECT count(*) FROM calc_estimates) || '/' || (SELECT count(*) FROM calc_lines) || '/' || (SELECT count(*) FROM audit_log))::text AS n`)))[0]!.n;
    const before = await snap();
    const w = await whatif(k, e.id, [{ category: 'material', pctBp: -1000 }]);
    // acier 100 x 13,05 (1450 -10 % = 1305) = 130 500; frais généraux 8 % of 1 050 499 = 84 040; aléas 5 % of 1 134 539 = 56 727
    expect([w.b.costCentimes, w.b.priceCentimes]).toEqual([1191266, 1489083]);
    expect(await snap()).toBe(before);
    // the frozen calculation stayed frozen and its next version can still be made
    expect(await c.get(k, e.id)).toMatchObject({ frozen: true, costCentimes: 1207709 });
    expect(await revise(k, e.id, 'Après envoi')).toBeTruthy();
  });

  it('a per-unit section: the same engine, the same answer as the saved version', async () => {
    const k = owner();
    const id = await c.create(k, { templateKey: 'libre', title: 'Bordereau 2', customerId: customer });
    let e = await c.get(k, id);
    const secId = randomUUID();
    const tpl = { ...lineToPatch(e.lines[0]!), qtyFormula: null, inputs: {}, percentBase: null };
    await c.save(k, e, {
      sections: { upsert: [{ id: secId, groupId: null, position: 2, title: 'Béton armé', mode: 'per_unit', priceNo: '1.1', unit: 'm³', qty: '7' }], remove: [] },
      lines: {
        upsert: [
          { ...lineToPatch(e.lines[0]!), qtyTyped: '0' },
          { ...lineToPatch(e.lines[1]!), qtyTyped: '0' },
          { ...tpl, id: randomUUID(), sectionId: secId, position: 1, kind: 'material', costCategory: 'material', label: 'Béton', unit: 'm³', qtyTyped: '1' },
          { ...tpl, id: randomUUID(), sectionId: secId, position: 2, kind: 'labour', costCategory: 'labour', label: 'Équipe', unit: 'h', qtyTyped: '1' },
          { ...tpl, id: randomUUID(), sectionId: secId, position: 3, kind: 'transport', costCategory: 'transport', label: 'Livraison', unit: 'u', qtyTyped: '1' },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.costs(k, e, [
      { lineId: byLabel(e, 'Béton').id, unitCostCentimes: 10001 },
      { lineId: byLabel(e, 'Équipe').id, unitCostCentimes: 5000 },
      { lineId: byLabel(e, 'Livraison').id, unitCostCentimes: 3333 },
    ]);
    e = await c.get(k, id);
    await c.price(k, e, { rateBp: 2000 });
    const changes = [{ category: 'material', pctBp: 1000 }];
    const w = await whatif(k, id, changes);
    // béton 10 001 x 1,1 = 11 001 (11 001,1); unit cost 19 334; section 7 x 19 334 = 135 338; unit price 24 168 (24 167,5); section 169 176
    expect([w.b.costCentimes, w.b.priceCentimes]).toEqual([135338, 169176]);
    const v2 = (await c.data<{ id: string }>('calc.whatif_version', k, { clientEventId: randomUUID(), id, changes })).id;
    const saved = await c.get(k, v2);
    expect([saved.costCentimes, saved.priceCentimes]).toEqual([135338, 169176]);
    expect(saved.sections.find((s) => s.title === 'Béton armé')).toMatchObject({ unitCostCentimes: 19334, unitPriceCentimes: 24168 });
    expect((await compare(k, id, v2)).categories).toEqual(w.categories);
  });

  it('a risk change scales the aléas rate; a no-op, an empty category and bad input are refused in words', async () => {
    const k = owner();
    const e = await villa('Aléas');
    // aléas +100 %: 5 % -> 10 %: 10 % of 1 150 199 = 115 020; cost 1 150 199 + 115 020 = 1 265 219
    const w = await whatif(k, e.id, [{ category: 'risk', pctBp: 10000 }]);
    expect(w.categories.find((x) => x.category === 'risk')!.b.costCentimes).toBe(115020);
    expect(w.b.costCentimes).toBe(1265219);
    // nothing in the calculation has a subcontract cost: the version is refused, the what-if just shows no change
    expect((await whatif(k, e.id, [{ category: 'subcontract', pctBp: 1000 }])).delta).toEqual({ costCentimes: 0, priceCentimes: 0, marginCentimes: 0, marginBp: 0 });
    const body = { clientEventId: randomUUID(), id: e.id, changes: [{ category: 'subcontract', pctBp: 1000 }] };
    expect((await c.op('calc.whatif_version', k, body)).body.code).toBe('invalid_event');
    expect((await c.data<unknown[]>('calc.versions', k, { id: e.id })).length).toBe(1);
    // input limits
    expect((await c.op('calc.whatif', k, { id: e.id, changes: [{ category: 'material', pctBp: 100001 }] })).status).toBe(400);
    expect((await c.op('calc.whatif', k, { id: e.id, changes: [{ category: 'steel', pctBp: 100 }] })).status).toBe(400);
    expect((await c.op('calc.whatif', k, { id: e.id, changes: [{ category: 'material', pctBp: 100 }, { category: 'material', pctBp: 200 }] })).status).toBe(400);
    expect((await c.op('calc.whatif', k, { id: e.id, changes: [] })).status).toBe(400);
    // -100 %: every material cost falls to zero (accepted, a what-if may go down to nothing)
    expect((await c.op('calc.whatif', k, { id: e.id, changes: [{ category: 'material', pctBp: -10000 }] })).status).toBe(200);
  });
});

describe('the reason of « Nouvelle version »', () => {
  it('is optional, trimmed, 300 characters at most, and a replay makes no second version', async () => {
    const k = owner();
    const e = await villa('Raison');
    const ev = randomUUID();
    const v2 = (await c.data<{ id: string }>('calc.revise', k, { clientEventId: ev, id: e.id, reason: ' Prix de l’acier ' })).id;
    expect((await c.data<{ id: string }>('calc.revise', k, { clientEventId: ev, id: e.id, reason: ' Prix de l’acier ' })).id).toBe(v2);
    const v3 = await revise(k, v2);
    const vs = await c.data<{ version: number; reason: string | null }[]>('calc.versions', k, { id: e.id });
    expect(vs.map((v) => [v.version, v.reason])).toEqual([[3, null], [2, 'Prix de l’acier'], [1, null]]);
    expect(v3).not.toBe(v2);
    expect((await c.op('calc.revise', k, { clientEventId: randomUUID(), id: e.id, reason: 'x'.repeat(301) })).status).toBe(400);
    expect((await c.op('calc.revise', k, { clientEventId: randomUUID(), id: e.id, reason: '   ' })).status).toBe(400);
  });
});

describe('rights', () => {
  it('calc.use sees the versions and their reasons but no money; compare, « Et si… » and its version need calc.price; the AI channel gets nothing', async () => {
    const e = await villa('Droits');
    const v2 = await revise(metreur(), e.id, 'Changement de plan');
    const vs = await c.data<{ id: string; reason: string | null; costCentimes: number | null; priceCentimes: number | null; quoteHtCentimes: number | null }[]>('calc.versions', metreur(), { id: e.id });
    expect(vs.map((v) => [v.reason, v.costCentimes, v.priceCentimes, v.quoteHtCentimes])).toEqual([['Changement de plan', null, null, null], [null, null, null, null]]);
    for (const [name, body] of [
      ['calc.compare', { a: e.id, b: v2 }],
      ['calc.whatif', { id: e.id, changes: [{ category: 'material', pctBp: 1000 }] }],
      ['calc.whatif_version', { clientEventId: randomUUID(), id: e.id, changes: [{ category: 'material', pctBp: 1000 }] }],
    ] as const) {
      const r = await c.op(name, metreur(), body);
      expect([name, r.status, r.body.code]).toEqual([name, 403, 'forbidden_role']);
    }
    // the table owner's functions refuse every AI channel (owner included)
    const ctx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    for (const sql of ['SELECT app.calc_compare($1::uuid, $1::uuid)', 'SELECT app.calc_versions($1::uuid)', `SELECT app.calc_whatif($1::uuid, '[{"category":"material","pctBp":100}]'::jsonb)`,
                       `SELECT app.calc_whatif_version(gen_random_uuid(), $1::uuid, '[{"category":"material","pctBp":100}]'::jsonb, NULL)`]) {
      const err = await t
        .asUser(ctx, async (q) => {
          await q(`SELECT set_config('app.ai_channel', '1', true)`);
          return q(sql, [e.id]);
        })
        .then(() => null, (x: Error) => x.message);
      expect([sql, err]).toEqual([sql, 'forbidden_role']);
    }
    // no app_user privilege on the new columns' tables, the internal helpers are not callable by app_user
    const helpers = await t.asAdmin((q) => q<{ f: string; ok: boolean }>(
      `SELECT p.proname AS f, has_function_privilege('app_user', p.oid, 'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname IN ('_calc_copy', '_calc_diff', '_calc_side', '_calc_cat_rows', '_calc_alloc_per_unit', '_calc_whatif_lines', '_calc_whatif_check')`));
    expect(helpers).toHaveLength(7);
    expect(helpers.filter((h) => h.ok)).toEqual([]);
  });
});
